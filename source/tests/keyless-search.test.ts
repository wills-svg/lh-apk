import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { duckduckgoProvider, degoogProvider, fourgetProvider, searxngProvider, qoderProvider, perplexityProvider } from "../src/server/search.ts";
import { buildAskPayload, normalizeSessionCookie, parseAskStream, PerplexityAuthError } from "../src/server/perplexity.ts";
import { SEARCH_ENGINES } from "../src/core/search.ts";

/** A fetch stub that records calls and returns one JSON body. */
function stubJson(body: unknown, seen: string[] = []) {
	return (async (input: string | URL) => {
		seen.push(String(input));
		return Response.json(body);
	}) as unknown as typeof fetch;
}

describe("keyless search adapters", () => {
	it("4get maps web[] rows and tries the next instance on failure", async () => {
		const seen: string[] = [];
		let calls = 0;
		const fetchFn = (async (input: string | URL) => {
			seen.push(String(input));
			calls++;
			if (calls === 1) return new Response("down", { status: 503 });
			return Response.json({ web: [
				{ title: "Rust", url: "https://rust-lang.org/", description: "A language" },
				{ title: "No URL" },
			] });
		}) as unknown as typeof fetch;
		const hits = await fourgetProvider(null, fetchFn).search("rust", 5);
		assert.deepEqual(hits, [{ title: "Rust", url: "https://rust-lang.org/", snippet: "A language" }]);
		assert.equal(seen.length, 2, "first instance failed, second answered");
	});

	it("SearXNG sends format=json and maps content to snippet", async () => {
		const seen: string[] = [];
		const fetchFn = stubJson({ results: [{ title: "T", url: "https://e.org", content: "C" }] }, seen);
		const hits = await searxngProvider("https://search.example.com/", fetchFn).search("q", 3);
		assert.deepEqual(hits, [{ title: "T", url: "https://e.org", snippet: "C" }]);
		assert.match(seen[0] ?? "", /\/search\?q=q&format=json$/);
	});

	it("degoog POSTs {query,type,page} and maps snippet", async () => {
		const seen: string[] = [];
		const bodies: unknown[] = [];
		const fetchFn = (async (input: string | URL, init?: RequestInit) => {
			seen.push(String(input));
			bodies.push(JSON.parse(String(init?.body)));
			return Response.json({ results: [{ title: "T", url: "https://e.org", snippet: "S" }] });
		}) as unknown as typeof fetch;
		const hits = await degoogProvider("https://degoog.org", fetchFn).search("q", 3);
		assert.deepEqual(hits, [{ title: "T", url: "https://e.org", snippet: "S" }]);
		assert.equal(seen[0], "https://degoog.org/api/search");
		assert.deepEqual(bodies[0], { query: "q", type: "web", page: 1 });
	});

	it("DuckDuckGo decodes the uddg redirect and reads .result__snippet", async () => {
		const html = `<!doctype html><html><body>
			<div class="result"><a class="result__a" href="/l/?uddg=https%3A%2F%2Fexample.org%2Fpage">Title</a>
				<a class="result__snippet">Snippet text</a></div>
			<div class="result result--ad"><a class="result__a" href="https://ad.example">Ad</a></div>
		</body></html>`;
		const fetchFn = (async () => new Response(html, { status: 200 })) as unknown as typeof fetch;
		const hits = await duckduckgoProvider(fetchFn).search("q", 5);
		assert.deepEqual(hits, [{ title: "Title", url: "https://example.org/page", snippet: "Snippet text" }]);
	});

	it("DuckDuckGo honors a custom endpoint override", async () => {
		const seen: string[] = [];
		const fetchFn = (async (input: string | URL) => {
			seen.push(String(input));
			return new Response(`<div class="result"><a class="result__a" href="https://e.org">T</a></div>`);
		}) as unknown as typeof fetch;
		await duckduckgoProvider(fetchFn, "https://ddg.example/html/").search("q", 3);
		assert.equal(seen[0], "https://ddg.example/html/?q=q");
	});

	it("DuckDuckGo rejects a bot-check page instead of returning nothing", async () => {
		const fetchFn = (async () => new Response("<div class='anomaly-modal__box'></div>", { status: 202 })) as unknown as typeof fetch;
		await assert.rejects(duckduckgoProvider(fetchFn).search("q", 5), /bot check/);
	});
});

describe("qoder search adapter", () => {
	it("is a keyed engine whose key is a personal access token", () => {
		const row = SEARCH_ENGINES.find((e) => e.id === "qoder");
		assert.equal(row?.keyless, false);
		assert.equal(row?.envVar, "QODER_API_KEY");
	});
	it("exchanges the PAT once, signs requests, and maps pageItems to hits", async () => {
		const calls: string[] = [];
		const fetchFn = (async (url: string | URL, init?: RequestInit) => {
			calls.push(String(url));
			const u = String(url);
			const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
			if (u.endsWith("/jobToken/exchange")) return json({ token: "jt-1", expires_at: new Date(Date.now() + 86_400_000).toISOString() });
			if (u.endsWith("/userinfo")) return json({ id: "u1", name: "n", email: "e" });
			assert.match(String((init?.headers as Record<string, string> | undefined)?.Authorization ?? ""), /^Bearer COSY\./);
			return json({ pageItems: [{ title: "T", link: "https://x.test/a", snippet: "s" }] });
		}) as typeof fetch;
		const provider = qoderProvider("pt-" + "x".repeat(24), fetchFn);
		const hits = await provider.search("q", 3);
		assert.deepEqual(hits, [{ title: "T", url: "https://x.test/a", snippet: "s" }]);
		assert.equal(calls.filter((c) => c.endsWith("/jobToken/exchange")).length, 1, "one exchange per process");
		await provider.search("q2", 3);
		assert.equal(calls.filter((c) => c.endsWith("/jobToken/exchange")).length, 1, "cached session reused");
	});
	it("surfaces a business errorCode as an error", async () => {
		const fetchFn = (async (url: string | URL) => {
			const u = String(url);
			const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
			if (u.endsWith("/jobToken/exchange")) return json({ token: "jt-1", expires_at: new Date(Date.now() + 86_400_000).toISOString() });
			if (u.endsWith("/userinfo")) return json({ id: "u1" });
			return json({ errorCode: 400, errorMsg: "query too long" });
		}) as typeof fetch;
		await assert.rejects(qoderProvider("pt-" + "x".repeat(24), fetchFn).search("q", 3), /errorCode|query too long/);
	});
});

describe("perplexity (free account) engine", () => {
	const cookie = "__Secure-pplx.session.0b0e7c1a-1111-4222-8333-944455556666=" + "e".repeat(80);
	const sse = (blocks: unknown[], extra: Record<string, unknown> = {}) => `data: ${JSON.stringify({ backend_uuid: "b-1", read_write_token: "rw", display_model: "turbo", blocks, ...extra })}\n\n`;
	it("returns Perplexity's cited sources as hits", async () => {
		let sent: { cookie?: string; body?: Record<string, any> } = {};
		const fetchFn = (async (_url: string, init?: RequestInit) => {
			sent = { cookie: (init?.headers as Record<string, string>).cookie, body: JSON.parse(String(init?.body)) };
			return new Response(sse([{ web_result_block: { web_results: [{ name: "Ebbinghaus", url: "https://example.org/a", snippet: "1885" }, { name: "x", url: "not a url" }] } }, { markdown_block: { answer: "Ebbinghaus [1]" } }]), { status: 200 });
		}) as typeof fetch;
		const hits = await perplexityProvider(cookie, fetchFn).search("forgetting curve", 5);
		assert.deepEqual(hits, [{ title: "Ebbinghaus", url: "https://example.org/a", snippet: "1885" }]);
		assert.equal(sent.cookie, cookie);
		assert.equal(sent.body?.params.version, "2.18");
		assert.equal(sent.body?.params.is_incognito, true);
	});
	it("treats the logged-out reply as an auth error, not an answer", () => {
		assert.throws(() => parseAskStream(sse([{ markdown_block: { answer: "Sign up and repeat your request." } }])), PerplexityAuthError);
	});
	it("keeps the thread for follow-ups", () => {
		const a = parseAskStream(sse([{ markdown_block: { chunks: ["He used ", "nonsense syllables."] } }]));
		assert.equal(a.answer, "He used nonsense syllables.");
		assert.deepEqual(a.thread, { backendUuid: "b-1", readWriteToken: "rw" });
		const p = buildAskPayload("and then?", { followUp: a.thread }, () => "u") as { params: Record<string, unknown> };
		assert.equal(p.params.last_backend_uuid, "b-1");
		assert.equal(p.params.query_source, "followup");
		assert.equal(p.params.frontend_context_uuid, undefined);
	});
	it("rejects anything that is not a session cookie", () => {
		for (const bad of ["", "foo=bar", "__Secure-pplx.session.nope=x"]) assert.throws(() => normalizeSessionCookie(bad), PerplexityAuthError);
		assert.equal(normalizeSessionCookie(`Cookie: a=b; ${cookie}; c=d`), cookie);
	});
});
