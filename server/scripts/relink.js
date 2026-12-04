// Re-aim the Street View links of saved cases with the current rules.
//   node server/scripts/relink.js <case-id> [<case-id> …]
//   node server/scripts/relink.js --all
// Uses only free Street View metadata lookups; no Claude calls.
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../src/config.js';
import { CASES_DIR } from '../src/jobs.js';
import { relinkCase, addRegistryRest } from '../src/analyze.js';
import { findAddresses } from '../src/tools.js';

if (!config.mapsKey) {
  console.error('No Google Maps key in .env, so Street View links cannot be re-aimed.');
  process.exit(1);
}
const args = process.argv.slice(2);
if (!args.length) {
  console.error('Usage: node server/scripts/relink.js <case-id> […] | --all');
  process.exit(1);
}
const ids = args.includes('--all')
  ? (await fs.readdir(CASES_DIR)).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5))
  : args.map((a) => a.replace(/^.*#\/case\//, '').trim());
for (const id of ids) {
  if (!/^[\w-]+$/.test(id)) {
    console.log(`${id}: not a case id, skipped`);
    continue;
  }
  const file = path.join(CASES_DIR, `${id}.json`);
  let c;
  try {
    c = JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    console.log(`${id}: not found`);
    continue;
  }
  if (!c.result?.candidates) {
    console.log(`${id}: no candidates saved (${c.status}), skipped`);
    continue;
  }
  // Older cases saved only the first 200 addresses of a long registry list;
  // pull the rest again from the city's registry (free) and add them unranked.
  let added = 0;
  for (const e of c.events || []) {
    const ui = e.type === 'tool' ? e.ui : null;
    if (ui?.kind !== 'addresses' || ui.source === 'business' || !/^\d+$/.test(ui.number || '') || !(ui.count > (ui.addresses || []).length)) continue;
    try {
      const { list } = await findAddresses({ number: ui.number, limit: 3000 });
      const before = c.result.candidates.length;
      c.result.candidates = addRegistryRest(c.result.candidates, list.map((a) => ({ address: a.address, lat: a.lat, lng: a.lng, nhood: a.nhood })));
      added += c.result.candidates.length - before;
      ui.addresses = list.slice(0, 3000).map((a) => ({ address: a.address, lat: a.lat, lng: a.lng, nhood: a.nhood }));
    } catch (err) {
      console.log(`${id}: couldn't re-read the address registry (${err.message})`);
    }
  }
  // One row per building: drop unranked "118 A Fair Oaks St" when "118 Fair Oaks St" is listed too.
  const SFX = /^(\d+)\s+(?:[A-Z]|1\/2)\s+/;
  const have = new Set(c.result.candidates.map((x) => String(x.address).toLowerCase()));
  const kept = c.result.candidates.filter((x) => !(x.status === 'listed' && SFX.test(x.address) && have.has(x.address.replace(SFX, '$1 ').toLowerCase())));
  const folded = c.result.candidates.length - kept.length;
  c.result.candidates = kept;
  const changed = await relinkCase(c);
  await fs.writeFile(`${file}.tmp`, JSON.stringify(c, null, 2));
  await fs.rename(`${file}.tmp`, file);
  console.log(`${id}: ${added ? `${added} missing addresses added, ` : ''}${folded ? `${folded} letter-suffix duplicates folded, ` : ''}${changed} of ${c.result?.candidates?.length || 0} Street View links re-aimed`);
}
