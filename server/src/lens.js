import fs from 'node:fs/promises';
import { config } from './config.js';
import { fetchJson } from './net.js';
import { isReddit } from './reddit-filter.js';

// Google Lens through SerpApi. If the photo already has a public URL (Reddit)
// Lens gets that URL; otherwise the photo is uploaded to SerpApi's image API
// first. Two searches per case, both image-only (like dropping the photo into
// Lens yourself):
//   1. type=all: visual matches, knowledge graph, AI overview
//   2. type=exact_matches: pages that carry this exact image (articles, posts)
// Adding a text question to the search turns it into a "multisearch" that
// ranks pages by the words, which pushed real matches (e.g. OpenSFHistory
// photos of the same house) out of the results.
import { SF_SOURCES } from './sources.js';

const SF_DOMAINS = SF_SOURCES.flatMap((s) => s.domains);
// Single accounts on big sites (an Instagram account), matched by the start of the link.
const SF_URL_PREFIXES = SF_SOURCES.flatMap((s) => s.urls || []).map((u) => u.toLowerCase());
export function isSfSource(url) {
  const bare = String(url || '').toLowerCase().replace(/^https?:\/\/(www\.)?/, '');
  if (SF_URL_PREFIXES.some((p) => bare.startsWith(p))) return true;
  try {
    const h = new URL(url).hostname.replace(/^www\./, '');
    return SF_DOMAINS.some((d) => h === d || h.endsWith(`.${d}`));
  } catch {
    return false;
  }
}

async function uploadToSerpApi(filePath) {
  const form = new FormData();
  const buf = await fs.readFile(filePath);
  form.append('image', new Blob([buf], { type: 'image/jpeg' }), 'photo.jpg');
  form.append('api_key', config.serpApiKey);
  const body = await fetchJson('https://serpapi.com/image', { method: 'POST', body: form });
  if (!body.image_id) throw new Error('SerpApi image upload returned no image_id');
  return body.image_id;
}

async function lensSearch(imageParam, type, q) {
  const params = new URLSearchParams({
    engine: 'google_lens',
    api_key: config.serpApiKey,
    type,
    hl: 'en',
    country: 'us',
    ...imageParam,
  });
  if (q) params.set('q', q);
  return fetchJson(`https://serpapi.com/search.json?${params}`);
}

const pickMatch = (m) => ({
  title: m.title,
  link: m.link,
  source: m.source,
  thumbnail: m.thumbnail,
  image: m.image,
  date: m.date,
});

export async function runLens({ publicUrl, workPath }) {
  if (!config.serpApiKey) return { skipped: 'Add SERPAPI_API_KEY to .env to run Google Lens.' };

  let imageParam;
  let via;
  if (publicUrl) {
    imageParam = { url: publicUrl };
    via = 'url';
  } else {
    imageParam = { image_id: await uploadToSerpApi(workPath) };
    via = 'upload';
  }

  const [all, exact] = await Promise.allSettled([
    lensSearch(imageParam, 'all'),
    lensSearch(imageParam, 'exact_matches'),
  ]);

  const a = all.status === 'fulfilled' ? all.value : {};
  const e = exact.status === 'fulfilled' ? exact.value : {};
  const errors = [all, exact].filter((r) => r.status === 'rejected').map((r) => r.reason.message);

  const aiText = a.ai_overview?.text_blocks
    ?.map((b) => b.snippet || b.list?.map((l) => l.snippet).join(' ') || '')
    .filter(Boolean)
    .join('\n');

  return {
    via,
    question: null,
    lensUrl:
      a.search_metadata?.google_lens_url ||
      (publicUrl ? `https://lens.google.com/uploadbyurl?url=${encodeURIComponent(publicUrl)}` : null),
    knowledgeGraph: (a.knowledge_graph || []).slice(0, 3).map((k) => ({
      title: k.title,
      subtitle: k.subtitle,
      link: k.link,
      thumbnail: k.thumbnail,
    })),
    aiOverview: aiText || null,
    visualMatches: (a.visual_matches || []).slice(0, 24).map(pickMatch),
    ...(() => {
      const all = (e.exact_matches || e.visual_matches || []).map(pickMatch);
      const kept = all.filter((m) => !isReddit(m.link));
      const removed = all.filter((m) => isReddit(m.link));
      // Keep the removed links (and their image files) for the post-title hint.
      return { exactMatches: kept.slice(0, 15), redditCopies: removed.flatMap((m) => [m.link, m.image].filter(Boolean)), redditCount: removed.length };
    })(),
    relatedContent: (a.related_content || []).slice(0, 8).map((r) => ({ query: r.query, link: r.link })),
    sfMatches: [...(e.exact_matches || []), ...(a.visual_matches || [])].map(pickMatch).filter((m) => isSfSource(m.link)).slice(0, 6),
    errors,
  };
}

export function lensForModel(lens) {
  if (!lens || lens.skipped) return lens?.skipped || 'Lens not run.';
  const lines = [];
  if (lens.aiOverview) lines.push(`Lens AI overview:\n${lens.aiOverview}`);
  const sf = [...lens.exactMatches, ...lens.visualMatches].filter((m) => isSfSource(m.link));
  if (sf.length) {
    lines.push('MATCHES FROM SAN FRANCISCO SOURCES (read these first with web_fetch; they often name the address):\n' + sf.map((m) => `- ${m.title || '(untitled)'} — ${m.link}`).join('\n'));
  }
  const places = placeLeads(lens);
  if (places.length) {
    lines.push('MATCHES WHOSE TITLES NAME A SAN FRANCISCO PLACE (strong leads: read them with web_fetch, or search that place, before guessing a street from general features like trolley wires or building style):\n' + places.map((m) => `- "${m.place}": ${m.title} — ${m.link}`).join('\n'));
  }
  if (lens.knowledgeGraph.length) {
    lines.push('Knowledge graph: ' + lens.knowledgeGraph.map((k) => `${k.title}${k.subtitle ? ` (${k.subtitle})` : ''}`).join('; '));
  }
  const fmt = (m, i) => `${i + 1}. ${m.title || '(untitled)'} — ${m.source || ''} — ${m.link}`;
  if (lens.exactMatches.length) lines.push('Exact matches (pages carrying this image):\n' + lens.exactMatches.map(fmt).join('\n'));
  if (lens.visualMatches.length) lines.push('Visual matches:\n' + lens.visualMatches.map(fmt).join('\n'));
  if (lens.relatedContent.length) lines.push('Related searches: ' + lens.relatedContent.map((r) => r.query).join('; '));
  if (lens.redditCount) lines.push(`(${lens.redditCount} Reddit cop${lens.redditCount === 1 ? 'y' : 'ies'} of this photo were left out of the exact matches: they are the question being solved, not an answer.)`);
  if (lens.errors.length) lines.push('Lens errors: ' + lens.errors.join('; '));
  return lines.join('\n\n') || 'Lens returned no results.';
}

// Lens matches whose titles name a San Francisco place ("The Fulton Street
// Sisters", "Alamo Square …"): strong leads even when the page isn't one of the
// known SF sources, so the agent reads them before guessing a street.
const SF_PLACES = [
  'Alamo Square', 'Painted Ladies', 'Postcard Row', 'Haight', 'Ashbury', 'Cole Valley', 'Duboce', 'Hayes Valley', 'Western Addition', 'Fillmore',
  'Japantown', 'Pacific Heights', 'Presidio Heights', 'Laurel Heights', 'Lower Pacific Heights', 'Cow Hollow', 'Marina District', 'Russian Hill', 'Nob Hill',
  'Telegraph Hill', 'North Beach', 'Chinatown', 'Jackson Square', 'Mission District', 'Mission Dolores', 'Dolores Park', 'Castro', 'Noe Valley', 'Eureka Valley',
  'Glen Park', 'Bernal Heights', 'Potrero Hill', 'Dogpatch', 'Bayview', 'Hunters Point', 'Excelsior', 'Outer Mission', 'Ingleside', 'Sunnyside', 'Diamond Heights',
  'Twin Peaks', 'Corona Heights', 'Buena Vista', 'Inner Richmond', 'Outer Richmond', 'Richmond District', 'Inner Sunset', 'Outer Sunset', 'Sunset District',
  'Parkside', 'West Portal', 'Forest Hill', "St. Francis Wood", 'Sea Cliff', 'Lands End', 'Golden Gate Park', 'Panhandle', 'Tenderloin', 'SoMa', 'South Beach',
  'Rincon Hill', 'Balboa Park', 'McLaren Park', 'Glen Canyon', 'Stern Grove', 'Bernal Hill', 'Crissy Field', 'Ocean Beach', 'Union Square', 'Embarcadero', 'Fisherman', 'Lombard', 'Liberty Hill', 'Lower Haight', 'Upper Market', 'Dolores Heights', 'Mount Davidson',
];
const PLACE_RE = new RegExp(`\\b(${SF_PLACES.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\b`, 'i');
const STREET_IN_TITLE = /\b((?:[A-Z][a-z]+|\d+(?:st|nd|rd|th))(?:\s[A-Z][a-z]+)?\s(?:Street|St\.?|Avenue|Ave\.?|Boulevard|Blvd\.?|Terrace|Way))(?=\W|$)/;

// Lens titles that name a specific place ("Balboa Park Skatepark", "Tartine Bakery"), for the
// Google Maps place-photo lookup; Google's own search, limited to San Francisco, checks it exists.
const NAMED_PLACE_RE = /\b((?:[A-Z][\w'’&.-]*\s+){1,5}(?:Skate\s?park|Skate Plaza|Park|Playground|Plaza|Square|Garden|Gardens|Museum|Church|Cathedral|Temple|School|Library|Center|Centre|Hotel|Bar|Cafe|Café|Coffee|Bakery|Restaurant|Theater|Theatre|Market|Stadium|Pier|Bowl|Field|Club|Gallery|Studio|Hall|Station|Tavern|Saloon|Pub|Brewery|Shop|Store))\b/;
export function namedPlaces(lens) {
  if (!lens || lens.skipped || lens.error) return [];
  const out = [];
  for (const m of [...(lens.exactMatches || []), ...(lens.visualMatches || [])].slice(0, 12)) {
    const hit = (m.title || '').match(NAMED_PLACE_RE)?.[1]?.trim();
    if (hit && !/reddit\.com/i.test(m.link || '') && !out.includes(hit)) out.push(hit);
  }
  return out.slice(0, 6);
}

export function placeLeads(lens) {
  if (!lens || lens.skipped || lens.error) return [];
  const out = [];
  for (const m of [...(lens.exactMatches || []), ...(lens.visualMatches || [])]) {
    const title = m.title || '';
    if (!title || /reddit\.com/i.test(m.link || '') || isSfSource(m.link)) continue;
    // A neighbourhood or landmark name is enough; a bare street name ("Claremont Avenue") must come with San Francisco.
    const sfContext = /san francisco|\bsf\b|\bs\.f\.|sfgate|sfchronicle/i.test(`${title} ${m.link || ''} ${m.source || ''}`);
    const named = title.match(PLACE_RE)?.[1];
    const street = named ? null : title.match(STREET_IN_TITLE)?.[1];
    const place = (named || street || '').replace(/^(The|A|An|On|At|Of|In)\s+/, '');
    if (!place) continue;
    // strong: worth holding up the write-up for (a neighbourhood or landmark, or a street with San Francisco).
    if (!out.some((o) => o.link === m.link)) out.push({ place, title, link: m.link, source: m.source || '', strong: Boolean(named || sfContext) });
  }
  return out.slice(0, 6);
}
