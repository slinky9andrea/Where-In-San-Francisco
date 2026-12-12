import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.js';
import { recordSpend } from './spend.js';

// In-memory job registry with server-sent-event fan-out. Finished cases are
// also written to server/data/cases/<id>.json so they survive restarts.

const jobs = new Map();
export const CASES_DIR = path.join(config.dataDir, 'cases');
export const IMAGES_DIR = path.join(config.dataDir, 'images');

export async function ensureDirs() {
  await fs.mkdir(CASES_DIR, { recursive: true });
  await fs.mkdir(IMAGES_DIR, { recursive: true });
}

export function newId() {
  const d = new Date();
  const stamp = d.toISOString().slice(0, 10).replace(/-/g, '');
  return `${stamp}-${crypto.randomBytes(4).toString('hex')}`;
}

export function createJob(id, input) {
  const job = {
    id,
    createdAt: new Date().toISOString(),
    status: 'running',
    input,
    events: [],
    result: null,
    listeners: new Set(),
    hardStop: new AbortController(),
    wrapReason: null,
    currentCall: null,
    timers: [],
  };
  jobs.set(id, job);
  // Time limit: ask for a wrap-up when it's reached.
  job.timers.push(setTimeout(() => requestStop(job, 'timeout'), config.caseTimeoutMinutes * 60_000));
  emit(job, 'case', { startedAt: job.createdAt, timeoutMinutes: config.caseTimeoutMinutes, options: input.options || null, instructions: input.context || null });
  return job;
}

// Stop button / timeout. The agent gets one last turn to submit what it has;
// if that takes longer than WRAP_UP_SECONDS, the case is cut off.
export function requestStop(job, reason = 'user') {
  if (job.status !== 'running' || job.wrapReason) return false;
  job.wrapReason = reason;
  emit(job, 'stopping', { reason, wrapUpSeconds: config.wrapUpSeconds });
  job.currentCall?.abort();
  job.timers.push(setTimeout(() => job.hardStop.abort(), config.wrapUpSeconds * 1000));
  return true;
}

export function getJob(id) {
  return jobs.get(id);
}

// type: 'step' | 'lens' | 'vision' | 'image' | 'reddit' | 'tool' | 'note' | 'result' | 'error' | 'done'
export function emit(job, type, data) {
  const evt = { type, at: new Date().toISOString(), ...data };
  job.events.push(evt);
  for (const res of job.listeners) {
    res.write(`data: ${JSON.stringify(evt)}\n\n`);
  }
  return evt;
}

export function subscribe(job, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  // The case's opening event also carries what the user asked (link, file name, instructions),
  // so older saved cases show their prompt too.
  const asked = job.input ? { redditUrl: job.input.redditUrl || null, fileName: job.input.fileName || null, context: job.input.context || null, includeComments: Boolean(job.input.includeComments), options: job.input.options || null } : null;
  for (const evt of job.events) res.write(`data: ${JSON.stringify(evt.type === 'case' && asked ? { ...evt, input: asked } : evt)}\n\n`);
  if (job.status !== 'running') {
    res.end();
    return;
  }
  job.listeners.add(res);
  const ping = setInterval(() => res.write(': ping\n\n'), 15000);
  res.on('close', () => {
    clearInterval(ping);
    job.listeners.delete(res);
  });
}

export async function finishJob(job, status) {
  job.status = status;
  job.timers.forEach(clearTimeout);
  if (job.usage?.usd) await recordSpend(job.usage.usd);
  emit(job, 'done', { status });
  for (const res of job.listeners) res.end();
  job.listeners.clear();
  const record = {
    id: job.id,
    createdAt: job.createdAt,
    status: job.status,
    input: job.input,
    events: job.events,
    result: job.result,
    usage: job.usage || null,
  };
  await fs.writeFile(path.join(CASES_DIR, `${job.id}.json`), JSON.stringify(record, null, 2));
}

export async function loadCase(id) {
  if (!/^[\w-]+$/.test(id)) return null;
  const live = jobs.get(id);
  if (live) return live;
  try {
    return JSON.parse(await fs.readFile(path.join(CASES_DIR, `${id}.json`), 'utf8'));
  } catch {
    return null;
  }
}

export async function listCases(limit = 20) {
  let files = [];
  try {
    files = (await fs.readdir(CASES_DIR)).filter((f) => f.endsWith('.json'));
  } catch {
    return [];
  }
  files.sort().reverse();
  const out = [];
  for (const f of files.slice(0, limit)) {
    try {
      const c = JSON.parse(await fs.readFile(path.join(CASES_DIR, f), 'utf8'));
      const r = c.result || {};
      out.push({
        id: c.id,
        createdAt: c.createdAt,
        status: c.status,
        title: r.identification?.what || c.input?.reddit?.title || 'Unsolved photo',
        place: r.location?.name || r.location?.address || null,
        confidence: r.identification?.confidence || null,
        usd: c.usage?.usd ?? null,
      });
    } catch {
      /* skip unreadable case */
    }
  }
  return out;
}
