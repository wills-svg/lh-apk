import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { serverExecute } from "../tool-execute.ts";
import { safeFetch } from "./safe-fetch.ts";
// The search-hit shape lives in the core port since the search wave
// (2026-09-20); this alias keeps callers churn-free.
import type { SearchHit as WebSearchResult, SearchProvider } from "../../core/search.ts";
export type { WebSearchResult };
import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import TurndownService from "turndown";

/**
 * Server-side web tools for the researcher sub-agent — a minimal port of the
 * pi extensions (~/.pi/agent/extensions/web-search + web-fetch):
 *
 *   web_search(query, count?) → {title, url, snippet}[]   (injected search port)
 *   web_fetch(url)            → readable markdown text     (Readability + Turndown,
 *                                                          Jina Reader fallback for
 *                                                          JS-rendered pages)
 *
 * SEARCH REWIRING (search port wave, 2026-09-20): the Google CSE backend is
 * retired — web_search now runs on the injected search port (core/search.ts).
 * The live adapter (server/search.ts) arrives as a DEPENDENCY
 * (import law: this tool depends on the core port, never server code). NO
 * silent fallback (owner decision): provider absent → search is honestly
 * unavailable. Research dispatch and keyless web_fetch remain available.
 *
 * Tool contract: NEVER throw into the agent loop — missing provider and
 * every failure path return a clear error STRING as the tool output, so the
 * researcher can adapt (or report) instead of crashing.
 */

// ── web_search ───────────────────────────────────────────────────────────────
// (WebSearchResult is the core SearchHit, re-exported above.)

// ── web_fetch ────────────────────────────────────────────────────────────────

/** A keyed page-fetch backend (e.g. Qoder webFetch) used when a direct fetch
 *  is blocked (403/429/503 bot walls, Cloudflare challenges) or the page is
 *  JS-rendered. Injected like the search port — the tool never imports server
 *  code — and independent of which SEARCH engine is active. */
export interface PageFetcher {
	id: string;
	fetchPage(url: string): Promise<{ text: string; statusCode?: number; title?: string; finalUrl?: string }>;
}

/** A cited answer engine (Perplexity via the learner's account). Injected
 *  like the search port; absent = the tool is not offered at all. */
export interface AnswerEngine {
	id: string;
	ask(question: string, opts: { focus: "web" | "scholar"; recency?: "day" | "week" | "month" | "year" }): Promise<string>;
}

/** Statuses a remote fetcher can often get past (bot walls, rate limits). */
const BLOCKED_STATUS = new Set([401, 403, 429, 451, 503]);
const CHALLENGE_TITLE = /^(just a moment|attention required|access denied|sorry|verify you are human)/i;

async function fetchViaFetcher(url: string, fetcher: PageFetcher | null): Promise<string | null> {
	if (!fetcher) return null;
	try {
		const page = await fetcher.fetchPage(url);
		const text = page.text?.trim() ?? "";
		if (page.statusCode && page.statusCode >= 400) return null;
		if (text.length < MIN_USEFUL_CONTENT || CHALLENGE_TITLE.test(page.title ?? "")) return null;
		const source = `Source: ${page.finalUrl || url} (via ${fetcher.id}${page.statusCode ? `, HTTP ${page.statusCode}` : ""})`;
		return (page.title ? `# ${page.title}\n\n` : "") + `${source}\n\n---\n\n` + truncate(text);
	} catch {
		return null;
	}
}

const USER_AGENT =
	"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36";
const FETCH_TIMEOUT_MS = 30_000;
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;
/** Keep the researcher's context sane — long pages truncate with a marker. */
const MAX_CONTENT_CHARS = 40_000;
const MIN_USEFUL_CONTENT = 200;

const turndown = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced" });

function truncate(text: string): string {
	if (text.length <= MAX_CONTENT_CHARS) return text;
	return `${text.slice(0, MAX_CONTENT_CHARS)}\n\n[Truncated at ${MAX_CONTENT_CHARS} characters]`;
}

/** Jina Reader fallback for JS-rendered pages (no deps — plain fetch). */
async function fetchViaJina(url: string): Promise<string | null> {
	try {
		const res = await fetch(`https://r.jina.ai/${url}`, {
			headers: { Accept: "text/markdown", "X-No-Cache": "true" },
			signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
		});
		if (!res.ok) return null;
		const content = await res.text();
		const marker = "Markdown Content:";
		const start = content.indexOf(marker);
		if (start < 0) return null;
		const markdown = content.slice(start + marker.length).trim();
		if (markdown.length < MIN_USEFUL_CONTENT || markdown.startsWith("Loading...")) return null;
		return markdown;
	} catch {
		return null;
	}
}

function htmlToMarkdown(html: string): { title: string; content: string } | null {
	const { document } = parseHTML(html);
	const article = new Readability(document as unknown as Document).parse();
	if (!article?.content) return null;
	const markdown = turndown.turndown(article.content);
	if (markdown.trim().length < MIN_USEFUL_CONTENT) return null;
	return { title: article.title ?? "", content: markdown };
}

async function fetchAndExtract(url: string, fetcher: PageFetcher | null = null): Promise<string> {
	let resp: Response;
	try {
		resp = await safeFetch(url, {
		headers: {
			"User-Agent": USER_AGENT,
			Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
			"Accept-Language": "en-US,en;q=0.9",
		},
		signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
		});
	} catch (err) {
		// Network-level failure (DNS, TLS, timeout): a remote fetcher may still reach it.
		const remote = await fetchViaFetcher(url, fetcher);
		if (remote) return remote;
		throw err;
	}
	if (!resp.ok) {
		if (BLOCKED_STATUS.has(resp.status)) {
			const remote = await fetchViaFetcher(url, fetcher);
			if (remote) return remote;
		}
		throw new Error(`HTTP ${resp.status} ${resp.statusText}`);
	}

	// Final URL after redirects + status — the researcher's only way to
	// tell a real page from a 200-served error body (owner-reported
	// "ill-formed request" case: the SITE answered, we just relayed it).
	const sourceLine = `Source: ${resp.url || url} (HTTP ${resp.status})`;

	const contentType = resp.headers.get("content-type") ?? "";
	if (contentType.includes("application/pdf")) {
		// Pointer, not dead-end (researcher PDF wave, 2026-10-07): the
		// researcher's web_fetch_pdf tool downloads + triages PDFs.
		return `web_fetch: this URL is a PDF document — call web_fetch_pdf on it to download and read it.`;
	}
	if (/image\/|audio\/|video\/|zip|octet-stream/.test(contentType)) {
		throw new Error(`Unsupported content type: ${contentType.split(";")[0]}`);
	}
	const length = Number(resp.headers.get("content-length") ?? 0);
	if (length > MAX_RESPONSE_BYTES) throw new Error("Response too large");

	const text = await resp.text();
	if (!contentType.includes("html")) return `${sourceLine}\n\n${truncate(text)}`; // plain text / markdown / code

	const extracted = htmlToMarkdown(text);
	if (extracted) {
		const header = extracted.title ? `# ${extracted.title}\n\n${sourceLine}\n\n---\n\n` : `${sourceLine}\n\n---\n\n`;
		return header + truncate(extracted.content);
	}
	// Readability failed — likely JS-rendered. Try the remote fetcher, then Jina Reader.
	const remote = await fetchViaFetcher(url, fetcher);
	if (remote) return remote;
	const jina = await fetchViaJina(url);
	if (jina) return truncate(jina);
	throw new Error("Could not extract readable content (the page may be JavaScript-rendered)");
}

// ── tool registry ────────────────────────────────────────────────────────────

const webSearchInput = Type.Object({
	query: Type.String({ description: "The search query (a normal search string, phrases included)" }),
	count: Type.Optional(
		Type.Integer({ minimum: 1, maximum: 10, description: "Number of results (default 5, max 10)" }),
	),
});

const webFetchInput = Type.Object({
	url: Type.String({ description: "The URL to fetch" }),
});

const askInput = Type.Object({
	question: Type.String({ description: "A complete research question, as you would ask an expert" }),
	focus: Type.Optional(Type.Union([Type.Literal("web"), Type.Literal("scholar")], { description: '"scholar" searches academic papers only; default "web"' })),
	recency: Type.Optional(Type.Union([Type.Literal("day"), Type.Literal("week"), Type.Literal("month"), Type.Literal("year")], { description: "Only sources from this period" })),
});

/** perplexity_ask: a cited, synthesized answer — a fast way to map a topic
 *  and find the primary sources, which web_fetch should then verify. */
export function createAnswerTools(engine: () => AnswerEngine | null): Record<string, AgentTool<any>> {
	if (!engine()) return {};
	return {
		perplexity_ask: {
			name: "perplexity_ask",
			label: "perplexity_ask",
			description: "Ask Perplexity a research question and get a synthesized answer with numbered, linked sources. " +
				'Use focus "scholar" for peer-reviewed literature. Treat the answer as a lead: open the key sources with web_fetch before relying on a claim.',
			parameters: askInput,
			execute: serverExecute("perplexity_ask", askInput, async ({ question, focus, recency }): Promise<string> => {
				const e = engine();
				if (!e) return "perplexity_ask is not available: no Perplexity session is configured.";
				try {
					return await e.ask(question, { focus: focus ?? "web", ...(recency ? { recency } : {}) });
				} catch (err) {
					return `perplexity_ask failed: ${err instanceof Error ? err.message : String(err)}`;
				}
			}),
		},
	};
}

export function createWebTools(search: () => SearchProvider | null, fetcher: () => PageFetcher | null = () => null): Record<string, AgentTool<any>> {
	return {
		web_search: {
			name: "web_search",
			label: "web_search",
			description: "Search the web. One search per call — use one call per search angle. " +
				"Returns an array of results with title, url, and snippet.",
			parameters: webSearchInput,
			execute: serverExecute("web_search", webSearchInput, async ({ query, count }): Promise<WebSearchResult[] | string> => {
				const provider = search();
				if (!provider) {
					return (
						"web_search is not available: no search engine is configured. " +
						"Set a Tavily, Brave, Exa, Firecrawl, or Ollama search API key in settings. Report in your brief that web search is unavailable."
					);
				}
				try {
					return await provider.search(query, count ?? 5);
				} catch (err) {
					return `web_search failed: ${err instanceof Error ? err.message : String(err)}`;
				}
			}),
		},

		web_fetch: {
			name: "web_fetch",
			label: "web_fetch",
			description:
				"Fetch a web page and extract its readable content as markdown (Readability). " +
				"Handles HTML pages and plain text; blocked or JS-rendered pages fall back to a remote fetcher or a reader service.",
			parameters: webFetchInput,
			execute: serverExecute("web_fetch", webFetchInput, async ({ url }): Promise<string> => {
				try {
					const parsed = new URL(url);
					// URL.protocol carries a TRAILING COLON ("https:", WHATWG) — the
					// colon-less comparison born from the py-harness port (urlparse's
					// scheme has NO colon) rejected every valid URL ever fetched
					// (owner-reported via OpenRouter logs, 2026-10-07).
					if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
						throw new Error("Only http(s) URLs are supported");
				} catch {
					return `web_fetch failed: invalid URL "${url}"`;
				}
				try {
					return await fetchAndExtract(url, fetcher());
				} catch (err) {
					return `web_fetch failed for ${url}: ${err instanceof Error ? err.message : String(err)}`;
				}
			}),
		},
	};
}

/** The provider-less backstop (tests pin the shape with it; the runner
 *  always injects the real seam — an absent seam reads as unavailable,
 *  never a crash and never a silent alternative engine). */
export const webTools = createWebTools(() => null);
