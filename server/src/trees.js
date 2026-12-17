// San Francisco's Street Tree List (DataSF tkzw-k3nq): every tree the city
// tracks on sidewalks and in the public right-of-way, with its species and the
// address it stands in front of. Used to turn a tree clue ("two palms in front
// of number 118") into the addresses that have such trees.
import { config } from './config.js';
import { fetchJson } from './net.js';

export const TREE_DATASET = 'tkzw-k3nq';

const headers = () => (config.socrataToken ? { 'X-App-Token': config.socrataToken } : {});
const soqlStr = (s) => String(s).replace(/'/g, "''");
const titleCase = (s = '') => String(s).toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase());

// Everyday names → the botanical and common names the inventory uses.
// Species are stored as "Washingtonia robusta :: Mexican Fan Palm".
const KINDS = {
  palm: ['PALM', 'WASHINGTONIA', 'PHOENIX', 'SYAGRUS', 'TRACHYCARPUS', 'BUTIA', 'ARCHONTOPHOENIX', 'CHAMAEROPS', 'BRAHEA', 'LIVISTONA', 'JUBAEA', 'SABAL', 'RHOPALOSTYLIS', 'HOWEA'],
  cypress: ['CYPRESS', 'CUPRESSUS', 'HESPEROCYPARIS', 'CUPRESSOCYPARIS'],
  pine: ['PINE', 'PINUS'],
  eucalyptus: ['EUCALYPTUS', 'CORYMBIA', 'GUM'],
  redwood: ['REDWOOD', 'SEQUOIA'],
  'tree fern': ['TREE FERN', 'DICKSONIA', 'CYATHEA', 'SPHAEROPTERIS'],
  bottlebrush: ['BOTTLEBRUSH', 'CALLISTEMON', 'MELALEUCA'],
  'plane tree': ['PLANE', 'SYCAMORE', 'PLATANUS'],
  sycamore: ['PLANE', 'SYCAMORE', 'PLATANUS'],
  olive: ['OLIVE', 'OLEA'],
  cherry: ['CHERRY', 'PRUNUS'],
  plum: ['PLUM', 'PRUNUS'],
  magnolia: ['MAGNOLIA'],
  ginkgo: ['GINKGO', 'MAIDENHAIR'],
  ficus: ['FICUS', 'FIG'],
  'pittosporum': ['PITTOSPORUM', 'VICTORIAN BOX'],
  'yucca': ['YUCCA'],
  'dragon tree': ['DRACAENA', 'DRAGON'],
  'cordyline': ['CORDYLINE', 'CABBAGE'],
};

export function speciesTerms(words = []) {
  const out = new Set();
  for (const w of words) {
    const k = String(w || '').trim().toLowerCase().replace(/s$/, '');
    if (!k) continue;
    const syn = KINDS[k] || KINDS[`${k}s`] || KINDS[String(w).trim().toLowerCase()];
    if (syn) syn.forEach((t) => out.add(t));
    else out.add(String(w).trim().toUpperCase());
  }
  return [...out];
}

// Column names from the dataset's own metadata (a sample row leaves out empty fields).
let schemaPromise = null;
function schema() {
  if (!schemaPromise) {
    const fromViews = fetchJson(`https://${config.openDataDomain}/api/views/${TREE_DATASET}.json`, { headers: headers() }).then((v) =>
      (v.columns || []).map((c) => c.fieldName).filter((k) => k && !k.startsWith(':')),
    );
    const fromRow = () => fetchJson(`https://${config.openDataDomain}/resource/${TREE_DATASET}.json?$limit=1`, { headers: headers() }).then((rows) => Object.keys(rows[0] || {}));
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
          species: pick(/^q?species$/, /species/),
          // Older exports: qaddress "118 Stillings Av"; current: description "118 Stillings Ave | Tree 2".
          address: pick(/^qaddress$/, /address/, /^description$/),
          street: pick(/^onstreet$/),
          cross: pick(/^crossstreet$/),
          nhood: pick(/^analysis_neighborhood$/, /neighborhood/, /nhood/),
          status: pick(/^q?legalstatus$/, /legal/),
          site: pick(/^q?siteinfo$/, /siteinfo/, /site_info/),
          dbh: pick(/^mapdbh$/, /^dbh$/, /diameter/),
          lat: pick(/^latitude$/),
          lng: pick(/^longitude$/),
          point: pick(/^location$/, /point/, /geom/),
        };
      })
      .catch((e) => {
        schemaPromise = null;
        throw e;
      });
  }
  return schemaPromise;
}

function pointOf(r, s) {
  let lat = s.lat ? Number(r[s.lat]) : NaN;
  let lng = s.lng ? Number(r[s.lng]) : NaN;
  const p = s.point ? r[s.point] : null;
  if (!(Number.isFinite(lat) && Number.isFinite(lng)) && p) {
    if (Array.isArray(p.coordinates)) [lng, lat] = p.coordinates.map(Number);
    else if (p.latitude != null) [lat, lng] = [Number(p.latitude), Number(p.longitude)];
  }
  if (!(lat > 37.6 && lat < 37.85 && lng > -122.56 && lng < -122.33)) return null;
  return { lat, lng };
}

// "118X Stillings Av" style addresses → "118 Stillings Ave".
function cleanAddress(a = '') {
  return titleCase(String(a).replace(/\s+/g, ' ').trim())
    .replace(/\bAv\b/, 'Ave')
    .replace(/\bBl\b/, 'Blvd')
    .replace(/\bTe\b/, 'Ter')
    .replace(/\bWy\b/, 'Way');
}

const shortSpecies = (sp = '') => {
  const [bot, common] = String(sp).split('::').map((x) => x.trim());
  return common || bot || 'tree';
};

export async function findTrees({ kinds = [], number, street, nhood, near, min_count = 1, metresBetween }) {
  const s = await schema();
  if (!s.species || !s.address) throw new Error(`the street tree dataset has unexpected columns (${s.keys.join(', ')})`);
  const terms = speciesTerms(kinds);
  if (!terms.length) throw new Error('give a kind of tree, e.g. ["palm"] or ["Mexican fan palm"]');
  // Species read "Washingtonia robusta :: Mexican Fan Palm": match a genus at the
  // start or a word in the common name, so "palm" doesn't catch Acer palmatum.
  const sp = `upper(${s.species})`;
  const clauses = [`(${terms.map((t) => `${sp} like '${soqlStr(t)}%' OR ${sp} like '%::%${soqlStr(t)}%'`).join(' OR ')})`];
  if (number != null && String(number).trim()) {
    const n = String(number).trim().replace(/[^\dA-Za-z]/g, '');
    clauses.push(`(${s.address} like '${soqlStr(n)} %' OR ${s.address} like '${soqlStr(n)}X %')`);
  }
  if (nhood && s.nhood) clauses.push(`upper(${s.nhood}) like '%${soqlStr(String(nhood).toUpperCase().trim())}%'`);
  let streetFrag = '';
  if (street) {
    const frag = String(street).toUpperCase().replace(/\b(STREET|ST|AVENUE|AVE|AV|BOULEVARD|BLVD|DRIVE|DR|WAY|TERRACE|TER|PLACE|PL|COURT|CT|LANE|LN)\.?$/, '').trim();
    // A corner tree is filed under the other street ("1041 Broadway", crossstreet "TAYLOR ST"),
    // so look at the cross street too.
    streetFrag = frag;
    if (frag) {
      const on = `upper(${s.street || s.address}) like '%${soqlStr(frag)}%'`;
      clauses.push(s.cross ? `(${on} OR upper(${s.cross}) like '%${soqlStr(frag)}%')` : on);
    }
  }

  const url = `https://${config.openDataDomain}/resource/${TREE_DATASET}.json`;
  const rows = [];
  for (let offset = 0; offset < 30000; offset += 10000) {
    const params = new URLSearchParams({ $where: clauses.join(' AND '), $limit: '10000', $offset: String(offset), $order: ':id' });
    const page = await fetchJson(`${url}?${params}`, { headers: headers(), timeoutMs: 60000 });
    rows.push(...page);
    if (page.length < 10000) break;
  }

  // One entry per address the trees stand in front of.
  const byAddr = new Map();
  for (const r of rows) {
    const raw = String(r[s.address] || '').split('|')[0].trim();
    if (!/^\d/.test(raw)) continue; // medians, "Fell St & Masonic Ave" and other non-addresses
    const address = cleanAddress(raw.replace(/^(\d+)X\b/i, '$1'));
    const pt = pointOf(r, s);
    const key = address.toLowerCase();
    const cur = byAddr.get(key) || { address, trees: [], lat: 0, lng: 0, pts: 0, nhood: s.nhood ? r[s.nhood] || null : null, corner: null };
    // Filed under another street but at the corner of the one asked for ("1041 Broadway" at Taylor St).
    if (streetFrag && s.cross && !cur.corner) {
      const cross = String(r[s.cross] || '').toUpperCase();
      const on = String(r[s.street] || address).toUpperCase();
      if (cross.includes(streetFrag) && !on.includes(streetFrag)) cur.corner = cleanAddress(cross);
    }
    cur.trees.push({
      species: shortSpecies(r[s.species]),
      site: s.site ? r[s.site] || null : null,
      dbh: s.dbh && r[s.dbh] ? Number(r[s.dbh]) : null,
      status: s.status ? r[s.status] || null : null,
    });
    if (pt) {
      cur.lat += pt.lat;
      cur.lng += pt.lng;
      cur.pts += 1;
    }
    byAddr.set(key, cur);
  }
  const min = Math.max(1, Number(min_count) || 1);
  let list = [...byAddr.values()]
    .filter((a) => a.trees.length >= min)
    .map((a) => {
      const counts = {};
      for (const t of a.trees) counts[t.species] = (counts[t.species] || 0) + 1;
      const desc = Object.entries(counts).map(([k, v]) => `${v} × ${k}`).join(', ');
      return {
        address: a.address,
        count: a.trees.length,
        trees: a.corner ? `${desc} (corner of ${a.corner})` : desc,
        nhood: a.nhood,
        lat: a.pts ? a.lat / a.pts : null,
        lng: a.pts ? a.lng / a.pts : null,
      };
    });
  if (near && Number.isFinite(near.lat) && Number.isFinite(near.lng)) {
    const rad = Math.min(8000, Math.max(50, Number(near.radius_m) || 1500));
    list = list
      .filter((a) => a.lat != null)
      .map((a) => ({ ...a, dist: Math.round(metresBetween(near, a)) }))
      .filter((a) => a.dist <= rad)
      .sort((a, b) => a.dist - b.dist);
  } else {
    list.sort((a, b) => b.count - a.count || a.address.localeCompare(b.address, 'en', { numeric: true }));
  }
  return { list, trees: rows.length, terms, source: `https://${config.openDataDomain}/d/${TREE_DATASET}` };
}
