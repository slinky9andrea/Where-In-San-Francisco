// Hearts in SF: the San Francisco General Hospital Foundation's heart sculptures
// on display around the city, from the map on https://sfghf.org/hearts-in-sf-sculptures/
// (a WordPress store-locator; its pins come from admin-ajax as one JSON list).
// The site gives title, artist, year, venue, address, map point and a photo;
// it has no written descriptions.

export const HEARTS_PAGE = 'https://sfghf.org/hearts-in-sf-sculptures/';
const HEARTS_JSON = 'https://sfghf.org/wp-admin/admin-ajax.php?action=store_search&lat=37.7749&lng=-122.4194&max_results=1000&search_radius=1000&autoload=1';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';

const decode = (s = '') =>
  String(s)
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#039;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

// The original upload (the file name without WordPress's "-150x150" size suffix) as the photo,
// and a ~300px version from the srcset for contact sheets when there is one.
function photosOf(thumb = '') {
  const set = (thumb.match(/srcset="([^"]+)"/) || [])[1] || '';
  const sizes = set.split(',').map((x) => x.trim().split(/\s+/)).filter(([u]) => u).map(([u, w]) => ({ u, w: parseInt(w, 10) || 0 }));
  const src = (thumb.match(/src="([^"]+)"/) || [])[1] || sizes[0]?.u || null;
  if (!src) return { photo: null, small: null };
  const photo = src.replace(/-\d+x\d+(?=\.\w+$)/, '');
  sizes.sort((a, b) => a.w - b.w);
  const mid = sizes.find((x) => x.w >= 280 && x.w <= 500);
  return { photo, small: mid ? mid.u : photo };
}

// Inside the city: a box around San Francisco, which leaves out South San Francisco, Vacaville, Sonoma…
const inSF = (lat, lng) => lat > 37.703 && lat < 37.835 && lng > -122.52 && lng < -122.355;

let cache = null;
export async function loadHearts({ all = false } = {}) {
  if (!cache || Date.now() - cache.at > 24 * 3600 * 1000) {
    const res = await fetch(HEARTS_JSON, { headers: { 'User-Agent': UA, Accept: 'application/json', Referer: HEARTS_PAGE }, signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error(`sfghf.org answered HTTP ${res.status}`);
    const rows = await res.json();
    if (!Array.isArray(rows)) throw new Error('sfghf.org sent an unexpected answer for the heart map');
    const hearts = rows.map((r) => {
      const lat = Number(r.lat);
      const lng = Number(r.lng);
      const { photo, small } = photosOf(r.thumb);
      return {
        id: String(r.id),
        title: decode(r.store),
        artist: decode(r.artist_name),
        year: decode(r.year) || null,
        venue: decode(r.location) || null,
        address: decode([r.address, r.address2].filter(Boolean).join(', ')).replace(/,?\s*San Francisco,?\s*(CA)?\s*$/i, '').trim(),
        city: decode(r.city) || null,
        description: decode(r.description) || null,
        lat,
        lng,
        photo,
        small,
        inSF: Number.isFinite(lat) && Number.isFinite(lng) && inSF(lat, lng),
      };
    });
    hearts.sort((a, b) => (a.venue || '').localeCompare(b.venue || '') || a.title.localeCompare(b.title));
    cache = { at: Date.now(), hearts };
  }
  return all ? cache.hearts : cache.hearts.filter((h) => h.inSF);
}

export const isHeartPhoto = (u) => /^https:\/\/sfghf\.org\/wp-content\/uploads\/[\w\/.@%-]+\.(png|jpe?g|webp|gif)$/i.test(String(u || ''));
