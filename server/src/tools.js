import * as cheerio from 'cheerio';
import { config } from './config.js';
import { safeFetch, fetchJson } from './net.js';
import { cropOriginal, normalizeForModel } from './image.js';

// Custom tools the agent can call. Each handler returns
//   { content: [...Anthropic content blocks], ui?: {...}, summary: 'short log line' }
// `ui` is forwarded to the browser as live evidence.

const SOURCE_KINDS = [
  'lens', 'vision', 'street_view', 'maps', 'web', 'instagram', 'facebook', 'social_other', 'reddit',
  'sf_gov', 'sf_open_data', 'stairways', 'paint_the_city', 'archive', 'gis', 'murals', 'heritage',
  'art_architecture', 'artist_site', 'news', 'other',
];

export const TOOL_DEFS = [
  {
    name: 'find_addresses',
    description:
      "List real San Francisco addresses from the city's official address registry (DataSF Enterprise Addressing System). Two ways to use it: (1) a house number, or part of one, seen in the photo: pass `number`, narrowed by a street fragment, neighborhood, ZIP or a point and radius; (2) a block, e.g. a caption saying \"800 block of Cole\": pass `street` and `block` (800 → every address 800–899 on Cole, both sides), plus `near` when a source gives a point, so the list comes back nearest-first. Returns each address with its side of the street (odd/even), coordinates and distance, ready for street_view_walk or street_view.",
    input_schema: {
      type: 'object',
      properties: {
        number: { type: 'string', description: 'House number, digits only, e.g. "44". Leave out when using block.' },
        block: { type: 'number', description: 'Hundred block, e.g. 800 for "the 800 block". Needs street.' },
        number_from: { type: 'number', description: 'Optional range start instead of block, e.g. 840. Needs street.' },
        number_to: { type: 'number', description: 'Optional range end (inclusive), e.g. 860.' },
        suffix: { type: 'string', description: 'Optional number suffix such as "A" or "1/2".' },
        street: { type: 'string', description: 'Optional street name or fragment, e.g. "Belvedere" or "ALV" from a partly visible sign.' },
        nhood: { type: 'string', description: 'Optional neighborhood name fragment, e.g. "Mission", "Haight", "Sunset".' },
        zip: { type: 'string', description: 'Optional 5-digit ZIP code.' },
        near: {
          type: 'object',
          properties: { lat: { type: 'number' }, lng: { type: 'number' }, radius_m: { type: 'number', description: 'Default 800, max 5000.' } },
          description: 'Optional: keep only addresses within radius_m metres of this point.',
        },
        limit: { type: 'number', description: 'Max addresses to return (default 80, max 200).' },
      },
    },
  },
  {
    name: 'street_sweeping',
    description:
      "Find every San Francisco block whose street-cleaning schedule matches a sweeping sign, from the city's Street Sweeping Schedule dataset (DataSF). Give the day and hours exactly as on the sign, plus the week pattern if shown (e.g. '1st & 3rd'). Narrow with a street name or fragment, or a point and radius. Returns each matching block with its cross-street limits, side of street and coordinates, ready for street_view.",
    input_schema: {
      type: 'object',
      properties: {
        day: { type: 'string', description: 'Day on the sign, e.g. "Tues", "Thursday", "Mon".' },
        from_hour: { type: 'number', description: 'Start hour, 24h clock (9 for 9AM, 12 for noon, 0 for midnight).' },
        to_hour: { type: 'number', description: 'End hour, 24h clock (11 for 11AM, 14 for 2PM).' },
        weeks: { type: 'array', items: { type: 'number' }, description: 'Weeks of the month the sign lists, e.g. [1,3] for "1st & 3rd", [2,4] for "2nd & 4th". Omit if every week or not shown.' },
        street: { type: 'string', description: 'Optional street name or fragment, e.g. "12th Ave" or "Valencia".' },
        near: {
          type: 'object',
          properties: { lat: { type: 'number' }, lng: { type: 'number' }, radius_m: { type: 'number', description: 'Default 1500, max 6000.' } },
          description: 'Optional: keep only blocks within radius_m metres of this point.',
        },
        limit: { type: 'number', description: 'Max blocks to return (default 60, max 150).' },
      },
      required: ['day'],
    },
  },
  {
    name: 'street_view',
    description:
      'Look at Google Street View at a San Francisco address, intersection or "lat,lng". For a building, pass its "lat,lng" from find_addresses and leave headings out: the camera is aimed straight at that building from the nearest panorama, with a wide frame and a zoomed frame of the upper facade (cornices, brackets, trim). Pass headings (0=N, 90=E, 180=S, 270=W) only for intersections, skyline or views along a street. Use it to confirm or reject a candidate in detail. Each case has a limited number of Street View checks, so pick candidates carefully.',
    input_schema: {
      type: 'object',
      properties: {
        location: { type: 'string', description: 'Address, intersection ("24th St & Harrison St") or "lat,lng". "San Francisco, CA" is added if missing.' },
        headings: { type: 'array', items: { type: 'number' }, maxItems: 4, description: 'Compass headings to view, up to 4.' },
        fov: { type: 'number', description: 'Field of view 20–120. Default 90; use 40–60 to zoom on a wall.' },
        pitch: { type: 'number', description: 'Camera pitch -90–90. Default 5; raise for tall buildings.' },
      },
      required: ['location'],
    },
  },
  {
    name: 'street_view_walk',
    description:
      'Walk a stretch of street in Street View in one call: give up to 8 buildings (use the "lat,lng" from find_addresses, nearest first) and get one frame per building, aimed straight at it from the nearest panorama and labelled with its address. Use it to scan a block for the facade in the photo (colour, siding, bay windows, cornice, brackets, stairs) when a source names a block or a point, then confirm the best one with street_view. Counts as 2 Street View checks.',
    input_schema: {
      type: 'object',
      properties: {
        stops: {
          type: 'array',
          maxItems: 8,
          items: {
            type: 'object',
            properties: {
              label: { type: 'string', description: 'Address to show, e.g. "849 Cole St".' },
              location: { type: 'string', description: '"lat,lng" from find_addresses (best), or an address.' },
            },
            required: ['label', 'location'],
          },
        },
        pitch: { type: 'number', description: 'Camera pitch. Default 12, which shows the whole facade of a 2–3 storey building from across the street.' },
        fov: { type: 'number', description: 'Field of view. Default 75.' },
      },
      required: ['stops'],
    },
  },
  {
    name: 'fetch_page',
    description:
      'This app\'s own page reader. Prefer web_fetch for reading pages; use fetch_page for long list pages (utility box lists, stairway lists), passing `find` to get only the passages that mention your terms, for plain http:// sites such as sfmuralarts.com, and as a fallback when web_fetch fails. Some sites block this reader (HTTP 403); use web_fetch for those.',
    input_schema: {
      type: 'object',
      properties: {
        url: { type: 'string' },
        find: { type: 'string', description: 'Optional. Comma-separated terms; returns only passages around matches.' },
      },
      required: ['url'],
    },
  },
  {
    name: 'view_image',
    description:
      "Look at an image from the web (a Lens or Vision match, an artist's post image, an archive photo) to compare it visually with the submitted photo. Instagram and Facebook image URLs often expire; use thumbnails from search results when possible.",
    input_schema: {
      type: 'object',
      properties: {
        url: { type: 'string' },
        why: { type: 'string', description: 'What you are checking for.' },
      },
      required: ['url'],
    },
  },
  {
    name: 'crop_photo',
    description:
      'Zoom into part of the submitted photo at full original resolution. Use it to read artist signatures (often lower right of a mural), street signs, house numbers, storefront names and small text. Region is fractions of the image: x,y = top-left corner, w,h = size, all 0–1. Lower-right quarter: x=0.6,y=0.6,w=0.4,h=0.4.',
    input_schema: {
      type: 'object',
      properties: {
        x: { type: 'number' },
        y: { type: 'number' },
        w: { type: 'number' },
        h: { type: 'number' },
        why: { type: 'string' },
      },
      required: ['x', 'y', 'w', 'h'],
    },
  },
  {
    name: 'sf_open_data',
    description:
      `Query San Francisco's open data portal (${config.openDataDomain}, Socrata). action "search" finds datasets by keyword (e.g. "addresses", "registered business locations", "landmarks", "public art", "street trees", "street sweeping"). action "query" queries one dataset by id with full-text $q or a SoQL $where, e.g. find a business name from a storefront sign, or the full address for a house number and street.`,
    input_schema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['search', 'query'] },
        q: { type: 'string', description: 'Keywords (search) or full-text search within the dataset (query).' },
        dataset_id: { type: 'string', description: 'For query: the 4x4 id, e.g. "g8m3-pdis".' },
        where: { type: 'string', description: 'For query: optional SoQL $where clause.' },
        select: { type: 'string', description: 'For query: optional $select columns.' },
        limit: { type: 'number', description: 'Rows, max 50. Default 15.' },
      },
      required: ['action'],
    },
  },
  {
    name: 'submit_findings',
    description:
      'Submit your final answer. Call this exactly once, at the end. Every evidence item must have a real URL you saw in a tool result — never invent links. Include evidence that argues against the answer too.',
    input_schema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['solved', 'likely', 'unsolved'], description: 'solved = location confirmed by Street View or an exact independent source; likely = strong but unconfirmed; unsolved = no confident location.' },
        identification: {
          type: 'object',
          properties: {
            what: { type: 'string', description: 'Short name of what the photo shows, e.g. "“Carnaval” mural by Daniel Galvez".' },
            category: { type: 'string', enum: ['mural', 'sign', 'building', 'sculpture', 'utility_box', 'stairway', 'storefront', 'landmark', 'street_scene', 'historic_photo', 'other'] },
            description: { type: 'string', description: '2–4 sentences on what it is and what makes it identifiable.' },
            artist: { type: 'string' },
            year: { type: 'string' },
            confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
          },
          required: ['what', 'category', 'description', 'confidence'],
        },
        location: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            address: { type: 'string' },
            cross_streets: { type: 'string' },
            neighborhood: { type: 'string' },
            lat: { type: 'number' },
            lng: { type: 'number' },
            heading: { type: 'number', description: 'Compass heading that looks at the subject from the street, if known.' },
            notes: { type: 'string', description: 'Which wall/side, how to see it, if it still exists.' },
          },
        },
        candidates: {
          type: 'array',
          maxItems: 40,
          description:
            'Every specific address or spot you considered, one entry each — including the final answer, the ones you ruled out and the ones you could not check. Use exact addresses from find_addresses or street_view. List the best candidates first.',
          items: {
            type: 'object',
            properties: {
              address: { type: 'string', description: 'Street address or intersection, e.g. "44 Belvedere St".' },
              neighborhood: { type: 'string' },
              lat: { type: 'number' },
              lng: { type: 'number' },
              heading: { type: 'number', description: 'Compass heading from the street that faces the subject, if known.' },
              status: { type: 'string', enum: ['confirmed', 'likely', 'possible', 'ruled_out', 'unchecked'] },
              fits: { type: 'string', description: 'Which clues this candidate matches (number, street, neighborhood, style…).' },
              street_view_note: { type: 'string', description: 'What Street View showed, or why it was ruled out. Empty if not checked.' },
            },
            required: ['address', 'status', 'fits'],
          },
        },
        signature: {
          type: 'object',
          properties: {
            found: { type: 'boolean' },
            text: { type: 'string' },
            position: { type: 'string' },
          },
        },
        verification: {
          type: 'object',
          properties: {
            lens: { type: 'string', enum: ['match', 'partial', 'no_match', 'not_run'] },
            street_view: { type: 'string', enum: ['match', 'partial', 'mismatch', 'not_checked', 'unavailable'] },
            summary: { type: 'string', description: 'How the sources agree or disagree, 2–4 sentences.' },
          },
          required: ['lens', 'street_view', 'summary'],
        },
        evidence: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              kind: { type: 'string', enum: SOURCE_KINDS },
              title: { type: 'string' },
              url: { type: 'string' },
              detail: { type: 'string', description: 'What this source shows and why it matters (1–2 sentences).' },
              supports: { type: 'string', enum: ['location', 'identity', 'artist', 'context', 'contradicts'] },
              strength: { type: 'string', enum: ['strong', 'moderate', 'weak'] },
              image: { type: 'string', description: 'Optional thumbnail URL from a tool result.' },
            },
            required: ['kind', 'title', 'url', 'detail', 'supports', 'strength'],
          },
        },
        sources_checked: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              source: { type: 'string' },
              result: { type: 'string', enum: ['found', 'nothing', 'skipped'] },
              note: { type: 'string' },
            },
            required: ['source', 'result'],
          },
          description: 'Each SF-specific source and social platform you checked, and what came of it.',
        },
        alternatives: {
          type: 'array',
          items: { type: 'object', properties: { place: { type: 'string' }, why: { type: 'string' } }, required: ['place', 'why'] },
          description: 'Other candidate locations if not solved.',
        },
        next_steps: { type: 'array', items: { type: 'string' }, description: 'Concrete manual checks for the user.' },
        reddit_comment: { type: 'string', description: 'A short, friendly comment the user could post as the answer, with the location and one supporting link. Empty if unsolved.' },
      },
      required: ['status', 'identification', 'verification', 'evidence'],
    },
  },
];

// ---------- handlers ----------

const txt = (text) => ({ type: 'text', text });
const img = (buf) => ({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: buf.toString('base64') } });

function withCity(loc) {
  if (/^-?\d+(\.\d+)?\s*,\s*-?\d+(\.\d+)?$/.test(loc.trim())) return loc.trim();
  return /san francisco/i.test(loc) ? loc : `${loc}, San Francisco, CA`;
}

export async function geocode(location) {
  const loc = withCity(location);
  const m = loc.match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
  if (m) return { lat: Number(m[1]), lng: Number(m[2]), formatted: loc };
  const params = new URLSearchParams({ address: loc, key: config.mapsKey, bounds: '37.70,-122.52|37.83,-122.35' });
  const g = await fetchJson(`https://maps.googleapis.com/maps/api/geocode/json?${params}`);
  if (g.status !== 'OK' || !g.results?.length) throw new Error(`Geocoding found nothing for "${loc}" (${g.status}${g.error_message ? `: ${g.error_message}` : ''})`);
  const r = g.results[0];
  return { lat: r.geometry.location.lat, lng: r.geometry.location.lng, formatted: r.formatted_address };
}

export function mapsLinks({ lat, lng, heading }) {
  const vp = `${lat},${lng}`;
  return {
    maps: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(vp)}`,
    streetView: `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${vp}${heading != null ? `&heading=${Math.round(heading)}` : ''}`,
  };
}

// Compass bearing from a to b, 0=N, 90=E.
export function bearing(a, b) {
  const toRad = (d) => (d * Math.PI) / 180;
  const y = Math.sin(toRad(b.lng - a.lng)) * Math.cos(toRad(b.lat));
  const x = Math.cos(toRad(a.lat)) * Math.sin(toRad(b.lat)) - Math.sin(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.cos(toRad(b.lng - a.lng));
  return ((Math.round((Math.atan2(y, x) * 180) / Math.PI) % 360) + 360) % 360;
}

const clampFov = (f) => Math.min(120, Math.max(20, Number(f) || 90));
const clampPitch = (p) => Math.min(90, Math.max(-90, Number(p) || 0));

export async function panoNear(point, radius = 60) {
  const meta = await fetchJson(
    `https://maps.googleapis.com/maps/api/streetview/metadata?${new URLSearchParams({ location: `${point.lat},${point.lng}`, source: 'outdoor', radius: String(radius), key: config.mapsKey })}`,
  );
  if (meta.status !== 'OK') return null;
  return { id: meta.pano_id, lat: meta.location.lat, lng: meta.location.lng, date: meta.date };
}

async function svImage(panoId, { heading, fov, pitch, size = '480x360' }) {
  const params = new URLSearchParams({
    size, pano: panoId, heading: String(heading), fov: String(clampFov(fov)), pitch: String(clampPitch(pitch)), source: 'outdoor', key: config.mapsKey,
  });
  const res = await fetch(`https://maps.googleapis.com/maps/api/streetview?${params}`, { signal: AbortSignal.timeout(20000) });
  return res.ok ? Buffer.from(await res.arrayBuffer()) : null;
}

const NO_KEY = { content: [txt('Street View is not configured (no GOOGLE_MAPS_API_KEY). Give the user the Google Maps link to check manually and mark street_view as "unavailable".')], summary: 'Street View unavailable (no key)' };
const shortAddr = (s) => String(s).replace(/, San Francisco, CA \d{5}, USA$/, '').replace(/, USA$/, '');

async function streetView({ location, headings, fov, pitch }) {
  if (!config.mapsKey) return NO_KEY;
  const point = await geocode(location);
  const pano = await panoNear(point);
  if (!pano) {
    return { content: [txt(`No outdoor Street View within 60 m of ${point.formatted}. Geocoded to ${point.lat},${point.lng}.`)], summary: `No Street View at ${point.formatted}` };
  }
  const dist = Math.round(metresBetween(pano, point));
  const aimed = !headings?.length && dist >= 4;
  const toward = bearing(pano, point);
  let plan;
  if (aimed) {
    // Aim at the building: one frame of the whole facade, one zoomed on the upper storey.
    plan = [
      { heading: toward, fov: fov ?? 80, pitch: pitch ?? 10, label: `Facing the building (${toward}°)` },
      { heading: toward, fov: 45, pitch: Math.max(20, (pitch ?? 10) + 12), label: `Zoomed on the upper facade (${toward}°)` },
    ];
  } else {
    const hs = (headings?.length ? headings : [0, 90, 180, 270]).slice(0, 4).map((h) => ((Math.round(h) % 360) + 360) % 360);
    plan = hs.map((h) => ({ heading: h, fov: fov ?? 90, pitch: pitch ?? 5, label: `Heading ${h}°` }));
  }
  const content = [
    txt(`Geocoded "${location}" → ${point.formatted} (${point.lat.toFixed(6)}, ${point.lng.toFixed(6)}). Nearest panorama ${dist} m away at ${pano.lat.toFixed(6)}, ${pano.lng.toFixed(6)}, captured ${pano.date || 'unknown date'}; the building is at heading ${toward}° from it. Street View link facing it: ${mapsLinks({ ...pano, heading: toward }).streetView}`),
  ];
  const shots = [];
  for (const p of plan) {
    const buf = await svImage(pano.id, p);
    if (!buf) continue;
    content.push(txt(`${p.label}:`), img(buf));
    shots.push({ heading: p.heading, fov: p.fov, pitch: p.pitch });
  }
  const title = /^-?\d/.test(location.trim()) && point.formatted === withCity(location) ? location : point.formatted;
  return {
    content,
    summary: `Street View at ${shortAddr(title)} (${aimed ? `aimed at ${toward}°` : `${plan.map((p) => p.heading).join('°, ')}°`})`,
    ui: {
      kind: 'street_view',
      title,
      lat: pano.lat,
      lng: pano.lng,
      target: { lat: point.lat, lng: point.lng },
      date: pano.date,
      shots,
      links: mapsLinks({ ...pano, heading: shots[0]?.heading ?? toward }),
    },
  };
}

// One aimed frame per building along a block. Each frame is its own image with
// a text label, which reads more reliably than a stitched contact sheet.
async function streetViewWalk({ stops = [], fov = 75, pitch = 12 }) {
  if (!config.mapsKey) return NO_KEY;
  const list = stops.filter((s) => s?.location).slice(0, 8);
  if (!list.length) return { content: [txt('Give at least one stop with a location.')], summary: 'Street View walk: no stops' };
  const content = [];
  const frames = [];
  const lines = [];
  for (const [i, s] of list.entries()) {
    const label = s.label || s.location;
    try {
      const point = await geocode(s.location);
      const pano = await panoNear(point, 50);
      if (!pano) {
        lines.push(`${i + 1}. ${label}: no Street View within 50 m`);
        continue;
      }
      const heading = bearing(pano, point);
      const buf = await svImage(pano.id, { heading, fov, pitch, size: '512x384' });
      if (!buf) {
        lines.push(`${i + 1}. ${label}: image failed`);
        continue;
      }
      const links = mapsLinks({ ...pano, heading });
      content.push(txt(`Frame ${i + 1}: ${label} (heading ${heading}°, imagery ${pano.date || 'undated'}, ${links.streetView})`), img(buf));
      frames.push({ kind: 'street_view', title: label, lat: pano.lat, lng: pano.lng, target: { lat: point.lat, lng: point.lng }, date: pano.date, shots: [{ heading, fov, pitch }], links });
      lines.push(`${i + 1}. ${label}: frame ${i + 1}`);
    } catch (e) {
      lines.push(`${i + 1}. ${label}: ${e.message}`);
    }
  }
  content.unshift(txt(`Street View walk, ${frames.length} of ${list.length} buildings, each frame aimed straight at the building:\n${lines.join('\n')}\nCompare each frame with the photo. To confirm the best one in detail, call street_view with its lat,lng.`));
  return {
    content,
    summary: `Walked ${frames.length} buildings in Street View${frames.length ? `: ${frames.map((f) => f.title).slice(0, 4).join(', ')}${frames.length > 4 ? '…' : ''}` : ''}`,
    ui: { kind: 'street_view_walk', frames },
  };
}

async function fetchPage({ url, find }) {
  const res = await safeFetch(url, { headers: { Accept: 'text/html,application/xhtml+xml,application/json,text/plain;q=0.9,*/*;q=0.5' } });
  const finalUrl = res.finalUrl || url;
  const type = res.headers.get('content-type') || '';
  if (!res.ok) {
    const blocked = [401, 403, 429].includes(res.status);
    return {
      content: [txt(`HTTP ${res.status} from ${finalUrl}.${blocked ? ' This site blocks this app\'s reader. Read the same URL with web_fetch instead.' : ''}`)],
      summary: `HTTP ${res.status} ${new URL(finalUrl).hostname}${blocked ? ' (will retry with web_fetch)' : ''}`,
    };
  }
  const raw = await res.text();
  let title = '';
  let text = raw;
  let links = [];
  let images = [];
  if (type.includes('html') || /^\s*</.test(raw)) {
    const $ = cheerio.load(raw);
    title = $('title').first().text().trim();
    const ogDesc = $('meta[property="og:description"], meta[name="description"]').attr('content') || '';
    $('script, style, noscript, svg, iframe, form').remove();
    $('a[href]').each((_, a) => {
      const href = $(a).attr('href');
      const label = $(a).text().replace(/\s+/g, ' ').trim();
      if (!href || href.startsWith('#') || href.startsWith('javascript:') || !label) return;
      try { links.push(`${label.slice(0, 80)} → ${new URL(href, finalUrl)}`); } catch { /* bad href */ }
    });
    $('img').each((_, el) => {
      const src = $(el).attr('src') || $(el).attr('data-src');
      if (!src || src.startsWith('data:')) return;
      try { images.push(`${($(el).attr('alt') || '').slice(0, 80)} → ${new URL(src, finalUrl)}`); } catch { /* bad src */ }
    });
    $('br').replaceWith('\n');
    $('p, div, li, tr, h1, h2, h3, h4, h5, h6, section, article').each((_, el) => { $(el).append('\n'); });
    text = (ogDesc ? `${ogDesc}\n\n` : '') + $('body').text();
  }
  text = text.replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();

  let bodyOut;
  if (find) {
    const terms = find.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean);
    const lower = text.toLowerCase();
    const hits = [];
    for (const t of terms) {
      let i = lower.indexOf(t);
      let n = 0;
      while (i !== -1 && n < 8) {
        hits.push([Math.max(0, i - 350), Math.min(text.length, i + t.length + 350)]);
        i = lower.indexOf(t, i + t.length);
        n++;
      }
    }
    hits.sort((a, b) => a[0] - b[0]);
    const merged = [];
    for (const h of hits) {
      const last = merged[merged.length - 1];
      if (last && h[0] <= last[1]) last[1] = Math.max(last[1], h[1]);
      else merged.push([...h]);
    }
    bodyOut = merged.length
      ? merged.slice(0, 20).map(([s, e]) => `…${text.slice(s, e)}…`).join('\n---\n')
      : `None of [${terms.join(', ')}] appear in the page text (${text.length} chars). Page starts:\n${text.slice(0, 1500)}`;
    const linkHits = links.filter((l) => terms.some((t) => l.toLowerCase().includes(t)));
    links = linkHits.length ? linkHits : links.slice(0, 20);
  } else {
    bodyOut = text.length > 8000 ? `${text.slice(0, 8000)}\n…[truncated, ${text.length} chars total — use find to search the rest]` : text;
  }
  const out = [
    `URL: ${finalUrl}`,
    title && `Title: ${title}`,
    `\n${bodyOut}`,
    links.length && `\nLinks (${Math.min(links.length, 80)} of ${links.length}):\n${links.slice(0, 80).join('\n')}`,
    images.length && `\nImages (${Math.min(images.length, 30)} of ${images.length}):\n${images.slice(0, 30).join('\n')}`,
  ].filter(Boolean).join('\n');
  return { content: [txt(out)], summary: `Read ${new URL(finalUrl).hostname}${find ? ` (find: ${find})` : ''}` };
}

const BROWSER_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36',
  Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
};

// Archive sites often block plain readers and serve photos from a "display"
// page rather than a bare file, so: retry once like a browser (with the site as
// referrer), and if the URL is a web page, follow its main image.
async function loadImage(url, depth = 0) {
  const host = new URL(url).hostname;
  let res = await safeFetch(url, { headers: { Accept: 'image/*,text/html;q=0.5' } });
  if ([401, 403, 429].includes(res.status)) {
    res = await safeFetch(url, { headers: { ...BROWSER_HEADERS, Referer: `${new URL(url).origin}/` } });
  }
  if (!res.ok) return { status: res.status, host };
  const type = res.headers.get('content-type') || '';
  if (type.startsWith('image/')) return { buf: Buffer.from(await res.arrayBuffer()), url: res.finalUrl || url, host };
  if (type.includes('html') && depth === 0) {
    const $ = cheerio.load(await res.text());
    const src = $('meta[property="og:image"]').attr('content') || $('meta[name="twitter:image"]').attr('content') ||
      $('img').toArray().map((el) => $(el).attr('src')).find((s) => s && /\.(jpe?g|png|webp)(\?|$)/i.test(s) && !/logo|icon|sprite/i.test(s));
    if (src) return loadImage(new URL(src, res.finalUrl || url).toString(), 1);
    return { status: 'no image on that page', host };
  }
  return { status: `not an image (${type || 'unknown type'})`, host };
}

async function viewImage({ url }) {
  const r = await loadImage(url);
  if (!r.buf) {
    const blocked = typeof r.status === 'number' && [401, 403, 429].includes(r.status);
    return {
      content: [txt(`Couldn't load that image (${typeof r.status === 'number' ? `HTTP ${r.status}` : r.status}). ${blocked ? `${r.host} blocks this app from downloading images.` : ''} This is not an error in the investigation: don't retry it; rely on the page's text (web_fetch), thumbnails from search results, and Street View instead, and list the image link in next_steps so the user can open it.`)],
      summary: blocked ? `Couldn't open the image on ${r.host} (the site blocks downloads), carrying on` : `Couldn't open that image (${r.status}), carrying on`,
      soft: true,
    };
  }
  const buf = await normalizeForModel(r.buf, 768);
  return { content: [txt(`Image from ${r.url}:`), img(buf)], summary: `Viewed image from ${r.host}` };
}

async function sfOpenData({ action, q, dataset_id, where, select, limit = 15 }) {
  const headers = config.socrataToken ? { 'X-App-Token': config.socrataToken } : {};
  const domain = config.openDataDomain;
  if (action === 'search') {
    const params = new URLSearchParams({ domains: domain, search_context: domain, q: q || '', limit: '10', only: 'dataset' });
    const body = await fetchJson(`https://api.us.socrata.com/api/catalog/v1?${params}`, { headers });
    const rows = (body.results || []).map((r) => `${r.resource.id} — ${r.resource.name}: ${(r.resource.description || '').replace(/\s+/g, ' ').slice(0, 200)}\n  columns: ${(r.resource.columns_field_name || []).slice(0, 25).join(', ')}`);
    return { content: [txt(rows.length ? rows.join('\n') : `No datasets matched "${q}".`)], summary: `Searched DataSF for "${q}"` };
  }
  if (!dataset_id || !/^[a-z0-9]{4}-[a-z0-9]{4}$/.test(dataset_id)) {
    return { content: [txt('query needs a dataset_id like "g8m3-pdis". Use action "search" first.')], summary: 'DataSF: missing dataset id' };
  }
  const params = new URLSearchParams({ $limit: String(Math.min(50, Math.max(1, limit))) });
  if (q) params.set('$q', q);
  if (where) params.set('$where', where);
  if (select) params.set('$select', select);
  const rows = await fetchJson(`https://${domain}/resource/${dataset_id}.json?${params}`, { headers });
  const json = JSON.stringify(rows, null, 1);
  return {
    content: [txt(`${rows.length} rows from https://${domain}/resource/${dataset_id}.json?${params}\n${json.length > 12000 ? `${json.slice(0, 12000)}…[truncated]` : json}`)],
    summary: `Queried DataSF ${dataset_id}${q ? ` for "${q}"` : ''} → ${rows.length} rows`,
  };
}

// ---------- street sweeping schedule ----------

const SWEEP_DATASET = 'yhqp-riqs';
const DAY_PREFIX = { mon: 'MON', tue: 'TUE', wed: 'WED', thu: 'THU', fri: 'FRI', sat: 'SAT', sun: 'SUN', hol: 'HOL' };

function dayPrefix(day = '') {
  const d = day.trim().toLowerCase().slice(0, 3);
  if (!DAY_PREFIX[d]) throw new Error(`Couldn't read the day "${day}". Use e.g. "Tues" or "Thursday".`);
  return DAY_PREFIX[d];
}

const hourOf = (v) => {
  const n = Number(String(v ?? '').replace(/[^0-9.]/g, ''));
  return Number.isFinite(n) ? n : null;
};

function midpoint(geom) {
  const g = typeof geom === 'string' ? null : geom;
  let pts = g?.coordinates || [];
  if (g?.type === 'MultiLineString') pts = pts.flat();
  if (!pts.length || !Array.isArray(pts[0])) return null;
  const lng = pts.reduce((a, p) => a + p[0], 0) / pts.length;
  const lat = pts.reduce((a, p) => a + p[1], 0) / pts.length;
  return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
}

async function querySweeping(where) {
  const headers = config.socrataToken ? { 'X-App-Token': config.socrataToken } : {};
  const domains = [...new Set([config.openDataDomain, 'data.sfgov.org', 'data.sf.gov'])];
  let lastErr;
  for (const d of domains) {
    try {
      const params = new URLSearchParams({ $where: where, $limit: '20000' });
      const rows = await fetchJson(`https://${d}/resource/${SWEEP_DATASET}.json?${params}`, { headers, timeoutMs: 60000 });
      return { rows, url: `https://${d}/resource/${SWEEP_DATASET}.json` };
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr;
}

export async function findSweepingBlocks({ day, from_hour, to_hour, weeks, street, near, limit = 60 }) {
  const prefix = dayPrefix(day);
  const clauses = [`upper(weekday) like '${prefix}%'`];
  if (street) {
    const frag = street.toUpperCase().replace(STREET_SUFFIX, '').replace(/[^A-Z0-9 ]/g, '').trim();
    if (frag) clauses.push(`upper(corridor) like '%${soqlStr(frag)}%'`);
  }
  let res;
  try {
    res = await querySweeping(clauses.join(' AND '));
  } catch (e) {
    // Fall back to full-text search if the column names differ.
    res = await querySweeping(`upper(fullname) like '${prefix}%'`).catch(() => {
      throw e;
    });
  }
  const want = Array.isArray(weeks) && weeks.length ? new Set(weeks.map(Number)) : null;
  let rows = res.rows.filter((r) => {
    if (from_hour != null && hourOf(r.fromhour) !== Number(from_hour)) return false;
    if (to_hour != null && hourOf(r.tohour) !== Number(to_hour)) return false;
    if (want) {
      for (let w = 1; w <= 5; w++) {
        const on = String(r[`week${w}`] ?? '') === '1' || r[`week${w}`] === true;
        if (want.has(w) !== on && w <= 4) return false; // week 5 is irregular on signs
      }
    }
    return true;
  });
  // one entry per block side
  const seen = new Map();
  for (const r of rows) {
    const key = `${r.cnn}|${r.blockside}|${r.cnnrightleft}`;
    if (seen.has(key)) continue;
    const mid = midpoint(r.line || r.the_geom || r.geometry);
    seen.set(key, {
      street: titleCase(r.corridor || ''),
      limits: r.limits || '',
      side: r.blockside || r.cnnrightleft || '',
      schedule: `${r.weekday || r.fullname || ''} ${hourOf(r.fromhour)}–${hourOf(r.tohour)}h${[1, 2, 3, 4, 5].filter((w) => String(r[`week${w}`]) === '1').length < 5 ? ` (weeks ${[1, 2, 3, 4, 5].filter((w) => String(r[`week${w}`]) === '1').join(', ')})` : ''}`,
      lat: mid?.lat ?? null,
      lng: mid?.lng ?? null,
    });
  }
  let list = [...seen.values()];
  if (near && Number.isFinite(near.lat) && Number.isFinite(near.lng)) {
    const rad = Math.min(6000, Math.max(100, Number(near.radius_m) || 1500));
    list = list
      .filter((b) => b.lat != null)
      .map((b) => ({ ...b, dist: Math.round(metresBetween(near, b)) }))
      .filter((b) => b.dist <= rad)
      .sort((a, b) => a.dist - b.dist);
  } else {
    list.sort((a, b) => a.street.localeCompare(b.street) || a.limits.localeCompare(b.limits));
  }
  const max = Math.min(150, Math.max(1, Number(limit) || 60));
  return { list, shown: list.slice(0, max), source: res.url };
}

async function streetSweepingTool(input) {
  const { list, shown, source } = await findSweepingBlocks(input);
  const sched = `${input.day}${input.from_hour != null ? ` ${input.from_hour}–${input.to_hour ?? '?'}h` : ''}${input.weeks?.length ? `, weeks ${input.weeks.join(' & ')}` : ''}`;
  const filters = [input.street && `street ${input.street}`, input.near && `within ${input.near.radius_m || 1500} m of ${input.near.lat},${input.near.lng}`].filter(Boolean);
  const head = `${list.length} block side${list.length === 1 ? '' : 's'} swept ${sched}${filters.length ? ` (${filters.join(', ')})` : ''}. Source: ${source}`;
  const lines = shown.map(
    (b, i) => `${i + 1}. ${b.street} ${b.limits ? `(${b.limits})` : ''} — ${b.side || '?'} side — ${b.schedule}${b.lat != null ? ` — ${b.lat.toFixed(6)},${b.lng.toFixed(6)}` : ''}${b.dist != null ? ` — ${b.dist} m away` : ''}`,
  );
  const tail = list.length > shown.length ? `\n…and ${list.length - shown.length} more. Narrow with street or near.` : '';
  return {
    content: [txt(`${head}\n${lines.join('\n')}${tail}`)],
    summary: `Street sweeping: ${list.length} block${list.length === 1 ? "" : "s"} swept ${sched}${filters.length ? ` (${filters.join(', ')})` : ''}`,
    ui: { kind: 'sweeping', count: list.length },
  };
}

// ---------- address registry lookup ----------

const STREET_SUFFIX = /\b(ST|STREET|AVE|AV|AVENUE|BLVD|BOULEVARD|WAY|TER|TERRACE|CT|COURT|PL|PLACE|LN|LANE|DR|DRIVE|RD|ROAD|ALY|ALLEY|HWY|PLZ|PARK|CIR)\b\.?/g;
const soqlStr = (s) => String(s).replace(/'/g, "''");

function metresBetween(a, b) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

async function queryAddressRegistry(where) {
  const headers = config.socrataToken ? { 'X-App-Token': config.socrataToken } : {};
  const params = new URLSearchParams({
    $where: where,
    $select: 'address_number,address_number_suffix,street_name,street_type,nhood,zip_code,latitude,longitude',
    $limit: '3000',
  });
  const domains = [...new Set([config.openDataDomain, 'data.sfgov.org', 'data.sf.gov'])];
  let lastErr;
  for (const d of domains) {
    try {
      return { rows: await fetchJson(`https://${d}/resource/ramy-di5m.json?${params}`, { headers }), url: `https://${d}/resource/ramy-di5m.json` };
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr;
}

// The numbers to look for: one house number, a hundred block, or a range.
export function numberRange({ number, block, number_from, number_to }) {
  const n = String(number ?? '').replace(/\D/g, '');
  if (n && block == null && number_from == null) return { exact: Number(n) };
  const b = Number(String(block ?? '').replace(/\D/g, ''));
  if (block != null && Number.isFinite(b) && String(block).replace(/\D/g, '') !== '') {
    const lo = Math.floor(b / 100) * 100;
    return { from: lo, to: lo + 99 };
  }
  if (number_from != null && Number.isFinite(Number(number_from))) {
    const lo = Number(number_from);
    const hi = number_to != null && Number.isFinite(Number(number_to)) ? Number(number_to) : lo + 99;
    return { from: Math.min(lo, hi), to: Math.max(lo, hi) };
  }
  return null;
}

export async function findAddresses({ number, block, number_from, number_to, suffix, street, nhood, zip, near, limit = 80 }) {
  const range = numberRange({ number, block, number_from, number_to });
  if (!range) throw new Error('Give a house number, or a street plus a block (e.g. block 800) or a number range.');
  const frag = street ? street.toUpperCase().replace(STREET_SUFFIX, '').replace(/[^A-Z0-9 ]/g, '').trim() : '';
  if (range.exact == null && !frag) throw new Error('A block or range search needs a street, e.g. street "Cole".');
  const extra = [];
  if (frag) extra.push(`upper(street_name) like '%${soqlStr(frag)}%'`);
  if (nhood) extra.push(`upper(nhood) like '%${soqlStr(nhood.toUpperCase())}%'`);
  if (zip && /^\d{5}$/.test(zip)) extra.push(`zip_code='${zip}'`);

  // address_number may be stored as a number or as text; try a numeric query,
  // then fall back to filtering the street's rows here.
  let res;
  if (range.exact != null) {
    try {
      res = await queryAddressRegistry([`address_number=${range.exact}`, ...extra].join(' AND '));
    } catch {
      res = await queryAddressRegistry([`address_number='${range.exact}'`, ...extra].join(' AND '));
    }
  } else {
    try {
      res = await queryAddressRegistry([`address_number>=${range.from}`, `address_number<=${range.to}`, ...extra].join(' AND '));
    } catch {
      res = await queryAddressRegistry(extra.join(' AND '));
    }
  }

  const lo = range.exact ?? range.from;
  const hi = range.exact ?? range.to;
  let rows = res.rows.filter((r) => {
    const v = parseInt(r.address_number, 10);
    return Number.isFinite(v) && v >= lo && v <= hi;
  });
  // "Cole" also matches "Coleridge": when the exact street exists, keep only it.
  if (frag) {
    const exactStreet = rows.filter((r) => String(r.street_name || '').toUpperCase().trim() === frag);
    if (exactStreet.length) rows = exactStreet;
  }

  const seen = new Map();
  for (const r of rows) {
    const sfx = (r.address_number_suffix || '').trim();
    if (suffix && sfx.toUpperCase() !== suffix.toUpperCase()) continue;
    const addr = `${r.address_number}${sfx ? ` ${sfx}` : ''} ${titleCase(r.street_name)}${r.street_type ? ` ${titleCase(r.street_type)}` : ''}`;
    if (seen.has(addr)) continue;
    const lat = parseFloat(r.latitude);
    const lng = parseFloat(r.longitude);
    const num = parseInt(r.address_number, 10);
    seen.set(addr, {
      address: addr, num, side: num % 2 ? 'odd' : 'even', nhood: r.nhood || '', zip: r.zip_code || '',
      lat: Number.isFinite(lat) ? lat : null, lng: Number.isFinite(lng) ? lng : null,
    });
  }
  let list = [...seen.values()];
  if (near && Number.isFinite(near.lat) && Number.isFinite(near.lng)) {
    const r = Math.min(5000, Math.max(50, Number(near.radius_m) || (range.exact == null ? 400 : 800)));
    list = list
      .filter((a) => a.lat != null)
      .map((a) => ({ ...a, dist: Math.round(metresBetween(near, a)) }))
      .filter((a) => a.dist <= r)
      .sort((a, b) => a.dist - b.dist);
  } else if (range.exact == null) {
    list.sort((a, b) => a.num - b.num || a.address.localeCompare(b.address));
  } else {
    list.sort((a, b) => a.address.localeCompare(b.address));
  }
  const max = Math.min(200, Math.max(1, Number(limit) || 80));
  return { list, shown: list.slice(0, max), source: res.url, range };
}

function titleCase(s = '') {
  return String(s).toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase());
}

async function findAddressesTool(input) {
  const { list, shown, source, range } = await findAddresses(input);
  const filters = ['street', 'nhood', 'zip'].filter((k) => input[k]).map((k) => `${k}=${input[k]}`);
  if (input.near) filters.push(`within ${input.near.radius_m || (range.exact == null ? 400 : 800)} m of ${input.near.lat},${input.near.lng}`);
  const what = range.exact != null ? `numbered ${range.exact}${input.suffix ? ` ${input.suffix}` : ''}` : `numbered ${range.from}–${range.to}`;
  const head = `${list.length} San Francisco address${list.length === 1 ? '' : 'es'} ${what}${filters.length ? ` (${filters.join(', ')})` : ''}${input.near ? ', nearest first' : ''}. Source: ${source}`;
  const lines = shown.map(
    (a, i) => `${i + 1}. ${a.address} (${a.side} side) — ${a.nhood || '?'} ${a.zip}${a.lat != null ? ` — ${a.lat.toFixed(6)},${a.lng.toFixed(6)}` : ''}${a.dist != null ? ` — ${a.dist} m away` : ''}`,
  );
  const tail = list.length > shown.length ? `\n…and ${list.length - shown.length} more. Narrow with street, nhood, zip or near.` : '';
  const hint = range.exact == null && list.length
    ? `\nOdd and even numbers are on opposite sides of the street. ${input.near ? 'Walk the nearest ones first' : 'If a source gives a point, search again with near so the list is nearest-first'}: pass up to 8 of these lat,lng to street_view_walk.`
    : '';
  return {
    content: [txt(`${head}\n${lines.join('\n')}${tail}${hint}`)],
    summary: `Found ${list.length} addresses ${what}${filters.length ? ` (${filters.join(', ')})` : ''}`,
    ui: {
      kind: 'addresses',
      number: range.exact != null ? String(range.exact) : `${range.from}–${range.to}`,
      count: list.length,
      addresses: list.slice(0, 200).map((a) => ({ address: a.address, lat: a.lat, lng: a.lng, nhood: a.nhood })),
    },
  };
}

// Which tools each search option adds. Tools not listed here are always on.
export { metresBetween };

const TOOL_OPTION = { find_addresses: 'sfdata', sf_open_data: 'sfdata', street_view: 'streetview', street_view_walk: 'streetview', street_sweeping: 'sweeping' };

export function toolDefsFor(options = {}) {
  return TOOL_DEFS.filter((t) => !TOOL_OPTION[t.name] || options[TOOL_OPTION[t.name]]);
}

export function makeHandlers(ctx) {
  let streetViews = 0;
  return {
    streetViewsLeft: () => config.maxStreetViews - streetViews,
    find_addresses: findAddressesTool,
    street_sweeping: streetSweepingTool,
    street_view: async (input) => {
      if (streetViews >= config.maxStreetViews) {
        return {
          content: [txt(`Street View limit for this case reached (${config.maxStreetViews} checks). Don't request more. List the spots you still wanted to check as "unchecked" candidates so the user can open them, and submit your findings.`)],
          summary: 'Street View limit reached for this case',
        };
      }
      streetViews++;
      return streetView(input);
    },
    street_view_walk: async (input) => {
      if (streetViews + 2 > config.maxStreetViews) {
        return {
          content: [txt(`Not enough Street View checks left for a walk (${config.maxStreetViews - streetViews} left; a walk takes 2). Use street_view on the single strongest building, or list the rest as "unchecked" candidates and submit.`)],
          summary: 'Street View limit reached for this case',
        };
      }
      streetViews += 2;
      return streetViewWalk(input);
    },
    fetch_page: fetchPage,
    view_image: viewImage,
    sf_open_data: sfOpenData,
    crop_photo: async ({ x, y, w, h, why }) => {
      const buf = await cropOriginal(ctx.image.originalPath, { x, y, w, h });
      return {
        content: [txt(`Zoomed crop x=${x} y=${y} w=${w} h=${h}${why ? ` (${why})` : ''}:`), img(buf)],
        summary: `Zoomed into the photo${why ? `: ${why}` : ''}`,
        ui: { kind: 'crop', x, y, w, h, why },
      };
    },
  };
}
