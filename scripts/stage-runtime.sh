#!/bin/sh
set -eu
S="$HOME/learnharness/.next/standalone"
P="$PREFIX/tmp/lh-runtime-3.3"
[ ! -e "$P" ] || { echo 'Stage already exists; refusing overwrite'; exit 1; }
mkdir -p "$P/etc"
cp -a "$PREFIX/tmp/lhpack/bin" "$P/bin"
cp -a "$PREFIX/tmp/lhpack/lib" "$P/lib"
cp -a "$S" "$P/app"
# No user config, auth pointers, chats, or keys belong in the distributable.
# The app uses external LH_DATA_DIR/LH_AUTH_FILE and key-free defaults.
node - "$P/app" <<'JS'
const fs = require('fs'), path = require('path');
const root = process.argv[2];
for (const n of ['auth.json','.env','.env.local','.env.production','data']) {
  const p = path.join(root,n);
  if (fs.existsSync(p)) fs.rmSync(p, {recursive:true});
}
const c=JSON.parse(fs.readFileSync(path.join(root,'pi-providers.default.json')));
for(const row of c.providers) if(row.apiKey || row.authRef) throw Error('Credential-bearing default config');
JS
cp "$PREFIX/etc/tls/cert.pem" "$P/etc/cert.pem"
printf 'openssl_conf = openssl_init\n[openssl_init]\nproviders = providers\n[providers]\ndefault = default_provider\n[default_provider]\nactivate = 1\n' > "$P/etc/openssl.cnf"
printf '3.3.1\n' > "$P/VERSION"
# Remove compiled Termux library search paths. Resolve all bundled dependencies
# through their location, not through an accidentally readable Termux install.
patchelf --set-rpath '$ORIGIN/../lib' "$P/bin/node"
for lib in "$P"/lib/*; do patchelf --set-rpath '$ORIGIN' "$lib"; done
printf 'STAGED %s\n' "$P"
