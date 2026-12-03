// Smoke test: load the bundled backend exactly as the host would and drive every
// operation against the live (keyless) indexes. Usage: node scripts/smoke.mjs
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
const require = createRequire(import.meta.url);
const out = path.join(os.tmpdir(), `rd-smoke-${process.pid}`);
await build({ entryPoints: [path.join(import.meta.dirname, '../src/backend.cjs')], outfile: path.join(out, 'backend.cjs'), bundle: true, format: 'cjs', platform: 'node', target: 'node22' });
const b = require(path.join(out, 'backend.cjs'));
const handlers = {}, registered = {};
const ctx = { dataDirectory: path.join(out, 'data'), signal: new AbortController().signal, cleanup() {}, handle(n, h) { handlers[n] = h; }, events: { emit() {}, on() {} },
  registerTools(c) { registered.tools = c; return () => {}; }, registerInstructions(c) { registered.instructions = c; return () => {}; } };
b.activate(ctx);
const call = (n, i) => handlers[n](i ?? {});
const ok = (c, m) => console.log(c ? '  ok ' : '  FAIL', m);
const timer = setTimeout(() => { console.error('TIMEOUT'); process.exit(2); }, 100000);
try {
  console.log('tools:', registered.tools.agents.join(','), registered.tools.create({ agent: 'researcher' }).map(t => t.name).join(' '));
  const st = await call('get-state'); ok(st.perplexity === false && st.library.length === 0, 'initial state');
  await call('save-settings', { defaultLimit: 5 }); ok((await call('get-state')).settings.defaultLimit === 5, 'save-settings');
  let s; let openalexDry = false; try { s = await call('search', { query: 'retrieval practice testing effect students' }); ok(s.papers.length >= 3 && s.papers.every(p => p.title && p.doi), `openalex search (${s.papers.length})`); } catch (e) { openalexDry = true; console.log('  ..  openalex unavailable now:', e.message); s = { papers: [{ doi: '10.1145/3065386', title: 'ImageNet classification with deep convolutional neural networks', url: 'https://doi.org/10.1145/3065386', authors: [], year: 2017, citations: null, venue: '', oa: null }] }; }
  const a = await call('search', { query: 'spaced repetition', source: 'arxiv', limit: 3 }); ok(a.papers.length >= 1 && a.papers[0].arxiv && a.papers[0].abstract, `arxiv search (${a.papers.length})`);
  const d = await call('details', { paper: s.papers[0], citations: true }); ok((d.paper.abstract || openalexDry) && d.paper.bibtex && Array.isArray(d.paper.citing), `details: abstract ${(d.paper.abstract || '').length}ch, bibtex ${!!d.paper.bibtex}, s2 ${!!d.paper.s2}, ${d.paper.citing.length} citing, tldr ${!!d.paper.tldr}${d.paper.citationsError ? ' (' + d.paper.citationsError + ')' : ''}`);
  const r = await call('library-save', { paper: d.paper }); ok(r.library.length === 1, 'library-save');
  await call('library-update', { key: r.key, patch: { notes: 'key paper', tags: ['memory', 'study'] } }); ok((await call('get-state')).library[0].tags.join() === 'memory,study', 'library-update notes+tags');
  ok((await call('export-library')).count === 1 && (await call('export-library')).bibtex.includes('@'), 'export-library bibtex');
  ok((await call('bibtex', { paper: d.paper })).bibtex.includes('@'), 'bibtex op');
  const tools = registered.tools.create({ agent: 'researcher' });
  const t1 = await tools[0].execute('id', { query: 'fsrs spaced repetition', limit: 3, ...(openalexDry ? { source: 'arxiv' } : {}) }); ok(!t1.isError && /doi:|arxiv:/.test(t1.content[0].text), `tool paper_search${openalexDry ? ' (arxiv)' : ''}`);
  const t2 = await tools[1].execute('id', { doi: s.papers[0].doi }); ok(!t2.isError && t2.content[0].text.includes('DOI:'), 'tool paper_details');
  const t3 = await tools[2].execute('id', { doi: s.papers[0].doi }); ok(!t3.isError && t3.content[0].text.startsWith('@'), 'tool cite');
  await call('library-remove', { key: r.key }); ok((await call('get-state')).library.length === 0, 'library-remove');
  let threw = false; try { await call('ask', { query: 'x' }); } catch { threw = true; } ok(threw, 'ask without session fails honestly');
} catch (e) { console.error('ERR', e.stack); process.exitCode = 1; } finally { clearTimeout(timer); await rm(out, { recursive: true, force: true }); }
