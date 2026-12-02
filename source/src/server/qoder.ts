/**
 * Qoder web search / fetch — ported from the pi-qoder-search extension
 * (credits: simonsmh/pi-provider-qoder for the COSY signer + WAF encoding;
 * shuishuipingan/qoder2api-hub for the verified tool protocol).
 *
 * Interop only, no Qoder code. The credential is a Qoder personal access
 * token (PAT, `pt-…`, created at qoder.com/account/integrations). The PAT is
 * exchanged for a 24 h job token, which with the account's userinfo signs
 * each gateway request (COSY). Job tokens are cached per process.
 *
 * Unofficial protocol: if Qoder changes it, the first symptom is HTTP 500
 * (signature/encoding) or 404 (path).
 */
import crypto from "node:crypto";
import { randomUUID } from "node:crypto";

const COSY_VERSION = "1.1.72";
const OPENAPI_COSY_VERSION = "1.0.1";
const CENTERS = { global: "https://center.qoder.sh", cn: "https://gateway.qoder.com.cn" } as const;
const OPENAPIS = { global: "https://openapi.qoder.sh", cn: "https://openapi.qoder.com.cn" } as const;

export type QoderRegion = keyof typeof CENTERS;

interface Credentials { userID: string; authToken: string; name: string; email: string; machineID: string }
interface Session { job: string; expiresAt: number; creds: Credentials }

export interface QoderSessionStore {
	get(region: string): Session | undefined;
	set(region: string, session: Session): void;
	clear(region: string): void;
}
/** Per-process cache; the app is one long-lived server process. */
export function memorySessionStore(): QoderSessionStore {
	const map = new Map<string, Session>();
	return { get: (r) => map.get(r), set: (r, s) => { map.set(r, s); }, clear: (r) => { map.delete(r); } };
}

// ── WAF body encoding ───────────────────────────────────────────────────
const CUSTOM = "_doRTgHZBKcGVjlvpC,@aFSx#DPuNJme&i*MzLOEn)sUrthbf%Y^w.(kIQyXqWA!";
const STD = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const enc = new Uint8Array(256).map((_, i) => i);
for (let i = 0; i < STD.length; i++) enc[STD.charCodeAt(i)] = CUSTOM.charCodeAt(i);
enc["=".charCodeAt(0)] = "$".charCodeAt(0);
const dec = new Uint8Array(256).map((_, i) => i);
for (let i = 0; i < STD.length; i++) dec[CUSTOM.charCodeAt(i)] = STD.charCodeAt(i);
dec["$".charCodeAt(0)] = "=".charCodeAt(0);

export function qoderEncodeBody(plaintext: string): Buffer {
	const std = Buffer.from(plaintext).toString("base64");
	const n = std.length, a = Math.floor(n / 3), out = Buffer.allocUnsafe(n);
	let d = 0;
	for (let i = n - a; i < n; i++) out[d++] = enc[std.charCodeAt(i)];
	for (let i = a; i < n - a; i++) out[d++] = enc[std.charCodeAt(i)];
	for (let i = 0; i < a; i++) out[d++] = enc[std.charCodeAt(i)];
	return out;
}
export function qoderDecodeBody(encoded: string): string {
	const src = Buffer.from(encoded, "ascii"), n = src.length;
	if (n === 0) return "";
	const a = Math.floor(n / 3), std = Buffer.allocUnsafe(n);
	for (let i = 0; i < a; i++) std[n - a + i] = dec[src[i]];
	for (let i = a; i < n - a; i++) std[i] = dec[src[i]];
	for (let i = n - a; i < n; i++) std[i - (n - a)] = dec[src[i]];
	return Buffer.from(std.toString("latin1"), "base64").toString("utf8");
}

// ── COSY signature headers ───────────────────────────────────────────────
const RSA_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDA8iMH5c02LilrsERw9t6Pv5Nc
4k6Pz1EaDicBMpdpxKduSZu5OANqUq8er4GM95omAGIOPOh+Nx0spthYA2BqGz+l
6HRkPJ7S236FZz73In/KVuLnwI8JJ2CbuJap8kvheCCZpmAWpb/cPx/3Vr/J6I17
XcW+ML9FoCI6AOvOzwIDAQAB
-----END PUBLIC KEY-----`;

export function cosyHeaders(body: Buffer, url: string, c: Credentials): Record<string, string> {
	const aesKey = randomUUID().replace(/-/g, "").slice(0, 16);
	const info = crypto.createCipheriv("aes-128-cbc", Buffer.from(aesKey), Buffer.from(aesKey));
	const infoB64 = info.update(JSON.stringify({ uid: c.userID, security_oauth_token: c.authToken, name: c.name, aid: "", email: c.email }), "utf8", "base64") + info.final("base64");
	const cosyKey = crypto.publicEncrypt({ key: RSA_PUBLIC_KEY, padding: crypto.constants.RSA_PKCS1_PADDING }, Buffer.from(aesKey)).toString("base64");
	const ts = Math.floor(Date.now() / 1000).toString();
	const payloadB64 = Buffer.from(JSON.stringify({ version: "v1", requestId: randomUUID(), info: infoB64, cosyVersion: COSY_VERSION, ideVersion: "" })).toString("base64");
	let sigPath = new URL(url).pathname;
	if (sigPath.startsWith("/algo")) sigPath = sigPath.slice(5);
	const sig = crypto.createHash("md5").update(payloadB64).update("\n").update(cosyKey).update("\n").update(ts).update("\n").update(body).update("\n").update(sigPath).digest("hex");
	const machineID = c.machineID;
	return {
		Authorization: `Bearer COSY.${payloadB64}.${sig}`,
		"Cosy-Key": cosyKey, "Cosy-User": c.userID, "Cosy-Date": ts, "Cosy-Version": COSY_VERSION,
		"Cosy-Machineid": machineID, "Cosy-Machinetoken": machineID, "Cosy-Machinetype": "5",
		"Cosy-Machineos": "aarch64_linux", "Cosy-Clienttype": "5", "Cosy-Clientip": "127.0.0.1",
		"Cosy-Bodyhash": crypto.createHash("md5").update(body).digest("hex"), "Cosy-Bodylength": String(body.length),
		"Cosy-Sigpath": sigPath, "Cosy-Data-Policy": "disagree", "Cosy-Organization-Id": "", "Cosy-Organization-Tags": "",
		"Login-Version": "v2", "X-Request-Id": randomUUID(),
	};
}

// ── PAT → job token + userinfo ───────────────────────────────────────────
type FetchLike = typeof fetch;
export interface QoderClientOptions {
	pat: string;
	region?: QoderRegion;
	store?: QoderSessionStore;
	fetchFn?: FetchLike;
	machineID?: string;
}

export class QoderClient {
	private readonly pat: string;
	private readonly region: QoderRegion;
	private readonly store: QoderSessionStore;
	private readonly fetchFn: FetchLike;
	private readonly machineID: string;
	private inflight: Promise<Session> | null = null;

	constructor(options: QoderClientOptions) {
		if (!options.pat?.trim()) throw new Error("Qoder PAT is required");
		this.pat = options.pat.trim();
		this.region = options.region ?? "global";
		this.store = options.store ?? memorySessionStore();
		this.fetchFn = options.fetchFn ?? fetch;
		this.machineID = options.machineID ?? randomUUID();
	}

	private async session(force = false): Promise<Session> {
		if (force) this.store.clear(this.region);
		const cached = this.store.get(this.region);
		if (cached && cached.expiresAt - Date.now() > 5 * 60_000) return cached;
		if (this.inflight) return this.inflight;
		this.inflight = (async () => {
			const openapi = OPENAPIS[this.region];
			const exchange = await this.fetchFn(`${openapi}/api/v1/jobToken/exchange`, {
				method: "POST", signal: AbortSignal.timeout(20_000),
				headers: { "Content-Type": "application/json", Accept: "application/json", "Cosy-Version": OPENAPI_COSY_VERSION, "Cosy-ClientType": "5" },
				body: JSON.stringify({ personal_token: this.pat }),
			});
			if (!exchange.ok) throw new Error(`Qoder login failed (HTTP ${exchange.status}) — check the personal access token`);
			const token = (await exchange.json()) as { token?: string; expires_at?: string };
			if (!token.token) throw new Error("Qoder login failed — no job token returned");
			const user = await this.fetchFn(`${openapi}/api/v1/userinfo`, { headers: { Authorization: `Bearer ${token.token}`, Accept: "application/json" }, signal: AbortSignal.timeout(20_000) });
			if (!user.ok) throw new Error(`Qoder userinfo failed (HTTP ${user.status})`);
			const info = (await user.json()) as { id?: string; uid?: string; name?: string; email?: string };
			const userID = info.id || info.uid;
			if (!userID) throw new Error("Qoder userinfo returned no user id");
			const session: Session = { job: token.token, expiresAt: (Date.parse(token.expires_at ?? "") || 0) || Date.now() + 20 * 3600_000, creds: { userID, authToken: token.token, name: info.name ?? "", email: info.email ?? "", machineID: this.machineID } };
			this.store.set(this.region, session);
			return session;
		})().finally(() => { this.inflight = null; });
		return this.inflight;
	}

	/** Signed gateway POST. Retries once with a fresh job token on 401/403. */
	async post(path: string, inner: Record<string, unknown>, _retried = false): Promise<unknown> {
		const s = await this.session(_retried);
		const url = `${CENTERS[this.region]}${path}`;
		const body = qoderEncodeBody(JSON.stringify({ payload: JSON.stringify(inner), encodeVersion: "1" }));
		const res = await this.fetchFn(url, { method: "POST", headers: { ...cosyHeaders(body, url, s.creds), "Content-Type": "application/json", Accept: "application/json" }, body, signal: AbortSignal.timeout(45_000) });
		if ((res.status === 401 || res.status === 403) && !_retried) return this.post(path, inner, true);
		const text = await res.text();
		let data: unknown;
		try { data = JSON.parse(text); } catch { try { data = JSON.parse(qoderDecodeBody(text)); } catch { throw new Error(`Qoder ${path}: HTTP ${res.status}, unparseable body`); } }
		if (!res.ok) throw new Error(`Qoder ${path}: HTTP ${res.status}`);
		const d = data as { errorCode?: number | string; errorMsg?: string; message?: string };
		if (d?.errorCode !== undefined && d.errorCode !== 0 && d.errorCode !== "0") throw new Error(`Qoder ${path}: ${d.errorMsg || d.message || `errorCode ${d.errorCode}`}`);
		return data;
	}

	async search(query: string): Promise<{ title: string; url: string; snippet: string; date?: string }[]> {
		const q = query.slice(0, 1000);
		const d = (await this.post("/algo/api/v1/webSearch/oneSearch?Encode=1", { query: q, timeRange: "NoLimit", contents: { mainText: false, markdownText: false, summary: false } })) as { pageItems?: Array<{ title?: string; link?: string; url?: string; snippet?: string; summary?: string; content?: string; publishTime?: string; date?: string }> };
		return (d.pageItems ?? []).map((it) => ({ title: it.title ?? "", url: it.link || (it.url ?? ""), snippet: (it.snippet || it.summary || (it.content ?? "")).slice(0, 1000), date: it.publishTime || it.date || undefined }));
	}

	async fetchPage(url: string, maxChars = 20_000): Promise<{ text: string; statusCode?: number; title?: string; finalUrl?: string }> {
		if (!/^https?:\/\//.test(url)) throw new Error("Only http(s) URLs");
		const d = (await this.post("/algo/api/v1/webFetch?Encode=1", { url, maxAge: 0, timeout: 14000, formats: ["markdown"] })) as { results?: Array<{ markdown?: string; text?: string; html?: string; statusCode?: number; metadata?: { url?: string; title?: string; finalUrl?: string } }> };
		const r = d.results?.[0] ?? {};
		return { text: (r.markdown || r.text || r.html || "").slice(0, Math.min(maxChars, 20_000)), statusCode: r.statusCode, title: r.metadata?.title, finalUrl: r.metadata?.finalUrl || r.metadata?.url };
	}
}

/** Google `goto?url=` wrappers (opaque, encrypted) resolve with a single 302. */
export async function unwrapRedirects<T extends { url: string }>(items: T[], fetchFn: FetchLike = fetch): Promise<void> {
	await Promise.all(items.filter((it) => /^https:\/\/www\.google\.com\/goto\?/.test(it.url)).map(async (it) => {
		try {
			const r = await fetchFn(it.url, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(8000), headers: { "User-Agent": "Mozilla/5.0" } });
			const loc = r.headers.get("location");
			if (loc && /^https?:\/\//.test(loc)) it.url = loc;
		} catch { /* keep the wrapper */ }
	}));
}
