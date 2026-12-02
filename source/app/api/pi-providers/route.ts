/**
 * Settings → Providers: list the pi-side provider rows (twichy, tokenmax,
 * fasfas, numes, nous, zen, …) with their live model counts, edit a row's
 * base URL / enabled flag / pinned model list, and refresh one catalog now.
 *
 * Reads never carry secrets (the key stays in the keys store; only its
 * presence is reported). Writes require a same-origin request, like the
 * custom-endpoint route.
 */
import { patchPiProvider, piProviderRows, piProviderStatus, refreshPiProvider } from "@/src/server/pi-providers.ts";
import { subscriptionRequestOrigin } from "@/src/server/web-subscription-http.ts";

export const dynamic = "force-dynamic";
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

function authorized(request: Request): boolean {
	const origin = request.headers.get("origin");
	if (!origin || origin === "null") return false;
	try {
		return origin === subscriptionRequestOrigin(request)
			&& (!request.headers.has("sec-fetch-site") || request.headers.get("sec-fetch-site") === "same-origin");
	} catch { return false; }
}

export async function GET() {
	const status = new Map(piProviderStatus().map((r) => [r.id, r.keyPresent]));
	const rows = piProviderRows().map(({ models, ...row }) => ({
		id: row.id, name: row.name, baseUrl: row.baseUrl, envVar: row.envVar ?? "", refresh: row.refresh ?? null,
		enabled: row.enabled !== false, modelsPinned: row.modelsPinned === true, shipped: row.shipped,
		freeOnly: row.freeOnly === true, modelCount: models.length, keyPresent: status.get(row.id) ?? false,
	}));
	return json({ providers: rows });
}

export async function PUT(request: Request) {
	if (!authorized(request)) return json({ error: "Same-origin request required." }, 403);
	const body = (await request.json().catch(() => null)) as { id?: unknown; patch?: unknown } | null;
	if (!body || typeof body !== "object") return json({ error: "Expected a JSON object." }, 400);
	if (typeof body.id !== "string") return json({ error: "id must be a string." }, 400);
	const patch = (body.patch ?? {}) as Record<string, unknown>;
	if (patch === null || typeof patch !== "object" || Array.isArray(patch)) return json({ error: "patch must be an object." }, 400);
	const allowed = ["baseUrl", "enabled", "modelsPinned", "models"];
	for (const k of Object.keys(patch)) if (!allowed.includes(k)) return json({ error: `Unsupported field: ${k}` }, 400);
	try {
		const row = patchPiProvider(body.id, patch as Partial<Record<string, never>>);
		return json({ ok: true, provider: { id: row.id, baseUrl: row.baseUrl, enabled: row.enabled !== false, modelsPinned: row.modelsPinned === true, modelCount: row.models.length } });
	} catch (error) {
		return json({ error: error instanceof Error ? error.message : "Save failed." }, 400);
	}
}

/** Refresh one provider's live /models list now. */
export async function POST(request: Request) {
	if (!authorized(request)) return json({ error: "Same-origin request required." }, 403);
	const body = (await request.json().catch(() => null)) as { id?: unknown } | null;
	if (!body || typeof body.id !== "string") return json({ error: "id must be a string." }, 400);
	try {
		const ok = await refreshPiProvider(body.id);
		if (!ok) return json({ error: "The endpoint did not return a model list (check the base URL and key)." }, 502);
		const row = piProviderRows().find((r) => r.id === body.id);
		return json({ ok: true, provider: { id: body.id, modelCount: row?.models.length ?? 0 } });
	} catch (error) {
		return json({ error: error instanceof Error ? error.message : "Refresh failed." }, 502);
	}
}
