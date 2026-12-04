import { config } from './config.js';

// Paint the City's painted utility boxes, read straight from the Google My
// Maps map that civicjoyfund.org/projects/paint-the-city embeds (the old
// paintthecitysf.com site has expired). Its KML export lists every box: the
// intersection, the neighbourhood folder, the artist, the coordinates and, for
// many boxes, a photo. Cached for 12 hours.

const DEFAULT_MID = '1p_wb7d9zzJ0kDY0mfsFxBs_dBtO6ZM4';
const PAGE_URL = 'https://civicjoyfund.org/projects/paint-the-city';
const TTL = 12 * 60 * 60 * 1000;

let cached = null; // { at, boxes, mid }

const decode = (s = '') =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");

const textOf = (html = '') =>
  decode(html)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .join(' · ');

export function parseKml(kml) {
  const boxes = [];
  // Placemarks, each with the name of the folder it sits in.
  const folderRe = /<Folder>\s*<name>([\s\S]*?)<\/name>([\s\S]*?)<\/Folder>/g;
  const parts = [];
  let m;
  while ((m = folderRe.exec(kml))) parts.push({ folder: decode(m[1]).trim(), body: m[2] });
  if (!parts.length) parts.push({ folder: '', body: kml });
  for (const { folder, body } of parts) {
    for (const pm of body.match(/<Placemark>[\s\S]*?<\/Placemark>/g) || []) {
      const name = decode((pm.match(/<name>([\s\S]*?)<\/name>/) || [])[1] || '').trim();
      const descHtml = (pm.match(/<description>([\s\S]*?)<\/description>/) || [])[1] || '';
      const media = decode((pm.match(/<Data name="gx_media_links">\s*<value>([\s\S]*?)<\/value>/) || [])[1] || '').trim();
      const img = media.split(/\s+/)[0] || decode((descHtml.match(/<img[^>]+src="([^"]+)"/) || [])[1] || '');
      const coords = (pm.match(/<coordinates>\s*([-\d.]+),([-\d.]+)/) || []).slice(1).map(Number);
      boxes.push({
        name,
        folder,
        artist: textOf(descHtml),
        photo: img || null,
        lat: Number.isFinite(coords[1]) ? coords[1] : null,
        lng: Number.isFinite(coords[0]) ? coords[0] : null,
      });
    }
  }
  return boxes;
}

async function getText(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36' },
    signal: AbortSignal.timeout(25000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).hostname}`);
  return res.text();
}

export async function loadBoxes() {
  if (cached && Date.now() - cached.at < TTL) return cached;
  const mids = [config.paintTheCityMapId || process.env.PAINT_THE_CITY_MAP_ID, DEFAULT_MID].filter(Boolean);
  let lastErr;
  // If the map id has changed, the project page names the current one.
  const tryMid = async (mid) => {
    const kml = await getText(`https://www.google.com/maps/d/kml?mid=${encodeURIComponent(mid)}&forcekml=1`);
    const boxes = parseKml(kml);
    if (!boxes.length) throw new Error('the map has no placemarks');
    cached = { at: Date.now(), boxes, mid };
    return cached;
  };
  for (const mid of [...new Set(mids)]) {
    try {
      return await tryMid(mid);
    } catch (e) {
      lastErr = e;
    }
  }
  try {
    const page = await getText(PAGE_URL);
    const mid = (page.match(/maps\/d\/(?:u\/\d+\/)?(?:embed|viewer)\?mid=([\w-]+)/) || [])[1];
    if (mid) return await tryMid(mid);
  } catch (e) {
    lastErr = e;
  }
  throw lastErr || new Error('could not load the Paint the City map');
}

// A smaller copy of a My Maps photo (the export links the full-size one).
export const photoAt = (url, px = 512) => (url ? url.replace(/([?&]fife=)s\d+/, `$1s${px}`) : url);

export const mapViewerUrl = (mid) => `https://www.google.com/maps/d/viewer?mid=${mid}`;
