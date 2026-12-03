/**
 * The search engines' server composition (search port + model slots wave,
 * 2026-09-20): search adapters behind the core port
 * (core/search.ts) + the live-engine resolution the settings UI and the
 * agent-layer tool both read.
 *
 * Owner decisions (2026-09-20) baked in:
 *  - NO default engine: an engine is live iff its key is present (auth
 *    store or env — env wins, keyed via server/keys.ts keyValue).
 *  - Setting a key is ALL the user does — auto-detection: explicit
 *    agent.search.engine pins the preference (when several keys are
 *    present the order is Tavily → Brave → Exa → Firecrawl → Ollama);
 *    without a pin, the first keyed engine wins.
 *  - An explicit choice does NOT silently fall back to another engine:
 *    engine pinned but its key missing = honestly unavailable (reason
 *    says so) — no guessing what the user meant.
 *
 * The adapters are injected dependencies (fetch-shaped) so the agent-layer
 * tool depends on the PORT only and tests never touch the network.
 */

import { SEARCH_ENGINES, type SearchEngineId, type SearchHit, type SearchProvider, type SearchStatus } from "../core/search.ts";
import { QoderClient, unwrapRedirects } from "./qoder.ts";
import { answerToMarkdown, PerplexityClient } from "./perplexity.ts";
import type { AnswerEngine, PageFetcher } from "../agent/tools/web.ts";
import { keyValue } from "./keys.ts";
import { effectiveSettings } from "./stores.ts";

/** Public 4get instances, tried in order. 4get is a metasearch front end and
 *  needs no key; the first instance that answers wins. FOURGET_URL pins one. */
const FOURGET_INSTANCES = [
	"https://4get.dcs0.hu",
	"https://4get.ca",
	"https://4get.konakona.moe",
];

/** Public degoog instance (keyless metasearch). DEGOOG_URL pins one. */
const DEGOOG_DEFAULT = "https://degoog.org";

/** DuckDuckGo's no-JS HTML endpoint (the keyless scrape pi-web-access uses). */
const DUCKDUCKGO_HTML = "https://html.duckduckgo.com/html/";

/** The wire-callable shape the adapters close over (tests inject a stub). */
type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

/** Tavily: POST https://api.tavily.com/search — Bearer auth in the
 *  Authorization header (the current documented scheme; the legacy
 *  api_key-in-body form is retired), query + max_results (0–20) in the
 *  JSON body. VERIFIED against docs.tavily.com's OpenAPI, 2026-09-20:
 *  response {results: [{title, url, content, score, …}]}, errors
 *  {detail: {error}}. */
export function tavilyProvider(apiKey: string, fetchFn: FetchLike = fetch): SearchProvider {
	return {
		id: "tavily",
		async search(query: string, count: number): Promise<SearchHit[]> {
			const resp = await fetchFn("https://api.tavily.com/search", {
				method: "POST",
				headers: {
					"content-type": "application/json",
					authorization: `Bearer ${apiKey}`,
				},
				body: JSON.stringify({ query, max_results: Math.min(count, 20) }),
				signal: AbortSignal.timeout(30_000),
			});
			if (!resp.ok) {
				const body = await resp.text();
				// Their error body is {detail: {error: "…"}} — surface the
				// message when present, else the raw slice.
				let detail = body.slice(0, 200);
				try {
					const parsed = JSON.parse(body) as { detail?: { error?: string } };
					if (parsed.detail?.error) detail = parsed.detail.error.slice(0, 200);
				} catch {
					/* keep the raw slice */
				}
				throw new Error(`Tavily search API ${resp.status}: ${detail}`);
			}
			const data = (await resp.json()) as {
				results?: Array<{ title?: string; url?: string; content?: string }>;
			};
			return (data.results ?? [])
				.filter((r) => typeof r.url === "string" && r.url)
				.map((r) => ({
					title: r.title ?? r.url ?? "",
					url: r.url ?? "",
					snippet: (r.content ?? "").replace(/\n/g, " ").slice(0, 500),
				}));
		},
	};
}

/** Brave: GET https://api.search.brave.com/res/v1/web/search with the
 *  key in the X-Subscription-Token header. VERIFIED against Brave's
 *  dashboard docs, 2026-09-20: count max 20; response
 *  {web: {results: [{title, url, description, …}]}}. */
export function braveProvider(apiKey: string, fetchFn: FetchLike = fetch): SearchProvider {
	return {
		id: "brave",
		async search(query: string, count: number): Promise<SearchHit[]> {
			const url = new URL("https://api.search.brave.com/res/v1/web/search");
			url.searchParams.set("q", query);
			url.searchParams.set("count", String(Math.min(count, 20)));
			const resp = await fetchFn(url.toString(), {
				headers: {
					accept: "application/json",
					"x-subscription-token": apiKey,
				},
				signal: AbortSignal.timeout(30_000),
			});
			if (!resp.ok) {
				const body = await resp.text();
				throw new Error(`Brave search API ${resp.status}: ${body.slice(0, 200)}`);
			}
			const data = (await resp.json()) as {
				web?: { results?: Array<{ title?: string; url?: string; description?: string }> };
			};
			return (data.web?.results ?? [])
				.filter((r) => typeof r.url === "string" && r.url)
				.map((r) => ({
					title: r.title ?? r.url ?? "",
					url: r.url ?? "",
					snippet: (r.description ?? "").replace(/\n/g, " ").slice(0, 500),
				}));
		},
	};
}

/** Invalid JSON must not echo provider response bodies into tool results. */
async function searchJson(response: Response, label: string): Promise<unknown> {
	try {
		return await response.json();
	} catch {
		throw new Error(`${label} search API returned an invalid response`);
	}
}

/** Exa's Search API returns highlights when requested. Its result snippets
 * are normalized to the same bounded, provider-neutral shape as the other
 * adapters. Do not expose error bodies, which may contain credentials. */
export function exaProvider(apiKey: string, fetchFn: FetchLike = fetch): SearchProvider {
	return {
		id: "exa",
		async search(query: string, count: number): Promise<SearchHit[]> {
			const resp = await fetchFn("https://api.exa.ai/search", {
				method: "POST",
				headers: { "content-type": "application/json", "x-api-key": apiKey },
				body: JSON.stringify({ query, type: "auto", numResults: Math.min(100, Math.max(1, Math.floor(count))), contents: { highlights: true } }),
				signal: AbortSignal.timeout(30_000),
			});
			if (!resp.ok) throw new Error(`Exa search API ${resp.status}`);
			const data = await searchJson(resp, "Exa");
			if (!data || typeof data !== "object" || !Array.isArray((data as { results?: unknown }).results)) {
				throw new Error("Exa search API returned an invalid response");
			}
			return (data as { results: unknown[] }).results.flatMap((result): SearchHit[] => {
				if (!result || typeof result !== "object") return [];
				const row = result as { title?: unknown; url?: unknown; highlights?: unknown; text?: unknown };
				if (typeof row.url !== "string" || !row.url.trim()) return [];
				try {
					const protocol = new URL(row.url).protocol;
					if (protocol !== "http:" && protocol !== "https:") return [];
				} catch { return []; }
				const highlights = Array.isArray(row.highlights) ? row.highlights.filter((v): v is string => typeof v === "string").join(" ") : "";
				const snippet = highlights || (typeof row.text === "string" ? row.text : "");
				return [{ title: typeof row.title === "string" && row.title ? row.title : row.url, url: row.url, snippet: snippet.replace(/\s+/g, " ").trim().slice(0, 500) }];
			});
		},
	};
}

/** Firecrawl's v2 search API: no scrapeOptions, so web_fetch still owns
 *  page bodies. Wire shape checked against the official 2026-11-03 snapshot;
 *  live account access and pricing are not inferred from configuration. */
export function firecrawlProvider(apiKey: string, fetchFn: FetchLike = fetch): SearchProvider {
	return {
		id: "firecrawl",
		async search(query: string, count: number): Promise<SearchHit[]> {
			const resp = await fetchFn("https://api.firecrawl.dev/v2/search", {
				method: "POST",
				headers: {
					"content-type": "application/json",
					authorization: `Bearer ${apiKey}`,
				},
				body: JSON.stringify({ query, limit: Math.min(100, Math.max(1, Math.floor(count))) }),
				signal: AbortSignal.timeout(30_000),
			});
			if (!resp.ok) throw new Error(`Firecrawl search API ${resp.status}`);
			const data = await searchJson(resp, "Firecrawl");
			if (!data || typeof data !== "object" || (data as { success?: unknown }).success !== true) {
				throw new Error("Firecrawl search API returned an invalid response");
			}
			const payload = (data as { data?: unknown }).data;
			if (!payload || typeof payload !== "object" || !Array.isArray((payload as { web?: unknown }).web)) {
				throw new Error("Firecrawl search API returned an invalid response");
			}
			return (payload as { web: unknown[] }).web.flatMap((result): SearchHit[] => {
				if (!result || typeof result !== "object") return [];
				const row = result as { title?: unknown; url?: unknown; description?: unknown };
				return searchHit(row.title, row.url, row.description);
			});
		},
	};
}

/** Hosted search only, adapted from chiranjivsethi's PR #81 (a216fa8).
 *  No local model URL, model registration, or provider-backed page fetch. */
/** Qoder — Google-backed web search through a logged-in Qoder account
 *  (free on zero credits). `apiKey` is the personal access token; the
 *  adapter exchanges it for a job token and signs each request (see qoder.ts). */
/** One client per PAT so search and fetch share the exchanged session (the
 *  token exchange + userinfo round trip is ~3 s; a cached session ~2 s less). */
const qoderClients = new Map<string, QoderClient>();
function qoderClient(apiKey: string, fetchFn: FetchLike): QoderClient {
	if (fetchFn !== fetch) return new QoderClient({ pat: apiKey, fetchFn });
	let c = qoderClients.get(apiKey);
	if (!c) { qoderClients.clear(); c = new QoderClient({ pat: apiKey, fetchFn }); qoderClients.set(apiKey, c); }
	return c;
}

export function qoderProvider(apiKey: string, fetchFn: FetchLike = fetch): SearchProvider {
	const client = qoderClient(apiKey, fetchFn);
	return {
		id: "qoder",
		async search(query, count) {
			const hits = await client.search(query);
			await unwrapRedirects(hits, fetchFn);
			return hits.slice(0, count).map((h) => ({ title: h.title, url: h.url, snippet: h.snippet }));
		},
	};
}

/** Perplexity (free account) as a search engine: its cited sources ARE the
 *  hits, ranked by Perplexity. The answer text itself is exposed to agents by
 *  the perplexity_ask tool, not here — a search engine returns links. */
export function perplexityProvider(sessionCookie: string, fetchFn: FetchLike = fetch): SearchProvider {
	const client = new PerplexityClient(sessionCookie, fetchFn);
	return {
		id: "perplexity",
		async search(query, count) {
			const a = await client.ask(query);
			return a.sources.slice(0, count).map((s) => ({ title: s.title, url: s.url, snippet: s.snippet }));
		},
	};
}

/** 4get (fourget) — a keyless metasearch front end. `apiKey` here is an
 *  optional instance URL (FOURGET_URL); when absent the public instances are
 *  tried in order. Response: { web: [{ title, url, description }] }. */
export function fourgetProvider(instance: string | null, fetchFn: FetchLike = fetch): SearchProvider {
	const bases = instance ? [instance.replace(/\/+$/, "")] : FOURGET_INSTANCES;
	return {
		id: "4get",
		async search(query: string, count: number): Promise<SearchHit[]> {
			let lastError: Error | null = null;
			for (const base of bases) {
				try {
					const url = `${base}/api/v1/web?s=${encodeURIComponent(query)}&scraper=ddg`;
					const resp = await fetchFn(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(30_000) });
					if (!resp.ok) throw new Error(`4get ${resp.status}`);
					const data = await searchJson(resp, "4get");
					const rows = (data as { web?: unknown }).web;
					if (!Array.isArray(rows)) throw new Error("4get returned an invalid response");
					const hits = rows.flatMap((row): SearchHit[] => {
						if (!row || typeof row !== "object") return [];
						const r = row as { title?: unknown; url?: unknown; description?: unknown };
						return searchHit(r.title, r.url, r.description);
					});
					if (hits.length > 0) return hits.slice(0, Math.max(1, Math.min(count, 20)));
				} catch (error) { lastError = error instanceof Error ? error : new Error(String(error)); }
			}
			throw lastError ?? new Error("4get search failed");
		},
	};
}

/** SearXNG — self-hosted metasearch, keyless. Needs a base URL (SEARXNG_BASE_URL
 *  or SEARXNG_URL); the JSON API must be enabled on the instance. Response:
 *  { results: [{ title, url, content }] }. */
export function searxngProvider(baseUrl: string, fetchFn: FetchLike = fetch): SearchProvider {
	const base = baseUrl.replace(/\/+$/, "");
	return {
		id: "searxng",
		async search(query: string, count: number): Promise<SearchHit[]> {
			const url = `${base}/search?q=${encodeURIComponent(query)}&format=json`;
			const resp = await fetchFn(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(30_000) });
			if (!resp.ok) throw new Error(`SearXNG search API ${resp.status}`);
			const data = await searchJson(resp, "SearXNG");
			const rows = (data as { results?: unknown }).results;
			if (!Array.isArray(rows)) throw new Error("SearXNG search API returned an invalid response");
			return rows.flatMap((row): SearchHit[] => {
				if (!row || typeof row !== "object") return [];
				const r = row as { title?: unknown; url?: unknown; content?: unknown };
				return searchHit(r.title, r.url, r.content);
			}).slice(0, Math.max(1, Math.min(count, 20)));
		},
	};
}

/** degoog — keyless metasearch front end. POST /api/search {query,type,page};
 *  response { results: [{ title, url, snippet }] }. DEGOOG_URL pins an
 *  instance (the public one is the default). */
export function degoogProvider(baseUrl: string, fetchFn: FetchLike = fetch): SearchProvider {
	const base = baseUrl.replace(/\/+$/, "");
	return {
		id: "degoog",
		async search(query: string, count: number): Promise<SearchHit[]> {
			const resp = await fetchFn(`${base}/api/search`, {
				method: "POST",
				headers: { "content-type": "application/json", accept: "application/json" },
				body: JSON.stringify({ query, type: "web", page: 1 }),
				signal: AbortSignal.timeout(30_000),
			});
			if (!resp.ok) throw new Error(`degoog search API ${resp.status}`);
			const data = await searchJson(resp, "degoog");
			const rows = (data as { results?: unknown }).results;
			if (!Array.isArray(rows)) throw new Error("degoog search API returned an invalid response");
			return rows.flatMap((row): SearchHit[] => {
				if (!row || typeof row !== "object") return [];
				const r = row as { title?: unknown; url?: unknown; snippet?: unknown; content?: unknown };
				return searchHit(r.title, r.url, typeof r.snippet === "string" ? r.snippet : r.content);
			}).slice(0, Math.max(1, Math.min(count, 20)));
		},
	};
}

/** DuckDuckGo — keyless HTML scrape (pi-web-access's keyless default). The
 *  endpoint answers a no-JS results page; anchors carry the destination in a
 *  `uddg` query parameter. Snippets come from `.result__snippet`. */
export function duckduckgoProvider(fetchFn: FetchLike = fetch, endpoint: string = DUCKDUCKGO_HTML): SearchProvider {
	const base = endpoint.replace(/\/+$/, "");
	const htmlUrl = base.endsWith("/html") || base.endsWith("/html/") ? `${base.replace(/\/+$/, "")}/` : DUCKDUCKGO_HTML;
	return {
		id: "duckduckgo",
		async search(query: string, count: number): Promise<SearchHit[]> {
			const url = `${htmlUrl}?q=${encodeURIComponent(query)}`;
			const resp = await fetchFn(url, {
				headers: { accept: "text/html", "user-agent": "Mozilla/5.0 (compatible; learnharness/1.0)" },
				signal: AbortSignal.timeout(30_000),
			});
			if (!resp.ok) throw new Error(`DuckDuckGo search API ${resp.status}`);
			const html = await resp.text();
			if (/anomaly-modal|challenge-form/.test(html)) throw new Error("DuckDuckGo answered with a bot check");
			const { parseHTML } = await import("linkedom");
			const { document } = parseHTML(html);
			const hits: SearchHit[] = [];
			for (const container of document.querySelectorAll(".result")) {
				if (container.classList.contains("result--ad")) continue;
				const anchor = container.querySelector(".result__a");
				const title = anchor?.textContent?.trim() ?? "";
				const href = anchor?.getAttribute("href")?.trim() ?? "";
				if (!title || !href) continue;
				let target: URL;
				try {
					const link = new URL(href, htmlUrl);
					target = new URL(link.searchParams.get("uddg") ?? link.href);
				} catch { continue; }
				if (target.protocol !== "http:" && target.protocol !== "https:") continue;
				const snippet = container.querySelector(".result__snippet")?.textContent?.trim() ?? "";
				hits.push({ title, url: target.href, snippet: snippet.replace(/\s+/g, " ").slice(0, 500) });
				if (hits.length >= Math.max(1, Math.min(count, 20))) break;
			}
			if (hits.length === 0) throw new Error("DuckDuckGo returned no parseable results");
			return hits;
		},
	};
}

export function ollamaProvider(apiKey: string, fetchFn: FetchLike = fetch): SearchProvider {
	return {
		id: "ollama",
		async search(query: string, count: number): Promise<SearchHit[]> {
			const resp = await fetchFn("https://ollama.com/api/web_search", {
				method: "POST",
				headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
				body: JSON.stringify({ query, max_results: Math.min(10, Math.max(1, Math.floor(count))) }),
				signal: AbortSignal.timeout(30_000),
			});
			if (!resp.ok) throw new Error(`Ollama search API ${resp.status}`);
			const data = await searchJson(resp, "Ollama");
			if (!data || typeof data !== "object" || !Array.isArray((data as { results?: unknown }).results)) {
				throw new Error("Ollama search API returned an invalid response");
			}
			return (data as { results: unknown[] }).results.flatMap((result): SearchHit[] => {
				if (!result || typeof result !== "object") return [];
				const row = result as { title?: unknown; url?: unknown; content?: unknown };
				return searchHit(row.title, row.url, row.content);
			});
		},
	};
}

/** Match Exa's bounded result contract for the other new adapters. */
function searchHit(title: unknown, url: unknown, snippet: unknown): SearchHit[] {
	if (typeof url !== "string" || !url.trim()) return [];
	try {
		const protocol = new URL(url).protocol;
		if (protocol !== "http:" && protocol !== "https:") return [];
	} catch { return []; }
	return [{
		title: typeof title === "string" && title ? title : url,
		url,
		snippet: typeof snippet === "string" ? snippet.replace(/\s+/g, " ").trim().slice(0, 500) : "",
	}];
}

/** The engine's key (env-or-file; env wins) — null when the engine is
 *  not keyed, which by owner decision means NOT LIVE. */
function engineKey(id: SearchEngineId): string | null {
	const envVar = SEARCH_ENGINES.find((e) => e.id === id)?.envVar;
	const value = envVar ? keyValue(envVar) : undefined;
	return value ? value : null;
}

/** Every engine's live key, read fresh (the resolver's input). */
function engineKeys(): Partial<Record<SearchEngineId, string>> {
	const keys: Partial<Record<SearchEngineId, string>> = {};
	for (const { id } of SEARCH_ENGINES) {
		const key = engineKey(id);
		if (key) keys[id] = key;
	}
	return keys;
}

/** Whether an engine needs no credential. The metasearch fronts qualify;
 *  every keyed API engine does not. */
function isKeyless(id: SearchEngineId): boolean {
	return SEARCH_ENGINES.find((e) => e.id === id)?.keyless === true;
}

/** Keyless engines that still need an instance URL (their `key` slot holds
 *  it). DuckDuckGo and degoog have a public default; SearXNG does not. */
function keylessNeedsInstance(id: SearchEngineId): boolean {
	return id === "searxng";
}

/** Resolve the search state PURELY from the given pins (testable): the
 *  explicit engine (if pinned) wins but must be keyed — except a keyless
 *  engine, which is live by construction; absent pin → first keyed engine in
 *  preference order (keyless engines never auto-win, so adding 4get changes
 *  no existing user's behaviour). Never throws. */
export function resolveSearchEngineFor(
	pinned: SearchEngineId | undefined,
	/** Per-engine live keys (absent engine = absent property is fine). */
	keys: Partial<Record<SearchEngineId, string | undefined>>,
): SearchStatus & { key: string | null } {
	if (pinned) {
		const pinnedKey = keys[pinned] ?? null;
		if (pinnedKey) return { available: true, engine: pinned, reason: `search engine: ${pinned} (chosen)`, key: pinnedKey };
		if (isKeyless(pinned)) {
			if (keylessNeedsInstance(pinned)) {
				return {
					available: false,
					engine: null,
					reason: `search engine is set to "${pinned}" but no instance URL is configured — set ${SEARCH_ENGINES.find((e) => e.id === pinned)?.envVar}`,
					key: null,
				};
			}
			return { available: true, engine: pinned, reason: `search engine: ${pinned} (keyless)`, key: null };
		}
		return {
			available: false,
			engine: null,
			reason: `search engine is set to "${pinned}" but its API key is missing — set the ${SEARCH_ENGINES.find((e) => e.id === pinned)?.envVar} key`,
			key: null,
		};
	}
	for (const { id } of SEARCH_ENGINES) {
		if (isKeyless(id)) continue;
		const key = keys[id] ?? null;
		if (key) return { available: true, engine: id, reason: `search engine: ${id} (auto)`, key };
	}
	return {
		available: false,
		engine: null,
		reason: "no search engine configured — set a Tavily, Brave, Exa, Firecrawl, Ollama, Qoder search API key or a Perplexity account session, or choose a keyless engine (4get, degoog, DuckDuckGo, SearXNG)",
		key: null,
	};
}

/** The live search state (the honest availability signal): reads the
 *  settings record's pin + the auth store fresh each call, so a key saved
 *  mid-session activates on the next check (no restart). */
export function searchStatus(): SearchStatus {
	const { available, engine, reason } = resolveSearchEngineFor(
		effectiveSettings().agent.search?.engine,
		engineKeys(),
	);
	return { available, engine, reason };
}

/** Search status only — research itself remains available without a key. */
export function searchAvailable(): boolean {
	return searchStatus().available;
}

/** web_fetch's remote fallback: Qoder webFetch whenever a Qoder key is set,
 *  whichever SEARCH engine is active. It reads bot-walled pages a direct fetch
 *  gets 403 on (measured: sciencedirect 403 direct → 20k chars via Qoder). */
export function pageFetcher(): PageFetcher | null {
	const key = engineKey("qoder");
	if (!key) return null;
	const client = qoderClient(key, fetch);
	return { id: "qoder", fetchPage: (url) => client.fetchPage(url) };
}

/** perplexity_ask's engine: the learner's Perplexity session, whichever
 *  search engine is pinned. Composed per call so a re-login lands at once. */
export function answerEngine(): AnswerEngine | null {
	const cookie = engineKey("perplexity");
	if (!cookie) return null;
	let client: PerplexityClient;
	try { client = new PerplexityClient(cookie); } catch { return null; }
	return { id: "perplexity", ask: async (q, o) => answerToMarkdown(await client.ask(q, o)) };
}

/** The LIVE adapter, or null when unavailable. Composed fresh each call —
 *  the tool layer (Teacher stream) calls this once per search, so key
 *  rotations take effect immediately. */
export function searchProvider(): SearchProvider | null {
	const resolved = resolveSearchEngineFor(effectiveSettings().agent.search?.engine, engineKeys());
	if (!resolved.available) return null;
	const key = resolved.key;
	switch (resolved.engine) {
		case "tavily":
			return key ? tavilyProvider(key) : null;
		case "brave":
			return key ? braveProvider(key) : null;
		case "exa":
			return key ? exaProvider(key) : null;
		case "firecrawl":
			return key ? firecrawlProvider(key) : null;
		case "ollama":
			return key ? ollamaProvider(key) : null;
		case "qoder":
			return key ? qoderProvider(key) : null;
		case "perplexity":
			return key ? perplexityProvider(key) : null;
		// Keyless engines: `key` is an optional instance URL override.
		case "4get":
			return fourgetProvider(key);
		case "searxng":
			return key ? searxngProvider(key) : null;
		case "degoog":
			return degoogProvider(key ?? DEGOOG_DEFAULT);
		case "duckduckgo":
			return key ? duckduckgoProvider(fetch, key) : duckduckgoProvider();
		default:
			return null;
	}
}
