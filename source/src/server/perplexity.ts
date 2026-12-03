/**
 * Perplexity through a logged-in (free) web account — no paid API.
 *
 * Uses the WebUI's own streaming endpoint, /rest/sse/perplexity_ask, with the
 * account's session cookie (`__Secure-pplx.session.<uuid>=<JWE>`), the same
 * contract henrique-coder/perplexity-webui-scraper (v2.18 payload) tracks.
 * Measured on a free account from Node's own fetch (no TLS impersonation was
 * needed): cited answers in 1.7–4.4 s, 10 sources each, `web` and `scholar`
 * (Perplexity's academic index) focus, follow-ups that keep the thread.
 * Logged out, the endpoint answers 200 with "Sign up and repeat your
 * request." — detected here so it surfaces as an auth error, not an answer.
 *
 * The cookie is a credential: it is never logged, echoed or returned.
 */

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

const BASE = "https://www.perplexity.ai";
const API_VERSION = "2.18";
const UA = "Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36";
const SESSION_COOKIE = /^__Secure-(pplx\.session\.[0-9a-f-]{36}|next-auth\.session-token)=\S+$/;
const LOGGED_OUT = /^sign up and repeat your request\.?$/i;

/** `web` = the open web; `scholar` = Perplexity's academic index. */
export type PerplexityFocus = "web" | "scholar" | "social";
/** Free accounts: `turbo` (default, unlimited) plus a few daily Pro-class
 *  queries (`pplx_pro`, `pplx_alpha`, copilot mode). */
export type PerplexityModel = "turbo" | "pplx_pro" | "pplx_alpha";

export interface PerplexitySource { title: string; url: string; snippet: string; date?: string }
export interface PerplexityThread { backendUuid: string; readWriteToken?: string }
export interface PerplexityAnswer {
	answer: string;
	sources: PerplexitySource[];
	model: string;
	/** Pass back as `followUp` to continue the same thread. */
	thread?: PerplexityThread;
}
export interface PerplexityAskOptions {
	focus?: PerplexityFocus | PerplexityFocus[];
	model?: PerplexityModel;
	/** "day" | "week" | "month" | "year" recency filter. */
	recency?: "day" | "week" | "month" | "year";
	followUp?: PerplexityThread;
	signal?: AbortSignal;
	timeoutMs?: number;
}

export class PerplexityAuthError extends Error {}

/** Accept the raw cookie pair, with or without a leading "Cookie:" and
 *  surrounding whitespace; reject anything else (never echo it). */
export function normalizeSessionCookie(raw: string): string {
	const v = raw.trim().replace(/^cookie:\s*/i, "").split(/;\s*/).find((p) => p.startsWith("__Secure-")) ?? "";
	if (!SESSION_COOKIE.test(v)) throw new PerplexityAuthError("Not a Perplexity session cookie (expected __Secure-pplx.session.<uuid>=…).");
	return v;
}

export function buildAskPayload(query: string, o: PerplexityAskOptions, uuid: () => string): Record<string, unknown> {
	const model = o.model ?? "turbo";
	const focus = Array.isArray(o.focus) ? o.focus : [o.focus ?? "web"];
	const params: Record<string, unknown> = {
		attachments: [], language: "en-US", timezone: "UTC", client_coordinates: null,
		sources: focus, frontend_uuid: uuid(), model_preference: model,
		mode: model === "turbo" ? "concise" : "copilot", search_focus: "internet",
		skip_search_enabled: false, search_recency_filter: o.recency ? o.recency.toUpperCase() : null,
		is_incognito: true, use_schematized_api: true, local_search_enabled: false,
		prompt_source: "user", query_source: "home", send_back_text_in_streaming_api: false,
		version: API_VERSION, source: "default", dsl_query: query,
	};
	if (o.followUp) Object.assign(params, { last_backend_uuid: o.followUp.backendUuid, query_source: "followup", followup_source: "link", ...(o.followUp.readWriteToken ? { read_write_token: o.followUp.readWriteToken } : {}) });
	else params.frontend_context_uuid = uuid();
	return { query_str: query, params };
}

/** Fold the SSE stream (schematized blocks) into one answer. */
export function parseAskStream(text: string): PerplexityAnswer {
	let answer = "", sources: PerplexitySource[] = [], model = "", thread: PerplexityThread | undefined, error = "";
	for (const line of text.split("\n")) {
		if (!line.startsWith("data:")) continue;
		let ev: Record<string, unknown>;
		try { ev = JSON.parse(line.slice(5)); } catch { continue; }
		if (typeof ev.display_model === "string") model = ev.display_model;
		if (typeof ev.backend_uuid === "string") thread = { backendUuid: ev.backend_uuid, ...(typeof ev.read_write_token === "string" ? { readWriteToken: ev.read_write_token } : {}) };
		if (typeof ev.error_code === "string" || ev.status === "failed") error = String(ev.error_message ?? ev.error_code ?? "failed");
		for (const b of (Array.isArray(ev.blocks) ? ev.blocks : []) as Array<Record<string, any>>) {
			const md = b.markdown_block;
			if (md) { const t = typeof md.answer === "string" && md.answer ? md.answer : Array.isArray(md.chunks) ? md.chunks.join("") : ""; if (t) answer = t; }
			const web = b.web_result_block?.web_results;
			if (Array.isArray(web) && web.length) sources = web.map((s: Record<string, unknown>) => ({ title: String(s.name ?? s.url ?? ""), url: String(s.url ?? ""), snippet: String(s.snippet ?? "").slice(0, 1000), ...(s.timestamp ? { date: String(s.timestamp) } : {}) })).filter((s: PerplexitySource) => /^https?:\/\//.test(s.url));
		}
	}
	if (LOGGED_OUT.test(answer.trim())) throw new PerplexityAuthError("Perplexity session expired or missing — sign in again.");
	if (!answer && error) throw new Error(`Perplexity: ${error}`);
	if (!answer) throw new Error("Perplexity returned no answer.");
	return { answer, sources, model, ...(thread ? { thread } : {}) };
}

export class PerplexityClient {
	private readonly cookie: string;
	constructor(sessionCookie: string, private readonly fetchFn: FetchLike = fetch, private readonly uuid: () => string = () => crypto.randomUUID()) {
		this.cookie = normalizeSessionCookie(sessionCookie);
	}
	private headers(extra: Record<string, string> = {}): Record<string, string> {
		return { "user-agent": UA, cookie: this.cookie, origin: BASE, referer: `${BASE}/`, "accept-language": "en-US,en;q=0.9", ...extra };
	}

	async ask(query: string, o: PerplexityAskOptions = {}): Promise<PerplexityAnswer> {
		const q = query.trim().slice(0, 4000);
		if (!q) throw new Error("Empty question.");
		const signal = o.signal ? AbortSignal.any([o.signal, AbortSignal.timeout(o.timeoutMs ?? 180_000)]) : AbortSignal.timeout(o.timeoutMs ?? 180_000);
		const res = await this.fetchFn(`${BASE}/rest/sse/perplexity_ask`, {
			method: "POST", signal,
			headers: this.headers({ accept: "text/event-stream", "content-type": "application/json" }),
			body: JSON.stringify(buildAskPayload(q, o, this.uuid)),
		});
		if (res.status === 401 || res.status === 403) throw new PerplexityAuthError(`Perplexity refused the session (HTTP ${res.status}).`);
		if (res.status === 429) throw new Error("Perplexity rate limit — try again shortly.");
		if (!res.ok) throw new Error(`Perplexity: HTTP ${res.status}`);
		return parseAskStream(await res.text());
	}

	/** Who is signed in — tier only, never identity or the cookie. */
	async status(): Promise<{ signedIn: boolean; tier: string }> {
		const res = await this.fetchFn(`${BASE}/api/auth/session`, { headers: this.headers({ accept: "application/json" }), signal: AbortSignal.timeout(20_000) });
		const s = (await res.json().catch(() => ({}))) as { user?: { subscription_tier?: string; subscription_status?: string } };
		return s.user ? { signedIn: true, tier: s.user.subscription_tier ?? s.user.subscription_status ?? "free" } : { signedIn: false, tier: "none" };
	}
}

/** Render an answer as citeable markdown: the answer, then numbered sources
 *  matching Perplexity's [n] markers. */
export function answerToMarkdown(a: PerplexityAnswer): string {
	const refs = a.sources.map((s, i) => `[${i + 1}] ${s.title} — ${s.url}`).join("\n");
	return refs ? `${a.answer}\n\nSources:\n${refs}` : a.answer;
}
