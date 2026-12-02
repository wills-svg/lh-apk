/**
 * Explain It Back — frontend. A sidebar view: pick propositions, explain in
 * your own words, read a proposition-by-proposition verdict, confirm a rating.
 * Typographic and monochrome, like the rest of LearnHarness.
 */
const el = (tag, className, text) => { const n = document.createElement(tag); if (className) n.className = className; if (text !== undefined) n.textContent = text; return n; };
const message = (e) => e instanceof Error ? e.message : String(e);
const uuid = () => crypto.randomUUID();
const icon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 10h8M8 14h5"/><path d="M21 12a8 8 0 0 1-11.4 7.2L4 21l1.9-4.6A8 8 0 1 1 21 12z"/></svg>';
const RATINGS = [[1, 'Again'], [2, 'Hard'], [3, 'Good'], [4, 'Easy']];
const VERDICT_LABEL = { covered: 'Covered', partial: 'Partial', missing: 'Missing', wrong: 'Wrong' };

export function activate(ctx) {
  for (const c of ['mountMarkdown', 'mountKnowledgePicker', 'openSurface']) if (typeof ctx.ui?.[c] !== 'function') throw new Error(`Explain It Back requires a newer LearnHarness host with ctx.ui.${c}.`);
  let snapshot = null, refreshing = null, again = false;
  const observers = new Set(), registrations = [];
  const publish = v => { if (!v || ctx.signal.aborted || (snapshot && v.revision < snapshot.revision)) return; snapshot = v; for (const o of observers) o(v); };
  const report = e => { for (const o of observers) o(null, message(e)); };
  const refresh = () => {
    if (!observers.size || ctx.signal.aborted) return Promise.resolve();
    if (refreshing) { again = true; return refreshing; }
    refreshing = (async () => { do { again = false; try { const s = await ctx.call('get-state'); if (observers.size) publish(s); } catch (e) { if (observers.size) report(e); } } while (again && observers.size && !ctx.signal.aborted); })().finally(() => { refreshing = null; });
    return refreshing;
  };
  const observe = (fn, signal) => { observers.add(fn); signal.addEventListener('abort', () => observers.delete(fn), { once: true }); if (snapshot) fn(snapshot); void refresh(); };
  function widget(handle, signal) { if (signal.aborted) handle.dispose(); else signal.addEventListener('abort', () => handle.dispose(), { once: true }); return handle; }
  function button(parent, label, action, signal, options = {}) {
    const slot = el('span', 'eib-button'); parent.append(slot);
    let pending = false, disabled = !!options.disabled;
    const h = widget(ctx.ui.mountButton(slot, { label, size: 'sm', variant: 'outline', ...options, onClick: async () => { if (pending || signal.aborted || disabled) return; pending = true; h.update({ disabled: true }); try { await action(); } finally { pending = false; if (!signal.aborted) h.update({ disabled }); } } }, { signal }), signal);
    return { update(p) { if (Object.hasOwn(p, 'disabled')) disabled = p.disabled; h.update({ ...p, disabled: pending || disabled }); }, dispose: () => h.dispose() };
  }
  function markdown(parent, text, signal) { const slot = el('div', 'eib-markdown'); parent.append(slot); return widget(ctx.ui.mountMarkdown(slot, { text: text || '' }, { signal }), signal); }
  function field(parent, label, value, type = 'text') {
    const w = el('label', 'eib-field'), input = el(type === 'textarea' ? 'textarea' : 'input', 'eib-input');
    if (type !== 'textarea') input.type = type;
    input.value = String(value ?? ''); w.append(el('span', 'eib-label', label), input); parent.append(w); return input;
  }
  function lifetime(...parents) { const c = new AbortController(); const a = () => c.abort(); for (const p of parents) { if (p.aborted) a(); else p.addEventListener('abort', a, { once: true }); } return c; }

  registrations.push(ctx.registerView({ id: 'home', title: 'Explain It Back', icon, mount(container, hostSignal) { mountHome(container, hostSignal); } }));
  registrations.push(ctx.registerAction({ id: 'open', name: 'Explain It Back', icon, run: () => ctx.app.openView('home') }));
  registrations.push(ctx.placeAction({ id: 'open-sidebar', actionId: 'open', location: 'sidebar' }));
  registrations.push(ctx.onNotification(e => { if (e.pluginId === ctx.manifest.id) void refresh(); }));
  ctx.onAppEvent?.(() => { void refresh(); });

  function mountHome(container, hostSignal) {
    const signal = lifetime(hostSignal, ctx.signal).signal;
    const root = el('div', 'eib-root eib-home'), error = el('p', 'eib-error'); error.setAttribute('role', 'alert');
    const showError = t => { if (!signal.aborted) error.textContent = t; };
    const guarded = a => async () => { try { await a(); } catch (e) { showError(message(e)); } };
    const pickerSlot = el('div', 'eib-picker');
    let ids = [], explainBtn = null;
    const picker = widget(ctx.ui.mountKnowledgePicker(pickerSlot, { value: ids, onChange: v => { ids = [...v]; picker.update({ value: ids }); write.disabled = !ids.length; explainBtn?.update({ disabled: !ids.length }); } }, { signal }), signal);
    // Composer
    const composer = el('section', 'eib-panel'), write = el('textarea', 'eib-input eib-write');
    write.rows = 7; write.placeholder = 'Explain it as if teaching someone. Use your own words, examples, analogies — then see what the graph says you missed.';
    write.setAttribute('aria-label', 'Your explanation'); write.disabled = true;
    const composerActions = el('div', 'eib-actions'), status = el('span', 'eib-muted');
    explainBtn = button(composerActions, 'Explain', guarded(async () => {
      if (!write.value.trim()) throw new Error('Write your explanation first.');
      const r = await ctx.call('grade', { propositionIds: ids, text: write.value, requestId: uuid() });
      publish(r.state); write.value = '';
    }), signal, { disabled: true, variant: 'default' });
    composer.append(el('h3', 'eib-heading', 'Explain a set of propositions'), pickerSlot, write, composerActions); composerActions.append(status);
    root.append(composer, error);
    // Current attempt + history
    const current = el('section', 'eib-panel eib-current'), history = el('section', 'eib-panel');
    const historyList = el('div', 'eib-history');
    history.append(el('h3', 'eib-heading', 'History'), historyList);
    root.append(current, history);
    container.append(root);

    // Attempts are not in get-state (they live per attempt); load the latest ones via get-attempt on demand.
    // Simpler: the state carries a compact attempt list for the view.
    observe(state => {
      if (!state) return;
      const list = state.attempts ?? [];
      historyList.replaceChildren();
      for (const a of list.slice(0, 20)) {
        const row = el('div', 'eib-attempt');
        const when = new Date(a.at).toLocaleString();
        const name = state.sets.find(t => t.id === a.setId)?.name || 'Unnamed set';
        row.append(el('span', 'eib-muted', `${when} · ${name}`));
        if (a.status === 'grading') row.append(el('span', 'eib-muted', ' · grading…'));
        else if (a.status === 'failed') row.append(el('span', 'eib-error', ` · ${a.error || 'failed'}`));
        else if (a.result) {
          const verdicts = a.result.propositions.map(p => VERDICT_LABEL[p.verdict] ?? p.verdict).join(', ');
          row.append(el('span', 'eib-muted', ` · ${verdicts}${a.rating ? ` · rated ${RATINGS.find(r => r[0] === a.rating)?.[1]}` : ''}`));
          const open = button(row, 'Open', () => { renderAttempt(state, a); }, signal, { variant: 'ghost' });
          row.append(el('span', 'eib-spacer'));
        }
        historyList.append(row);
      }
      if (!list.length) historyList.append(el('p', 'eib-muted', 'Your graded explanations will appear here.'));
      // Show the newest graded-but-unrated attempt inline, else the newest attempt.
      const unrated = list.find(a => a.status === 'graded' && !a.rating);
      renderAttempt(state, unrated ?? list.find(a => a.status !== 'grading'));
    }, signal);
  }

  function renderAttempt(state, a) {
    const current = document.querySelector('.eib-current'); if (!current) return;
    const signal = ctx.signal;
    current.replaceChildren();
    if (!a) return;
    const name = state.sets.find(t => t.id === a.setId)?.name || 'Explanation';
    current.append(el('h3', 'eib-heading', name));
    if (a.status === 'grading') { current.append(el('p', 'eib-muted', 'Grading against the graph…')); return; }
    if (a.status === 'failed') { const p = el('p', 'eib-error', a.error || 'Grading failed. Try again.'); p.setAttribute('role', 'alert'); current.append(p); return; }
    // The explanation
    const mine = el('details', 'eib-mine'); mine.append(el('summary', 'eib-muted', 'Your explanation')); const body = el('div', 'eib-markdown'); mine.append(body); current.append(mine);
    widget(ctx.ui.mountMarkdown(body, { text: a.text }, { signal }), signal);
    // Verdicts
    const list = el('dl', 'eib-verdicts');
    const byId = new Map(state.sets.find(t => t.id === a.setId)?.propositionIds.map(id => [id, id]));
    for (const p of a.result.propositions) {
      const v = el('div', `eib-verdict eib-${p.verdict}`);
      v.append(el('dt', 'eib-verdict-name', VERDICT_LABEL[p.verdict] ?? p.verdict));
      const dd = el('dd', 'eib-verdict-note'); v.append(dd);
      if (p.note) dd.textContent = p.note;
      list.append(v);
    }
    current.append(list);
    const fb = el('div', 'eib-markdown eib-feedback'); current.append(fb);
    widget(ctx.ui.mountMarkdown(fb, { text: a.result.feedback }, { signal }), signal);
    if (a.rating) { current.append(el('p', 'eib-muted', `Rated: ${RATINGS.find(r => r[0] === a.rating)?.[1]}`)); return; }
    // Rating
    current.append(el('p', 'eib-muted', 'How well did you explain it?'));
    const actions = el('div', 'eib-actions');
    for (const [value, label] of RATINGS) {
      actions.append(button(actions, label, guarded(async () => { const r = await ctx.call('rate', { attemptId: a.id, rating: value }); publish(r); }), signal, { variant: value >= 3 ? 'default' : 'outline' }));
    }
    current.append(actions);
  }

  return () => { for (const u of registrations) { try { u(); } catch {} } registrations.length = 0; };
}
