// What kind of building stands at each address, from the Assessor's secured
// property tax roll (DataSF wv5m-vpq2): use (house, flats, shop with flats
// above, apartments, commercial…), number of stories and units, year built.
// Used to cut a street or area down to the buildings that fit a description
// ("a single-family house", "three stories", "built before 1910").
import { config } from './config.js';
import { fetchJson } from './net.js';

export const BUILDING_DATASET = 'wv5m-vpq2';

const headers = () => (config.socrataToken ? { 'X-App-Token': config.socrataToken } : {});
const soqlStr = (s) => String(s).replace(/'/g, "''");
const titleCase = (s = '') => String(s).toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase());

// Kinds of building → the Assessor's property class (and use) wording.
export const BUILDING_KINDS = {
  house: { label: 'Single-family house', where: (c) => `${c.cls} like 'Dwelling%'` },
  flats: { label: 'Flats or duplex', where: (c) => `(${c.cls} like 'Flats%' OR ${c.cls} like 'Apartment 4 units%')` },
  shop_with_flats: { label: 'Shop with flats above', where: (c) => `${c.cls} like 'Flat & Store%'` },
  apartments: { label: 'Apartment building', where: (c) => `${c.cls} like 'Apartment%'` },
  condo: { label: 'Condominiums', where: (c) => `${c.cls} like '%Condominium%'` },
  commercial: { label: 'Commercial (shops, offices, banks)', where: (c) => `${c.use} like 'Commercial%'` },
  industrial: { label: 'Industrial', where: (c) => `${c.use} like 'Industrial%'` },
  residential: { label: 'Any residential', where: (c) => `${c.use} like '%Residential%'` },
};

const TYPES = { ST: 'St', AV: 'Ave', BL: 'Blvd', DR: 'Dr', TR: 'Ter', TE: 'Ter', WY: 'Way', CT: 'Ct', PL: 'Pl', LN: 'Ln', RD: 'Rd', AL: 'Alley', HY: 'Hwy', CR: 'Cir', PK: 'Park', WK: 'Walk', SQ: 'Sq', PZ: 'Plaza', ST0: 'St' };

// "2634 2632 CLEMENT             ST0000" → { from: 2632, to: 2634, street: 'Clement St', unit: '' }
export function parseLocation(loc = '') {
  const parts = String(loc).trim().split(/\s+/);
  if (parts.length < 3 || !/^\d{4}$/.test(parts[0]) || !/^\d{4}[A-Z]?$/.test(parts[1])) return null;
  const to = parseInt(parts[0], 10);
  const from = parseInt(parts[1], 10);
  if (!from) return null;
  const last = parts[parts.length - 1];
  let name = parts.slice(2, -1);
  let type = '';
  let unit = '';
  if (last.length > 4) {
    unit = last.slice(-4);
    type = last.slice(0, -4);
  } else if (/^\d{4}$|^[0-9A-Z]{4}$/.test(last) && name.length) {
    unit = last;
  } else {
    name = parts.slice(2);
  }
  if (!name.length) return null;
  const street = `${titleCase(name.join(' '))}${type ? ` ${TYPES[type] || titleCase(type)}` : ''}`.replace(/\b(\d+)(St|Nd|Rd|Th)\b/g, (m, n, s) => n + s.toLowerCase());
  return { from, to: to && to !== from ? to : null, street, unit: /^0+$/.test(unit) ? '' : unit.replace(/^0+/, '') };
}

let latestYear = null;
async function rollYear() {
  if (latestYear) return latestYear;
  const rows = await fetchJson(`https://${config.openDataDomain}/resource/${BUILDING_DATASET}.json?$select=max(closed_roll_year) as y`, { headers: headers() });
  latestYear = Number(rows?.[0]?.y) || null;
  return latestYear;
}

const STREET_SUFFIX = /\s+(STREET|ST|AVENUE|AVE|AV|BOULEVARD|BLVD|DRIVE|DR|WAY|WY|TERRACE|TER|PLACE|PL|COURT|CT|LANE|LN|ROAD|RD)\.?$/;

export async function findBuildings({ street, kinds = [], stories_min, stories_max, units_min, units_max, built_from, built_to, block, number_from, number_to, number_ends, homes_only, nhood, near, metresBetween }) {
  const ends = String(number_ends ?? '').replace(/\D/g, '');
  const c = { cls: 'property_class_code_definition', use: 'use_definition' };
  const year = await rollYear();
  const clauses = [];
  if (year) clauses.push(`closed_roll_year=${year}`);
  const frag = street ? String(street).toUpperCase().replace(STREET_SUFFIX, '').replace(/[^A-Z0-9 ]/g, '').trim() : '';
  if (frag) clauses.push(`upper(property_location) like '% ${soqlStr(frag)} %'`);
  if (nhood) clauses.push(`upper(analysis_neighborhood) like '%${soqlStr(String(nhood).toUpperCase())}%'`);
  if (!frag && !nhood && !near) throw new Error('Give a street, a neighborhood or a point to look in.');
  const want = (kinds || []).map((k) => String(k).toLowerCase().replace(/[\s-]+/g, '_')).filter((k) => BUILDING_KINDS[k]);
  if (want.length) clauses.push(`(${want.map((k) => BUILDING_KINDS[k].where(c)).join(' OR ')})`);
  // Homes only: no shops, offices or hotels, including a shop with flats above.
  if (homes_only) clauses.push(`(${c.use} is null OR ${c.use} not like 'Commercial%') AND (${c.cls} is null OR (${c.cls} not like '%Store%' AND ${c.cls} not like '%Office%' AND ${c.cls} not like '%Hotel%' AND ${c.cls} not like '%Commercial%'))`);
  if (built_from) clauses.push(`year_property_built >= '${Number(built_from)}'`);
  if (built_to) clauses.push(`year_property_built <= '${Number(built_to)}'`);

  const url = `https://${config.openDataDomain}/resource/${BUILDING_DATASET}.json`;
  const select = 'property_location,parcel_number,use_definition,property_class_code_definition,year_property_built,number_of_stories,number_of_units,analysis_neighborhood,the_geom';
  const rows = [];
  for (let offset = 0; offset < 40000; offset += 10000) {
    const params = new URLSearchParams({ $where: clauses.join(' AND '), $select: select, $limit: '10000', $offset: String(offset), $order: ':id' });
    const page = await fetchJson(`${url}?${params}`, { headers: headers(), timeoutMs: 60000 });
    rows.push(...page);
    if (page.length < 10000) break;
  }

  // One entry per building (condo units are separate rows at the same number).
  let lo = null;
  let hi = null;
  if (block != null && String(block).trim() !== '') {
    lo = Math.floor(Number(block) / 100) * 100;
    hi = lo + 99;
  } else if (number_from != null) {
    lo = Number(number_from);
    hi = number_to != null ? Number(number_to) : lo + 99;
  }
  const byKey = new Map();
  for (const r of rows) {
    const p = parseLocation(r.property_location);
    if (!p) continue;
    if (frag && !p.street.toUpperCase().startsWith(`${frag} `) && p.street.toUpperCase() !== frag) continue; // Clement, not Clementina
    if (lo != null && (p.from < lo || p.from > hi)) continue;
    // "Ends in 1": the lot's own numbers (the two ends of its range are real door numbers; the ones
    // in between may not exist), and the building is listed under the number that matches.
    let shownNum = p.from;
    if (ends) {
      if (String(p.from).endsWith(ends)) shownNum = p.from;
      else if (p.to && String(p.to).endsWith(ends)) shownNum = p.to;
      else continue;
    }
    const key = `${shownNum}|${p.street}`;
    const pt = r.the_geom?.coordinates ? { lat: Number(r.the_geom.coordinates[1]), lng: Number(r.the_geom.coordinates[0]) } : null;
    const cur = byKey.get(key) || {
      address: `${shownNum} ${p.street}`,
      range: p.to ? `${p.from}–${p.to}` : null,
      num: shownNum,
      classes: new Set(),
      stories: 0,
      units: 0,
      unitRows: 0,
      built: null,
      nhood: r.analysis_neighborhood || null,
      lat: pt?.lat ?? null,
      lng: pt?.lng ?? null,
    };
    cur.classes.add(r.property_class_code_definition || r.use_definition || '?');
    cur.stories = Math.max(cur.stories, Number(r.number_of_stories) || 0);
    cur.units += Number(r.number_of_units) || 0;
    cur.unitRows += 1;
    const y = parseInt(r.year_property_built, 10);
    if (y > 1800 && (!cur.built || y < cur.built)) cur.built = y;
    if (cur.lat == null && pt) Object.assign(cur, pt);
    byKey.set(key, cur);
  }
  let list = [...byKey.values()].map((b) => {
    const condo = [...b.classes].some((x) => /condominium/i.test(x));
    const units = condo ? Math.max(b.units, b.unitRows) : b.units;
    return {
      address: b.address,
      range: b.range,
      num: b.num,
      kind: [...b.classes].map((x) => (/^Dwelling$/i.test(x) ? 'House' : x)).join(' / '),
      stories: b.stories || null,
      units: units || null,
      built: b.built,
      nhood: b.nhood,
      lat: b.lat,
      lng: b.lng,
    };
  });
  if (homes_only) list = list.filter((b) => !/store|office|hotel|commercial|retail|bank|garage/i.test(b.kind || ''));
  // Stories and units are filtered per building: condo rows carry each unit's own floor count.
  if (stories_min != null) list = list.filter((b) => b.stories != null && b.stories >= Number(stories_min));
  if (stories_max != null) list = list.filter((b) => b.stories != null && b.stories <= Number(stories_max));
  if (units_min != null) list = list.filter((b) => (b.units || 0) >= Number(units_min));
  if (units_max != null) list = list.filter((b) => (b.units || 0) <= Number(units_max));
  if (near && Number.isFinite(near.lat) && Number.isFinite(near.lng)) {
    const rad = Math.min(5000, Math.max(50, Number(near.radius_m) || 800));
    list = list
      .filter((b) => b.lat != null)
      .map((b) => ({ ...b, dist: Math.round(metresBetween(near, b)) }))
      .filter((b) => b.dist <= rad)
      .sort((a, b) => a.dist - b.dist);
  } else {
    list.sort((a, b) => a.address.replace(/^\d+\s/, '').localeCompare(b.address.replace(/^\d+\s/, '')) || a.num - b.num);
  }
  return { list, rows: rows.length, year, kinds: want, source: `https://${config.openDataDomain}/d/${BUILDING_DATASET}` };
}

export const describeBuilding = (b) =>
  [b.kind, b.stories ? `${b.stories} stor${b.stories === 1 ? 'y' : 'ies'}` : null, b.units ? `${b.units} unit${b.units === 1 ? '' : 's'}` : null, b.built ? `built ${b.built}` : null]
    .filter(Boolean)
    .join(', ');
