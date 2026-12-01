/**
 * Nous Research token upkeep for the pi-side provider.
 *
 * Nous hands out a ~1h access JWT. The OAuth connect flow (and pi's own
 * login) can persist a refresh token alongside it; without one the token just
 * expires and the user reconnects. This module keeps the common case silent:
 * before a request, an access token within the lead window is exchanged for a
 * fresh one, and the rotated refresh token is written back to auth.json.
 *
 * Refresh-token material is stored as a JSON *string* under NOUS_REFRESH in the
 * same flat auth map (the keys store only holds strings), never logged.
 */

import { authStore } from "../store/auth.ts";

const PORTAL = "https://portal.nousresearch.com";
const CLIENT_ID = "hermes-cli";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36";
const LEAD_MS = 2 * 60 * 1000;
const REFRESH_KEY = "NOUS_REFRESH";

/** In-flight refresh shared by concurrent turns: one exchange, not N. */
let inflight: Promise<string | undefined> | undefined;

function jwtExpiry(token: string): number | undefined {
	try {
		const part = token.split(".")[1];
		if (!part) return undefined;
		const json = JSON.parse(Buffer.from(part.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8")) as { exp?: number };
		return typeof json.exp === "number" ? json.exp * 1000 : undefined;
	} catch { return undefined; }
}

function readRefreshToken(): string | undefined {
	try {
		const raw = authStore.authVars()[REFRESH_KEY];
		if (!raw) return undefined;
		const parsed = JSON.parse(raw) as { refreshToken?: unknown };
		return typeof parsed.refreshToken === "string" && parsed.refreshToken ? parsed.refreshToken : undefined;
	} catch { return undefined; }
}

export function storeNousRefreshToken(refreshToken: string): void {
	authStore.setAuthVar(REFRESH_KEY, JSON.stringify({ refreshToken }));
}

/** A usable Nous access token, refreshed when it is inside the lead window.
 *  Returns undefined when no token/refresh is available (caller reports the
 *  provider as unconfigured). */
export function usableNousAccessToken(current: string | undefined): Promise<string | undefined> {
	if (!current) return Promise.resolve(undefined);
	const expires = jwtExpiry(current);
	if (expires !== undefined && expires > Date.now() + LEAD_MS) return Promise.resolve(current);
	const refresh = readRefreshToken();
	if (!refresh) return Promise.resolve(expires === undefined || expires > Date.now() ? current : undefined);
	inflight ??= (async () => {
		try {
			const res = await fetch(`${PORTAL}/api/oauth/token`, {
				method: "POST",
				headers: {
					"content-type": "application/x-www-form-urlencoded",
					accept: "application/json",
					origin: PORTAL,
					referer: `${PORTAL}/`,
					"user-agent": UA,
				},
				body: new URLSearchParams({ grant_type: "refresh_token", client_id: CLIENT_ID, refresh_token: refresh }).toString(),
				signal: AbortSignal.timeout(15_000),
			});
			if (!res.ok) return undefined;
			const data = (await res.json().catch(() => null)) as { access_token?: string; refresh_token?: string } | null;
			if (!data?.access_token) return undefined;
			authStore.setAuthVar("NOUS_API_KEY", data.access_token);
			process.env.NOUS_API_KEY = data.access_token;
			if (data.refresh_token && data.refresh_token !== refresh) storeNousRefreshToken(data.refresh_token);
			return data.access_token;
		} catch {
			return undefined;
		} finally {
			inflight = undefined;
		}
	})();
	return inflight;
}
