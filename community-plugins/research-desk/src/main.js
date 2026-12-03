/**
 * Research Desk — frontend. A sidebar view: search, read a paper, save it to a
 * library with notes and tags, export BibTeX, and ask Perplexity. Typographic
 * and monochrome, like the rest of LearnHarness.
 */
const el = (tag, className, text) => { const n = document.createElement(tag); if (className) n.className = className; if (text !== undefined) n.textContent = text; return n; };
const message = (e) => e?.message || String(e);
const icon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/><path d="M9 7h7M9 11h5"/></svg>';
const yearOf = (p) => p.year ?? 'n.d.';
const keyOf = (p) => p.doi ? `doi:${p.doi.toLowerCase()}` : p.openalex ? `oa:${p.openalex}` : p.arxiv ? `arxiv:${p.arxiv}` : '';
const host = (u) => { try { return new URL(u).host.replace(/^www\./, ''); } catch { return ''; } };

export function activate(ctx) {
  for (const c of ['mountButton', 'mountMarkdown', 'mountStandardComposer']) if (typeof ctx.ui?.[c] !== 'function') throw new Error(`Research Desk requires a newer LearnHarness host with ctx.ui.${c}.`);
  let snapshot = null, refreshing = null, again = false;
  const observers = new Set();
  const publish = (v) => { if (!v || ctx.signal.aborted || (snapshot && v.revision < snapshot.revision)) return; snapshot = v; for (const o of observers) o(v); };
  const report = (e) => { for (const o of observers) o(null, message(e)); };
  const refresh = () => {
    if (!observers.size || ctx.signal.aborted) return Promise.resolve();
    if (refreshing) { again = true; return refreshing; }
    refreshing = (async () => { do { again = false; try { const s = await ctx.call('get-state'); if (observers.size) publish(s); } catch (e) { if (observers.size) report(e); } } while (again && observers.size && !ctx.signal.aborted); })().finally(() => { refreshing = null; });
    return refreshing;
  };
  const observe = (fn, signal) => { observers.add(fn); signal.addEventListener('abort', () => observers.delete(fn), { once: true }); if (snapshot) fn(snapshot); void refresh(); };
  function widget(handle, signal) { if (signal.aborted) handle.dispose(); else signal.addEventListener('abort', () => handle.dispose(), { once: true }); return handle; }
  function button(parent, label, action, signal, options = {}) {
    const slot = el('span', 'rd-button'); parent.append(slot);
    let pending = false, disabled = !!options.disabled;
    const h = widget(ctx.ui.mountButton(slot, { label, size: 'sm', variant: 'outline', ...options, onClick: async () => { if (pending || signal.aborted || disabled) return; pending = true; h.update({ disabled: true }); try { await action(); } catch (e) { showError(message(e)); } finally { pending = false; if (!signal.aborted) h.update({ disabled }); } } }), signal);
    return { update(p) { if (Object.hasOwn(p, 'disabled')) disabled = p.disabled; h.update({ ...p, disabled: pending || disabled }); }, dispose: () => h.dispose() };
  }
  function markdown(parent, text, signal) { const slot = el('div', 'rd-markdown'); parent.append(slot); return widget(ctx.ui.mountMarkdown(slot, { text: text || '' }, { signal }), signal); }
  let showError = () => {};
  function field(parent, label, value, type = 'text', extra = {}) {
    const w = el('label', 'rd-field'), input = el(type === 'textarea' ? 'textarea' : 'input', 'rd-input');
    if (type !== 'textarea') input.type = type; for (const [k, v] of Object.entries(extra)) input.setAttribute(k, v);
    input.value = String(value ?? ''); w.append(el('span', 'rd-label', label), input); parent.append(w); return input;
  }
  function lifetime(...parents) { const c = new AbortController(); const a = () => c.abort(); for (const p of parents) { if (p.aborted) a(); else p.addEventListener('abort', a, { once: true }); } return c; }

  ctx.registerView({ id: 'home', title: 'Research Desk', icon, mount(container, hostSignal) { mountHome(container, hostSignal); } });
  ctx.registerAction({ id: 'open', name: 'Research Desk', icon, run: () => ctx.app.openView('home') });
  ctx.placeAction({ id: 'open-sidebar', actionId: 'open', location: 'sidebar' });
  ctx.onNotification?.(e => { if (e.pluginId === ctx.manifest.id) void refresh(); });
  ctx.onAppEvent?.(() => { void refresh(); });

  function mountHome(container, hostSignal) {
    const signal = lifetime(hostSignal, ctx.signal).signal;
    const root = el('div', 'rd-root'), error = el('p', 'rd-error'); error.setAttribute('role', 'alert');
    showError = (t) => { if (!signal.aborted) error.textContent = t; };
    const guarded = (a) => async () => { try { await a(); } catch (e) { showError(message(e)); } };
    root.append(error);

    // ── Search ──
    const panel = el('section', 'rd-panel'); const heading = el('h2', 'rd-heading', 'Search scholarly literature'); panel.append(heading);
    const form = el('form', 'rd-form'), q = field(form, 'Question or topic', '', 'search', { placeholder: 'e.g. spaced repetition scheduling FSRS', required: '' });
    q.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); form.requestSubmit?.(); } });
    const row = el('div', 'rd-row'), source = el('select', 'rd-input rd-select');
    for (const [v, l] of [['openalex', 'OpenAlex (all fields)'], ['arxiv', 'arXiv (preprints)'], ['perplexity', 'Perplexity Scholar (needs session)']]) { const o = el('option', '', l); o.setAttribute('value', v); if (v === 'openalex') o.selected = true; source.append(o); }
    const year = el('input', 'rd-input rd-year'); year.type = 'number'; year.placeholder = 'year'; year.min = '1600'; year.max = '2100';
    row.append(el('span', 'rd-label', 'Source'), source, el('span', 'rd-label', 'Year'), year);
    const actions = el('div', 'rd-actions'), status = el('span', 'rd-muted');
    const searchBtn = button(actions, 'Search', () => run(), signal, { variant: 'default' });
    actions.append(status);
    form.append(row, actions); panel.append(form);
    const results = el('ol', 'rd-results'); panel.append(results);
    root.append(panel);

    // ── Paper (details) ──
    const paperPanel = el('section', 'rd-panel rd-paper'); paperPanel.hidden = true;
    root.append(paperPanel);

    // ── Library ──
    const libPanel = el('section', 'rd-panel'); libPanel.append(el('h2', 'rd-heading', 'Library'));
    const libActions = el('div', 'rd-actions'), libStatus = el('span', 'rd-muted');
    libActions.append(libStatus); libPanel.append(libActions);
    const libList = el('ul', 'rd-library'); libPanel.append(libList);
    root.append(libPanel);

    // ── Ask Perplexity ──
    const askPanel = el('section', 'rd-panel'); askPanel.append(el('h2', 'rd-heading', 'Ask (Perplexity, Scholar focus)'), el('p', 'rd-muted', 'Answers are leads, not sources. Each answer lists its sources; verify them above before citing.'));
    const askForm = el('form', 'rd-form'), askInput = field(askForm, 'Question', '', 'text', { placeholder: 'What does recent literature say about …?' });
    const askActions = el('div', 'rd-actions'), askBtn = button(askActions, 'Ask', guarded(ask), signal, { disabled: true });
    const follow = { backendUuid: undefined, readWriteToken: undefined };
    const askOut = el('div', 'rd-answer');
    askForm.append(askActions); askPanel.append(askForm, askOut); root.append(askPanel);

    // ── Settings ──
    const setPanel = el('section', 'rd-panel'); setPanel.append(el('h2', 'rd-heading', 'Settings'));
    const setForm = el('form', 'rd-form'), sess = field(setForm, 'Perplexity session cookie (optional)', '', 'password', { autocomplete: 'off', placeholder: '__Secure-pplx.session.<id>=…' });
    const limit = field(setForm, 'Results per search', 10, 'number', { min: '3', max: '25' });
    const oakey = field(setForm, 'OpenAlex API key (optional, free: openalex.org → Get API key)', '', 'password', { autocomplete: 'off', placeholder: 'Anonymous use allows ~100 searches/day per network' });
    const setActions = el('div', 'rd-actions'), setStatus = el('span', 'rd-muted');
    const saveBtn = button(setActions, 'Save settings', guarded(async () => {
      const patch = { defaultLimit: Number(limit.value), perplexitySession: sess.value || '__saved__', openAlexKey: oakey.value || '__saved__' };
      const s = await ctx.call('save-settings', patch); sess.value = ''; setStatus.textContent = 'Saved.';
    }), signal);
    setActions.append(setStatus); setForm.append(setActions); setPanel.append(setForm); root.append(setPanel);

    observe((s, e) => {
      if (e) { showError(e); return; }
      if (!s) return;
      limit.value = String(s.settings.defaultLimit); oakey.value = '';
      oakey.placeholder = s.settings.openAlexKey ? 'OpenAlex key saved' : oakey.placeholder;
      const on = !!s.perplexity; askBtn.update({ disabled: !on }); setStatus.textContent = on ? 'Perplexity session saved.' : '';
      // Never leave the Perplexity source selected when its session is gone.
      if (!on && source.value === 'perplexity') source.value = 'openalex';
      libStatus.textContent = s.library.length ? `${s.library.length} paper${s.library.length === 1 ? '' : 's'} · ${s.library.filter(p => p.bibtex).length} with BibTeX` : 'No saved papers yet.';
      libList.replaceChildren();
      for (const p of s.library) {
        const li = el('li', 'rd-item'), main = el('div', 'rd-item-main');
        main.append(el('span', 'rd-item-title', p.title), el('span', 'rd-muted', `${yearOf(p)}${p.venue ? ' · ' + p.venue : ''}${p.doi ? ' · ' + p.doi : ''}`));
        if (p.tags?.length) { const tags = el('div', 'rd-tags'); for (const t of p.tags) tags.append(el('span', 'rd-tag', t)); main.append(tags); }
        if (p.notes) main.append(el('p', 'rd-notes', p.notes));
        const bar = el('div', 'rd-actions');
        button(bar, 'Open', async () => openPaper({ ...p }, signal, paperSlot => paperPanel.replaceChildren(paperSlot)), signal);
        if (p.doi) button(bar, 'BibTeX', async () => { const r = await ctx.call('bibtex', { paper: p }); await openPaper({ ...p, bibtex: r.bibtex }, signal, paperSlot => paperPanel.replaceChildren(paperSlot)); }, signal);
        button(bar, 'Notes', async () => {
          const ta = el('textarea', 'rd-input'); ta.value = p.notes || ''; ta.rows = 4; ta.placeholder = 'Why this paper matters for your study';
          const b = el('div', 'rd-actions'); button(b, 'Save note', async () => { await ctx.call('library-update', { key: keyOf(p), patch: { notes: ta.value, tags: tags.value.split(',').map(t => t.trim()).filter(Boolean) } }); void refresh(); }, signal);
          const tags = el('input', 'rd-input'); tags.value = (p.tags || []).join(', '); tags.placeholder = 'tags, comma separated';
          const box = el('div', 'rd-note-box'); box.append(ta, tags, b); main.append(box); ta.focus();
        }, signal);
        button(bar, 'Remove', async () => { await ctx.call('library-remove', { key: keyOf(p) }); void refresh(); }, signal);
        li.append(main, bar); libList.append(li);
      }
    }, signal);

    let lastCitations = false;
    async function openPaper(p, sig, mount) {
      const slot = el('article', 'rd-paper-slot'); mount(slot);
      const title = el('h3', 'rd-paper-title', p.title || 'Loading…'); slot.append(title);
      const meta = el('p', 'rd-muted', [p.authors?.join(', '), yearOf(p), p.venue].filter(Boolean).join(' · ')); slot.append(meta);
      const body = el('div', 'rd-paper-body'); slot.append(body);
      const bar = el('div', 'rd-actions'); slot.append(bar);
      const loading = el('p', 'rd-muted', 'Loading details…'); body.append(loading);
      try {
        const { paper, markdown: md } = await ctx.call('details', { paper: p, citations: lastCitations });
        if (sig.aborted) return;
        title.textContent = paper.title || p.title || 'Untitled'; meta.textContent = [paper.authors?.join(', '), yearOf(paper), paper.venue].filter(Boolean).join(' · ');
        loading.remove(); body.replaceChildren();
        markdown(body, md, sig);
        if (paper.citing?.length || paper.references?.length) {
          const cit = el('details', 'rd-citations'); cit.append(el('summary', '', `Citations (${paper.citing.length}) and references (${paper.references.length})`));
          const cite = el('ul'); for (const c of paper.citing) { const li = el('li', '', `${c.title} (${c.year})${c.influential ? ' · influential' : ''}`); for (const x of c.contexts.slice(0, 2)) li.append(el('blockquote', 'rd-context', x)); cite.append(li); } cit.append(cite);
          const refs = el('ul'); for (const r of paper.references) refs.append(el('li', '', `${r.title} (${r.year})${r.citations != null ? ` · cited by ${r.citations}` : ''}`)); cit.append(refs);
          body.append(cit);
        }
        const bar2 = el('div', 'rd-actions');
        if (paper.oa || paper.pdf) { const a = el('a', 'rd-link', paper.pdf || paper.oa); a.href = paper.pdf || paper.oa; a.target = '_blank'; a.rel = 'noopener'; bar2.append(a); }
        if (paper.doi) { const a = el('a', 'rd-link', `doi:${paper.doi}`); a.href = `https://doi.org/${paper.doi}`; a.target = '_blank'; a.rel = 'noopener'; bar2.append(a); }
        bar2.append(el('span', 'rd-spacer'));
        button(bar2, 'Citations & references', async () => { lastCitations = true; await openPaper(p, sig, mount); }, sig);
        button(bar2, 'Save to library', async () => { await ctx.call('library-save', { paper }); void refresh(); }, sig);
        if (paper.bibtex) { const pre = el('pre', 'rd-bibtex'); pre.textContent = paper.bibtex; const d = el('details', 'rd-bibtex-box'); d.append(el('summary', '', 'BibTeX'), pre); bar2.after(d); }
        bar.replaceWith(bar2);
      } catch (e) { if (!sig.aborted) { loading.textContent = ''; showError(message(e)); } }
    }

    async function run() {
      const query = q.value.trim(); if (!query) { showError('Type a question or topic.'); return; }
      status.textContent = 'Searching…'; results.replaceChildren();
      try {
        const r = await ctx.call('search', { query, source: source.value, year: year.value || undefined });
        if (signal.aborted) return;
        if (r.answer) { const a = el('li', 'rd-answer'); markdown(a, r.answer, signal); results.append(a); }
        status.textContent = `${r.papers.length} result${r.papers.length === 1 ? '' : 's'} from ${source.options[source.selectedIndex]?.textContent ?? source.value}`;
        for (const p of r.papers) {
          const li = el('li', 'rd-result'); const btn = el('button', 'rd-result-title', p.title); btn.type = 'button';
          btn.addEventListener('click', () => void openPaper(p, signal, slot => { paperPanel.replaceChildren(slot); paperPanel.hidden = false; paperPanel.scrollIntoView?.({ block: 'start' }); }).catch(e => showError(message(e))));
          const meta = el('span', 'rd-muted', `${yearOf(p)}${p.venue ? ' · ' + host(p.oa) || p.venue : ''}${p.citations != null ? ` · cited by ${p.citations}` : ''}${p.doi ? ' · ' + p.doi : p.arxiv ? ' · arXiv:' + p.arxiv : ''}`);
          li.append(btn, meta); results.append(li);
        }
      } catch (e) { if (!signal.aborted) showError(message(e)); status.textContent = ''; }
    }
    form.addEventListener('submit', (e) => { e.preventDefault(); void run(); });

    async function ask() {
      const question = askInput.value.trim(); if (!question) return;
      askBtn.update({ disabled: true }); askOut.replaceChildren(el('p', 'rd-muted', 'Asking Perplexity…'));
      try {
        const r = await ctx.call('ask', { query: question, focus: 'scholar', followUp: follow.backendUuid ? follow : undefined });
        if (signal.aborted) return;
        follow.backendUuid = r.backendUuid; follow.readWriteToken = r.readWriteToken;
        askOut.replaceChildren(); markdown(askOut, r.text, signal);
        if (r.sources?.length) { const list = el('ol', 'rd-sources'); list.append(el('li', 'rd-muted rd-sources-title', 'Sources (verify before citing)')); for (const s of r.sources) { const li = el('li'); const a = el('a', 'rd-link', s.title || s.url); a.href = s.url; a.target = '_blank'; a.rel = 'noopener'; li.append(a, s.snippet ? ` — ${s.snippet}` : ''); list.append(li); } askOut.append(list); }
        askInput.value = '';
      } catch (e) { if (!signal.aborted) { askOut.replaceChildren(); showError(message(e)); } }
      finally { if (!signal.aborted) askBtn.update({ disabled: false }); }
    }
    askForm.addEventListener('submit', (e) => { e.preventDefault(); void ask(); });

    container.append(root);
    signal.addEventListener('abort', () => { root.remove(); showError = () => {}; }, { once: true });
  }
}
