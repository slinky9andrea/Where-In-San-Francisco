// Every San Francisco business of one kind (e.g. every liquor store), from the
// city's Registered Business Locations dataset (DataSF g8m3-pdis). Used when the
// clue is a type of business rather than one name, so the user gets the whole
// list with a Street View link for each, checked or not.
import { config } from './config.js';
import { fetchJson } from './net.js';

export const BUSINESS_DATASET = 'g8m3-pdis';

const headers = () => (config.socrataToken ? { 'X-App-Token': config.socrataToken } : {});
const soqlStr = (s) => String(s).replace(/'/g, "''");
const titleCase = (s = '') => String(s).toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase());

// Column names, learned from one row so a renamed column doesn't break the query.
let schemaPromise = null;
function schema() {
  if (!schemaPromise) {
    // The dataset's own column list; a sample row leaves out empty fields.
    const fromViews = fetchJson(`https://${config.openDataDomain}/api/views/${BUSINESS_DATASET}.json`, { headers: headers() }).then((v) =>
      (v.columns || []).map((c) => c.fieldName).filter((k) => k && !k.startsWith(':')),
    );
    const fromRow = () => fetchJson(`https://${config.openDataDomain}/resource/${BUSINESS_DATASET}.json?$limit=1`, { headers: headers() }).then((rows) => Object.keys(rows[0] || {}));
    schemaPromise = fromViews
      .then((keys) => (keys.length ? keys : fromRow()))
      .catch(() => fromRow())
      .then((keys) => {
        const pick = (...res) => {
          for (const re of res) {
            const k = keys.find((x) => re.test(x));
            if (k) return k;
          }
          return null;
        };
        return {
          keys,
          name: pick(/^dba_name$/, /dba/, /business_name/),
          owner: pick(/^ownership_name$/, /owner/),
          address: pick(/^full_business_address$/, /business_address/, /street_address/, /^address$/),
          city: pick(/^city$/, /city/),
          zip: pick(/^business_zip$/, /zip/),
          locEnd: pick(/^location_end_date$/),
          dbaEnd: pick(/^dba_end_date$/),
          point: pick(/^location$/, /business_location/, /point/, /geom/),
          nhood: pick(/^neighborhoods_analysis_boundaries$/, /neighborhood/, /nhood/),
          kind: pick(/^naic_code_description$/, /naic.*desc/),
        };
      })
      .catch((e) => {
        schemaPromise = null;
        throw e;
      });
  }
  return schemaPromise;
}

function pointOf(v) {
  if (!v) return null;
  let lat;
  let lng;
  if (Array.isArray(v.coordinates)) [lng, lat] = v.coordinates.map(Number); // GeoJSON is [lng, lat]
  else if (v.latitude != null) [lat, lng] = [Number(v.latitude), Number(v.longitude)];
  // Inside San Francisco only (this also catches swapped pairs).
  if (!(lat > 37.6 && lat < 37.85 && lng > -122.56 && lng < -122.33)) return null;
  return { lat, lng };
}

const addrKey = (a = '') =>
  String(a)
    .toLowerCase()
    .replace(/(\s(ste|suite|unit|apt)\b|\s*#).*$/, '')
    .replace(/[^a-z0-9]/g, '')
    .replace(/(street|st|avenue|ave|boulevard|blvd|terrace|ter|way|place|pl|court|ct|drive|dr|lane|ln)$/, '');

// Does a registered name really use the word? "Church" fits "St Kevin Catholic Church" but not
// "Churchill", "Church St Apts", "Church Street Gardens Hoa" or "210 Church, Lp" (a building named
// after its street). Whole words only, plurals included ("liquor" → "Liquors").
const STREET_WORD = /^(st|street|ave|av|avenue|blvd|boulevard|ter|terrace|way|pl|place|ct|court|dr|drive|ln|lane|rd|road|aly|alley)\b/i;
const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export function nameUsesWord(name = '', terms = []) {
  const n = String(name);
  return terms.some((t) => {
    const re = new RegExp(`(^|[^A-Za-z0-9])(${esc(t)}(?:S|ES|'S)?)(?![A-Za-z0-9])`, 'gi');
    for (const m of n.matchAll(re)) {
      const start = m.index + m[1].length;
      const after = n.slice(start + m[2].length).replace(/^[\s.,-]+/, '');
      const before = n.slice(0, start);
      if (STREET_WORD.test(after)) continue; // "Church St", "Church Street Terrace"
      if (/\d[\d\s-]*$/.test(before.trim()) && /^\s*(?:[,.-]|$|\b(?:apts?|apartments|bldg|building|llc|lp|hoa|owners?|condos?|homeowners)\b)/i.test(n.slice(start + m[2].length))) continue; // "210 Church, Lp"
      return true;
    }
    return false;
  });
}

// Words like "liquor" → also "liquors"; whole words in the storefront name.
export async function findBusinesses({ words = [], nhood, street, near, metresBetween }) {
  const s = await schema();
  if (!s.name || !s.address) throw new Error(`the business dataset has unexpected columns (${s.keys.join(', ')})`);
  const terms = [...new Set(words.map((w) => String(w).trim().toUpperCase()).filter(Boolean))];
  if (!terms.length) throw new Error('give at least one word to look for in business names, e.g. "liquor"');
  const nameMatch = terms.map((t) => `upper(${s.name}) like '%${soqlStr(t)}%'`).join(' OR ');
  const clauses = [`(${nameMatch})`];
  if (s.locEnd) clauses.push(`${s.locEnd} IS NULL`);
  if (s.dbaEnd) clauses.push(`${s.dbaEnd} IS NULL`);
  const inSf = [s.city && `upper(${s.city}) like 'SAN FRAN%'`, s.zip && `${s.zip} like '941%'`].filter(Boolean);
  if (inSf.length) clauses.push(`(${inSf.join(' OR ')})`);
  if (street) clauses.push(`upper(${s.address}) like '%${soqlStr(String(street).toUpperCase().trim())}%'`);
  if (nhood && s.nhood) clauses.push(`upper(${s.nhood}) like '%${soqlStr(String(nhood).toUpperCase().trim())}%'`);

  const url = `https://${config.openDataDomain}/resource/${BUSINESS_DATASET}.json`;
  const rows = [];
  // Page through everything (Socrata caps one page); stop at a sane ceiling.
  for (let offset = 0; offset < 10000; offset += 5000) {
    const params = new URLSearchParams({ $where: clauses.join(' AND '), $limit: '5000', $offset: String(offset), $order: ':id' });
    const page = await fetchJson(`${url}?${params}`, { headers: headers(), timeoutMs: 60000 });
    rows.push(...page);
    if (page.length < 5000) break;
  }

  // One entry per storefront address, with every name registered there.
  const byAddr = new Map();
  for (const r of rows) {
    const raw = String(r[s.address] || '').trim();
    if (!/^\d/.test(raw)) continue; // PO boxes and blanks aren't storefronts
    const address = titleCase(raw.replace(/\s+/g, ' '));
    const key = addrKey(address);
    const name = titleCase(String(r[s.name] || '').trim());
    if (!nameUsesWord(name, terms)) continue; // the SQL "like" also matched "Churchill", "Church St Apts"…
    const pt = pointOf(r[s.point]);
    const cur = byAddr.get(key);
    if (cur) {
      if (name && !cur.names.includes(name)) cur.names.push(name);
      if (!cur.lat && pt) Object.assign(cur, pt);
      continue;
    }
    byAddr.set(key, {
      address,
      names: name ? [name] : [],
      lat: pt?.lat ?? null,
      lng: pt?.lng ?? null,
      nhood: s.nhood && r[s.nhood] ? String(r[s.nhood]) : null,
    });
  }
  let list = [...byAddr.values()].map((b) => ({ ...b, name: b.names.join(' / ') }));
  if (near && Number.isFinite(near.lat) && Number.isFinite(near.lng)) {
    const rad = Math.min(8000, Math.max(100, Number(near.radius_m) || 2000));
    list = list
      .filter((b) => b.lat != null)
      .map((b) => ({ ...b, dist: Math.round(metresBetween(near, b)) }))
      .filter((b) => b.dist <= rad)
      .sort((a, b) => a.dist - b.dist);
  } else {
    list.sort((a, b) => (a.nhood || '~').localeCompare(b.nhood || '~') || a.address.localeCompare(b.address, 'en', { numeric: true }));
  }
  return { list, rows: rows.length, terms, source: `https://${config.openDataDomain}/d/${BUSINESS_DATASET}` };
}
