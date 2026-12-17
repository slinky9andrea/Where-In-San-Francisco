// The user's verdicts on finished cases (correct / close / wrong, plus the real
// address), saved inside each case file, and the list of solved places they add
// up to. The agent can search that list (solved_cases) so a place solved once is
// recognised when it comes up again.
import fs from 'node:fs/promises';
import path from 'node:path';
import { CASES_DIR, IMAGES_DIR, getJob } from './jobs.js';

export const VERDICTS = ['correct', 'close', 'wrong'];

async function readCase(id) {
  if (!/^[\w-]+$/.test(id)) return null;
  try {
    return JSON.parse(await fs.readFile(path.join(CASES_DIR, `${id}.json`), 'utf8'));
  } catch {
    return null;
  }
}

// What the user says the place really is. "correct" means the app's own answer.
function answerOf(c) {
  const f = c.feedback;
  if (!f) return null;
  const loc = c.result?.location || {};
  if (f.verdict === 'correct') {
    return { address: loc.address || f.address || null, name: loc.name || null, lat: loc.lat ?? null, lng: loc.lng ?? null, neighborhood: loc.neighborhood || null };
  }
  if (!f.address) return null;
  return { address: f.address, name: null, lat: f.lat ?? null, lng: f.lng ?? null, neighborhood: f.neighborhood || null };
}

export async function getFeedback(id) {
  const c = await readCase(id);
  return c ? c.feedback || null : undefined;
}

// resolve: (address) => { lat, lng, neighborhood } | null, for a typed-in real address.
export async function saveFeedback(id, body = {}, resolve = null) {
  if (getJob(id)?.status === 'running') throw Object.assign(new Error('This case is still running.'), { status: 409 });
  const c = await readCase(id);
  if (!c) throw Object.assign(new Error('Case not found'), { status: 404 });
  if (body.clear) {
    delete c.feedback;
  } else {
    const verdict = String(body.verdict || '').toLowerCase();
    if (!VERDICTS.includes(verdict)) throw Object.assign(new Error('verdict must be correct, close or wrong'), { status: 400 });
    const address = String(body.address || '').trim().slice(0, 200) || null;
    const note = String(body.note || '').trim().slice(0, 1000) || null;
    let point = null;
    if (address && verdict !== 'correct' && resolve) point = await resolve(address).catch(() => null);
    c.feedback = {
      verdict,
      address: verdict === 'correct' ? null : address,
      note,
      lat: point?.lat ?? null,
      lng: point?.lng ?? null,
      neighborhood: point?.neighborhood || null,
      at: new Date().toISOString(),
    };
  }
  await fs.writeFile(path.join(CASES_DIR, `${id}.json`), JSON.stringify(c, null, 2));
  return c.feedback || null;
}

// Every case with a verdict, newest first, plus the hit rate.
export async function listSolved() {
  let files = [];
  try {
    files = (await fs.readdir(CASES_DIR)).filter((f) => f.endsWith('.json'));
  } catch {
    return { cases: [], stats: { total: 0, correct: 0, close: 0, wrong: 0 } };
  }
  files.sort().reverse();
  const cases = [];
  for (const f of files) {
    let c;
    try {
      c = JSON.parse(await fs.readFile(path.join(CASES_DIR, f), 'utf8'));
    } catch {
      continue;
    }
    if (!c.feedback) continue;
    const r = c.result || {};
    const loc = r.location || {};
    cases.push({
      id: c.id,
      createdAt: c.createdAt,
      verdict: c.feedback.verdict,
      note: c.feedback.note || null,
      answer: answerOf(c),
      guess: { address: loc.address || null, name: loc.name || null, status: r.status || null },
      what: r.identification?.what || c.input?.reddit?.title || null,
      description: r.identification?.description || null,
      category: r.identification?.category || null,
      instructions: c.input?.context || null,
      title: c.input?.reddit?.title || null,
    });
  }
  const stats = { total: cases.length, correct: 0, close: 0, wrong: 0 };
  for (const c of cases) stats[c.verdict]++;
  return { cases, stats };
}

export const caseImagePath = (id) => path.join(IMAGES_DIR, `${id}.jpg`);
