// Post-build repair for the already-built Webpack artifact. The source uses
// process.getBuiltinModule now; future builds need no replacement.
import fs from 'node:fs';
import path from 'node:path';
const root=process.argv[2];
if(!root) throw Error('usage: node fix-plugin-loader.mjs <standalone-root>');
const dir=path.join(root,'.next/server/chunks');
let count=0;
for(const f of fs.readdirSync(dir).filter(f=>f.endsWith('.js'))){
 const name=path.join(dir,f), text=fs.readFileSync(name,'utf8');
 const old='const nativeRequire = /* createRequire() */ undefined;';
 if(text.includes(old)){
  fs.writeFileSync(name,text.replaceAll(old,'const nativeRequire = process.getBuiltinModule("module").createRequire(sidecar);'));
  count++;
 }
}
console.log('Plugin-loader artifacts repaired:',count);
