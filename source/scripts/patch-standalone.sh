#!/data/data/com.termux/files/usr/bin/sh
# Post-build patch for .next/standalone (2026-12-01, this device).
#
# Next's output file tracing excludes `**/data/**/*` (load-bearing: it keeps
# the repo's real data/ — chat records, keys — out of the bundle). That same
# exclude also strips runtime-loaded SDK data dirs, and the tracingIncludes
# globs do not re-add them under webpack the way they do under Turbopack.
# This script re-copies them after every `next build`.
set -e
cd "$(dirname "$0")/.."
S=.next/standalone
[ -d "$S" ] || { echo "no $S — run next build first" >&2; exit 1; }

copy() { # src dst
	[ -e "$1" ] || { echo "skip (missing): $1" >&2; return 0; }
	mkdir -p "$(dirname "$S/$2")"
	rm -rf "$S/$2"
	cp -r "$1" "$S/$2"
}

# REQUIRED payload: without the generated core-plugin packages the runtime
# boots but every core plugin fails with
# `ENOENT .../runtime/app/core-plugins`. This dir is gitignored and produced by
# `npm run plugins:build-core`; refuse to ship a runtime that lacks it.
require_copy() { # src dst
	[ -e "$1" ] || { echo "REFUSING: required asset missing: $1 (run npm run plugins:build-core)" >&2; exit 1; }
	copy "$1" "$2"
}

copy node_modules/@earendil-works/pi-ai/dist/providers/data \
	node_modules/@earendil-works/pi-ai/dist/providers/data
copy node_modules/@earendil-works/pi-agent-core/dist \
	node_modules/@earendil-works/pi-agent-core/dist
copy node_modules/@napi-rs node_modules/@napi-rs
copy node_modules/@resvg node_modules/@resvg
copy node_modules/@puppeteer/browsers/lib/browser-data \
	node_modules/@puppeteer/browsers/lib/browser-data
copy src/agent/image-processing src/agent/image-processing
# Runtime-discovered plugin code (core catalog) — read-only shipped assets.
# core-plugins/ is generated + gitignored: a bare `next build` checkout ships
# only the catalog JSON and every core plugin fails at load. Fail loudly.
require_copy core-plugins core-plugins
require_copy core-plugins.json core-plugins.json
copy scripts/plugin-loader.cjs scripts/plugin-loader.cjs
node scripts/fix-plugin-loader.mjs "$S"
copy node_modules/@resvg/resvg-wasm node_modules/@resvg/resvg-wasm
[ -f pi-providers.default.json ] && cp pi-providers.default.json "$S/pi-providers.default.json"

# pi-side provider config (free-pi / tokenmax / fasfas): runtime reads it from
# DATA_ROOT, which inside the standalone is its own data/ dir.
[ -f data/pi-providers.json ] && mkdir -p "$S/data" && cp data/pi-providers.json "$S/data/pi-providers.json"

# Static assets the standalone server needs next to server.js.
[ -d .next/static ] && rm -rf "$S/.next/static" && cp -r .next/static "$S/.next/static"
[ -d public ] && rm -rf "$S/public" && cp -r public "$S/public"

echo "standalone patched: $(du -sh $S | cut -f1)"
