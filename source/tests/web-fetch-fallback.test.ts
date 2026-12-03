import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createWebTools, type PageFetcher } from "../src/agent/tools/web.ts";

/** web_fetch's remote fallback (Qoder webFetch): used only when a direct
 *  fetch is blocked / fails / is unreadable — never for a normal page. */
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

const remote = (calls: string[], page: Awaited<ReturnType<PageFetcher["fetchPage"]>>): PageFetcher => ({
	id: "qoder",
	fetchPage: async (url) => { calls.push(url); return page; },
});
const good = { text: "Readable paper body. ".repeat(30), statusCode: 200, title: "A paper", finalUrl: "https://example.org/p" };

async function fetchWith(status: number, fetcher: PageFetcher | null): Promise<string> {
	globalThis.fetch = (async (input: RequestInfo | URL) => {
		if (String(input).startsWith("https://r.jina.ai/")) return new Response("", { status: 500 });
		return new Response(status === 200 ? "plain text body ".repeat(40) : "blocked", { status, headers: { "content-type": "text/plain" } });
	}) as typeof fetch;
	const { web_fetch } = createWebTools(() => null, () => fetcher);
	const out = await web_fetch!.execute!("c", { url: "https://example.org/p" });
	return String((out as { details: unknown }).details);
}

describe("web_fetch remote page fetcher", () => {
	it("is not called when the direct fetch works", async () => {
		const calls: string[] = [];
		const out = await fetchWith(200, remote(calls, good));
		assert.equal(calls.length, 0);
		assert.match(out, /HTTP 200/);
	});
	it("reads a bot-walled (403) page through the fetcher", async () => {
		const calls: string[] = [];
		const out = await fetchWith(403, remote(calls, good));
		assert.equal(calls.length, 1);
		assert.match(out, /via qoder/);
		assert.match(out, /Readable paper body/);
	});
	it("reports the original error when the fetcher is walled too", async () => {
		const calls: string[] = [];
		const out = await fetchWith(403, remote(calls, { text: "…", statusCode: 403, title: "Just a moment..." }));
		assert.equal(calls.length, 1);
		assert.match(out, /web_fetch failed.*HTTP 403/);
	});
	it("does not retry a real 404 remotely", async () => {
		const calls: string[] = [];
		const out = await fetchWith(404, remote(calls, good));
		assert.equal(calls.length, 0);
		assert.match(out, /HTTP 404/);
	});
	it("keeps the old behaviour with no fetcher", async () => {
		assert.match(await fetchWith(403, null), /web_fetch failed.*HTTP 403/);
	});
});
