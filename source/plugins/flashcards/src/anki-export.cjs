/**
 * Anki export for Flashcards — writes a standard `.apkg` that Anki, AnkiDroid
 * and AnkiWeb import. No npm dependencies: `node:sqlite` (bundled in the app's
 * Node runtime) builds the `collection.anki2` database and `node:zlib` zips it.
 *
 * Format: the legacy schema-11 collection (plain-JSON models/decks/conf in
 * `col`), which every Anki client upgrades on import. One note per proposition
 * (Basic model: Front = question, Back = answer), one card per active cue, one
 * Anki deck per Flashcards deck ("LearnHarness::<deck>", nested by "::" in the
 * deck name). Review history is carried over as revlog entries and the FSRS-6
 * schedule becomes Anki's due/interval, so a card due here is due in Anki.
 */
'use strict';
const { DatabaseSync } = require('node:sqlite');
const { deflateRawSync, crc32 } = require('node:zlib');
const { createHash, randomUUID } = require('node:crypto');

const SCHEMA11 = `
CREATE TABLE col (id integer PRIMARY KEY, crt integer NOT NULL, mod integer NOT NULL, scm integer NOT NULL,
  ver integer NOT NULL, dty integer NOT NULL, usn integer NOT NULL, ls integer NOT NULL, conf text NOT NULL,
  models text NOT NULL, decks text NOT NULL, dconf text NOT NULL, tags text NOT NULL);
CREATE TABLE notes (id integer PRIMARY KEY, guid text NOT NULL, mid integer NOT NULL, mod integer NOT NULL,
  usn integer NOT NULL, tags text NOT NULL, flds text NOT NULL, sfld text NOT NULL, csum integer NOT NULL,
  flags integer NOT NULL, data text NOT NULL);
CREATE TABLE cards (id integer PRIMARY KEY, nid integer NOT NULL, did integer NOT NULL, ord integer NOT NULL,
  mod integer NOT NULL, usn integer NOT NULL, type integer NOT NULL, queue integer NOT NULL, due integer NOT NULL,
  ivl integer NOT NULL, factor integer NOT NULL, reps integer NOT NULL, lapses integer NOT NULL, left integer NOT NULL,
  odue integer NOT NULL, odid integer NOT NULL, flags integer NOT NULL, data text NOT NULL);
CREATE TABLE revlog (id integer PRIMARY KEY, cid integer NOT NULL, usn integer NOT NULL, ease integer NOT NULL,
  ivl integer NOT NULL, lastIvl integer NOT NULL, factor integer NOT NULL, time integer NOT NULL, type integer NOT NULL);
CREATE TABLE graves (usn integer NOT NULL, oid integer NOT NULL, type integer NOT NULL);
CREATE INDEX ix_notes_usn ON notes (usn);
CREATE INDEX ix_cards_usn ON cards (usn);
CREATE INDEX ix_revlog_usn ON revlog (usn);
CREATE INDEX ix_cards_nid ON cards (nid);
CREATE INDEX ix_cards_sched ON cards (did, queue, due);
CREATE INDEX ix_revlog_cid ON revlog (cid);
CREATE INDEX ix_notes_csum ON notes (csum);
`;

const MODEL_ID = 1607392319497;
const CLOZE_MODEL_ID = 1607392319498; // fixed id: re-imports update instead of duplicating
const MODEL_NAME = 'LearnHarness Flashcards';
const DECK_PREFIX = 'LearnHarness';
const DAY = 86400;
/** Anki's collection creation time: the start of the earliest deck's review day. */
const COLLECTION_CRT = 1607392319;

// ── zip (store + deflate) ────────────────────────────────────────────────
function zip(entries) {
  const local = [], central = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBytes = Buffer.from(name, 'utf8');
    const deflated = deflateRawSync(data, { level: 9 });
    const useDeflate = deflated.length < data.length;
    const body = useDeflate ? deflated : data;
    const method = useDeflate ? 8 : 0, crc = crc32(data) >>> 0;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(body.length, 18); lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(nameBytes.length, 26);
    local.push(lh, nameBytes, body);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0, 8); ch.writeUInt16LE(method, 10);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(body.length, 20); ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(nameBytes.length, 28); ch.writeUInt32LE(offset, 42);
    central.push(ch, nameBytes);
    offset += lh.length + nameBytes.length + body.length;
  }
  const cdStart = offset, cdSize = central.reduce((a, b) => a + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cdSize, 12); end.writeUInt32LE(cdStart, 16);
  return Buffer.concat([...local, ...central, end]);
}

// ── ids ──────────────────────────────────────────────────────────────────
/** Stable 32-bit id from a string (fits Anki's integer ids, deterministic across re-exports). */
function stableId(seed, salt) {
  const h = createHash('sha256').update(`${salt}:${seed}`).digest();
  return h.readUInt32LE(0) + 1_000_000_000; // > 1e9, well inside SQLite integer range
}
function checksum(text) { return createHash('sha1').update(text, 'utf8').digest().readUInt32LE(0); }

// ── model / deck JSON (schema 11 shapes) ─────────────────────────────────
function clozeModel() {
  // Anki's Cloze note type: one note, one card per {{cN::…}} (card ord = N-1).
  return {
    id: CLOZE_MODEL_ID, name: `${MODEL_NAME} (cloze)`, type: 1, mod: 0, usn: -1, sortf: 0, did: 1,
    tmpls: [{ name: 'Cloze', ord: 0, qfmt: '{{cloze:Text}}', afmt: '{{cloze:Text}}<br>{{Back}}', bqfmt: '', bafmt: '', did: null, bfont: '', bsize: 0 }],
    flds: [
      { name: 'Text', ord: 0, sticky: false, rtl: false, font: 'Arial', size: 20, media: [] },
      { name: 'Back', ord: 1, sticky: false, rtl: false, font: 'Arial', size: 20, media: [] },
    ],
    css: '.card { font-family: Arial; font-size: 20px; text-align: center; color: #111; background: #fff; }\n.cloze { font-weight: bold; color: #00f; }',
    latexPre: '\\documentclass[12pt]{article}\n\\special{papersize=3in,5in}\n\\usepackage[utf8]{inputenc}\n\\usepackage{amssymb,amsmath}\n\\pagestyle{empty}\n\\setlength{\\parindent}{0in}\n\\begin{document}\n',
    latexPost: '\\end{document}',
    latexsvg: false,
    req: [[0, 'any', [0]]],
    tags: [], vers: [],
  };
}
function basicModel() {
  return {
    id: MODEL_ID, name: MODEL_NAME, type: 0, mod: 0, usn: -1, sortf: 0, did: 1,
    tmpls: [{ name: 'Card', ord: 0, qfmt: '{{Front}}', afmt: '{{FrontSide}}<hr id=answer>{{Back}}', bqfmt: '', bafmt: '', did: null, bfont: '', bsize: 0 }],
    flds: [
      { name: 'Front', ord: 0, sticky: false, rtl: false, font: 'Arial', size: 20, media: [] },
      { name: 'Back', ord: 1, sticky: false, rtl: false, font: 'Arial', size: 20, media: [] },
    ],
    css: '.card { font-family: Arial; font-size: 20px; text-align: center; color: #111; background: #fff; }',
    latexPre: '\\documentclass[12pt]{article}\n\\special{papersize=3in,5in}\n\\usepackage[utf8]{inputenc}\n\\usepackage{amssymb,amsmath}\n\\pagestyle{empty}\n\\setlength{\\parindent}{0in}\n\\begin{document}\n',
    latexPost: '\\end{document}',
    latexsvg: false,
    req: [[0, 'any', [0]]],
    tags: [],
    vers: [],
  };
}
function deckJson(id, name) {
  return {
    id, name, mod: 0, usn: -1, lrnToday: [0, 0], revToday: [0, 0], newToday: [0, 0],
    timeToday: [0, 0], collapsed: false, browserCollapsed: false, desc: '', dyn: 0, conf: 1,
    extendNew: 0, extendRev: 0,
  };
}
const DEFAULT_DECK = () => ({ ...deckJson(1, 'Default') });
const CONF = () => ({
  nextPos: 1, estTimes: true, activeDecks: [1], sortType: 'noteFld', timeLim: 0, sortBackwards: false,
  addToCur: 0, curDeck: 1, newBury: true, newSpread: 0, dueCounts: true, curModel: MODEL_ID, collapseTime: 1200,
});
const DCONF = () => ({
  1: { id: 1, name: 'Default', replayq: true, lapse: { leechFails: 8, minInt: 1, delays: [10], leechAction: 0, mult: 0},
    rev: { hardFactor: 1.2, ivlFct: 1, maxIvl: 36500, perDay: 100, fuzz: 0.05, minSpace: 1, ease4: 1.3, bury: false, ivl: 4},
    timer: 0, maxTaken: 60, mod: 0, usn: -1, new: { perDay: 20, delays: [1, 10], separate: true, ints: [1, 4, 7], initialFactor: 2500, bury: false, order: 1},
    autoplay: true, maxSec: 60, dyn: false,
  },
});

// ── schedule translation (FSRS-6 → Anki) ────────────────────────────────
// FSRS state: 0 new, 1 learning, 2 review, 3 relearning. Anki queue: 0 new,
// 1 learning (due = epoch seconds), 2 review (due = day number), 3 day-learn.
function scheduleToAnki(schedule, nowMs, dayStartHour) {
  const nowSec = Math.floor(nowMs / 1000);
  const dayStartMs = startOfDayMs(nowMs, dayStartHour);
  const ankiDay = Math.floor((dayStartMs / 1000 - COLLECTION_CRT) / DAY) + 1;
  if (schedule.state === 0) return { type: 0, queue: 0, due: 0, ivl: 0, factor: 0 };
  const ivl = Math.max(0, schedule.scheduled_days ?? 0);
  // Anki keeps FSRS difficulty separate from the legacy ease (new cards get
  // 2500 = 250%). We mirror difficulty as a gentle ease shift so the legacy
  // column still reflects card difficulty: d=5 → 2500, d=1 → 2900, d=10 → 2000.
  const factor = Math.round(clamp(2.5 + (5 - (schedule.difficulty ?? 5)) * 0.1, 1.3, 3) * 1000);
  if (schedule.state === 1 || schedule.state === 3) {
    // Intraday: due is an epoch timestamp. Learning steps are lost; Anki relearns from here.
    return { type: schedule.state === 3 ? 3 : 1, queue: schedule.state === 3 ? 3 : 1, due: Math.max(nowSec, Math.floor((schedule.due ?? nowMs) / 1000)), ivl: 0, factor };
  }
  // Review: due is a day number relative to collection creation.
  const dueDay = Math.floor((schedule.due - COLLECTION_CRT * 1000) / (DAY * 1000)) + 1;
  return { type: 2, queue: 2, due: dueDay, ivl, factor };
}
function startOfDayMs(ms, hour) {
  const d = new Date(ms); d.setHours(hour, 0, 0, 0); return d.getTime();
}
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// ── main entry ───────────────────────────────────────────────────────────
/** Build the .apkg bytes. `state` is the Flashcards store state. */
function buildApkg(state) {
  const now = Date.now(), nowSec = Math.floor(now / 1000);
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA11);
  // Deterministic-ish ids: one per proposition / cue / review; stable across exports so
  // repeated imports update the same notes instead of duplicating.
  const decks = new Map([[1, DEFAULT_DECK()]]);
  let deckSeq = 0;
  for (const d of state.decks) {
    const id = stableId(d.id, 'deck');
    decks.set(id, deckJson(id, `${DECK_PREFIX}::${d.name}`));
    deckSeq++;
  }
  const decksJson = Object.fromEntries(decks);
  // Membership: a proposition in several decks gets one card per deck (same note).
  const membershipsOf = id => state.decks.filter(d => d.propositionIds.includes(id)).map(d => stableId(d.id, 'deck'));
  let notes = 0, cards = 0, revlogs = 0;
  const insCard = db.prepare('INSERT INTO cards VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
  const insNote = db.prepare('INSERT INTO notes VALUES (?,?,?,?,?,?,?,?,?,?,?)');
  const insRev = db.prepare('INSERT INTO revlog VALUES (?,?,?,?,?,?,?,?,?)');
  const cardIdFor = new Map(); // `${propId}:${cueId}:${deckId}` → card id
  for (const p of Object.values(state.propositions)) {
    const active = (p.cues || []).filter(c => !c.deleted);
    if (!active.length) continue;
    for (const c of active) {
      const deckIds = membershipsOf(p.id);
      // A cloze cue (text with {{cN::…}}) exports as Anki's Cloze note type; its card
      // ordinal is N-1, exactly as Anki derives cards from a cloze note.
      const cloze = Boolean(c.cloze && typeof c.cloze.text === 'string' && /\{\{c\d+::/.test(c.cloze.text));
      const noteId = stableId(`${p.id}:${c.id}`, 'note');
      const s = scheduleToAnki(p.schedule, now, state.settings?.dayStart ?? 4);
      for (const did of deckIds.length ? deckIds : [1]) {
        const cid = stableId(`${p.id}:${c.id}:${did}`, 'card');
        cardIdFor.set(`${p.id}:${c.id}:${did}`, cid);
        insCard.run(cid, noteId, did, cloze ? Math.max(0, (Number(c.cloze.n) || 1) - 1) : 0, nowSec, -1, s.type, s.queue, s.due, s.ivl, s.factor, p.schedule?.reps ?? 0, p.schedule?.lapses ?? 0, 0, 0, 0, 0, '');
        cards++;
      }
      // One note per cue: Basic notes carry Q/A; cloze notes carry Text/Back.
      const front = cloze ? c.cloze.text : c.question, back = c.answer;
      insNote.run(noteId, stableId(`${p.id}:${c.id}`, 'guid').toString(36), cloze ? CLOZE_MODEL_ID : MODEL_ID, nowSec, -1, ` learnharness ${tagify(p.name)} `, `${front}\x1f${back}`, front, checksum(front), 0, '');
      notes++;
      // Revlog: every recorded rating for this cue (idempotent by review id).
      for (const r of state.reviews) {
        if (r.cueId !== c.id || r.propositionId !== p.id) continue;
        const cid = cardIdFor.get(`${p.id}:${c.id}:${(membershipsOf(p.id)[0] ?? 1)}`) ?? cardIdFor.get(`${p.id}:${c.id}:1`);
        if (!cid) continue;
        const ease = [0, 1, 2, 3][r.rating] ?? 3; // Again=1 Hard=2 Good=3 Easy=4 → Anki 1..4
        insRev.run(stableId(r.id, 'rev'), cid, -1, r.rating, r.after?.scheduled_days ?? 0, r.before?.scheduled_days ?? 0, 0, Math.round((r.at ?? now) / 1000), r.introduced ? 0 : 1);
        revlogs++;
      }
    }
  }
  db.prepare('INSERT INTO col VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)').run(
    1, COLLECTION_CRT, nowSec, nowSec, 11, 0, 0, 0, JSON.stringify(CONF()), JSON.stringify({ [MODEL_ID]: basicModel(), [CLOZE_MODEL_ID]: clozeModel() }), JSON.stringify(decksJson), JSON.stringify(DCONF()), '');
  const collection = Buffer.from(db.serialize());
  db.close();
  return { bytes: zip([{ name: 'collection.anki2', data: collection }]), notes, cards, revlogs, decks: deckSeq };
}

function tagify(name) { return String(name).trim().replace(/\s+/g, '_').replace(/[^\w\-]/g, '').slice(0, 30) || 'proposition'; }

module.exports = { buildApkg, zip };
