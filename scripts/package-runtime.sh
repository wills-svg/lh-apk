#!/bin/sh
set -eu
P="$PREFIX/tmp/lh-runtime-3.3"
A="$HOME/lh-apk/app/src/main/assets"
node - "$P/app" <<'JS'
const fs=require('node:fs'),path=require('node:path');
const root=process.argv[2];
const secrets=new Set();
function collect(o){if(!o||typeof o!=='object')return;for(const [k,v]of Object.entries(o)){if(typeof v==='string'&&/^(key|access|refresh|apiKey|access_token|refresh_token)$|API_KEY$|TOKEN$/.test(k)&&v.length>=16)secrets.add(v);else if(v&&typeof v==='object')collect(v);}}
for(const f of [process.env.HOME+'/.pi/agent/auth.json',process.env.HOME+'/learnharness/auth.json',process.env.HOME+'/.pi/agent/models.json']){try{collect(JSON.parse(fs.readFileSync(f)))}catch{}}
for(const f of ['tokenmax.key','fasfas.key','numes.key']){try{const s=fs.readFileSync(process.env.HOME+'/.pi/agent/'+f,'utf8').trim();if(s.length>=16)secrets.add(s)}catch{}}
const needles=[...secrets].map(s=>Buffer.from(s));
let count=0;
function walk(dir){for(const entry of fs.readdirSync(dir,{withFileTypes:true})){const f=path.join(dir,entry.name);if(entry.isDirectory())walk(f);else if(entry.isSymbolicLink())throw Error('Unexpected symlink: '+path.relative(root,f));else{count++;const b=fs.readFileSync(f);if(needles.some(n=>b.includes(n)))throw Error('Known credential found in package: '+path.relative(root,f));}}}
walk(root);
for(const f of ['auth.json','.env','.env.local','data'])if(fs.existsSync(path.join(root,f)))throw Error('Personal state included: '+f);
console.log(`Credential audit passed across ${count} files (no credential values logged).`);
JS
(cd "$P" && zip -q -6 -r "$A/runtime-3.3.zip" . -x '*.map')
(cd "$A" && sha256sum runtime-3.3.zip > runtime-3.3.sha256)
cd "$HOME/lh-apk"
gh release upload runtime "$A/runtime-3.3.zip" "$A/runtime-3.3.sha256" --clobber
printf 'PACKAGE_AND_UPLOAD_OK\n'
