#!/bin/sh
set -eu
P="$PREFIX/tmp/lh-runtime-3.3"
T="$PREFIX/tmp/lh-fresh-3.3"
mkdir -p "$T/home" "$T/data" "$T/cache"
cd "$P/app"
exec env -i HOME="$T/home" TMPDIR="$T/cache" PATH="$P/bin:/system/bin" \
 LD_LIBRARY_PATH="$P/lib" OPENSSL_CONF="$P/etc/openssl.cnf" \
 SSL_CERT_FILE="$P/etc/cert.pem" NODE_EXTRA_CA_CERTS="$P/etc/cert.pem" \
 NODE_OPTIONS=--max-old-space-size=768 NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 \
 LH_ROOT="$P/app" LH_DATA_DIR="$T/data" LH_AUTH_FILE="$T/data/auth.json" \
 HOSTNAME=127.0.0.1 PORT=3783 "$P/bin/node" server.js
