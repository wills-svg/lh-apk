// Frontend smoke: bundle main.js, mount it in a DOM with a fake host context whose
// `call` goes to the real (live) backend. Verifies the view registers, renders,
// searches, opens a paper and saves to the library. Usage: node scripts/ui-smoke.mjs
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import os from 'node:os';
import path from 'node:path';
const require = createRequire(import.meta.url);
const { parseHTML } = require('linkedom');
const out = path.join(os.tmpdir(), `rd-ui-${process.pid}`);
await build({ entryPoints: [path.join(import.meta.dirname, '../src/backend.cjs')], outfile: path.join(out, 'backend.cjs'), bundle: true, format: 'cjs', platform: 'node', target: 'node22' });
await build({ entryPoints: [path.join(import.meta.dirname, '../src/main.js')], outfile: path.join(out, 'main.js'), bundle: true, format: 'esm', platform: 'browser', target: 'es2022' });
const backend = require(path.join(out, 'backend.cjs'));
const handlers = {}; let lastNotification = null; const notificationListeners = [];
const ctxB = { dataDirectory: path.join(out, 'data'), signal: new AbortController().signal, cleanup() {}, handle(n, h) { handlers[n] = h; }, events: { emit(topic) { lastNotification = { pluginId: 'research-desk', topic }; }, on() {} }, registerTools() { return () => {}; }, registerInstructions() { return () => {} } };
backend.activate(ctxB);
const { document, window } = parseHTML('<html><body><main></main></body></html>');
for (const k of ['document', 'window', 'navigator', 'HTMLElement', 'Node', 'Event', 'KeyboardEvent', 'AbortController', 'crypto', 'URL', 'FormData']) if (!globalThis[k] && (k in window || window[k])) globalThis[k] = window[k];
globalThis.document = document; globalThis.window = window; if (!globalThis.crypto) globalThis.crypto = require('node:crypto').webcrypto;
const flush = () => new Promise(r => setTimeout(r, 30));
const until = async (fn, ms = 20000) => { const t = Date.now(); while (Date.now() - t < ms) { if (fn()) return true; if (lastNotification) { const n = lastNotification; lastNotification = null; for (const l of notificationListeners) l(n); } await flush(); } return false; };
const mounted = { buttons: 0, markdowns: 0 };
const ui = {
  mountButton(slot, options) { mounted.buttons++; const b = document.createElement('button'); b.textContent = options.label; b.disabled = !!options.disabled; b.addEventListener('click', () => options.onClick?.()); slot.append(b); return { update(p) { if ('disabled' in p) b.disabled = p.disabled; if ('label' in p) b.textContent = p.label; }, dispose() { b.remove(); } }; },
  mountMarkdown(slot, { text }) { mounted.markdowns++; const d = document.createElement('div'); d.textContent = text; slot.append(d); return { update({ text }) { d.textContent = text; }, dispose() { d.remove(); } }; },
  mountStandardComposer() { return { update() {}, dispose() {} }; },
};
let view;
const realCall = (op, input) => handlers[op](input ?? {});
const ctxF = { manifest: { id: 'research-desk' }, signal: new AbortController().signal, cleanup() {}, ui,
  registerView(v) { view = v; return () => {}; }, registerAction() { return () => {}; }, placeAction() { return () => {}; }, onNotification(fn) { notificationListeners.push(fn); return () => {}; }, onAppEvent() { return () => {}; },
  app: { openView() {}, openSettings() {} }, call: async (op, input) => { try { return await realCall(op, input); } catch (e) { console.log('  ..  call failed:', op, e.message); throw e; } } };
const ok = (c, m) => console.log(c ? '  ok ' : '  FAIL', m);
const timer = setTimeout(() => { console.error('TIMEOUT'); process.exit(2); }, 90000);
try {
  const mod = await import(pathToFileURL(path.join(out, 'main.js')).href);
  try { mod.activate(ctxF); } catch (e) { console.log('  ..  activate threw:', e.stack.split('\n').slice(0,4).join(' | ')); }
  ok(view && view.id === 'home', `view registered: ${view?.title}`);
  const container = document.querySelector('main');
  const host = new AbortController();
  try { view.mount(container, host.signal); } catch (e) { console.log('  ..  mount threw:', e.stack.split('\n').slice(0,4).join(' | ')); }
  await flush();
  ok(container.querySelector('.rd-root') && container.querySelectorAll('.rd-panel').length === 5, 'renders 5 panels');
  ok(container.querySelector('.rd-error').textContent === '', `no initial error${container.querySelector('.rd-error').textContent ? ' — got: ' + container.querySelector('.rd-error').textContent : ''}`);
  ok([...container.querySelectorAll('button')].some(b => b.textContent === 'Search'), 'Search button present');
  // search via arXiv (OpenAlex may be rate-limited on this IP)
  const sel = container.querySelector('select.rd-select'); for (const o of sel.options) o.selected = o.getAttribute('value') === 'arxiv'; // linkedom: select.value is derived from selected options
  const q = container.querySelector('input[type=search]'); q.value = 'spaced repetition';
  container.querySelector('form.rd-form').dispatchEvent(new window.Event('submit', { cancelable: true })); await until(() => container.querySelector('.rd-result') || container.querySelector('.rd-error').textContent);
  const results = [...container.querySelectorAll('.rd-result')];
  ok(results.length >= 1 && results[0].querySelector('.rd-result-title').textContent.length > 10, `arxiv search rendered ${results.length} results${results.length ? '' : ' — ' + container.querySelector('.rd-error').textContent + ' / status=' + container.querySelector('.rd-actions .rd-muted')?.textContent}`);
  ok(container.querySelector('.rd-error').textContent === '', 'search without error');
  results[0].querySelector('.rd-result-title').click(); const gotPaper = await until(() => container.querySelector('.rd-paper-slot .rd-paper-body .rd-markdown') || container.querySelector('.rd-error').textContent, 45000);
  console.log('  ..  paper details resolved:', gotPaper, 'error=', JSON.stringify(container.querySelector('.rd-error').textContent), 'loading=', JSON.stringify(container.querySelector('.rd-paper-body .rd-muted')?.textContent));
  const paper = container.querySelector('.rd-paper-slot');
  ok(paper && paper.querySelector('.rd-paper-title').textContent.length > 5, `paper opened: ${paper?.querySelector('.rd-paper-title')?.textContent.slice(0, 50)}`);
  ok(paper?.querySelector('.rd-paper-body')?.textContent.includes('arXiv') || (paper?.textContent.length ?? 0) > 200, 'paper body rendered');
  const save = [...paper.querySelectorAll('button')].find(b => b.textContent === 'Save to library');
  console.log('  ..  paper buttons:', [...paper.querySelectorAll('button')].map(b => b.textContent).join(' | '), 'links:', paper.querySelectorAll('a').length);
  save.click(); const saved = await until(() => container.querySelector('.rd-item'), 10000);
  console.log('  ..  saved?', saved, 'libstatus=', JSON.stringify(container.querySelector('.rd-panel:nth-of-type(3) .rd-muted')?.textContent), 'error=', JSON.stringify(container.querySelector('.rd-error').textContent));
  ok(container.querySelectorAll('.rd-item').length === 1 && container.querySelector('.rd-item-title').textContent.length > 5, 'saved to library and listed');
  ok(container.querySelector('.rd-error').textContent === '', 'no error after flow');
  console.log(`  ..  host ui mounts: ${mounted.buttons} buttons, ${mounted.markdowns} markdown`);
  host.abort(); await flush();
  ok(!container.querySelector('.rd-root'), 'view removed on abort');
} catch (e) { console.error('ERR', e.stack); process.exitCode = 1; } finally { clearTimeout(timer); await rm(out, { recursive: true, force: true }); }
