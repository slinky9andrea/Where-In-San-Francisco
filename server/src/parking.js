import { config } from './config.js';
import { fetchJson } from './net.js';

// Residential Permit Parking (RPP) areas and building units, from DataSF.
//
// San Francisco's street-cleaning signs carry no zone; the letter people see
// on a parking sign ("2 HOUR PARKING … EXCEPT AREA O PERMITS") is the RPP area.
// These datasets' column names aren't fixed in code: each is learned from one
// row the first time, so a renamed column doesn't break the tool.

const BLOCKFACES = 'hi6h-neyh'; // Parking regulations (by blockface), incl. RPP area letters
const PARCELS = 'i886-hxz9'; // Residential Parking Permit Eligibility Parcels
const ADDRESSES = 'ramy-di5m'; // Addresses with Units (Enterprise Addressing System)

const headers = () => (config.socrataToken ? { 'X-App-Token': config.socrataToken } : {});
const domains = () => [...new Set([config.openDataDomain, 'data.sfgov.org', 'data.sf.gov'].filter(Boolean))];
const soqlStr = (s) => String(s).replace(/'/g, "''");

async function get(dataset, params) {
  let lastErr;
  for (const d of domains()) {
    const url = `https://${d}/resource/${dataset}.json?${params}`;
    try {
      return { rows: await fetchJson(url, { headers: headers() }), url: `https://${d}/resource/${dataset}.json` };
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr;
}

const schemas = new Map();
async function schemaOf(dataset) {
  if (schemas.has(dataset)) return schemas.get(dataset);
  const { rows } = await get(dataset, new URLSearchParams({ $limit: '1' }));
  const row = rows[0] || {};
  const keys = Object.keys(row);
  const geomKeys = keys.filter((k) => row[k] && typeof row[k] === 'object' && (Array.isArray(row[k].coordinates) || row[k].type));
  const s = { keys, row, geomKeys };
  schemas.set(dataset, s);
  return s;
}

// Points from any GeoJSON geometry: a representative point and every vertex.
function vertices(g) {
  if (!g) return [];
  const flat = (c) => (typeof c[0] === 'number' ? [c] : c.flatMap(flat));
  return Array.isArray(g.coordinates) ? flat(g.coordinates).map(([lng, lat]) => ({ lat, lng })) : [];
}
const middle = (pts) => (pts.length ? pts[Math.floor(pts.length / 2)] : null);

function summarisePoints(points) {
  if (!points.length) return null;
  const lats = points.map((p) => p.lat);
  const lngs = points.map((p) => p.lng);
  return {
    south: Math.min(...lats), north: Math.max(...lats), west: Math.min(...lngs), east: Math.max(...lngs),
    center: { lat: lats.reduce((a, b) => a + b, 0) / lats.length, lng: lngs.reduce((a, b) => a + b, 0) / lngs.length },
  };
}

// Blockfaces (street sides) whose parking signs carry one of these RPP area letters.
export async function rppArea({ areas = [], street } = {}) {
  const letters = [...new Set(areas.map((a) => String(a).toUpperCase().replace(/^AREA\s*/, '').replace(/[^A-Z]/g, '')).filter(Boolean))].slice(0, 6);
  if (!letters.length) throw new Error('Give one or more RPP area letters, e.g. ["O", "E"].');
  const out = [];
  const notes = [];

  // 1. Blockfaces from the parking regulations dataset.
  try {
    const s = await schemaOf(BLOCKFACES);
    const areaCols = s.keys.filter((k) => /rpp/i.test(k) && typeof s.row[k] !== 'object');
    if (!areaCols.length) throw new Error(`no RPP column among ${s.keys.join(', ')}`);
    const nameCols = s.keys.filter((k) => /street|st_?name|^name$|corridor|cnn_?name/i.test(k) && typeof s.row[k] === 'string');
    const geom = s.geomKeys[0];
    const inList = letters.map((l) => `'${soqlStr(l)}'`).join(', ');
    const where = [`(${areaCols.map((c) => `upper(${c}) in (${inList})`).join(' OR ')})`];
    if (street && nameCols[0]) where.push(`upper(${nameCols[0]}) like '%${soqlStr(street.toUpperCase())}%'`);
    const { rows, url } = await get(BLOCKFACES, new URLSearchParams({ $where: where.join(' AND '), $limit: '3000' }));
    for (const letter of letters) {
      const mine = rows.filter((r) => areaCols.some((c) => String(r[c] || '').toUpperCase() === letter));
      const pts = mine.map((r) => middle(vertices(r[geom]))).filter(Boolean);
      const streets = new Map();
      for (const r of mine) {
        const n = nameCols.map((c) => r[c]).find(Boolean);
        if (n) streets.set(n, (streets.get(n) || 0) + 1);
      }
      out.push({ area: letter, source: url, blockfaces: mine.length, box: summarisePoints(pts), streets: [...streets.entries()].sort((a, b) => b[1] - a[1]).map(([n]) => n), samples: pts.filter((_, i) => i % Math.max(1, Math.floor(pts.length / 12)) === 0).slice(0, 12) });
    }
  } catch (e) {
    notes.push(`Parking regulations dataset (${BLOCKFACES}): ${e.message}`);
  }

  // 2. If that found nothing, the RPP eligibility parcels.
  if (!out.some((a) => a.blockfaces)) {
    try {
      const s = await schemaOf(PARCELS);
      const areaCols = s.keys.filter((k) => /rpp|area|elig/i.test(k) && typeof s.row[k] === 'string');
      if (!areaCols.length) throw new Error(`no area column among ${s.keys.join(', ')}`);
      const geom = s.geomKeys[0];
      const inList = letters.map((l) => `'${soqlStr(l)}'`).join(', ');
      const { rows, url } = await get(PARCELS, new URLSearchParams({ $where: areaCols.map((c) => `upper(${c}) in (${inList})`).join(' OR '), $limit: '5000' }));
      out.length = 0;
      for (const letter of letters) {
        const mine = rows.filter((r) => areaCols.some((c) => String(r[c] || '').toUpperCase() === letter));
        const pts = mine.map((r) => middle(vertices(r[geom]))).filter(Boolean);
        out.push({ area: letter, source: url, parcels: mine.length, box: summarisePoints(pts), streets: [], samples: pts.filter((_, i) => i % Math.max(1, Math.floor(pts.length / 12)) === 0).slice(0, 12) });
      }
    } catch (e) {
      notes.push(`RPP parcels dataset (${PARCELS}): ${e.message}`);
    }
  }
  return { areas: out, notes };
}

// Buildings that have a given unit (e.g. "A"), from the address registry,
// near a point and/or on a street. One entry per building, nearest first.
export async function buildingsWithUnit({ unit, street, nhood, near, limit = 80 }, metresBetween) {
  const u = String(unit || '').trim().toUpperCase();
  if (!u) throw new Error('Give a unit, e.g. "A".');
  if (!street && !near && !nhood) throw new Error('A unit search needs a street, a neighborhood or a point (near) to search around.');
  const s = await schemaOf(ADDRESSES);
  const unitCol = s.keys.find((k) => /^unit(_number|_num)?$/i.test(k)) || s.keys.find((k) => /unit/i.test(k) && !/eas|id|type|count/i.test(k));
  if (!unitCol) throw new Error(`the address registry has no unit column (${s.keys.join(', ')})`);
  const where = [`upper(${unitCol})='${soqlStr(u)}'`];
  if (street) where.push(`upper(street_name) like '%${soqlStr(street.toUpperCase().replace(/\b(ST|STREET|AVE|AVENUE|BLVD|TER|WAY|PL|CT|DR|LN)\b\.?/g, '').trim())}%'`);
  if (nhood) where.push(`upper(nhood) like '%${soqlStr(nhood.toUpperCase())}%'`);
  const geom = s.geomKeys[0];
  const r = near ? Math.min(3000, Math.max(50, Number(near.radius_m) || 600)) : null;
  if (near && geom) where.push(`within_circle(${geom}, ${near.lat}, ${near.lng}, ${r})`);
  const { rows, url } = await get(ADDRESSES, new URLSearchParams({ $where: where.join(' AND '), $limit: '3000' }));
  const buildings = new Map();
  for (const row of rows) {
    const addr = `${row.address_number}${row.address_number_suffix ? ` ${row.address_number_suffix}` : ''} ${titleCase(row.street_name)}${row.street_type ? ` ${titleCase(row.street_type)}` : ''}`;
    if (buildings.has(addr)) continue;
    const lat = parseFloat(row.latitude);
    const lng = parseFloat(row.longitude);
    buildings.set(addr, { address: addr, nhood: row.nhood || '', zip: row.zip_code || '', lat: Number.isFinite(lat) ? lat : null, lng: Number.isFinite(lng) ? lng : null });
  }
  let list = [...buildings.values()];
  if (near) {
    list = list
      .filter((a) => a.lat != null)
      .map((a) => ({ ...a, dist: Math.round(metresBetween(near, a)) }))
      .filter((a) => a.dist <= r)
      .sort((a, b) => a.dist - b.dist);
  }
  return { list, shown: list.slice(0, Math.min(200, Math.max(1, Number(limit) || 80))), source: url };
}

const titleCase = (s = '') => String(s).toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
