import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';

// Running total of Claude spend per local day, kept in server/data/spend.json.
const FILE = path.join(config.dataDir, 'spend.json');
const today = () => new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD, local time

async function load() {
  try {
    return JSON.parse(await fs.readFile(FILE, 'utf8'));
  } catch {
    return {};
  }
}

let queue = Promise.resolve();
export function recordSpend(usd) {
  if (!(usd > 0)) return queue;
  queue = queue.then(async () => {
    const log = await load();
    const d = today();
    log[d] = Math.round(((log[d] || 0) + usd) * 10000) / 10000;
    // keep 90 days
    const keys = Object.keys(log).sort();
    for (const k of keys.slice(0, Math.max(0, keys.length - 90))) delete log[k];
    await fs.writeFile(FILE, JSON.stringify(log, null, 2));
  });
  return queue;
}

export async function todaySpend() {
  await queue;
  return (await load())[today()] || 0;
}
