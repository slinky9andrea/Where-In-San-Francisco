import { config } from './config.js';
import { fetchJson } from './net.js';

// Finds the Street View panorama in front of a specific address, and the
// compass heading that faces it.
//
// The nearest panorama to an address point is often the wrong one: a deep lot's
// point can sit closer to the street behind it, a corner lot's to the side
// street, and the point may be nearer a neighbour's frontage. So, for an
// address like "7 Day St":
//   1. take the city's centerline of Day St near the address point (DataSF
//      "Streets – Active and Retired"),
//   2. drop a perpendicular from the address point onto it: that spot on Day St
//      is right in front of number 7,
//   3. use the panorama nearest that spot and turn it to face the address point.
// If the street can't be matched, fall back to Google's own snap for the address
// text, then to the panorama nearest the point. Street View metadata lookups and
// DataSF queries are free; nothing here adds a Google charge.

const STREETS_ID = '3psu-pn9h';
const TYPE_WORDS = /\b(ST|STREET|AVE|AV|AVENUE|BLVD|BOULEVARD|WAY|TER|TERRACE|CT|COURT|PL|PLACE|LN|LANE|DR|DRIVE|RD|ROAD|ALY|ALLEY|HWY|PLZ|PLAZA|CIR|CIRCLE|PARK|WALK|STWY|STAIRWAY|ROW|SQ)\b\.?/g;

const R = 6371000;
const toRad = (d) => (d * Math.PI) / 180;
const toDeg = (r) => (r * 180) / Math.PI;

// Street name from an address, normalized for matching: "7 Day St" → "DAY",
// "284 29th St" → "29TH", "1500 15th Ave" → "15TH".
export function streetKey(text = '') {
  return String(text)
    .toUpperCase()
    .replace(/,.*$/, '')
    .replace(/^\s*\d+[A-Z]?(\s*-\s*\d+[A-Z]?)?(\s+(?:[A-Z]|1\/2)(?=\s+\S+\s+\S))?\s+/, '')
    .replace(TYPE_WORDS, '')
    .replace(/\b0+(\d)/g, '$1')
    .replace(/[^A-Z0-9]/g, '');
}

export function houseNumber(text = '') {
  const m = String(text).match(/^\s*(\d+)/);
  return m ? Number(m[1]) : null;
}

export function bearing(a, b) {
  const y = Math.sin(toRad(b.lng - a.lng)) * Math.cos(toRad(b.lat));
  const x = Math.cos(toRad(a.lat)) * Math.sin(toRad(b.lat)) - Math.sin(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.cos(toRad(b.lng - a.lng));
  return ((Math.round(toDeg(Math.atan2(y, x))) % 360) + 360) % 360;
}

export function metres(a, b) {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// Closest point to p on a set of polylines ([[lng,lat],…] arrays), in a local
// flat projection around p (fine at city-block scale).
export function closestOnLines(p, lines) {
  const kx = Math.cos(toRad(p.lat)) * (Math.PI / 180) * R;
  const ky = (Math.PI / 180) * R;
  const xy = ([lng, lat]) => [(lng - p.lng) * kx, (lat - p.lat) * ky];
  let best = null;
  for (const line of lines) {
    for (let i = 0; i + 1 < line.length; i++) {
      const [ax, ay] = xy(line[i]);
      const [bx, by] = xy(line[i + 1]);
      const dx = bx - ax;
      const dy = by - ay;
      const len2 = dx * dx + dy * dy;
      const t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
      const cx = ax + t * dx;
      const cy = ay + t * dy;
      const d = Math.hypot(cx, cy);
      const len = Math.sqrt(len2) || 1;
      // dir: one metre along the street, in degrees
      if (!best || d < best.dist) best = { dist: d, lat: p.lat + cy / ky, lng: p.lng + cx / kx, dir: { dLat: dy / len / ky, dLng: dx / len / kx } };
    }
  }
  return best;
}

const linesOf = (g) => (!g ? [] : g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : []);

// The streets dataset's column names, learned from one row (cached).
let schema = null;
async function streetsSchema(base, headers) {
  if (schema) return schema;
  const [row = {}] = await fetchJson(`${base}?$limit=1`, { headers });
  const keys = Object.keys(row);
  const geom = keys.find((k) => row[k] && typeof row[k] === 'object' && Array.isArray(row[k].coordinates));
  const name =
    ['streetname', 'street', 'st_name', 'full_street_name', 'street_name', 'streetname_full'].find((k) => k in row) ||
    keys.find((k) => /street|st_?name/i.test(k) && typeof row[k] === 'string');
  if (!geom || !name) throw new Error(`streets dataset: no geometry/name column in ${keys.join(',')}`);
  schema = { geom, name };
  return schema;
}

// The point on the address's own street right in front of it.
async function frontagePoint(street, point) {
  const headers = config.socrataToken ? { 'X-App-Token': config.socrataToken } : {};
  const domains = [...new Set([config.openDataDomain, 'data.sfgov.org'].filter(Boolean))];
  let lastErr;
  for (const d of domains) {
    const base = `https://${d}/resource/${STREETS_ID}.json`;
    try {
      const { geom, name } = await streetsSchema(base, headers);
      const params = new URLSearchParams({
        $where: `within_circle(${geom}, ${point.lat}, ${point.lng}, 250)`,
        $select: `${name}, ${geom}`,
        $limit: '200',
      });
      const rows = await fetchJson(`${base}?${params}`, { headers });
      const lines = rows.filter((r) => streetKey(`1 ${r[name] || ''}`) === street).flatMap((r) => linesOf(r[geom]));
      if (!lines.length) return null;
      return closestOnLines(point, lines);
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr;
}

async function metadata(location, radius) {
  const meta = await fetchJson(
    `https://maps.googleapis.com/maps/api/streetview/metadata?${new URLSearchParams({ location, source: 'outdoor', radius: String(radius), key: config.mapsKey })}`,
  );
  if (meta.status !== 'OK') return null;
  return { id: meta.pano_id, lat: meta.location.lat, lng: meta.location.lng, date: meta.date, copyright: meta.copyright || '' };
}

// Google's own Street View car imagery says "© Google"; photospheres people
// upload carry their own name ("© tony tran") and are skipped.
export const isGoogleImagery = (pano) => /google/i.test(pano?.copyright || '');

const offsetPoint = (p, metresN, metresE) => ({
  lat: p.lat + metresN / 111320,
  lng: p.lng + metresE / (111320 * Math.cos(toRad(p.lat))),
});

// The nearest panorama from Google's own Street View. If the nearest one is a
// person's photo, look a few metres away: along the street when its direction
// is known, otherwise in a ring around the point. Metadata lookups are free.
export async function googlePanoNear(location, radius = 50, along = null) {
  const first = await metadata(location, radius);
  if (!first || isGoogleImagery(first)) return first;
  const m = String(location).match(/^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/);
  const p = m ? { lat: Number(m[1]), lng: Number(m[2]) } : { lat: first.lat, lng: first.lng };
  const tries = [];
  if (along) {
    for (const d of [6, -6, 12, -12, 20, -20, 30, -30]) tries.push({ lat: p.lat + along.dLat * d, lng: p.lng + along.dLng * d });
  } else {
    for (const r of [10, 20, 35]) for (let a = 0; a < 360; a += 45) tries.push(offsetPoint(p, r * Math.cos(toRad(a)), r * Math.sin(toRad(a))));
  }
  const seen = new Set([first.id]);
  for (const t of tries) {
    const pano = await metadata(`${t.lat},${t.lng}`, 25).catch(() => null);
    if (!pano || seen.has(pano.id)) continue;
    seen.add(pano.id);
    if (isGoogleImagery(pano) && metres(pano, p) <= Math.max(radius, 60)) return pano;
  }
  return null;
}

// Whether a given panorama id is Google's own imagery (cached; free lookup).
const idCheck = new Map();
export async function isGooglePanoId(id) {
  if (idCheck.has(id)) return idCheck.get(id);
  const meta = await fetchJson(`https://maps.googleapis.com/maps/api/streetview/metadata?${new URLSearchParams({ pano: id, key: config.mapsKey })}`).catch(() => null);
  const ok = meta?.status === 'OK' && /google/i.test(meta.copyright || '');
  idCheck.set(id, ok);
  return ok;
}

const panoNear = (location, radius, along) => googlePanoNear(location, radius, along);

// The Google panorama closest to a spot (the point on the street in front of
// a house). Google's lookup returns *a* panorama within the radius, not always
// the nearest, and the nearest is often a person's photosphere, so probe a few
// small circles at and along the street, keep only Google's own imagery, and
// pick the one closest to the spot. Metadata lookups are free.
export async function closestGooglePano(spot, dir = null, maxDist = 60) {
  const at = (d) => (dir ? { lat: spot.lat + dir.dLat * d, lng: spot.lng + dir.dLng * d } : spot);
  const probes = [
    { p: spot, r: 10 },
    { p: spot, r: 20 },
    { p: spot, r: 40 },
  ];
  if (dir) for (const d of [7, -7, 14, -14, 22, -22]) probes.push({ p: at(d), r: 9 });
  else for (const r of [12, 25]) for (let a = 0; a < 360; a += 90) probes.push({ p: offsetPoint(spot, r * Math.cos(toRad(a)), r * Math.sin(toRad(a))), r: 10 });
  const found = await Promise.all(probes.map(({ p, r }) => metadata(`${p.lat},${p.lng}`, r).catch(() => null)));
  let best = null;
  const seen = new Set();
  for (const pano of found) {
    if (!pano || seen.has(pano.id) || !isGoogleImagery(pano)) continue;
    seen.add(pano.id);
    const d = metres(pano, spot);
    if (d <= maxDist && (!best || d < best.d)) best = { pano, d };
  }
  return best ? { ...best.pano, off: Math.round(best.d) } : null;
}

const cache = new Map();

// { pano, heading, target, method } or null. `point` is the address's own
// coordinates (from the city's address registry when possible).
export async function frontView({ address, lat, lng }) {
  if (!config.mapsKey) return null;
  const point = Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
  const street = address && houseNumber(address) != null ? streetKey(address) : '';
  const key = `${street}|${address || ''}|${point ? `${point.lat.toFixed(6)},${point.lng.toFixed(6)}` : ''}`;
  if (cache.has(key)) return cache.get(key);
  const done = (v) => {
    cache.set(key, v);
    return v;
  };

  // 1. In front of the address, on its own street.
  if (point && street) {
    try {
      const front = await frontagePoint(street, point);
      if (front && front.dist < 120) {
        // Aim a few metres off the centreline toward the house, so that where Google has
        // pictures from both lanes, the one on the house's side wins: it's closer to the
        // house, and Google labels a picture with the address nearest the camera.
        const k = front.dist > 0 ? Math.min(5, front.dist * 0.4) / front.dist : 0;
        const spot = { ...front, lat: front.lat + (point.lat - front.lat) * k, lng: front.lng + (point.lng - front.lng) * k };
        const pano = await closestGooglePano(spot, front.dir);
        if (pano) {
          return done({ pano, heading: bearing(pano, point), target: point, front, method: 'frontage' });
        }
      }
    } catch (e) {
      console.error(`[frontage] ${address}: ${e.message}`);
    }
  }

  // 2. Google's snap for the address text, turned toward the point when known.
  if (address && houseNumber(address) != null) {
    try {
      const pano = await panoNear(/san francisco/i.test(address) ? address : `${address}, San Francisco, CA`, 50);
      if (pano && (!point || metres(pano, point) < 80)) {
        return done({ pano, heading: point && metres(pano, point) >= 4 ? bearing(pano, point) : null, target: point, method: 'address' });
      }
    } catch {
      /* next */
    }
  }

  // 3. The panorama nearest the point.
  if (point) {
    try {
      const pano = await closestGooglePano(point, null, 80);
      if (pano) return done({ pano, heading: metres(pano, point) >= 4 ? bearing(pano, point) : null, target: point, method: 'nearest' });
    } catch {
      /* none */
    }
  }
  return done(null);
}

// Every active segment of a street, in address order, with the address range
// on each side and the cross streets: what a street scan walks along.
export async function streetSegments(streetText) {
  const headers = config.socrataToken ? { 'X-App-Token': config.socrataToken } : {};
  const key = streetKey(`1 ${streetText}`);
  if (!key) return [];
  const base = `https://${config.openDataDomain}/resource/${STREETS_ID}.json`;
  const { geom, name } = await streetsSchema(base, headers);
  const first = key.split(' ')[0].replace(/'/g, "''");
  const rows = await fetchJson(`${base}?${new URLSearchParams({ $where: `upper(${name}) like '${first}%'`, $limit: '1000' })}`, { headers });
  const num = (v) => Math.round(Number(v) || 0);
  return rows
    .filter((r) => r.active !== false && streetKey(`1 ${r[name] || ''}`) === key)
    .map((r) => ({
      cnn: r.cnn,
      name: r[name],
      from: r.f_st || '',
      to: r.t_st || '',
      left: [num(r.lf_fadd), num(r.lf_toadd)],
      right: [num(r.rt_fadd), num(r.rt_toadd)],
      lines: linesOf(r[geom]),
    }))
    .filter((s) => s.lines.length && (s.left[1] || s.right[1]))
    .sort((a, b) => Math.min(...[a.left[0], a.right[0]].filter(Boolean)) - Math.min(...[b.left[0], b.right[0]].filter(Boolean)));
}

// "34th", "34TH AVE", "05TH AVE", "34th Avenue" → "34TH"; "Pino Aly" → "PINO"
const crossKey = (x = '') =>
  String(x).toUpperCase().replace(/[.,#]/g, ' ').replace(/\b0+(\d)/g, '$1')
    .replace(/\b(STREET|ST|AVENUE|AVE|AV|BOULEVARD|BLVD|ALLEY|ALY|WAY|TERRACE|TER|PLACE|PL|COURT|CT|LANE|LN|DRIVE|DR|ROAD|RD)\b/g, ' ')
    .replace(/\s+/g, ' ').trim();

const segNums = (sg) => [...sg.left, ...sg.right].filter((n) => n > 0);

// The blocks of `street` between two cross streets: address range and the cross streets in between.
// Works from address numbers, so split, duplicated or gapped segments don't matter.
export async function blocksBetween(street, crossA, crossB) {
  const segs = await streetSegments(street);
  if (!segs.length) throw new Error(`No street called "${street}" in the city's street map.`);
  // Where a cross street meets this street, as an address number.
  const at = (cross) => {
    const k = crossKey(cross);
    for (const sg of segs) {
      const nums = segNums(sg);
      if (!nums.length) continue;
      const rising = (sg.left[1] || sg.right[1]) >= (sg.left[0] || sg.right[0]);
      const [lo, hi] = [Math.min(...nums), Math.max(...nums) + 1];
      if (crossKey(sg.from) === k) return rising ? lo : hi;
      if (crossKey(sg.to) === k) return rising ? hi : lo;
    }
    return null;
  };
  const pa = at(crossA);
  const pb = at(crossB);
  if (pa == null || pb == null) {
    const names = [...new Set(segs.flatMap((sg) => [sg.from, sg.to]).filter((n) => n && !/^(END|UNNAMED|EASEMENT)/i.test(n)))].map(titleCaseName).slice(0, 60).join(', ');
    throw new Error(`${titleCaseName(segs[0].name || street)} doesn't meet ${pa == null ? crossA : crossB} in the city's street map. Its cross streets: ${names}`);
  }
  const [lo, hi] = pa < pb ? [pa, pb] : [pb, pa];
  const inside = segs.filter((sg) => {
    const nums = segNums(sg);
    return nums.length && Math.min(...nums) >= lo && Math.max(...nums) < hi;
  });
  if (!inside.length) throw new Error(`No addresses on ${street} between ${crossA} and ${crossB}.`);
  const nums = inside.flatMap(segNums);
  const ends = new Set([crossKey(crossA), crossKey(crossB)]);
  const crossings = [...new Set(inside.flatMap((sg) => [sg.from, sg.to]))]
    .filter((n) => n && !ends.has(crossKey(n)) && !/^(END|UNNAMED|EASEMENT)/i.test(n))
    .map(titleCaseName);
  return {
    street: titleCaseName(segs[0].name || street),
    from: Math.min(...nums),
    to: Math.max(...nums),
    between: [titleCaseName(crossA), titleCaseName(crossB)],
    crossings,
    blocks: new Set(inside.map((sg) => `${crossKey(sg.from)}|${crossKey(sg.to)}`)).size,
  };
}

const titleCaseName = (s = '') => String(s).replace(/\b0+(\d)/g, '$1').toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase()).replace(/\b(\d+)(St|Nd|Rd|Th)\b/g, (m, n, x) => n + x.toLowerCase());

// An area bounded by two pairs of streets ("between 34th and 36th Ave, and between
// Kirkham and Lawton"): every street segment inside it, with exact address ranges.
export async function areaBlocks([a1, a2], [b1, b2]) {
  const out = [];
  const errors = [];
  const add = async (street, x, y, boundary = true) => {
    try {
      const r = await blocksBetween(street, x, y);
      if (!out.some((o) => crossKey(o.street) === crossKey(r.street))) out.push(r);
      return r;
    } catch (e) {
      if (boundary) errors.push(e.message); // a side street that stops short (an alley) is just left out
      return null;
    }
  };
  // The two boundary streets of the first pair, between the second pair, and back.
  const ra = await Promise.all([add(a1, b1, b2), add(a2, b1, b2)]);
  const rb = await Promise.all([add(b1, a1, a2), add(b2, a1, a2)]);
  // Streets crossing inside the area (35th Ave between 34th and 36th, an alley…).
  const inner = new Set();
  for (const r of ra) for (const c of r?.crossings || []) inner.add(c);
  for (const c of inner) await add(c, a1, a2, false);
  const inner2 = new Set();
  for (const r of rb) for (const c of r?.crossings || []) inner2.add(c);
  for (const c of inner2) await add(c, b1, b2, false);
  return { blocks: out, errors };
}
