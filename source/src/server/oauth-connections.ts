/**
 * OAuth connections for the pi-side providers whose credentials are tokens,
 * not plain API keys: Nous Research (device-code OAuth on the portal) and the
 * two free-pi accounts (browser connect + confirm-code poll).
 *
 * This mirrors what ~/.pi/agent/extensions does at login time, but keeps the
 * whole flow inside LearnHarness so the phone/APK can sign in without pi:
 *   - Nous: POST /api/oauth/device/code, show verification_uri + user_code,
 *     poll /api/oauth/token until the portal hands back an access token. Only
 *     the access token is stored (the inference JWT is the bearer); refresh is
 *     best-effort through the stored refresh token.
 *   - free-pi: POST /auth/connect/start, show connect_url + confirm_code, poll
 *     /auth/connect/poll until the JWT lands.
 *
 * Stored in the SAME auth.json the keys page writes (flat string map), one
 * entry per provider env var, so the provider rows resolve them unchanged.
 */

import { authStore } from "../store/auth.ts";
import { syncPiProviders } from "./pi-providers.ts";

const NOUS_PORTAL = "https://portal.nousresearch.com";
const NOUS_CLIENT_ID = "hermes-cli";
const NOUS_SCOPE = "inference:mint_agent_key";
const NOUS_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36";

const FREEPI_BASE = process.env.FREEPI_BASE_URL ?? "https://api.freepi.ai";
const FREEPI_CLIENT_VERSION = process.env.FREEPI_CLIENT_VERSION ?? "0.6.28";
const FREEPI_CONSENT = "4";

export type OAuthProviderId = "nous" | "free-pi" | "free-pi-2";

interface Pending {
	provider: OAuthProviderId;
	/* noth secrets and codes live only in memory, never on disk */
	sessionId?: string;             // free-pi
	pollSecret?: string;            // free-pi
	pollJwt?: string;               // free-pi
	deviceCode?: string;            // nous
	userCode?: string;              // nous
	url: string;
	confirmCode?: string;
	intervalMs: number;
	expiresAt: number;
	startedAt: number;
	status: "pending" | "connected" | "error" | "denied" | "expired";
	error?: string;
}

const pendings = new Map<string, Pending>();

function now() { return Date.now(); }

function keyFor(p: OAuthProviderId) { return p === "nous" ? "nous" : p; }
function envFor(p: OAuthProviderId) { return p === "nous" ? "NOUS_API_KEY" : p === "free-pi" ? "FREEPI_TOKEN" : "FREEPI_2_TOKEN"; }
function tokenEntry(p: OAuthProviderId) { return p === "nous" ? "nous" : p; }

/** The provider's live token — the env var the Settings→Keys page and the
 *  pi-side providers read. Absent means "not connected". */
export function oauthToken(p: OAuthProviderId): string | undefined {
	const v = process.env[envFor(p)] ?? authStore.authVars()[envFor(p)];
	return typeof v === "string" && v.trim().length > 0 ? v.trim() : undefined;
}

function commit(p: OAuthProviderId, token: string) {
	authStore.setAuthVar(envFor(p), token);
	// Fill the process env so the pi-side provider's resolveApiKey sees it
	// immediately, without waiting for a restart or a keys-page save.
	process.env[envFor(p)] = token;
	syncPiProviders();
}

function decodeJwtExp(token: string): number | undefined {
	try {
		const payload = token.split(".")[1];
		if (!payload) return undefined;
		const json = JSON.parse(Buffer.from(payload.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8")) as { exp?: number };
		return typeof json.exp === "number" ? json.exp : undefined;
	} catch { return undefined; }
}

function isExpired(token: string): boolean {
	const exp = decodeJwtExp(token);
	return exp !== undefined && exp * 1000 <= now() + 60_000;
}

/* ── Nous device-code OAuth ─────────────────────────────────────────── */

async function nousStart(): Promise<Pending> {
	const res = await fetch(`${NOUS_PORTAL}/api/oauth/device/code`, {
		method: "POST",
		headers: {
			Accept: "application/json",
			"Content-Type": "application/x-www-form-urlencoded",
			Origin: NOUS_PORTAL,
			Referer: `${NOUS_PORTAL}/`,
			"User-Agent": NOUS_UA,
		},
		body: new URLSearchParams({ client_id: NOUS_CLIENT_ID, scope: NOUS_SCOPE }).toString(),
		signal: AbortSignal.timeout(20_000),
	});
	const text = await res.text();
	if (!res.ok) {
		const low = text.toLowerCase();
		if (res.status === 429 && (low.includes("vercel security checkpoint") || low.includes("verifying your browser"))) {
			throw new Error("Nous's portal wants a browser checkpoint; open the link and complete it, then retry.");
		}
		throw new Error(`Nous sign-in could not start (HTTP ${res.status})`);
	}
	const data = JSON.parse(text) as {
		device_code?: string; user_code?: string; verification_uri?: string;
		verification_uri_complete?: string; expires_in?: number; interval?: number;
	};
	if (!data.device_code || !data.user_code || !data.verification_uri) throw new Error("Nous sign-in response was incomplete");
	return {
		provider: "nous",
		deviceCode: data.device_code,
		userCode: data.user_code,
		url: data.verification_uri_complete ?? data.verification_uri,
		confirmCode: data.user_code,
		intervalMs: Math.max(1000, Math.min((data.interval ?? 5) * 1000, 10_000)),
		expiresAt: now() + (data.expires_in ?? 900) * 1000,
		startedAt: now(),
		status: "pending",
	};
}

async function nousPoll(p: Pending): Promise<void> {
	if (p.status !== "pending" || !p.deviceCode) return;
	if (now() > p.expiresAt) { p.status = "expired"; return; }
	const res = await fetch(`${NOUS_PORTAL}/api/oauth/token`, {
		method: "POST",
		headers: {
			Accept: "application/json",
			"Content-Type": "application/x-www-form-urlencoded",
			Origin: NOUS_PORTAL,
			Referer: `${NOUS_PORTAL}/`,
			"User-Agent": NOUS_UA,
		},
		body: new URLSearchParams({
			grant_type: "urn:ietf:params:oauth:grant-type:device_code",
			client_id: NOUS_CLIENT_ID,
			device_code: p.deviceCode,
		}).toString(),
		signal: AbortSignal.timeout(15_000),
	});
	const text = await res.text();
	let data: { access_token?: string; error?: string; error_description?: string } | null = null;
	try { data = text ? JSON.parse(text) : null; } catch { data = null; }
	if (res.ok && data?.access_token) {
		commit("nous", data.access_token);
		p.status = "connected";
		return;
	}
	const err = data?.error;
	if (err === "authorization_pending" || err === "slow_down") {
		if (err === "slow_down") p.intervalMs = Math.min(p.intervalMs + 5000, 10_000);
		return;
	}
	if (err === "access_denied") { p.status = "denied"; p.error = "Sign-in was denied on the page"; return; }
	if (err === "expired_token") { p.status = "expired"; p.error = "The sign-in link expired — start again"; return; }
	p.status = "error";
	p.error = data?.error_description || err || `Nous sign-in failed (HTTP ${res.status})`;
}

/* ── free-pi browser connect ────────────────────────────────────────── */

function freepiHeaders(extra?: Record<string, string>): Record<string, string> {
	return { accept: "application/json", "content-type": "application/json", "x-client-version": FREEPI_CLIENT_VERSION, ...extra };
}

async function freepiStart(provider: "free-pi" | "free-pi-2"): Promise<Pending> {
	const res = await fetch(`${FREEPI_BASE}/auth/connect/start`, {
		method: "POST",
		headers: freepiHeaders(),
		body: JSON.stringify({ consent_version: FREEPI_CONSENT, client: { os: "android", cli_version: FREEPI_CLIENT_VERSION } }),
		signal: AbortSignal.timeout(20_000),
	});
	if (!res.ok) throw new Error(`free-pi sign-in could not start (HTTP ${res.status})`);
	const data = (await res.json()) as {
		session_id?: string; poll_secret?: string; token?: string;
		connect_url?: string; confirm_code?: string; interval?: number; expires_in?: number;
	};
	if (!data.session_id || !data.connect_url) throw new Error("free-pi sign-in response was incomplete");
	return {
		provider,
		sessionId: data.session_id,
		pollSecret: data.poll_secret,
		pollJwt: data.token,
		url: data.connect_url,
		confirmCode: data.confirm_code,
		intervalMs: Math.max(2000, (data.interval ?? 3) * 1000),
		expiresAt: now() + (data.expires_in ?? 900) * 1000,
		startedAt: now(),
		status: "pending",
	};
}

async function freepiPoll(p: Pending): Promise<void> {
	if (p.status !== "pending" || !p.sessionId) return;
	if (now() > p.expiresAt) { p.status = "expired"; return; }
	const res = await fetch(`${FREEPI_BASE}/auth/connect/poll`, {
		method: "POST",
		headers: freepiHeaders(p.pollJwt ? { authorization: `Bearer ${p.pollJwt}` } : undefined),
		body: JSON.stringify({ session_id: p.sessionId, poll_secret: p.pollSecret }),
		signal: AbortSignal.timeout(15_000),
	});
	const body = (await res.json().catch(() => null)) as { token?: string; code?: string; message?: string } | null;
	if (!res.ok) {
		if (body?.code === "denied") { p.status = "denied"; p.error = "Sign-in was denied on the page"; return; }
		if (res.status === 410 || body?.code === "expired") { p.status = "expired"; p.error = "The sign-in link expired — start again"; return; }
		return; // still waiting (network / transient)
	}
	if (typeof body?.token === "string") {
		commit(p.provider, body.token);
		p.status = "connected";
	}
}

/* ── driver ─────────────────────────────────────────────────────────── */

const drivers = new Map<string, ReturnType<typeof setInterval>>();

function startDriver(id: string) {
	if (drivers.has(id)) return;
	const timer = setInterval(() => {
		const p = pendings.get(id);
		if (!p) { stopDriver(id); return; }
		if (p.status !== "pending") { stopDriver(id); return; }
		const run = p.provider === "nous" ? nousPoll(p) : freepiPoll(p);
		void run.catch((e) => { p.status = "error"; p.error = (e as Error).message; }).finally(() => {
			if (p.status !== "pending") stopDriver(id);
		});
	}, 1500);
	timer.unref?.();
	drivers.set(id, timer);
}

function stopDriver(id: string) {
	const t = drivers.get(id);
	if (t) clearInterval(t);
	drivers.delete(id);
}

export interface OAuthStatusView {
	provider: OAuthProviderId;
	status: "idle" | "pending" | "connected" | "error" | "denied" | "expired";
	connected: boolean;
	url?: string;
	confirmCode?: string;
	error?: string;
	expiresInMs?: number;
}

export async function oauthStart(provider: OAuthProviderId): Promise<OAuthStatusView> {
	if (provider !== "nous" && provider !== "free-pi" && provider !== "free-pi-2") throw new Error("Unknown provider");
	const existing = oauthToken(provider);
	if (existing && !isExpired(existing)) {
		return { provider, status: "connected", connected: true };
	}
	const pending = provider === "nous" ? await nousStart() : await freepiStart(provider);
	const id = crypto.randomUUID();
	pendings.set(id, pending);
	startDriver(id);
	return {
		provider,
		status: "pending",
		connected: false,
		url: pending.url,
		confirmCode: pending.confirmCode,
		expiresInMs: Math.max(0, pending.expiresAt - now()),
	};
}

/** Poll the in-memory pending list: the newest pending for this provider. */
export function oauthStatus(provider: OAuthProviderId): OAuthStatusView {
	const token = oauthToken(provider);
	if (token && !isExpired(token)) return { provider, status: "connected", connected: true };
	let newest: Pending | undefined;
	for (const p of pendings.values()) if (p.provider === provider && (!newest || p.startedAt > newest.startedAt)) newest = p;
	if (!newest) return { provider, status: "idle", connected: false };
	return {
		provider,
		status: newest.status,
		connected: newest.status === "connected",
		url: newest.url,
		confirmCode: newest.confirmCode,
		error: newest.error,
		expiresInMs: Math.max(0, newest.expiresAt - now()),
	};
}

export function oauthLogout(provider: OAuthProviderId): OAuthStatusView {
	for (const [id, p] of pendings) if (p.provider === provider) { stopDriver(id); pendings.delete(id); }
	authStore.deleteAuthVar(envFor(provider));
	delete process.env[envFor(provider)];
	syncPiProviders();
	return { provider, status: "idle", connected: false };
}
