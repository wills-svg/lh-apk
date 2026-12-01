// Preloaded into the bundled Node via NODE_OPTIONS="--require <this file>".
// Android exposes the system CA store as a collection of PEM files (one cert
// per file) under /system/etc/security/cacerts — readable by every app.
// Termux's OpenSSL config expects a single CAfile, so we concatenate them
// into our private HOME once at boot and point OpenSSL there.
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

try {
  const candidates = [
    "/system/etc/security/cacerts",
    "/etc/security/cacerts",
    "/data/data/com.termux/files/usr/etc/tls/certs",
  ];
  const dir = candidates.find((d) => { try { return fs.statSync(d).isDirectory(); } catch { return false; } });
  if (dir) {
    const out = path.join(process.env.HOME || os.homedir(), "cacert.pem");
    const names = fs.readdirSync(dir).filter((n) => /\.[0-9a-f]+$/i.test(n)).sort();
    const pem = names.map((n) => { try { return fs.readFileSync(path.join(dir, n), "utf8").trim(); } catch { return ""; } }).filter(Boolean).join("\n");
    if (pem.length > 1000) {
      fs.writeFileSync(out, pem + "\n");
      process.env.SSL_CERT_FILE = out;
      process.env.NODE_EXTRA_CA_CERTS = out;
      process.env.OPENSSL_CONF = path.join(path.dirname(__dirname), "etc", "openssl.cnf");
    }
  }
} catch { /* best effort */ }
