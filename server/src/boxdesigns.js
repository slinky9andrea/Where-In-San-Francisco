import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// The utility-box approval decks the city published (now at media.api.sf.gov; the
// old sf.gov/sites/default/files links are gone) for Paint the City
// / Paint the Void: page after page of box locations ("Divisadero and Haight,
// northeast corner … Artist Max Ehrman") with the artist's design mock-ups.
// The app reads their text to find pages and renders pages as pictures so the
// assistant can compare the designs with the photo.

export const BOX_DECKS = [
  { id: 'deck-a', title: 'Paint the City / Paint the Void utility box project, year 1 approval packet (Valencia, Geary/Richmond, Upper Market/Castro, Downtown/Tenderloin, Bayview)', url: 'https://media.api.sf.gov/documents/3.2_SFMTA_Utility_Box_Murals_Project.pdf' },
  { id: 'deck-b', title: 'Arts Commission Visual Arts Committee slides, July 19, 2023 (31 utility-box designs by eight artists, among other projects)', url: 'https://media.api.sf.gov/documents/July_19_2023_VAC_Slide_deck_FINAL-Lg.pdf' },
  { id: 'deck-c', title: 'Arts Commission Visual Arts Committee slides, September 20, 2023 (16th Street and Tenderloin utility boxes, among other projects)', url: 'https://media.api.sf.gov/documents/September_20_2023_VAC_slide_deck_Final_Sm.pdf' },
];

const here = path.dirname(fileURLToPath(import.meta.url));
const CACHE_DIR = path.join(here, '..', 'data', 'pdfcache');
const DAY = 24 * 60 * 60 * 1000;
const CACHE_DAYS = 30; // downloaded decks are kept this long before being fetched again
const require = createRequire(import.meta.url);

let pdfjs = null;
async function lib() {
  if (pdfjs) return pdfjs;
  try {
    pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  } catch {
    throw new Error('the PDF reader is not installed yet: run "npm --prefix server install" (update-service.sh does this)');
  }
  return pdfjs;
}
// Folders pdf.js loads fonts and image decoders (JPEG 2000) from.
const libDir = (sub) => {
  try {
    return path.join(path.dirname(require.resolve('pdfjs-dist/package.json')), sub) + path.sep;
  } catch {
    return undefined;
  }
};

// Only city PDFs: sf.gov, sfmta.com, sfgov.org.
export function allowedPdf(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && /(^|\.)(sf\.gov|sfmta\.com|sfgov\.org)$/.test(u.hostname) && /\.pdf$/i.test(decodeURIComponent(u.pathname));
  } catch {
    return false;
  }
}

async function download(url) {
  await fs.mkdir(CACHE_DIR, { recursive: true });
  const file = path.join(CACHE_DIR, `${crypto.createHash('sha1').update(url).digest('hex')}.pdf`);
  try {
    const st = await fs.stat(file);
    if (Date.now() - st.mtimeMs < CACHE_DAYS * DAY && st.size > 1000) return fs.readFile(file);
  } catch {
    /* not cached */
  }
  const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh) WhereInSF' }, signal: AbortSignal.timeout(90000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > 150 * 1024 * 1024) throw new Error('PDF is larger than 150 MB');
  await fs.writeFile(file, buf);
  return buf;
}

const docs = new Map(); // id → { doc, pages: [{ n, text }], deck }

export async function openDeck(deck) {
  if (docs.has(deck.id)) return docs.get(deck.id);
  const { getDocument } = await lib();
  const data = new Uint8Array(await download(deck.url));
  const doc = await getDocument({ data, isEvalSupported: false, standardFontDataUrl: libDir('standard_fonts'), wasmUrl: libDir('wasm'), verbosity: 0 }).promise;
  const pages = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const tc = await page.getTextContent();
    const text = tc.items.map((i) => i.str).join(' ').replace(/\s+/g, ' ').trim();
    pages.push({ n, text });
    page.cleanup();
  }
  const entry = { doc, pages, deck };
  docs.set(deck.id, entry);
  return entry;
}

export async function renderPage(entry, n, width = 1000) {
  const page = await entry.doc.getPage(n);
  const base = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: Math.min(4, width / base.width) });
  const { canvas, context } = entry.doc.canvasFactory.create(Math.ceil(viewport.width), Math.ceil(viewport.height));
  await page.render({ canvasContext: context, viewport, canvas }).promise;
  const png = canvas.toBuffer('image/png');
  page.cleanup();
  return png;
}

export function deckFor(idOrUrl) {
  if (!idOrUrl) return null;
  const known = BOX_DECKS.find((d) => d.id === idOrUrl || d.url === idOrUrl);
  if (known) return known;
  if (allowedPdf(idOrUrl)) return { id: `pdf-${crypto.createHash('sha1').update(idOrUrl).digest('hex').slice(0, 8)}`, title: decodeURIComponent(new URL(idOrUrl).pathname.split('/').pop()), url: idOrUrl };
  return null;
}

// A contact sheet: up to 9 pages as numbered thumbnails in a 3×3 grid, so a
// whole deck can be skimmed in a few pictures.
export async function contactSheet(entry, first, count = 9) {
  const sharp = (await import('sharp')).default;
  const W = 340;
  const H = 260;
  const LABEL = 26;
  const tiles = [];
  for (let n = first; n < first + count && n <= entry.pages.length; n++) {
    let thumb;
    try {
      const png = await renderPage(entry, n, W * 1.5);
      thumb = await sharp(png).resize(W, H, { fit: 'contain', background: '#ffffff' }).png().toBuffer();
    } catch {
      thumb = await sharp({ create: { width: W, height: H, channels: 3, background: '#eeeeee' } }).png().toBuffer();
    }
    const label = Buffer.from(
      `<svg width="${W}" height="${LABEL}"><rect width="${W}" height="${LABEL}" fill="#111"/><text x="8" y="19" font-family="Helvetica, Arial, sans-serif" font-size="17" fill="#fff">p.${n}</text></svg>`,
    );
    tiles.push({ n, thumb, label });
  }
  const cols = 3;
  const rows = Math.ceil(tiles.length / cols) || 1;
  const sheet = sharp({ create: { width: cols * W + (cols + 1) * 6, height: rows * (H + LABEL) + (rows + 1) * 6, channels: 3, background: '#888888' } });
  const layers = tiles.flatMap((t, i) => {
    const x = 6 + (i % cols) * (W + 6);
    const y = 6 + Math.floor(i / cols) * (H + LABEL + 6);
    return [{ input: t.label, left: x, top: y }, { input: t.thumb, left: x, top: y + LABEL }];
  });
  const jpg = await sheet.composite(layers).jpeg({ quality: 80 }).toBuffer();
  return { jpg, pages: tiles.map((t) => t.n) };
}
