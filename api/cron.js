// Nightly job: asks Claude for a few hundred easy questions with rated answers and stores them
// as one JSON file in Vercel Blob. The game only ever reads that file.
import { put, del } from '@vercel/blob';

export const config = { maxDuration: 300 };

const MODEL = process.env.CLAUDE_MODEL || 'claude-haiku-5-5';
const PER_AREA = 10;   // questions per request; small requests finish well inside the time limit
const CONCURRENCY = 12;
const NL = String.fromCharCode(10);
const AREAS = [
  'pets', 'farm animals', 'wild animals of Africa and Asia', 'animals of forests, mountains and cold places',
  'birds', 'insects and other small creatures', 'sea creatures and fish', 'fruit and berries',
  'vegetables, nuts and things that grow', 'breakfast, lunch and dinner dishes', 'fast food, pizza and sandwiches', 'sweets, cakes and desserts',
  'drinks and snacks', 'countries', 'cities', 'famous landmarks and buildings',
  'rivers, lakes, seas and islands', 'mountains, deserts and weather', 'trees, flowers and plants', 'ball sports',
  'Olympic sports and outdoor activities', 'board games, card games and video games', 'toys and hobbies', 'animated films and cartoon characters',
  'films, television and superheroes', 'books, fairy tales and story characters', 'music styles, singers and bands', 'musical instruments and dances',
  'space and planets', 'school subjects and science', 'inventions and gadgets', 'computers, phones and the internet',
  'the human body', 'health, feelings and senses', 'clothes, shoes and accessories', 'colours, shapes and materials',
  'rooms and furniture', 'things in the kitchen and bathroom', 'tools and the garden', 'jobs',
  'shops and places in a town', 'cars, trains, boats and aircraft', 'travel and holidays', 'history and famous people',
  'myths, legends and monsters', 'festivals, celebrations and traditions', 'languages, words and school things', 'numbers, time, money and measuring',
];

const norm = (s) => s.toLowerCase().normalize('NFD').replace(/[^a-z0-9]/g, '');

const ask = (area) => `Write a question pack for a trivia game. The player names ONE answer per question, and rarer correct answers score higher.
Topic area for this pack: ${area}.
Write ${PER_AREA} different questions. Each starts with the words Name a or Name an and must have at least 40 factually correct answers. Keep them EASY: broad, friendly categories that a twelve-year-old could answer several times over without specialist knowledge. Avoid narrow, technical or trick questions and avoid extra conditions such as dates, letters or numbers.
For every question list 40 to 50 eligible answers. Include every answer people commonly give, then less common ones, each with a rarity from 1 to 100 saying how unlikely a typical player is to give it (1-15: the first thing most people say; 30-50: fairly common; 60-80: few would think of it; 90-100: almost nobody would). Give alternative names, short forms and common spellings after slashes.
Output plain text only, with no markdown, no numbering and no blank lines. Exactly two lines per question, the whole answer list on ONE line:
Q: Name a ...
A: Answer=rarity; Answer/Other name=rarity; Answer=rarity`;

// Tolerant of numbering, markdown marks and answer lists that wrap onto several lines.
function parse(text) {
  const out = [];
  let q = null;
  let buf = null;
  const flush = () => {
    if (q && buf !== null) {
      const seen = new Set();
      const a = [];
      for (const part of buf.split(';')) {
        const m = part.trim().match(/^(.*?) *[=:(] *([0-9]{1,3})[).]?$/);
        if (!m) continue;
        const names = m[1].split('/').map((x) => x.trim().slice(0, 50)).filter(Boolean);
        if (!names.length) continue;
        const k = norm(names[0]);
        if (!k || seen.has(k)) continue;
        seen.add(k);
        a.push([names[0], Math.max(1, Math.min(100, +m[2])), ...names.slice(1)]);
      }
      if (a.length >= 12 && /^name /i.test(q)) out.push({ q, a });
    }
    q = null;
    buf = null;
  };
  for (const line of String(text).split(NL)) {
    const l = line.replace(/[*#`]/g, '').trim();
    if (!l) continue;
    const mq = l.match(/^(?:[0-9]+[.)] *)?Q[0-9]* *[:.] *(.+)$/i);
    const ma = l.match(/^(?:[0-9]+[.)] *)?A[0-9]* *[:.] *(.*)$/i);
    if (mq) { flush(); q = mq[1].trim().replace(/[.?!]+$/, '').slice(0, 140); }
    else if (ma && q && buf === null) buf = ma[1];
    else if (buf !== null) buf += ';' + l;
  }
  flush();
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const KEYS = [process.env.ANTHROPIC_API_KEY, process.env.ANTHROPIC_API_KEY_BACKUP].filter(Boolean);
let noThinking = true; // first ask with thinking switched off; fall back if the API refuses that setting
let keyIndex = 0; // moves to the backup key when the first one is rejected or keeps failing

async function generate(area, deadline, note) {
  let lastError = 'no attempt';
  for (let attempt = 1; attempt <= 6 && keyIndex < KEYS.length && Date.now() < deadline - 15000; attempt++) {
    const using = keyIndex;
    try {
      const r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': KEYS[using],
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: MODEL,
          max_tokens: 30000,
          messages: [{ role: 'user', content: ask(area) }],
          ...(noThinking ? { thinking: { type: 'disabled' } } : { output_config: { effort: 'low' } }),
        }),
        signal: AbortSignal.timeout(Math.max(1000, deadline - Date.now())),
      });
      if (r.ok) {
        const j = await r.json();
        const text = (j.content || []).map((c) => c.text || '').join('');
        const found = parse(text);
        Object.assign(note, { stop: j.stop_reason, chars: text.length, parsed: found.length, head: text.slice(0, 40), tail: text.slice(-40) });
        return found;
      }
      const body = (await r.text()).slice(0, 200);
      lastError = 'key ' + (using + 1) + ', HTTP ' + r.status + ': ' + body;
      if (noThinking && r.status === 400 && /thinking/i.test(body)) { noThinking = false; attempt--; continue; }
      const keyProblem = r.status === 401 || r.status === 402 || r.status === 403 || (r.status === 400 && /credit|billing/i.test(body));
      if (keyProblem || attempt % 3 === 0) {
        if (keyIndex === using) keyIndex++; // this key is unusable or has failed three times: try the next one
        continue;
      }
      if (r.status === 400 && /output_config|effort/i.test(body)) { lastError = 'the model accepted neither thinking setting: ' + body; break; }
      if (r.status !== 429 && r.status < 500) break; // a bad request will not fix itself
      await sleep(Math.min(30, +r.headers.get('retry-after') || attempt * 6) * 1000);
    } catch (e) {
      lastError = String(e && e.message ? e.message : e);
    }
  }
  throw new Error(lastError);
}

export default async function handler(req, res) {
  if (!KEYS.length) return res.status(500).json({ error: 'no Anthropic API key is set for this project' });
  keyIndex = 0;
  noThinking = true;
  const secret = process.env.CRON_SECRET;
  const scheduled = !!secret && req.headers.authorization === 'Bearer ' + secret;
  const date = new Date().toISOString().slice(0, 10);
  const blobOptions = { access: 'public', addRandomSuffix: false };
  let lock = null;
  if (!scheduled) {
    // Outside the schedule, one run per day is allowed, so a missing pack can be made without waiting for midnight.
    try {
      lock = await put('locks/' + date + '-d.txt', 'running', { ...blobOptions, contentType: 'text/plain', allowOverwrite: false });
    } catch (e) {
      return res.status(409).json({ error: 'today has already been generated or is being generated' });
    }
  }

  const started = Date.now();
  const deadline = started + 265000;
  const queue = AREAS.slice();
  const questions = [];
  const notes = [];
  const seen = new Set();
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      while (queue.length) {
        const area = queue.shift();
        const note = { area: area.slice(0, 24), at: Math.round((Date.now() - started) / 1000) };
        notes.push(note);
        try {
          for (const item of await generate(area, deadline, note)) {
            const k = norm(item.q);
            if (!seen.has(k)) { seen.add(k); questions.push(item); }
          }
        } catch (e) {
          note.error = e.message;
        }
        note.took = Math.round((Date.now() - started) / 1000) - note.at;
      }
    }),
  );
  const status = { date, model: MODEL, count: questions.length, usedBackupKey: keyIndex > 0, noThinking, seconds: Math.round((Date.now() - started) / 1000), notes };
  await put('status/' + date + '.json', JSON.stringify(status), { ...blobOptions, contentType: 'application/json', allowOverwrite: true }).catch(() => {});
  if (!questions.length) {
    if (lock) await del(lock.url).catch(() => {});
    return res.status(502).json({ error: 'no questions were generated', status });
  }

  await put('packs/' + date + '.json', JSON.stringify({ date, model: MODEL, count: questions.length, questions }), {
    ...blobOptions,
    contentType: 'application/json',
    allowOverwrite: true,
  });
  res.status(200).json({ ok: true, count: questions.length, seconds: status.seconds });
}
