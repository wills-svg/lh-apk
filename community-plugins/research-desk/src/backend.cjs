/**
 * Research Desk — backend.
 *
 * A literature workbench for learners: search scholarly indexes, enrich a
 * record, keep a library, cite it, and ask a research assistant — all from
 * sources that work WITHOUT an API key. Everything that costs nothing is
 * preferred; nothing requires a key except Perplexity (optional).
 *
 * Sources (all measured keyless on the device, 2026-12-03):
 *  - OpenAlex      search: DOI, title, year, citations, venue, OA link, abstract (inverted index)   ~1.5 s
 *  - Semantic Sch. details/TLDR/PDF/citation contexts (search is rate-limited without a key)       ~0.5 s
 *  - Crossref      BibTeX for a DOI (doi.org content negotiation)                                     ~0.9 s
 *  - arXiv         preprints (Atom)                                                                   ~0.6 s
 *  - Perplexity    optional; the learner's own free-account session cookie (web / scholar focus)
 *
 * Data: <dataDirectory>/state.json — settings + library (saved papers, notes, tags).
 * Network: Node's global fetch (the host gives plugin backends no HTTP API).
 */
'use strict';
const { randomUUID, createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const fail = (message) => { throw new Error(message); };
const requiredText = (value, label) => { if (typeof value !== 'string' || !value.trim()) fail(`${label} must not be blank.`); return value.trim(); };
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const UA = 'LearnHarnessAndroid/1 research-desk/0.1 (mailto:research-desk@example.invalid)';
const S2 = 'https://api.semanticscholar.org/graph/v1';
const sleep = (ms, signal) => new Promise((resolve, reject) => { const t = setTimeout(resolve, ms); signal?.addEventListener('abort', () => { clearTimeout(t); reject(Object.assign(new Error('Cancelled.'), { name: 'AbortError' })); }, { once: true }); });

async function get(url, { accept = 'application/json', timeoutMs = 20000, headers = {}, signal, retry429 = 0 } = {}) {
  const { fetchFn = fetch } = get;
  const timer = AbortSignal.timeout(timeoutMs);
  for (let attempt = 0; ; attempt++) {
    let res;
    try { res = await fetchFn(url, { headers: { 'user-agent': UA, accept, ...headers }, signal: signal ? AbortSignal.any([signal, timer]) : timer }); }
    catch (e) { if (signal?.aborted) throw e; fail(`Could not reach ${new URL(url).host}: ${e.message}`); }
    if (res.status === 429 && attempt < retry429) { await sleep(1200 * (attempt + 1), signal); continue; }
    return res;
  }
}

const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const doiOf = (v) => {
  const raw = String(v ?? '').trim(); if (!raw) return null;
  // Strip a doi.org URL's query/fragment before matching; keep DOIs with ( ) ; : . - _ and unicode letters.
  const m = /^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:)?(10\.\d{4,9}\/[^\s?#]+)/i.exec(raw);
  return m ? m[1].replace(/[.,;)]+$/, '') : null;
};
const doiUrl = (doi) => (doi ? `https://doi.org/${doi}` : null);
/** OpenAlex stores abstracts as word → positions. */
function invertAbstract(index) {
  if (!index || typeof index !== 'object') return '';
  const words = [];
  for (const [word, positions] of Object.entries(index)) if (Array.isArray(positions)) for (const p of positions) words[p] = word;
  return words.filter(Boolean).join(' ');
}
const s2Fields = 'title,abstract,tldr,citationCount,influentialCitationCount,openAccessPdf,year,venue,externalIds,authors';

// ── OpenAlex ────────────────────────────────────────────────────────────────
/** OpenAlex: anonymous pool is 1000 credits/day per IP (10 per search). A free key
 *  (instant from openalex.org) raises it; the polite-pool mailto is the fallback. */
const openAlexHeaders = (settings) => { const h = { 'user-agent': UA }; if (settings?.openAlexKey) h.authorization = 'Bearer ' + settings.openAlexKey; else if (settings?.openAlexMailto) h['user-agent'] = UA.replace('research-desk@example.invalid', settings.openAlexMailto); return h; };
async function retryAfter(res) { const h = res.headers.get('retry-after'); return h && Number.isFinite(+h) ? ' Retry after ' + Math.ceil(+h / 60) + ' min.' : ''; }
async function openAlexSearch(q, { year = null, sort = 'cited', limit = 10, signal, settings } = {}) {
  const params = new URLSearchParams({ search: q, 'per-page': String(clamp(limit, 1, 25)), select: 'id,doi,title,publication_year,cited_by_count,primary_location,open_access,authorships,type,best_oa_location' });
  if (year) params.set('filter', `publication_year:${year}`);
  if (sort === 'cited') params.set('sort', 'cited_by_count:desc');
  const res = await get(`https://api.openalex.org/works?${params}`, { signal, retry429: 3, timeoutMs: 30000, headers: openAlexHeaders(settings) });
  if (res.status === 429) fail("OpenAlex's free daily allowance for this network is used up (" + await retryAfter(res) + "). arXiv search still works; a free OpenAlex key (Settings) raises the allowance.");
  if (!res.ok) fail(`OpenAlex search failed (${res.status}).`);
  const body = await res.json();
  return (body.results ?? []).map(fromOpenAlex).filter(p => p.title);
}
function fromOpenAlex(w) {
  const doi = doiOf(w.doi) || (w.id?.startsWith('https://openalex.org/W') ? null : null);
  return {
    source: 'openalex', openalex: w.id?.split('/').pop() ?? null, doi, url: doiUrl(doi) || w.id || null,
    title: clean(w.title), year: w.publication_year ?? null, citations: w.cited_by_count ?? 0,
    venue: clean(w.primary_location?.source?.display_name), authors: (w.authorships ?? []).slice(0, 6).map(a => clean(a.author?.display_name)).filter(Boolean),
    oa: w.open_access?.is_oa ? (w.best_oa_location?.pdf_url || w.best_oa_location?.landing_page_url || null) : null, type: w.type ?? null,
  };
}
async function openAlexAbstract(openalex, signal, settings) {
  if (!openalex) return '';
  const res = await get(`https://api.openalex.org/works/${openalex}?select=abstract_inverted_index`, { signal, headers: openAlexHeaders(settings) });
  if (!res.ok) return '';
  return invertAbstract((await res.json()).abstract_inverted_index);
}

// ── Semantic Scholar (keyless: details / citations; search needs a key) ─────
async function s2Paper(id, signal) {
  let res;
  for (let attempt = 0; attempt < 4; attempt++) {
    res = await get(`${S2}/paper/${encodeURIComponent(id)}?fields=${s2Fields}`, { signal });
    if (res.status !== 429) break;
    await sleep(1500 * (attempt + 1), signal);
  }
  if (res.status === 429) fail('Semantic Scholar is rate-limiting this device (no API key). Try again in a minute; OpenAlex details are still available.');
  if (res.status === 404) return null;
  if (!res.ok) fail(`Semantic Scholar lookup failed (${res.status}).`);
  const p = await res.json();
  return { s2: p.paperId, title: p.title, abstract: p.abstract || '', tldr: p.tldr?.text || '', citations: p.citationCount ?? null, influential: p.influentialCitationCount ?? null, pdf: p.openAccessPdf?.url || null, year: p.year, venue: p.venue || '', authors: (p.authors ?? []).map(a => a.name).filter(Boolean), externalIds: p.externalIds ?? {} };
}
async function s2Citations(s2, { limit = 8, signal } = {}) {
  const res = await get(`${S2}/paper/${s2}/citations?fields=title,year,contexts,intents,isInfluential&limit=${clamp(limit, 1, 50)}`, { signal, retry429: 2 });
  if (!res.ok) return [];
  return ((await res.json()).data ?? []).map(c => ({ title: c.citingPaper?.title, year: c.citingPaper?.year, contexts: c.contexts ?? [], influential: !!c.isInfluential }));
}
async function s2References(s2, { limit = 8, signal } = {}) {
  const res = await get(`${S2}/paper/${s2}/references?fields=title,year,externalIds,citationCount&limit=${clamp(limit, 1, 50)}`, { signal, retry429: 2 });
  if (!res.ok) return [];
  return ((await res.json()).data ?? []).map(r => ({ title: r.citedPaper?.title, year: r.citedPaper?.year, doi: r.citedPaper?.externalIds?.DOI || null, citations: r.citedPaper?.citationCount ?? null }));
}

// ── arXiv / Crossref ───────────────────────────────────────────────────────
async function arxivSearch(q, { limit = 8, signal } = {}) {
  const res = await get(`https://export.arxiv.org/api/query?${new URLSearchParams({ search_query: `all:${q}`, max_results: String(clamp(limit, 1, 25)), sortBy: 'relevance' })}`, { accept: 'application/atom+xml', signal });
  if (!res.ok) fail(`arXiv search failed (${res.status}).`);
  const xml = await res.text();
  const out = [];
  for (const entry of xml.split('<entry>').slice(1)) {
    const pick = (tag) => clean((new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`).exec(entry) || [])[1]?.replace(/<[^>]+>/g, ''));
    const id = (/<id>http:\/\/arxiv\.org\/abs\/([^<]+)<\/id>/.exec(entry) || [])[1];
    if (!id) continue;
    out.push({ source: 'arxiv', arxiv: id, doi: null, url: `https://arxiv.org/abs/${id}`, title: pick('title'), year: (pick('published') || '').slice(0, 4) || null, citations: null, venue: 'arXiv', authors: [...entry.matchAll(/<name>([^<]+)<\/name>/g)].map(m => clean(m[1])).slice(0, 6), oa: `https://arxiv.org/pdf/${id}`, abstract: pick('summary'), type: 'preprint' });
  }
  return out;
}
async function crossrefBibtex(doi, signal) {
  const url = `https://api.crossref.org/works/${encodeURIComponent(doi)}/transform/application/x-bibtex`;
  const res = await get(url, { accept: 'application/x-bibtex', signal });
  if (res.ok) return cleanBibtex(await res.text());
  if (res.status !== 404) fail(`Crossref BibTeX failed (${res.status}).`);
  // Some DOIs (e.g. APA, Springer) are only served through doi.org content negotiation.
  const alt = await get(`https://doi.org/${doi}`, { accept: 'application/x-bibtex', signal, timeoutMs: 15000 });
  const text = await alt.text();
  return alt.ok && /^@\w+\{/.test(text.trim()) ? cleanBibtex(text) : null;
}
const cleanBibtex = (b) => b.replace(/\s+/g, ' ').replace(/&amp;/g, '&').replace(/@(\w+)\{\s*([^,\s]+)\s*,\s*/, '@$1{$2,\n  ').replace(/,\s*(?=\w+=)/g, ',\n  ').replace(/\}\s*$/, '\n}\n').trim() + '\n';

// ── Perplexity (optional: free-account session cookie) ──────────────────────
const PPLX_BASE = 'https://www.perplexity.ai';
function normalizeSession(raw) {
  const v = String(raw ?? '').trim().replace(/^cookie:\s*/i, '');
  const m = /(__Secure-(?:pplx\.session\.[0-9a-f-]{36}|next-auth\.session-token)=[^\s;]{40,})/.exec(v);
  return m ? m[1] : (v && !/\s/.test(v) && v.includes('=') ? v : '');
}
function buildAskPayload(query, o, uuid) {
  const params = { version: '2.18', source: 'default', mode: 'thread', conversation_session_id: uuid(), previous_thread_id: o.followUp?.backendUuid ?? null, use_serp: false, search_focus: Array.isArray(o.focus) ? o.focus.join(' ') : o.focus || 'web', localhost: 'true', response_language: 'en-US', search_provider: 'internal', search_recency_filter: o.recency ?? null, should_ask_followup: true, citations: { mode: 'auto' } };
  const queryStr = o.model ? { content: query, search_model: o.model } : { content: query };
  return { params, query_str: JSON.stringify(queryStr), backend_uuid: o.followUp?.backendUuid ?? uuid(), read_write_token: o.followUp?.readWriteToken ?? null, referrer_url: '', ...o };
}
function parseAskStream(text) {
  const answer = { text: '', sources: [], backendUuid: null, readWriteToken: null };
  for (const line of text.split('\n')) {
    if (!line.startsWith('data:')) continue;
    let payload; try { payload = JSON.parse(line.slice(5).trim()); } catch { continue; }
    if (payload?.backend_uuid) answer.backendUuid = payload.backend_uuid;
    if (payload?.read_write_token) answer.readWriteToken = payload.read_write_token;
    if (payload?.text) answer.text += payload.text;
    if (Array.isArray(payload?.web_results)) answer.sources = payload.web_results.map(r => ({ title: r.title, url: r.url, snippet: r.snippet || '' }));
    if (payload?.final && Array.isArray(payload.final)) { const meta = payload.final.find(x => x?.web_results); if (meta?.web_results) answer.sources = meta.web_results.map(r => ({ title: r.title, url: r.url, snippet: r.snippet || '' })); }
  }
  answer.text = answer.text.replace(/\[\d+\]/g, m => m).trim();
  return answer;
}
async function perplexityAsk(session, query, o = {}, signal) {
  const cookie = normalizeSession(session); if (!cookie) fail('No Perplexity session saved.');
  const uuid = () => randomUUID();
  const res = await fetch(`${PPLX_BASE}/rest/sse/perplexity_ask`, { method: 'POST', headers: { 'user-agent': 'Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36', 'content-type': 'application/json', origin: PPLX_BASE, referer: `${PPLX_BASE}/`, cookie, 'accept-language': 'en-US,en;q=0.9' }, body: JSON.stringify(buildAskPayload(query, { focus: 'web', model: 'turbo', ...o }, uuid)), signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(90000)]) : AbortSignal.timeout(90000) });
  if (!res.ok) fail(`Perplexity request failed (${res.status}).`);
  const answer = parseAskStream(await res.text());
  if (!answer.text) fail(answer.sources.length ? 'Perplexity returned sources but no answer.' : 'Perplexity returned no answer. The session may have expired — sign in again and paste a new cookie.');
  if (/sign up and repeat your request/i.test(answer.text)) fail('The Perplexity session is signed out. Paste a current session cookie.');
  return answer;
}

// ── agent-visible helper: markdown for a paper ─────────────────────────────
const fmtAuthors = (a, n = 3) => (!a.length ? '' : a.length > n ? `${a.slice(0, n).join(', ')} et al.` : a.join(', '));
function paperMarkdown(p) {
  const parts = [`**${p.title}**`];
  const meta = [fmtAuthors(p.authors), p.year, p.venue].filter(Boolean).join(' · ');
  if (meta) parts.push(meta);
  if (p.doi) parts.push(`DOI: ${doiUrl(p.doi)}`);
  if (p.citations != null) parts.push(`Cited by ${p.citations}`);
  if (p.abstract) parts.push(`\n${p.abstract}`);
  if (p.tldr) parts.push(`\nTL;DR: ${p.tldr}`);
  if (p.pdf || p.oa) parts.push(`\nOpen access: ${p.pdf || p.oa}`);
  return parts.join('\n');
}

// ── settings / store ───────────────────────────────────────────────────────
function validateSettings(patch, old) {
  const allowed = new Set(['perplexitySession', 'defaultLimit', 'openAlexMailto', 'openAlexKey']);
  for (const key of Object.keys(patch)) if (!allowed.has(key)) fail(`Unsupported setting: ${key}`);
  const s = { ...old, ...patch };
  s.perplexitySession = normalizeSession(s.perplexitySession);
  if (!Number.isInteger(s.defaultLimit) || s.defaultLimit < 3 || s.defaultLimit > 25) fail('Results per search must be 3–25.');
  s.openAlexKey = clean(s.openAlexKey);
  s.openAlexMailto = clean(s.openAlexMailto);
  if (s.openAlexMailto && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s.openAlexMailto)) fail('OpenAlex contact email is invalid.');
  return s;
}
const defaults = () => ({ perplexitySession: '', defaultLimit: 10, openAlexMailto: '', openAlexKey: '' });
const emptyState = () => ({ version: 1, revision: 0, settings: defaults(), library: {} });
function openStore(directory) {
  const file = path.join(directory, 'state.json');
  let state;
  try { const raw = JSON.parse(fs.readFileSync(file, 'utf8')); state = { ...emptyState(), ...raw, settings: { ...defaults(), ...raw.settings }, library: { ...(raw.library ?? {}) } }; }
  catch { state = emptyState(); }
  fs.mkdirSync(directory, { recursive: true });
  const save = () => { fs.writeFileSync(file, JSON.stringify(state)); return state; };
  const keyOf = (p) => (p.doi ? `doi:${p.doi.toLowerCase()}` : p.openalex ? `oa:${p.openalex}` : p.arxiv ? `arxiv:${p.arxiv}` : null);
  return {
    get: () => state, keyOf,
    change(update) { const next = structuredClone(state); update(next); next.revision = state.revision + 1; state = next; return save(); },
  };
}

async function enrich(paper, s, { signal, withCitations = false } = {}) {
  const id = paper.doi ? `DOI:${paper.doi}` : paper.s2 ? paper.paperId : null;
  const out = { ...paper, s2: paper.s2 || null };
  if (id) { try { const d = await s2Paper(id, signal); if (d) Object.assign(out, { s2: d.s2, abstract: out.abstract || d.abstract, tldr: d.tldr, s2Citations: d.citations, pdf: out.pdf || d.pdf, authors: out.authors.length ? out.authors : d.authors, externalIds: d.externalIds }); } catch (e) { if (signal?.aborted) throw e; out.s2Error = e.message; } }
  if (!out.abstract && out.openalex) { try { out.abstract = await openAlexAbstract(out.openalex, signal, s.settings); } catch (e) { if (signal?.aborted) throw e; } }
  if (out.arxiv && !out.abstract) { /* arXiv search already carries it */ }
  if (withCitations && out.s2) { try { out.citing = await s2Citations(out.s2, { signal }); out.references = await s2References(out.s2, { signal }); } catch (e) { if (signal?.aborted) throw e; out.citationsError = e.message; } }
  out.citing ??= []; out.references ??= [];
  if (out.doi && !out.bibtex) { try { out.bibtex = await crossrefBibtex(out.doi, signal); } catch (e) { if (signal?.aborted) throw e; } }
  return out;
}

function activate(ctx) {
  const store = openStore(ctx.dataDirectory);
  let disposed = false;
  const alive = () => { if (disposed || ctx.signal.aborted) fail('Research Desk is disabled.'); };
  const notify = () => { if (!disposed && !ctx.signal.aborted) ctx.events.emit('changed'); };
  const change = (update) => { alive(); const s = store.change(update); notify(); return s; };
  const handlers = new Map();
  const register = (name, handler) => { handlers.set(name, handler); ctx.handle(name, (input = {}) => { alive(); if (!input || typeof input !== 'object' || Array.isArray(input)) fail('Invalid operation input.'); return handler(input); }); };

  const view = () => { const s = store.get(); return { revision: s.revision, settings: { ...s.settings, perplexitySession: s.settings.perplexitySession ? '__saved__' : '', openAlexKey: s.settings.openAlexKey ? '__saved__' : '' }, perplexity: !!s.settings.perplexitySession, library: Object.values(s.library) }; };

  register('get-state', () => view());
  register('save-settings', (patch) => { const s = store.get(); change(next => { next.settings = validateSettings(patch, s.settings); for (const k of ['perplexitySession', 'openAlexKey']) if (patch[k] === '__saved__') next.settings[k] = s.settings[k]; }); return view(); });

  register('search', async ({ query, source = 'openalex', year, limit, signal }) => {
    requiredText(query, 'Query'); const n = clamp(Number(limit) || store.get().settings.defaultLimit, 3, 25);
    if (source === 'arxiv') return { papers: await arxivSearch(query, { limit: n, signal }) };
    if (source === 'perplexity') {
      const answer = await perplexityAsk(store.get().settings.perplexitySession, query, { focus: 'scholar', model: 'turbo' }, signal);
      // Perplexity gives leads; OpenAlex turns each lead into a citable record when possible.
      const papers = []; for (const r of answer.sources.slice(0, n)) { const doi = doiOf(r.url); if (doi) { try { const d = await s2Paper(`DOI:${doi}`, signal); papers.push(d ? { source: 's2', doi, url: doiUrl(doi), title: d.title, year: d.year, citations: d.citations, venue: d.venue, authors: d.authors, oa: d.pdf, tldr: d.tldr, abstract: d.abstract } : { source: 'web', doi, url: r.url, title: r.title, year: null, citations: null, venue: '', authors: [], oa: null }); } catch (e) { if (signal?.aborted) throw e; papers.push({ source: 'web', doi, url: r.url, title: r.title, year: null, citations: null, venue: '', authors: [], oa: null }); } } else papers.push({ source: 'web', doi: null, url: r.url, title: r.title, year: null, citations: null, venue: '', authors: [], oa: null, abstract: r.snippet }); }
      return { papers, answer: answer.text };
    }
    return { papers: await openAlexSearch(query, { year: year || null, limit: n, signal, settings: store.get().settings }) };
  });

  register('details', async ({ paper, citations = false, signal }) => {
    if (!paper || typeof paper !== 'object') fail('No paper given.');
    const full = await enrich({ authors: [], ...paper }, store.get(), { signal, withCitations: !!citations });
    return { paper: full, markdown: paperMarkdown(full) };
  });

  register('bibtex', async ({ paper, signal }) => {
    const doi = paper?.doi || doiOf(paper?.url); if (!doi) fail('This paper has no DOI to cite.');
    const key = store.keyOf({ doi });
    const cached = key && store.get().library[key]?.bibtex; if (cached) return { bibtex: cached };
    const bibtex = await crossrefBibtex(doi, signal); if (!bibtex) fail('Crossref has no BibTeX for this DOI.');
    return { bibtex };
  });

  const merge = (a, b) => { for (const k of Object.keys(b)) if (b[k] != null && b[k] !== '' && (a[k] == null || a[k] === '' || Array.isArray(b[k]) && !a[k].length)) a[k] = b[k]; return a; };
  register('library-save', ({ paper }) => {
    const key = store.keyOf(paper); if (!key) fail('Save a paper with a DOI, OpenAlex id or arXiv id.');
    change(s => { s.library[key] = merge(s.library[key] ?? { ...paper, addedAt: Date.now(), notes: '', tags: [] }, { ...paper, notes: s.library[key]?.notes, tags: s.library[key]?.tags }); });
    return { key, ...view() };
  });
  register('library-update', ({ key, patch }) => {
    change(s => { const p = s.library[key] ?? fail('Paper not in the library.'); for (const k of ['notes', 'tags']) if (k in patch) p[k] = k === 'tags' ? [...new Set((patch[k] || []).map(t => clean(t)).filter(Boolean))] : String(patch[k] ?? ''); });
    return view();
  });
  register('library-remove', ({ key }) => { change(s => { delete s.library[key]; }); return view(); });
  register('export-library', () => ({ count: Object.keys(store.get().library).length, bibtex: Object.values(store.get().library).map(p => p.bibtex).filter(Boolean).join('\n') }));

  register('ask', async ({ query, focus = 'web', model = 'turbo', recency, followUp, signal }) => {
    requiredText(query, 'Question');
    const answer = await perplexityAsk(store.get().settings.perplexitySession, query, { focus, model, recency, followUp }, signal);
    return answer;
  });

  // ── agent tools (researcher / teacher / practice) ──────────────────────────
  const text = (v) => ({ content: [{ type: 'text', text: String(v) }], details: {} });
  if (typeof ctx.registerTools === 'function') ctx.cleanup(ctx.registerTools({
    agents: ['researcher', 'teacher', 'practice'],
    create: () => [{
      name: 'paper_search', label: 'Search papers',
      description: 'Search scholarly literature (OpenAlex; keyless) or arXiv preprints. Returns titles, years, venues, DOIs, citation counts and open-access links. Use before web_search for academic questions.',
      parameters: { type: 'object', required: ['query'], properties: { query: { type: 'string', description: 'Topic, question or title keywords' }, year: { type: 'integer', description: 'Restrict to publication year' }, source: { type: 'string', enum: ['openalex', 'arxiv'], description: 'Default openalex' }, limit: { type: 'integer', minimum: 3, maximum: 25 } } },
      async execute(_id, input, signal) { try { const r = await handlers.get('search')({ ...input, signal }); return text(r.papers.map(p => `- ${p.title} (${p.year ?? 'n.d.'})${p.venue ? ` — ${p.venue}` : ''}${p.citations != null ? `, cited by ${p.citations}` : ''}${p.doi ? ` doi:${p.doi}` : p.arxiv ? ` arxiv:${p.arxiv}` : ''}${p.oa ? ' [open access]' : ''}`).join('\n') || 'No results.'); } catch (e) { return { ...text(e.message), isError: true }; } },
    }, {
      name: 'paper_details', label: 'Paper details',
      description: 'Fetch abstract, TLDR, authors, open-access PDF link, BibTeX (if DOI) and optionally citing papers with context, for one paper. Cite DOIs, never memory.',
      parameters: { type: 'object', required: ['doi'], properties: { doi: { type: 'string' }, arxiv: { type: 'string' }, citations: { type: 'boolean', description: 'Include citing papers and reference list' } } },
      async execute(_id, input, signal) { try { const paper = await handlers.get('details')({ paper: { doi: input.doi, arxiv: input.arxiv }, citations: !!input.citations, signal }); return text(paper.markdown + (paper.paper.bibtex ? `\n\nBibTeX:\n${paper.paper.bibtex}` : '') + (paper.paper.citing?.length ? `\n\nCited by: ${paper.paper.citing.map(c => `${c.title} (${c.year})`).join('; ')}` : '')); } catch (e) { return { ...text(e.message), isError: true }; } },
    }, {
      name: 'cite', label: 'BibTeX',
      description: 'BibTeX for a DOI via Crossref. Returns the entry text.',
      parameters: { type: 'object', required: ['doi'], properties: { doi: { type: 'string' } } },
      async execute(_id, input, signal) { try { const r = await handlers.get('bibtex')({ paper: { doi: input.doi }, signal }); return text(r.bibtex); } catch (e) { return { ...text(e.message), isError: true }; } },
    }],
  }));
  if (typeof ctx.registerInstructions === 'function') ctx.cleanup(ctx.registerInstructions({ agents: ['researcher'], text: 'For academic questions, start with paper_search (OpenAlex) and confirm each paper with paper_details; cite DOIs from those results, never from memory. Use cite for BibTeX. Perplexity (perplexity_ask) gives leads, not sources: verify them before citing.' }));

  ctx.cleanup(() => { disposed = true; });
}

module.exports = { activate, validateSettings, normalizeSession, buildAskPayload, parseAskStream, invertAbstract, doiOf, cleanBibtex, paperMarkdown, fromOpenAlex, enrich, openAlexSearch, arxivSearch, crossrefBibtex, s2Paper, s2Citations, perplexityAsk };
