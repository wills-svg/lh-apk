"use client";
/**
 * OAuth connections for the token-based pi providers (nous, free-pi,
 * free-pi-2). The server owns the flow (/api/oauth/:provider): Start returns
 * the verification URL + confirm code, opens in the system browser, and the
 * client polls status until the token lands. Mirrors the app's row typography
 * (no new chrome): label left, state/actions right.
 */
import { useEffect, useRef, useState } from "react";
import { notifySettingsSaved } from "@/components/settings-signal";

export type OAuthId = "nous" | "free-pi" | "free-pi-2";

interface Status {
	provider: OAuthId;
	status: "idle" | "pending" | "connected" | "error" | "denied" | "expired";
	connected: boolean;
	url?: string;
	confirmCode?: string;
	error?: string;
	expiresInMs?: number;
}

const ROWS: { id: OAuthId; label: string }[] = [
	{ id: "nous", label: "Nous Research (OAuth)" },
	{ id: "free-pi", label: "free-pi (OAuth)" },
	{ id: "free-pi-2", label: "free-pi account 2 (OAuth)" },
];

async function read(id: OAuthId): Promise<Status> {
	const res = await fetch(`/api/oauth/${id}`, { cache: "no-store" });
	if (!res.ok) throw new Error(`status ${res.status}`);
	return (await res.json()) as Status;
}

function OAuthRow({ id, label, onChange }: { id: OAuthId; label: string; onChange: () => void }) {
	const [status, setStatus] = useState<Status | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [copied, setCopied] = useState(false);
	const poll = useRef<ReturnType<typeof setInterval> | null>(null);

	const refresh = async () => {
		try { setStatus(await read(id)); } catch { /* transient */ }
	};

	useEffect(() => {
		void refresh();
		return () => { if (poll.current) clearInterval(poll.current); };
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [id]);

	// Poll only while a sign-in is in flight; stop the moment it lands so an
	// idle settings page makes no requests.
	useEffect(() => {
		const pending = status?.status === "pending";
		if (pending && !poll.current) {
			poll.current = setInterval(async () => {
				const next = await read(id).catch(() => null);
				if (next) setStatus(next);
				if (next && next.status !== "pending") { if (poll.current) clearInterval(poll.current); poll.current = null; if (next.connected) { notifySettingsSaved("keys"); onChange(); } }
			}, 2000);
		}
		if (!pending && poll.current) { clearInterval(poll.current); poll.current = null; }
	}, [status?.status, id, onChange]);

	async function start() {
		if (busy) return;
		setBusy(true); setError(null);
		try {
			const res = await fetch(`/api/oauth/${id}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "start" }) });
			const body = (await res.json().catch(() => ({}))) as Status & { error?: string };
			if (!res.ok) { setError(body.error ?? `Sign-in failed (${res.status})`); return; }
			setStatus(body);
			if (body.url) window.open(body.url, "_blank", "noopener");
		} catch { setError("Sign-in could not start."); }
		finally { setBusy(false); }
	}

	async function logout() {
		if (busy) return;
		setBusy(true);
		try {
			const res = await fetch(`/api/oauth/${id}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "logout" }) });
			setStatus((await res.json().catch(() => null)) as Status | null);
			notifySettingsSaved("keys"); onChange();
		} finally { setBusy(false); }
	}

	async function copy(text: string) {
		try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 1200); } catch { /* ignore */ }
	}

	const s = status?.status ?? "idle";
	const connected = status?.connected === true;

	return (
		<div className="rounded-sm px-1 py-2" data-testid={`oauth-${id}`}>
			<div className="flex items-center justify-between gap-3">
				<span className="font-ui text-xs text-foreground">{label}</span>
				<span className="flex items-center gap-2">
					<span className="font-mono text-[11px] text-muted-foreground" data-testid={`oauth-${id}-state`}>
						{connected ? "connected" : s === "pending" ? "waiting for confirmation…" : "not connected"}
					</span>
					{connected ? (
						<button type="button" onClick={() => void logout()} disabled={busy} data-testid={`oauth-${id}-logout`} className="shrink-0 text-xs text-muted-foreground/70 underline-offset-2 hover:text-error hover:underline disabled:opacity-40">Disconnect</button>
					) : (
						<button type="button" onClick={() => void start()} disabled={busy || s === "pending"} data-testid={`oauth-${id}-connect`} className="shrink-0 text-xs text-foreground underline-offset-2 hover:underline disabled:text-muted-foreground/40 disabled:no-underline">
							{busy ? "Starting…" : s === "pending" ? "Retry" : "Connect"}
						</button>
					)}
				</span>
			</div>
			{s === "pending" && status?.url && (
				<div className="mt-1 flex flex-col gap-1 text-[11px] text-muted-foreground" data-testid={`oauth-${id}-instructions`}>
					<span>
						Open <a href={status.url} target="_blank" rel="noreferrer" className="text-foreground underline-offset-2 hover:underline">the sign-in page</a>
						{status.confirmCode ? <> and confirm code <code className="select-text font-mono text-foreground">{status.confirmCode}</code></> : null}
						.
					</span>
					<span className="flex items-center gap-2">
						<button type="button" onClick={() => void copy(status.url!)} className="text-xs text-muted-foreground/70 underline-offset-2 hover:text-foreground hover:underline">{copied ? "Link copied" : "Copy link"}</button>
						{status.confirmCode ? <button type="button" onClick={() => void copy(status.confirmCode!)} className="text-xs text-muted-foreground/70 underline-offset-2 hover:text-foreground hover:underline">Copy code</button> : null}
					</span>
				</div>
			)}
			{status?.error && <p role="alert" className="mt-1 text-[11px] text-error" data-testid={`oauth-${id}-error`}>{status.error}</p>}
			{error && <p role="alert" className="mt-1 text-[11px] text-error">{error}</p>}
		</div>
	);
}

export function OAuthConnections({ onChange }: { onChange?: () => void }) {
	return (
		<div className="flex flex-col divide-y divide-border/40" data-testid="oauth-connections">
			{ROWS.map((row) => <OAuthRow key={row.id} id={row.id} label={row.label} onChange={() => onChange?.()} />)}
		</div>
	);
}

/** The env vars these OAuth rows own — so the paste table never double-lists
 *  them (a JWT paste box next to a Connect button is confusing). */
export const OAUTH_ENV_VARS = new Set(["NOUS_API_KEY", "FREEPI_TOKEN", "FREEPI_2_TOKEN"]);
