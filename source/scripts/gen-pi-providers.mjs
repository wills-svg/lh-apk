#!/usr/bin/env node
/**
 * Generate data/pi-providers.json — the pi-side providers learnharness serves
 * beyond its built-in catalog. Today: free-pi (freepi.ai), with the JWT read
 * from pi's auth store at RUNTIME by src/server/pi-providers.ts (this script
 * only bakes the model catalog + the auth pointer).
 *
 * Model limits/capabilities mirror ~/.pi/agent/extensions/freepi.ts.
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const BASE = process.env.FREEPI_BASE_URL ?? "https://api.freepi.ai";
const CLIENT_VERSION = process.env.FREEPI_CLIENT_VERSION ?? "0.6.28";

const MODEL_LIMITS = {
	particle: { ctx: 420_000, out: 32_768 },
	"deepseek-v4.1-flash": { ctx: 1_048_576, out: 393_216 },
	"glm-5.3-flash": { ctx: 1_048_576, out: 943_717 },
	"abliterated-large-flash": { ctx: 262_144, out: 32_768 },
	"abliterated-large-v2": { ctx: 200_000, out: 32_768 },
	"deepseek-v4.1-flash-abliterated": { ctx: 420_000, out: 32_768 },
	"gemma-4-uncensored": { ctx: 262_144, out: 32_768 },
	"glm-4.7-flash-heretic": { ctx: 262_144, out: 32_768 },
	"qwen3.6-plus-uncensored": { ctx: 262_144, out: 32_768 },
	"uncensored-1.2": { ctx: 262_144, out: 32_768 },
	"deepseek-v4.1-flash-1017-ultrafast": { ctx: 200_000, out: 32_768 },
	"deepseek-v4-pro": { ctx: 1_048_576, out: 393_216 },
	"gemini-4-carbon": { ctx: 1_048_576, out: 943_718 },
	"gemini-4-hydrogen": { ctx: 1_048_576, out: 943_718 },
	"gemini-4-neon": { ctx: 1_048_576, out: 943_718 },
	"gpt-6.2-astra": { ctx: 1_050_000, out: 128_000 },
	"gpt-oss-20b": { ctx: 131_072, out: 117_964 },
	"hy4-flash": { ctx: 1_048_576, out: 65_536 },
	"inkling-2-mini": { ctx: 1_048_576, out: 65_536 },
	"kimi-k3.1-pro": { ctx: 1_048_576, out: 943_718 },
	"ling-3.0-flash": { ctx: 262_144, out: 32_768 },
	"ling-3.1-flash": { ctx: 1_048_576, out: 262_144 },
	"mimo-v2.6-flash": { ctx: 1_048_576, out: 131_072 },
	"qwen3.5-35b-darkbloom": { ctx: 262_144, out: 82_000 },
	"qwen3.7-flash": { ctx: 1_000_000, out: 65_536 },
	"solar-mini-4": { ctx: 524_288, out: 131_072 },
	"solar-pro-4": { ctx: 524_288, out: 131_072 },
};
const DEFAULT_CTX = 262_144;
const DEFAULT_OUT = 32_768;
function limitsFor(id) {
	const hit = MODEL_LIMITS[id] ?? MODEL_LIMITS[id.replace(/-\d+$/, "")];
	if (hit) return hit;
	if (/^deepseek-v4(\.1)?-flash/.test(id)) return { ctx: 420_000, out: 32_768 };
	return { ctx: DEFAULT_CTX, out: DEFAULT_OUT };
}

const FALLBACK = [
	{ id: "deepseek-v4-flash", name: "DeepSeek V4 Flash" },
	{ id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", free: true },
	{ id: "glm-5.3-flash", name: "GLM 5.3 Flash", free: true },
	{ id: "particle", name: "Particle-1", free: true },
	{ id: "deepseek-v4-pro", name: "DeepSeek V4 Pro" },
];

function label(m) {
	const base = m.display_name ?? m.name ?? m.id;
	if (m.free) return `${base} · free`;
	const x = m.usage_x ? `~${m.usage_x}x · ` : "";
	return `${base} · ${x}needs credits`;
}

function toModel(m) {
	const lim = limitsFor(m.id);
	return {
		id: m.id,
		name: label(m),
		reasoning: true,
		input: ["text", "image"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: lim.ctx,
		maxTokens: lim.out,
		compat: { supportsDeveloperRole: false, supportsReasoningEffort: true },
		thinkingLevelMap: {
			off: "off", minimal: "minimal", low: "low", medium: "medium",
			high: "high", xhigh: "xhigh", max: "max",
		},
	};
}

async function fetchCatalog() {
	const res = await fetch(`${BASE}/client-version`, {
		headers: { "x-client-version": CLIENT_VERSION },
	});
	if (!res.ok) throw new Error(`/client-version ${res.status}`);
	const body = await res.json();
	const all = Array.isArray(body.models) ? body.models : [];
	const main = all
		.filter((m) => m.section !== "defense")
		.sort((a, b) => {
			if (Boolean(a.free) !== Boolean(b.free)) return a.free ? -1 : 1;
			return Number(a.usage_x ?? 0) - Number(b.usage_x ?? 0);
		});
	return main.length > 0 ? main : FALLBACK;
}

// Which pi auth entries to expose, in order. `entry` is the key in
// ~/.pi/agent/auth.json; provider id = entry name. `rawKeyFile` providers read
// the key straight from a file instead.
const SOURCES = [
	{ entry: "free-pi", name: "free-pi", envVar: "FREEPI_TOKEN" },
	{ entry: "free-pi-2", name: "free-pi-2", envVar: "FREEPI_2_TOKEN" },
];

/** Providers copied verbatim from pi's models.json (~/.pi/agent/models.json),
 *  with per-provider overrides. `baseUrl` here replaces pi's value. */
const PI_MODELS_JSON_SOURCES = [
	{
		id: "tokenmax",
		name: "TokenMax",
		baseUrl: "https://api.tknmax.com/v1",
		authRef: { file: "~/.pi/agent/tokenmax.key" },
		envVar: "TOKENMAX_API_KEY",
	},
	// fasfas: only the plain OpenAI endpoint (not /rp or the anthropic lane).
	// The live /models list is newer than pi's baked entry, so refresh it and
	// keep pi's metadata for ids we already know.
	{
		id: "fasfas",
		name: "fasfas",
		baseUrl: "https://ai.coffeevps.com/v1",
		authRef: { file: "~/.pi/agent/fasfas.key" },
		envVar: "FASFAS_API_KEY",
		refreshModels: true,
	},
	// numes: free models only (`:free` suffix AND zero pricing, as numes-sync.sh).
	{
		id: "numes",
		name: "Numes (free)",
		baseUrl: "https://api.numes.ai/api/v1",
		authRef: { file: "~/.pi/agent/numes.key" },
		envVar: "NUMES_API_KEY",
		refreshModels: true,
		freeOnly: true,
	},
];

import { isFreeEntry } from "../src/server/free-model.mjs";

/** Project one pi models.json model entry onto the baked catalog shape. */
function piModelToBaked(m) {
	const { api, baseUrl, free, ...rest } = m;
	return rest;
}

const auth = JSON.parse(readFileSync(join(homedir(), ".pi/agent/auth.json"), "utf8"));
const piModelsJson = JSON.parse(readFileSync(join(homedir(), ".pi/agent/models.json"), "utf8"));
const providers = [];
for (const src of SOURCES) {
	const cred = auth[src.entry];
	if (!cred || !(cred.key || cred.access)) {
		console.error(`skip ${src.entry}: no pi auth entry`);
		continue;
	}
	let models;
	try {
		models = (await fetchCatalog()).map(toModel);
		console.error(`${src.entry}: ${models.length} models from /client-version`);
	} catch (e) {
		console.error(`${src.entry}: catalog fetch failed (${e.message}); using FALLBACK`);
		models = FALLBACK.map(toModel);
	}
	providers.push({
		id: src.name,
		name: src.name,
		baseUrl: `${BASE}/v1`,
		api: "openai-completions",
		authRef: { file: "~/.pi/agent/auth.json", entry: src.entry },
		envVar: src.envVar,
		refresh: "freepi",
		models,
	});
}

for (const src of PI_MODELS_JSON_SOURCES) {
	const row = piModelsJson.providers?.[src.id];
	if (!row || !Array.isArray(row.models) || !row.models.length) {
		console.error(`skip ${src.id}: missing/empty in pi models.json`);
		continue;
	}
	let models = row.models.map(piModelToBaked);
	if (src.refreshModels) {
		try {
			const key = readFileSync(src.authRef.file.replace(/^~/, homedir()), "utf8").trim();
			const res = await fetch(`${src.baseUrl}/models`, { headers: { Authorization: `Bearer ${key}` } });
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			const body = await res.json();
			const live = (Array.isArray(body.data) ? body.data : []).filter((m) => !src.freeOnly || isFreeEntry(m));
			const known = new Map(row.models.map((m) => [m.id, m]));
			const template = known.get("deepseek-v4.1-flash-1017") ?? row.models[0];
			models = live.map((entry) => {
				const hit = known.get(entry.id);
				if (hit) return { ...piModelToBaked(hit), name: entry.label ?? hit.name };
				return {
					...piModelToBaked(template),
					id: entry.id,
					name: String(entry.label ?? entry.name ?? entry.id).replace(/\s*\(free\)\s*$/i, ""),
					contextWindow: Number(entry.max_model_len ?? entry.context_length) || 200_000,
				};
			});
			console.error(`${src.id}: refreshed ${models.length} models from live /models`);
		} catch (e) {
			console.error(`${src.id}: live refresh failed (${e.message}); keeping pi's baked list`);
		}
	}
	providers.push({
		id: src.id,
		name: src.name ?? row.name ?? src.id,
		baseUrl: src.baseUrl ?? row.baseUrl,
		api: row.api ?? "openai-completions",
		authRef: src.authRef,
		envVar: src.envVar,
		refresh: src.refreshModels ? "openai" : undefined,
		...(src.freeOnly ? { freeOnly: true } : {}),
		models,
	});
	console.error(`${src.id}: ${models.length} models (baseUrl ${src.baseUrl ?? row.baseUrl})`);
}

// Free-only catalogs baked from live public listings (no credential needed).
for (const file of ["nous-free.json", "zen-bridge.json"]) {
	try { providers.push(JSON.parse(readFileSync(new URL(`./${file}`, import.meta.url), "utf8"))); }
	catch (e) { console.error(`skip ${file}: ${e.message}`); }
}

if (!providers.length) {
	console.error("no providers generated");
	process.exit(1);
}

const out = { version: 1, providers };
const dest = new URL("../data/pi-providers.json", import.meta.url).pathname;
mkdirSync(new URL("../data/", import.meta.url).pathname, { recursive: true });
writeFileSync(dest, JSON.stringify(out, null, "\t") + "\n");
console.error(`wrote ${dest} (${providers.length} providers)`);

// Shippable default (Android APK / fresh installs): no authRef paths — keys
// come from env vars the Settings → Keys page manages.
const shipped = { version: 1, providers: providers.map(({ authRef, apiKey, ...rest }) => rest) };
const defDest = new URL("../pi-providers.default.json", import.meta.url).pathname;
writeFileSync(defDest, JSON.stringify(shipped) + "\n");
console.error(`wrote ${defDest} (key-free)`);
