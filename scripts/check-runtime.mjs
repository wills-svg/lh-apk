import assert from 'node:assert/strict';
import fs from 'node:fs';
const base = 'http://127.0.0.1:3783';
async function req(route, options={}) {
 const start=performance.now();
 const r=await fetch(base+route,{...options,signal:AbortSignal.timeout(15000),headers:{origin:base,'content-type':'application/json',...options.headers}});
 const text=await r.text();
 console.log(`${options.method||'GET'} ${route} ${r.status} ${Math.round(performance.now()-start)}ms`);
 assert.equal(r.status,200, text.slice(0,500));
 return r.headers.get('content-type')?.includes('application/json') ? JSON.parse(text) : text;
}
await req('/api/settings');
const catalog=await req('/api/models');
assert.equal(catalog.models.length,0,'fresh install must not inherit host keys');
console.log('Fresh catalog has no inherited credentials');
const plugins=await req('/api/plugins');
fs.writeFileSync(process.env.PREFIX+'/tmp/lh-plugins33.json',JSON.stringify(plugins,null,2));
for (const id of ['coding-questions','drawing-pad','flashcards','rich-code-blocks']) {
 assert.ok(plugins.plugins.some(p=>p.id===id));
 for (const enabled of [true,false]) {
  const result=await req('/api/plugins/'+id,{method:'PUT',body:JSON.stringify({enabled})});
  const p=result.plugins.find(p=>p.id===id);
  assert.equal(p?.status,enabled?'active':'disabled',p?.error);
 }
}
const keys=await req('/api/keys');
for(const id of ['free-pi','free-pi-2','fasfas','tokenmax','numes']) assert.ok(keys.providers.some(p=>p.id===id),id+' missing from key settings');
await req('/');
// Fake, non-secret value; never call a provider with it. Test local key save,
// catalog registration, and deletion in the disposable verification data dir.
try {
 await req('/api/keys/TOKENMAX_API_KEY',{method:'PUT',body:JSON.stringify({value:'local-test-not-a-real-key-00000000'})});
 const c=await req('/api/models');
 assert.ok(c.models.some(m=>m.provider==='tokenmax'),'saved provider not selectable');
 assert.ok(fs.existsSync(process.env.PREFIX+'/tmp/lh-fresh-3.3/data/auth.json'),'auth not persisted outside runtime');
 console.log('Saved key immediately enables tokenmax catalog; auth persists outside runtime');
} finally { await req('/api/keys/TOKENMAX_API_KEY',{method:'DELETE'}); }
console.log('RUNTIME CHECKS PASS');
