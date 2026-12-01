/**
 * GET  /api/oauth/:provider           → current connection status
 * POST /api/oauth/:provider  {action}  → "start" | "cancel" | "logout"
 *
 * The browserless OAuth seam for the token-based pi providers (nous,
 * free-pi, free-pi-2). Starting returns the verification URL + code so the
 * phone UI can open it in the system browser; the server keeps polling and
 * the status endpoint reports when the token lands.
 */
import { oauthLogout, oauthStart, oauthStatus, type OAuthProviderId } from "@/src/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ provider: string }> };

const IDS: readonly OAuthProviderId[] = ["nous", "free-pi", "free-pi-2"];

function asProvider(value: string): OAuthProviderId | null {
	return (IDS as readonly string[]).includes(value) ? (value as OAuthProviderId) : null;
}

export async function GET(_req: Request, { params }: Params) {
	const id = asProvider((await params).provider);
	if (!id) return Response.json({ error: "unknown provider" }, { status: 404 });
	return Response.json(oauthStatus(id), { headers: { "cache-control": "no-store" } });
}

export async function POST(req: Request, { params }: Params) {
	const id = asProvider((await params).provider);
	if (!id) return Response.json({ error: "unknown provider" }, { status: 404 });
	let body: unknown = {};
	try { body = await req.json(); } catch { /* empty body = start */ }
	const action = (body as { action?: unknown } | null)?.action ?? "start";
	if (action === "logout" || action === "cancel") {
		return Response.json(oauthLogout(id), { headers: { "cache-control": "no-store" } });
	}
	if (action !== "start") return Response.json({ error: "unknown action" }, { status: 400 });
	try {
		return Response.json(await oauthStart(id), { headers: { "cache-control": "no-store" } });
	} catch (error) {
		return Response.json({ error: (error as Error).message }, { status: 502 });
	}
}
