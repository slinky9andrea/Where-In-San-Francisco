import fs from 'node:fs/promises';
import { config, capabilities } from './config.js';
import { optionLabels } from './options.js';
import { emit, finishJob } from './jobs.js';
import { resolveReddit } from './reddit.js';
import { downloadImage, prepareImage } from './image.js';
import { runLens, lensForModel, placeLeads, namedPlaces } from './lens.js';
import { runVision, visionForModel } from './vision.js';
import { runAgent, harvestUrls } from './agent.js';
import { ignoreList, ignoredIn, numberEndsIn } from './instructions.js';
import { mapsLinks, geocode } from './tools.js';
import { frontView, houseNumber } from './frontage.js';

const step = (job, id, state, label, detail) => emit(job, 'step', { id, state, label, detail });

export async function runCase(job, { upload, redditUrl, context, includeComments, options = {} }) {
  const seen = new Set();
  try {
    // 1. Get the photo
    let reddit = null;
    let buffer = upload?.buffer || null;
    let publicUrl = null;

    if (redditUrl) {
      step(job, 'reddit', 'running', 'Reading the Reddit post');
      try {
        reddit = await resolveReddit(redditUrl, { includeComments });
        publicUrl = reddit.imageUrl;
        job.input.reddit = { title: reddit.title, postUrl: reddit.postUrl, author: reddit.author, flair: reddit.flair };
        emit(job, 'reddit', { reddit });
        [reddit.postUrl, ...reddit.images].filter(Boolean).forEach((u) => seen.add(u));
        step(job, 'reddit', 'done', 'Read the Reddit post', reddit.title || 'Direct image link');
      } catch (err) {
        if (!buffer) throw err;
        step(job, 'reddit', 'failed', 'Couldn’t read the Reddit post — using your uploaded photo', err.message);
      }
    }

    step(job, 'image', 'running', 'Preparing the photo');
    // An uploaded photo wins over the Reddit image; Lens then gets the upload too.
    if (!buffer) buffer = await downloadImage(publicUrl);
    const image = await prepareImage(job.id, buffer);
    job.image = image;
    emit(job, 'image', {
      url: `/api/cases/${job.id}/image`,
      width: image.width,
      height: image.height,
      gps: image.gps,
      taken: image.taken,
    });
    step(job, 'image', 'done', 'Photo ready', `${image.width}×${image.height}${image.gps ? ' · has GPS in EXIF' : ''}`);

    // 2. Lens + Cloud Vision in parallel
    // Turned off with the "Google Lens" checkbox: skip both reverse image searches.
    const OFF = { skipped: 'Turned off for this case.' };
    if (options.lens) {
      step(job, 'lens', 'running', 'Asking Google Lens where this is');
      step(job, 'vision', 'running', 'Running Cloud Vision reverse image search');
    }
    // Each result goes to the browser the moment it lands, so an exact Lens
    // match shows up without waiting for Vision.
    const lensP = (options.lens ? runLens({ publicUrl: upload?.buffer ? null : publicUrl, workPath: image.workPath }) : Promise.resolve(OFF))
      .catch((e) => ({ error: e.message }))
      .then((lens) => {
        emit(job, 'lens', { lens });
        step(job, 'lens', lens.skipped ? 'skipped' : lens.error ? 'failed' : 'done',
          lens.skipped ? 'Google Lens skipped' : lens.error ? 'Google Lens failed' : 'Google Lens finished',
          lens.skipped || lens.error || `${lens.exactMatches.length} exact, ${lens.visualMatches.length} visual matches`);
        return lens;
      });
    const visionP = (options.lens ? runVision({ workPath: image.workPath, originalPath: image.originalPath, publicUrl }) : Promise.resolve(OFF))
      .catch((e) => ({ error: e.message }))
      .then((vision) => {
        emit(job, 'vision', { vision });
        step(job, 'vision', vision.skipped ? 'skipped' : vision.error ? 'failed' : 'done',
          vision.skipped ? 'Cloud Vision skipped' : vision.error ? 'Cloud Vision failed' : 'Cloud Vision finished',
          vision.skipped || vision.error || `${vision.pages.length} pages, ${vision.landmarks.length} landmarks`);
        return vision;
      });
    const [lens, vision] = await Promise.all([lensP, visionP]);

    // A direct i.redd.it link has no post title, but Reddit's preview copies
    // found by Lens/Vision are named after the post: preview.redd.it/<title-slug>-v0-<id>.jpeg
    let titleHint = reddit?.slugTitle || null;
    const imgId = reddit && !reddit.title ? (reddit.imageUrl || '').match(/i\.redd\.it\/([a-z0-9]+)\./i)?.[1] : null;
    if (imgId && !titleHint) {
      const blob = JSON.stringify([lens, vision]);
      const m = blob.match(new RegExp(`preview\\.redd\\.it/([a-z0-9-]+)-v0-${imgId}`, 'i'));
      if (m) titleHint = m[1].replace(/-/g, ' ');
    }
    harvestUrls(JSON.stringify(lens), seen);
    harvestUrls(JSON.stringify(vision), seen);

    // 3. Claude investigates and corroborates
    if (!config.anthropicKey) {
      step(job, 'agent', 'skipped', 'Investigation skipped', 'Add ANTHROPIC_API_KEY to .env so Claude can corroborate the results.');
      job.result = null;
      await finishJob(job, 'partial');
      return;
    }
    step(job, 'agent', 'running', 'Investigating and corroborating');

    // The user's text is instructions for this case, so it goes first and is
    // restated at the end of the message.
    const instructions = context
      ? `## Your instructions from the user for this case\nFollow these. They take priority over the default workflow.\n\n${context}`
      : null;
    const caseText = [
      instructions,
      'New photo to locate. Find where in San Francisco it was taken and corroborate it.',
      reddit?.title && `Reddit post title: ${reddit.title}`,
      reddit?.flair && `Post flair: ${reddit.flair}`,
      reddit?.selftext && `Post text: ${reddit.selftext}`,
      reddit?.postUrl && `Post URL: ${reddit.postUrl}`,
      reddit?.comments?.length &&
        `Reddit comments (guesses from other users — clues, not facts):\n${reddit.comments.map((c) => `- u/${c.author} (${c.score}): ${c.body}`).join('\n')}`,
      titleHint && `The original Reddit post appears to be titled: "${titleHint}" (from the file name of Reddit's copy of this image). Search r/WhereInSanFrancisco for it to find the post and its comments.`,
      image.gps && `Photo EXIF has GPS: ${image.gps.lat}, ${image.gps.lng}. Verify it with street_view.`,
      image.taken && `Photo EXIF date: ${image.taken}`,
      `Searches on for this case: ${optionLabels(options, true).join(', ') || 'none of the optional ones'}. Off: ${optionLabels(options, false).join(', ') || 'none'}.`,
      'The photo:',
    ].filter(Boolean).join('\n\n');

    const ignored = ignoreList(context);
    const workJpeg = await fs.readFile(image.workPath);
    const firstMessage = [
      { type: 'text', text: caseText },
      { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: workJpeg.toString('base64') } },
      ...(options.lens && ignored.phrases.length
        ? [{ type: 'text', text: `Note before the Lens and Vision results: the user said to ignore ${ignored.phrases.map((p) => `"${p}"`).join(', ')}. Matches about those are noise.` }]
        : []),
      ...(options.lens
        ? [
            { type: 'text', text: `## Google Lens results\n${lens.error ? `Lens failed: ${lens.error}` : lensForModel(lens)}` },
            { type: 'text', text: `## Google Cloud Vision results\n${vision.error ? `Vision failed: ${vision.error}` : visionForModel(vision)}` },
          ]
        : []),
      ...(context ? [{ type: 'text', text: `Reminder: follow the user's instructions at the top of this message:\n${context}` }] : []),
    ];
    if (context) harvestUrls(context, seen);

    // Strong Lens leads, minus any the user told us to ignore ("Ignore 471 29th Street").
    const ignoredTerms = ignoreList(context).terms;
    const leads = options.lens && !lens.error ? placeLeads(lens).filter((l) => l.strong && !ignoredIn(`${l.title} ${l.link}`, ignoredTerms).length) : [];
    // Google Maps place photos are only offered when Lens points to a place: a knowledge-graph
    // entry or a match whose title names a San Francisco place (not one the user said to ignore).
    const lensPlaces = options.lens && !lens.error && !lens.skipped && config.mapsKey
      ? [...new Set([
          ...(lens.knowledgeGraph || []).map((k) => k.title),
          ...placeLeads(lens).map((l) => l.title),
          ...namedPlaces(lens),
        ].filter((t) => t && !ignoredIn(t, ignoredTerms).length))].slice(0, 6)
      : [];
    const agentOptions = lensPlaces.length ? { ...options, placephotos: true, lensPlaces } : options;
    const { findings, usage } = await runAgent(job, { firstMessage, image, seen, options: agentOptions, context, leads });
    const normalized = normalizeFindings(findings);
    const spots = job.events
      .filter((e) => e.type === 'tool' && (e.ui?.kind === 'street_view' || e.ui?.kind === 'street_view_walk'))
      .flatMap((e) => (e.ui.kind === 'street_view_walk' ? e.ui.frames || [] : [e.ui]))
      .map((v) => ({ ...v, ...(v.target || {}) }));
    if (!normalized.verification.lens && (lens.skipped || lens.error)) normalized.verification.lens = 'not_run';
    if (!normalized.verification.street_view && !spots.length) {
      normalized.verification.street_view = options.streetview ? 'not_checked' : 'unavailable';
    }
    const registry = [];
    for (const e of job.events) if (e.type === 'tool' && e.ui?.kind === 'addresses') for (const a of e.ui.addresses || []) registry.push(a);
    job.result = await postProcess(normalized, seen, spots, options, registry, context);
    if (job.wrapReason) job.result.stopped = job.wrapReason;
    job.usage = usage;
    emit(job, 'result', { result: job.result, usage });
    step(job, 'agent', 'done', job.wrapReason ? 'Stopped early' : 'Investigation finished',
      `${job.wrapReason === 'timeout' ? 'Time limit reached. ' : job.wrapReason === 'budget' ? 'Case budget reached. ' : job.wrapReason ? 'Stopped by you. ' : ''}${usage.turns} turns, ${usage.searches} web searches, about $${usage.usd.toFixed(2)}`);
    await finishJob(job, 'complete');
  } catch (err) {
    if (!err.stopped) console.error(`[case ${job.id}]`, err);
    if (err.stopped) step(job, 'agent', 'failed', 'Stopped', err.message);
    emit(job, 'error', { message: err.stopped ? err.message : friendlyError(err), stopped: Boolean(err.stopped) });
    await finishJob(job, err.stopped ? 'stopped' : 'failed');
  }
}

// Models occasionally return a field in the wrong shape: an array as a JSON
// string, an object wrapping the array, or a single item. Repair each field so
// one malformed value can't sink a finished investigation.
function parseMaybeJson(v) {
  if (typeof v !== 'string') return v;
  const t = v.trim();
  if (!/^[[{]/.test(t)) return v;
  try {
    return JSON.parse(t);
  } catch {
    return v;
  }
}

function asArray(v) {
  v = parseMaybeJson(v);
  if (Array.isArray(v)) return v.map(parseMaybeJson).filter((x) => x != null && x !== '');
  if (v == null || v === '') return [];
  if (typeof v === 'object') {
    const inner = Object.values(v).find(Array.isArray);
    if (inner) return asArray(inner);
    return [v];
  }
  return [v]; // a lone string, e.g. one next step
}

function asObject(v) {
  v = parseMaybeJson(v);
  return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
}

const num = (v) => (v === '' || v == null ? undefined : Number.isFinite(Number(v)) ? Number(v) : undefined);

// Fields the model sometimes puts at the top level instead of inside their group.
const LIFT = {
  identification: ['what', 'category', 'description', 'artist', 'year', 'confidence'],
  location: ['name', 'address', 'cross_streets', 'neighborhood', 'lat', 'lng', 'heading', 'notes'],
  verification: ['lens', 'street_view', 'summary'],
};

export function normalizeFindings(raw) {
  const f = asObject(raw);
  const out = { ...f };
  for (const k of ['identification', 'location', 'verification', 'signature']) out[k] = asObject(f[k]);
  for (const [group, keys] of Object.entries(LIFT)) {
    for (const k of keys) {
      if (out[group][k] == null && f[k] != null && typeof f[k] !== 'object') {
        out[group][k] = f[k];
        delete out[k];
      }
    }
  }
  for (const k of ['evidence', 'candidates', 'sources_checked', 'alternatives', 'next_steps']) out[k] = asArray(f[k]);
  out.evidence = out.evidence.filter((e) => e && typeof e === 'object');
  out.candidates = out.candidates
    .map((c) => (typeof c === 'string' ? { address: c, status: 'possible', fits: '' } : c))
    .filter((c) => c && typeof c === 'object' && c.address)
    .map((c) => ({ ...c, lat: num(c.lat), lng: num(c.lng), heading: num(c.heading) }));
  out.sources_checked = out.sources_checked.filter((x) => x && typeof x === 'object');
  out.alternatives = out.alternatives.map((a) => (typeof a === 'string' ? { place: a, why: '' } : a)).filter((a) => a && typeof a === 'object');
  out.next_steps = out.next_steps.map(String);
  out.location = { ...out.location, lat: num(out.location.lat), lng: num(out.location.lng), heading: num(out.location.heading) };
  if (!out.status) out.status = 'unsolved';
  if (!out.identification.what) out.identification.what = 'Unidentified photo';
  if (!out.identification.confidence) out.identification.confidence = 'low';
  if (typeof out.reddit_comment !== 'string') out.reddit_comment = '';
  return out;
}

const STATUS_ORDER = { confirmed: 0, likely: 1, possible: 2, unchecked: 3, listed: 4, viewed: 5, ruled_out: 6 };

const metres = (a, b) => {
  const dLat = (a.lat - b.lat) * 111000;
  const dLng = (a.lng - b.lng) * 111000 * Math.cos((a.lat * Math.PI) / 180);
  return Math.hypot(dLat, dLng);
};

// Every spot the assistant looked at in Street View but didn't list itself is
// added as "viewed", so the user can see what was covered and re-check it.
function addViewedSpots(candidates, spots) {
  // A candidate still marked "unchecked" that was in fact looked at (e.g. in the
  // walk before the write-up) and not reported as a match is "viewed".
  const out = candidates.map((c) => {
    if (c?.status !== 'unchecked' || !Number.isFinite(c.lat) || !Number.isFinite(c.lng)) return c;
    const seenAt = spots.find((s) => s.target && Number.isFinite(s.lat) && metres(c, s) < 6);
    return seenAt ? { ...c, status: 'viewed', street_view_note: c.street_view_note || `Seen in Street View${seenAt.date ? ` (imagery from ${seenAt.date})` : ''}; no match was reported.`, svLink: seenAt.links?.streetView } : c;
  });
  for (const s of spots) {
    if (!Number.isFinite(s.lat) || !Number.isFinite(s.lng)) continue;
    // Walk frames carry the building's own point, so neighbours a few metres apart stay separate.
    const gap = s.target ? 5 : 25;
    const near = out.some((c) => Number.isFinite(c.lat) && Number.isFinite(c.lng) && metres(c, s) < gap);
    if (near) continue;
    out.push({
      address: (s.title || `${s.lat.toFixed(5)}, ${s.lng.toFixed(5)}`).replace(/, San Francisco, CA \d{5}, USA$/, ''),
      lat: s.lat,
      lng: s.lng,
      heading: s.shots?.[0]?.heading,
      ...(s.target && s.links ? { svLink: s.links.streetView } : {}),
      status: 'viewed',
      fits: 'Looked at in Street View during the investigation.',
      street_view_note: s.date ? `Imagery from ${s.date}. No match was reported here.` : 'No match was reported here.',
    });
  }
  return out;
}

// Every address find_addresses returned that the assistant didn't list itself
// goes at the end, unranked, so the user always gets the complete list.
export function addRegistryRest(candidates, registry = []) {
  const key = (a = '') => String(a).replace(/\s*\(.*?\)\s*/g, ' ').toLowerCase().replace(/[^a-z0-9]/g, '').replace(/(street|st|avenue|ave|boulevard|blvd|terrace|ter|way|place|pl|court|ct|drive|dr|lane|ln)$/, '');
  const have = new Set(candidates.map((c) => key(c.address)));
  const out = [...candidates];
  for (const a of registry) {
    if (have.has(key(a.address))) continue;
    have.add(key(a.address));
    out.push({
      address: a.name ? `${a.address} (${a.name})` : a.address,
      lat: a.lat ?? undefined,
      lng: a.lng ?? undefined,
      neighborhood: a.nhood || undefined,
      status: 'listed',
      source: ['business', 'trees', 'street', 'buildings', 'scan', 'both', 'nearby', 'solved', 'murals'].includes(a.source) ? a.source : 'addresses',
    });
  }
  return out;
}

// Every candidate gets its own Street View and Maps link. Candidates without
// coordinates are geocoded (when a Maps key is set) so Street View can open there.
const AIM_CAP = 400;

// A Google Maps search for a named place ("Balboa Skatepark, 2096 San Jose Ave"), so the link
// opens Google's entry for it; null for a plain address, which gets a pin at its coordinates.
const DESCRIBES = /\b(corner|between|near|across|side|block|units?|possible|likely|lot|area|e\.g|built|stor(y|ies)|listed|walked)\b|\d/i;
export function placeSearchUrl(x = {}) {
  const text = String(x.address || x.name || '');
  const paren = (text.match(/\(([^)]*)\)/) || [])[1] || '';
  const outside = text.replace(/\s*\(.*?\)\s*/g, ' ').replace(/,?\s*San Francisco\b.*$/i, '').replace(/\s+/g, ' ').trim();
  const first = paren.split(/[,;]/)[0].trim();
  let name = '';
  let addr = '';
  if (x.name && !DESCRIBES.test(x.name)) {
    name = x.name;
    addr = houseNumber(outside) != null ? outside : '';
  } else if (outside && houseNumber(outside) == null && !/^\d/.test(outside) && !/\b(houses?|addresses|buildings|homes)\b/i.test(outside)) {
    name = outside; // "SoMa West Skatepark, 1712 Duboce Ave", "Crocker Amazon Playground, Moscow St & Geneva Ave"
  } else if (first && !DESCRIBES.test(first) && !/\b(built|stor(y|ies)|units?)\b/i.test(paren)) {
    name = first; // "1361 Potrero Ave (Potrero del Sol Skatepark)"
    addr = outside;
  }
  if (!name) return null;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent([name, addr, 'San Francisco, CA'].filter(Boolean).join(', '))}`;
}

async function withCandidateLinks(candidates = [], options = {}) {
  let geocodes = 0;
  let aims = 0;
  const one = async (c) => {
    const cand = { ...c };
    // Some sources give [lng, lat]; SF is always lat ≈ 37.7, lng ≈ -122.4.
    if (Number.isFinite(cand.lat) && Number.isFinite(cand.lng) && cand.lat < 0 && cand.lng > 0) [cand.lat, cand.lng] = [cand.lng, cand.lat];
    // The street address alone, without a store name in brackets.
    const plain = String(cand.address || '').replace(/\s*\(.*?\)\s*/g, ' ').trim();
    // A real street address with no point yet: Street View's own snap for it
    // is free, and gives both a point and the right panorama.
    if (!(Number.isFinite(cand.lat) && Number.isFinite(cand.lng)) && options.streetview && config.mapsKey && aims < AIM_CAP && houseNumber(plain) != null) {
      aims++;
      try {
        const fv = await frontView({ address: plain });
        if (fv) {
          cand.lat = fv.pano.lat;
          cand.lng = fv.pano.lng;
          cand.heading = fv.heading ?? cand.heading;
          cand.pano = { id: fv.pano.id, lat: fv.pano.lat, lng: fv.pano.lng };
          cand.svLink = mapsLinks({ ...fv.pano, heading: cand.heading }).streetView;
        }
      } catch {
        /* geocode below */
      }
    }
    const hasPoint = Number.isFinite(cand.lat) && Number.isFinite(cand.lng);
    // Geocoding is a Google charge, so only when Street View is on for this case.
    if (!hasPoint && options.streetview && config.mapsKey && geocodes < 25 && cand.address) {
      geocodes++;
      try {
        const g = await geocode(cand.address);
        cand.lat = g.lat;
        cand.lng = g.lng;
        cand.geocoded = true;
      } catch {
        /* leave without coordinates */
      }
    }
    const q = `${cand.address}, San Francisco, CA`;
    let streetView = cand.svLink || null;
    delete cand.svLink;
    if (Number.isFinite(cand.lat) && Number.isFinite(cand.lng)) {
      // Open Street View at the panorama in front of this address on its own
      // street, turned to face it. Metadata lookups and city data are free.
      // A spot with no house number keeps the exact panorama it was seen from.
      const byAddress = houseNumber(plain) != null;
      if (options.streetview && config.mapsKey && aims < AIM_CAP && !cand.pano && (byAddress || !streetView)) {
        aims++;
        try {
          const fv = await frontView({ address: byAddress ? plain : null, lat: cand.lat, lng: cand.lng });
          if (fv) {
            cand.heading = fv.heading ?? cand.heading;
            cand.pano = { id: fv.pano.id, lat: fv.pano.lat, lng: fv.pano.lng };
            streetView = mapsLinks({ ...fv.pano, heading: cand.heading }).streetView;
          }
        } catch {
          /* keep what we have */
        }
      }
      if (!streetView) streetView = mapsLinks(cand).streetView;
    }
    const pinned = Number.isFinite(cand.lat) && Number.isFinite(cand.lng);
    // How far the Street View photo is from the house, when Google has none right in front of it.
    delete cand.sv_far;
    if (pinned && cand.pano && Number.isFinite(cand.pano.lat)) {
      const far = Math.round(metres(cand.pano, cand));
      if (far > 20 && houseNumber(plain) != null) cand.sv_far = far;
    }
    cand.links = {
      // A pin at the city's point: Google's own search doesn't know every real address.
      maps: placeSearchUrl(cand) || (pinned
        ? `https://www.google.com/maps/search/?api=1&query=${cand.lat.toFixed(6)}%2C${cand.lng.toFixed(6)}`
        : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`),
      streetView,
    };
    return cand;
  };
  // Ten at a time, so a long address list doesn't hold up the result. Past
  // AIM_CAP, links open Street View at the place's own coordinates.
  const list = candidates.slice(0, 1500);
  const out = [];
  for (let i = 0; i < list.length; i += 10) out.push(...(await Promise.all(list.slice(i, i + 10).map(one))));
  // A stable sort, so the assistant's own ranking stays within each status.
  return out.sort((a, b) => (STATUS_ORDER[a.status] ?? 9) - (STATUS_ORDER[b.status] ?? 9));
}

// A candidate the assistant itself says doesn't fit the request ("not a school", "doesn't fit")
// is ruled out, not left among the open candidates.
const MISFIT_RE = /\b(?:not an? (?:school|match|home|house|residence|residential building)|is(?:n'?t| not) an? (?:school|match|home|house|residence)|does(?:n'?t| not) (?:fit|match)|no match\b(?! was reported)|not a fit|wrong (?:house )?number|name is not\b|ruled out)/i;
export function ruleOutMisfits(candidates = []) {
  let changed = 0;
  const out = candidates.map((c) => {
    if (!c || !['unchecked', 'possible'].includes(c.status)) return c;
    const text = [c.fits, c.street_view_note].filter(Boolean).join(' ');
    if (!MISFIT_RE.test(text)) return c;
    changed++;
    return { ...c, status: 'ruled_out' };
  });
  return { candidates: out, changed };
}

async function postProcess(f, seen, spots = [], options = {}, registry = [], context = '') {
  const out = { ...f };
  if (Array.isArray(f.candidates)) f = { ...f, candidates: ruleOutMisfits(f.candidates).candidates };
  // "House number ends in 1": an unchecked candidate with another number can't be it.
  const ends = numberEndsIn(context);
  if (ends && Array.isArray(f.candidates)) {
    f = {
      ...f,
      candidates: f.candidates.map((c) => {
        const n = /^\s*(\d+)/.exec(String(c?.address || ''))?.[1];
        if (!n || n.endsWith(ends) || !['unchecked', 'possible'].includes(c.status)) return c;
        return { ...c, status: 'ruled_out', fits: `House number doesn't end in ${ends}. ${c.fits || ''}`.trim() };
      }),
    };
  }
  out.candidates = await withCandidateLinks(addRegistryRest(addViewedSpots(f.candidates || [], spots), registry), options);
  // If the answer has no coordinates but a confirmed/likely candidate does, borrow them.
  let loc = f.location || {};
  if (!Number.isFinite(loc.lat) && out.candidates[0] && ['confirmed', 'likely'].includes(out.candidates[0].status) && Number.isFinite(out.candidates[0].lat)) {
    const best = out.candidates[0];
    loc = { ...loc, address: loc.address || best.address, lat: best.lat, lng: best.lng, heading: loc.heading ?? best.heading };
  }
  if (typeof loc.lat === 'number' && typeof loc.lng === 'number') {
    const links = mapsLinks(loc);
    links.maps = placeSearchUrl(loc) || links.maps; // a named place opens Google's entry for it
    // Reuse the matching candidate's link, which faces the building.
    const same = out.candidates.find((c) => Number.isFinite(c.lat) && Number.isFinite(c.lng) && metres(c, loc) < 5 && c.links?.streetView);
    if (same) {
      links.streetView = same.links.streetView;
      loc = { ...loc, heading: same.heading ?? loc.heading, pano: same.pano };
    }
    out.location = { ...loc, links };
  } else if (loc.address || loc.cross_streets || loc.name) {
    const q = `${loc.address || loc.cross_streets || loc.name}, San Francisco, CA`;
    out.location = {
      ...loc,
      links: {
        maps: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`,
        streetView: null,
      },
    };
  }
  const norm = (u) => u.replace(/^https?:\/\/(www\.)?/, '').replace(/[/?#]+$/, '');
  const seenNorm = new Set([...seen].map(norm));
  out.evidence = (f.evidence || [])
    .filter((e) => /^https?:\/\//.test(e.url || ''))
    .map((e) => ({ ...e, linkSeen: seen.has(e.url) || seenNorm.has(norm(e.url)) || /google\.com\/maps/.test(e.url) }));
  return out;
}

// Re-aim the Street View links of a saved case with the current rules,
// without re-running the investigation. Returns how many links changed.
export async function relinkCase(c) {
  const r = c?.result;
  if (!r?.candidates?.length) return 0;
  const options = { ...(c.input?.options || {}), streetview: true };
  const plain = (a) => String(a || '').replace(/\s*\(.*?\)\s*/g, ' ').trim();
  const before = r.candidates.map((x) => x.links?.streetView || null);
  const prepped = r.candidates.map((x) => {
    const y = { ...x };
    if (houseNumber(plain(y.address)) != null && Number.isFinite(y.lat) && Number.isFinite(y.lng)) {
      delete y.pano;
    } else if (y.links?.streetView) {
      y.svLink = y.links.streetView; // a spot without a house number keeps the view it was seen from
    }
    delete y.links;
    return y;
  });
  // withCandidateLinks sorts by status, so misfits move down to the ruled-out ones.
  r.candidates = await withCandidateLinks(ruleOutMisfits(prepped).candidates, options);
  const loc = r.location;
  if (loc) {
    const named = placeSearchUrl(loc);
    if (named) loc.links = { ...(loc.links || {}), maps: named };
  }
  if (loc && Number.isFinite(loc.lat) && Number.isFinite(loc.lng)) {
    const same = r.candidates.find((x) => Number.isFinite(x.lat) && Number.isFinite(x.lng) && metres(x, loc) < 5 && x.links?.streetView);
    if (same) {
      loc.links = { ...(loc.links || {}), streetView: same.links.streetView };
      loc.heading = same.heading ?? loc.heading;
      loc.pano = same.pano;
    }
  }
  return r.candidates.filter((x, i) => (x.links?.streetView || null) !== before[i]).length;
}

function friendlyError(err) {
  const m = err?.message || String(err);
  if (/authentication|invalid x-api-key|401/i.test(m)) return 'Claude rejected the API key. Check ANTHROPIC_API_KEY in .env.';
  if (/model/i.test(m) && /not.*found|404/i.test(m)) return `Claude model "${config.model}" isn’t available to your key. Set CLAUDE_MODEL in .env.`;
  if (/overloaded|529/i.test(m)) return 'Claude is overloaded right now. Try again in a minute.';
  if (/credit|billing/i.test(m)) return 'Your Anthropic account is out of credit.';
  return m;
}
