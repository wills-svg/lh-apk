/**
 * Explain-It-Back (Feynman check) — backend.
 *
 * The learner explains a set of graph propositions in their own words; the
 * model grades that explanation AGAINST THE GRAPH (the propositions are the
 * ground truth), proposition by proposition: covered, partial, missing, or
 * wrong (a stated contradiction). Coverage becomes a rating, the rating drives
 * the same FSRS-6 scheduler Flashcards uses, and a weak explanation brings the
 * set back sooner.
 *
 * Data: <dataDirectory>/state.json — targets keyed by a stable "set" id (a
 * sorted proposition-id list hashed), each with its schedule and attempt
 * history. Settings: retention, dayStart, modelOverride, thinkingOverride.
 * No graph writes, no secrets in the package.
 */
'use strict';
const { randomUUID, createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const scheduler = require('./scheduler.cjs');

const STATE_VERSION = 1;
const fail = (message) => { throw new Error(message); };
const requiredText = (value, label) => { if (typeof value !== 'string' || !value.trim()) fail(`${label} must not be blank.`); return value; };
const setId = (ids) => createHash('sha256').update([...new Set(ids)].sort().join('\n')).digest('hex').slice(0, 20);

const VERDICTS = ['covered', 'partial', 'missing', 'wrong'];
/** Verdict → suggested rating (the learner confirms; this is the default). */
const RATING = { covered: 4, partial: 3, missing: 1, wrong: 1 };

const resultSchema = {
  type: 'object', additionalProperties: false, required: ['propositions', 'feedback'],
  properties: {
    propositions: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['id', 'verdict'], properties: {
      id: { type: 'string', minLength: 1 },
      verdict: { type: 'string', enum: VERDICTS },
      note: { type: 'string', description: 'One sentence: what was missing or wrong, or the key point that was hit.' },
    } } },
    feedback: { type: 'string', description: 'Two or three sentences to the learner: the strongest part, and the one thing to fix next.' },
  },
};
const instructions = `You grade a learner's explanation against reference propositions.

You are given PROPOSITIONS (the ground truth, each with an id) and the learner's EXPLANATION. Compare the explanation with each proposition, one at a time, and only report what the text actually supports.

Verdicts:
- "covered": the explanation states the proposition's point in the learner's own words (wording need not match; meaning must).
- "partial": the direction is right but a condition, qualifier, or key element is missing.
- "missing": the explanation does not address the proposition at all.
- "wrong": the explanation states something that contradicts the proposition. Quote or paraphrase the contradiction in "note".

Rules:
- Judge each proposition independently. Do not infer coverage from topical overlap: an explanation about a neighbouring fact does not cover this one.
- Never penalize informal language, examples, analogies or first-person voice — those are signs of understanding.
- "note" is one sentence, to the learner, about that proposition.
- "feedback" is two or three sentences to the learner: name the strongest part of the explanation, then the single most useful thing to fix or add next. Be direct and kind. Do not restate every verdict.

Return JSON only.`;

function promptFor(propositions, explanation) {
  const lines = propositions.map(p => `[${p.id}] ${p.name ? p.name + ': ' : ''}${p.statement}`).join('\n');
  return `PROPOSITIONS\n${lines}\n\nEXPLANATION\n${explanation.trim()}\n\nGrade each proposition.`;
}

function validateResult(result, context) {
  if (!result || typeof result !== 'object') fail('Grader returned no result.');
  if (!Array.isArray(result.propositions)) fail('Grader returned no propositions.');
  requiredText(result.feedback, 'Feedback');
  const wanted = new Set(context.input.propositions.map(p => p.id));
  const seen = new Set();
  for (const row of result.propositions) {
    if (!wanted.has(row.id)) fail(`Grader returned an unknown proposition: ${row.id}`);
    if (seen.has(row.id)) fail(`Grader repeated proposition ${row.id}.`);
    seen.add(row.id);
    if (!VERDICTS.includes(row.verdict)) fail(`Grader returned an invalid verdict for ${row.id}.`);
  }
  for (const id of wanted) if (!seen.has(id)) fail(`Grader skipped proposition ${id}.`);
}

function defaults() { return { retention: 0.9, dayStart: 4, modelOverride: null, thinkingOverride: undefined }; }

function emptyState() { return { version: STATE_VERSION, revision: 0, settings: defaults(), sets: {}, attempts: [] }; }

function openStore(directory) {
  const file = path.join(directory, 'state.json');
  let state;
  try { const raw = JSON.parse(fs.readFileSync(file, 'utf8')); state = { ...emptyState(), ...raw, settings: { ...defaults(), ...raw.settings } }; }
  catch { state = emptyState(); }
  fs.mkdirSync(directory, { recursive: true });
  const save = () => { fs.writeFileSync(file, JSON.stringify(state)); return state; };
  return {
    get: () => state,
    change(update) { const next = structuredClone(state); update(next); next.revision = state.revision + 1; state = next; return save(); },
  };
}

function validateSettings(patch, old) {
  const allowed = new Set(['retention', 'dayStart', 'modelOverride', 'thinkingOverride']);
  for (const key of Object.keys(patch)) if (!allowed.has(key)) fail(`Unsupported setting: ${key}`);
  const s = { ...old, ...patch };
  if (s.modelOverride === null) delete s.modelOverride;
  if (!Number.isFinite(s.retention) || s.retention < .7 || s.retention > .99) fail('Desired retention must be between 70% and 99%.');
  if (!Number.isInteger(s.dayStart) || s.dayStart < 0 || s.dayStart > 23) fail('Study-day start must be a whole hour from 0 to 23.');
  if (s.modelOverride !== undefined && s.modelOverride !== null && (typeof s.modelOverride !== 'object' || typeof s.modelOverride.provider !== 'string' || typeof s.modelOverride.id !== 'string')) fail('Invalid model override.');
  if (s.thinkingOverride !== undefined && !['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(s.thinkingOverride)) fail('Invalid thinking level.');
  return s;
}

function activate(ctx) {
  if (!ctx.workers?.register || !ctx.learning?.graph) fail('This app build does not provide the plugin capabilities required by Explain-It-Back.');
  const store = openStore(ctx.dataDirectory);
  let disposed = false;
  const alive = () => { if (disposed || ctx.signal.aborted) fail('Explain-It-Back is disabled.'); };
  const notify = (topic = 'changed') => { if (!disposed && !ctx.signal.aborted) ctx.events.emit(topic); };
  const change = (update) => { alive(); const s = store.change(update); notify(); return s; };
  function graphNow() { const g = ctx.learning.graph(); if (!Array.isArray(g.propositions)) fail('Could not read the knowledge graph.'); return g; }
  const node = (id) => graphNow().propositions.find(n => n.id === id);

  ctx.cleanup(ctx.workers.register({ id: 'grade-explanation-v1', instructions, resultSchema, validateResult }));

  async function resolveModel(settings) {
    const catalog = await ctx.inference.catalog(); alive();
    const pin = settings.modelOverride ? { model: settings.modelOverride } : catalog.slots?.cheap;
    if (!pin?.model) fail('Configure the cheap model slot or choose an Explain-It-Back model override.');
    const entry = catalog.models.find(m => m.provider === pin.model.provider && m.id === pin.model.id);
    if (!entry) fail('The selected model is unavailable. Choose a configured model.');
    const thinkingLevel = settings.thinkingOverride ?? pin.thinkingLevel;
    if (thinkingLevel && !entry.supportedLevels.includes(thinkingLevel)) fail('The selected thinking level is not supported by this model.');
    return { spec: { ...pin.model, ...(thinkingLevel ? { thinkingLevel } : {}) }, entry };
  }

  function view() {
    alive(); const s = store.get(), g = graphNow(), now = Date.now();
    const live = new Set(g.propositions.map(n => n.id));
    const sets = Object.values(s.sets).map(t => {
      const ids = t.propositionIds.filter(id => live.has(id));
      return { ...t, propositionIds: ids, archived: ids.length === 0, due: t.schedule.state !== 0 && scheduler.isDue(t.schedule, now, s.settings.dayStart), ready: t.schedule.state === 0 || scheduler.isDue(t.schedule, now, s.settings.dayStart) };
    });
    const attempts = s.attempts.slice(-50).reverse().map(a => ({ id: a.id, setId: a.setId, text: a.text, at: a.at, status: a.status, error: a.error, rating: a.rating, result: a.result }));
    return { revision: s.revision, settings: s.settings, sets, attempts, ready: sets.filter(t => t.ready && !t.archived).length };
  }

  const handlers = new Map();
  const register = (name, handler) => { handlers.set(name, handler); ctx.handle(name, (input = {}) => { alive(); if (!input || typeof input !== 'object' || Array.isArray(input)) fail('Invalid operation input.'); return handler(input); }); };

  register('get-state', () => view());
  register('get-catalog', () => ctx.inference.catalog());
  register('save-settings', (patch) => { change(s => { s.settings = validateSettings(patch, s.settings); }); return view(); });

  /** Start a graded attempt: registers the set, launches the grading worker, returns the attempt id. */
  register('grade', async ({ propositionIds, text, requestId }) => {
    requiredText(requestId, 'Request ID'); requiredText(text, 'Explanation');
    if (!Array.isArray(propositionIds) || !propositionIds.length) fail('Choose at least one proposition.');
    const g = graphNow();
    const props = [...new Set(propositionIds)].map(id => g.propositions.find(n => n.id === id) ?? fail(`Proposition ${id} is no longer in the graph.`));
    const id = setId(props.map(p => p.id));
    const prior = store.get().attempts.find(a => a.requestId === requestId);
    if (prior) return { attemptId: prior.id, state: view() };
    const { spec } = await resolveModel(store.get().settings); alive();
    let attemptId;
    change(s => {
      s.sets[id] ??= { id, propositionIds: props.map(p => p.id), name: props.map(p => p.name).filter(Boolean).slice(0, 3).join(' · '), schedule: scheduler.createSchedule(), firstReviewedAt: null, version: 0 };
      attemptId = randomUUID();
      s.attempts.push({ id: attemptId, requestId, setId: id, text: text.trim(), at: Date.now(), status: 'grading', taskId: null, result: null, rating: null });
    });
    // Dispatch after the state write so the UI already shows the pending attempt.
    queueMicrotask(() => {
      if (disposed || ctx.signal.aborted) return;
      let taskId;
      try {
        const task = ctx.workers.start('grade-explanation-v1', { requestId: attemptId, input: { propositions: props.map(p => ({ id: p.id, name: p.name, statement: p.statement })) }, prompt: promptFor(props, text), model: spec, purpose: 'user', options: { timeoutMs: 120000, maxRetries: 1 } });
        taskId = task.id;
      } catch (error) {
        const accepted = ctx.workers.list().find(t => t.requestId === attemptId);
        if (!accepted) { failAttempt(attemptId, error.message); return; }
        taskId = accepted.id;
      }
      const tid = taskId;
      change(s => { const a = s.attempts.find(x => x.id === attemptId); if (a) a.taskId = tid; });
      ctx.workers.wait(tid, ctx.signal).then(() => {
        if (disposed || ctx.signal.aborted) return;
        const task = ctx.workers.get(tid);
        if (task.status === 'succeeded') { try { applyGrade(attemptId, task.result); } catch (e) { failAttempt(attemptId, e.message); } }
        else failAttempt(attemptId, task.error?.message ?? 'Grading failed.');
      }, e => failAttempt(attemptId, e?.message ?? 'Grading failed'));
    });
    return { attemptId, state: view() };
  });

  function applyGrade(attemptId, result) {
    if (disposed) return;
    const a = store.get().attempts.find(x => x.id === attemptId); if (!a) return;
    validateResult(result, { input: { propositions: store.get().sets[a.setId].propositionIds.map(id => ({ id })) } });
    change(s => { const a = s.attempts.find(x => x.id === attemptId); if (!a || a.status !== 'grading') return; a.status = 'graded'; a.result = result; });
  }
  function failAttempt(attemptId, message) {
    if (disposed) return;
    try { change(s => { const a = s.attempts.find(x => x.id === attemptId); if (!a || a.status !== 'grading') return; a.status = 'failed'; a.error = message; }); } catch { /* disposed */ }
  }

  /** Learner confirms the rating after reading the verdicts: FSRS schedules the set. */
  register('rate', ({ attemptId, rating }) => {
    const s = store.get(), a = s.attempts.find(x => x.id === attemptId) ?? fail('Attempt not found.');
    if (a.status !== 'graded') fail('This attempt has not been graded yet.');
    if (a.rating) { if (a.rating !== rating) fail('This attempt was already rated differently.'); return view(); }
    if (![1, 2, 3, 4].includes(rating)) fail('Invalid rating.');
    change(state => {
      const t = state.sets[a.setId];
      const now = Date.now();
      t.schedule = scheduler.rate(t.schedule, rating, now, state.settings);
      t.firstReviewedAt ??= now; t.version++;
      const attempt = state.attempts.find(x => x.id === attemptId); attempt.rating = rating; attempt.ratedAt = now;
    });
    return view();
  });

  register('get-attempt', ({ attemptId }) => {
    const a = store.get().attempts.find(x => x.id === attemptId) ?? fail('Attempt not found.');
    return { attempt: a, state: view() };
  });
  register('forget', ({ setId }) => { change(s => { delete s.sets[setId]; s.attempts = s.attempts.filter(a => a.setId !== setId); }); return view(); });

  // Suggested rating from a grade: covered→4, partial→3, missing/wrong→1 (mixed → the weakest).
  register('suggest', ({ attemptId }) => {
    const a = store.get().attempts.find(x => x.id === attemptId) ?? fail('Attempt not found.');
    const verdicts = (a.result?.propositions ?? []).map(p => p.verdict);
    if (!verdicts.length) return { rating: null };
    const score = Math.min(...verdicts.map(v => RATING[v] ?? 1));
    return { rating: verdicts.every(v => v === 'covered') ? 4 : score };
  });

  // ── native agent tool (teacher / practice) ─────────────────────────────
  // Ask the learner to explain, then grade the reply against the graph. The
  // teacher supplies the proposition ids it just taught; the tool returns the
  // verdicts and schedules the set from the suggested rating unless the learner
  // rates it in the view. (Background purpose: the grade is a durable record.)
  const text = (v) => ({ content: [{ type: 'text', text: String(v) }], details: {} });
  ctx.cleanup(ctx.registerTools({
    agents: ['teacher', 'practice'],
    create: ({ agent }) => [{
      name: 'explain_it_back', label: 'Explain it back',
      description: agent === 'teacher'
        ? 'Grade a learner\'s explanation of propositions against the knowledge graph, proposition by proposition (covered / partial / missing / wrong), and schedule the set for review. Use after asking the learner to explain a concept in their own words.'
        : 'Check a learner\'s explanation against the knowledge graph before continuing.',
      parameters: { type: 'object', required: ['propositionIds', 'explanation'], properties: {
        propositionIds: { type: 'array', minItems: 1, items: { type: 'string' }, description: 'Graph proposition ids the explanation should cover' },
        explanation: { type: 'string', description: 'What the learner said, verbatim or lightly cleaned' },
        rating: { type: 'integer', minimum: 1, maximum: 4, description: 'Optional. 1 Again … 4 Easy. Omit to let the learner rate in the view.' },
      } },
      async execute(_id, input, signal) {
        try {
          alive(); if (signal?.aborted) return { ...text('Cancelled.'), isError: true };
          const r = await handlers.get('grade')({ propositionIds: input.propositionIds, text: input.explanation, requestId: randomUUID() });
          const tid = store.get().attempts.find(a => a.id === r.attemptId)?.taskId;
          if (tid) { try { await ctx.workers.wait(tid, signal); alive(); } catch (e) { return { ...text(`Grading failed: ${e.message}`), isError: true }; } }
          const a = store.get().attempts.find(x => x.id === r.attemptId);
          if (!a || a.status !== 'graded') return { ...text(a?.error || 'Grading did not complete.'), isError: true };
          const suggest = handlers.get('suggest')({ attemptId: a.id }).rating;
          const rating = input.rating ?? suggest;
          if (rating) handlers.get('rate')({ attemptId: a.id, rating });
          const lines = a.result.propositions.map(p => `[${p.id}] ${p.verdict}${p.note ? ` — ${p.note}` : ''}`);
          return text(`Rated ${rating}/4.\n${lines.join('\n')}\n\n${a.result.feedback}`);
        } catch (e) { return { ...text(e.message), isError: true }; }
      },
    }],
  }));
  ctx.cleanup(ctx.registerInstructions({ agents: ['teacher'], text: 'After teaching a concept, ask the learner to explain it back in their own words, then call explain_it_back with the relevant proposition ids and their explanation. Share the verdicts and the feedback; a weak explanation schedules the set for an earlier review.' }));

  const cleanup = () => { disposed = true; };
  ctx.cleanup(cleanup);
}

module.exports = { activate, instructions, resultSchema, validateResult, promptFor };
