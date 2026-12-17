// San Francisco murals from two community archives, each with an address, map
// point and photo: FindMASA (findmasa.com) and Street Art Cities
// (streetartcities.com). Pages are read on demand, one artist or one page of the
// city list at a time, and kept for a day.
import * as cheerio from 'cheerio';
import { safeFetch } from './net.js';

export const MASA = 'https://findmasa.com';
export const SAC = 'https://streetartcities.com';
const DAY = 24 * 3600 * 1000;
const cache = new Map();

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5',
};

async function page(url) {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < DAY) return hit.html;
  const res = await safeFetch(url, { headers: HEADERS, timeoutMs: 30000 });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).hostname}`);
  const html = await res.text();
  cache.set(url, { at: Date.now(), html });
  return html;
}

const norm = (s = '') => String(s).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const inSF = (lat, lng) => lat > 37.70 && lat < 37.84 && lng > -122.52 && lng < -122.35;

// ---------- FindMASA ----------

// One artwork card (city pages and single-artwork pages share it).
function masaCards(html) {
  const $ = cheerio.load(html);
  const out = [];
  $('li.artwork-list-item').each((_, li) => {
    const el = $(li);
    const img = el.find('.list-item-image img').first();
    const photo = (img.attr('src') || img.attr('data-src') || '').replace(/\?.*$/, '') || null;
    const map = el.find('p.address a').first();
    const m = /lat=(-?[\d.]+)&lng=(-?[\d.]+)#(\w+)/.exec(map.attr('href') || '');
    const nhood = /\sin\s(.+)$/.exec(el.find('p.address').first().text().replace(/\s+/g, ' ').trim())?.[1] || null;
    const artistLink = el.find('h3 a').first();
    out.push({
      source: 'FindMASA',
      title: null,
      artist: (artistLink.text() || el.find('h3').first().text()).trim() || 'Unknown',
      artistUrl: artistLink.attr('href') || null,
      city: el.find('h4').first().text().trim(),
      address: map.text().trim() || null,
      neighborhood: nhood,
      lat: m ? Number(m[1]) : null,
      lng: m ? Number(m[2]) : null,
      photo,
      url: el.find('a[itemprop="url"]').attr('href') || (m ? `${MASA}/artwork/${m[3]}` : null),
      credit: el.find('.photo-credit').first().text().replace('📷', '').trim() || null,
    });
  });
  return out;
}

export async function masaCityPage(n = 1) {
  const html = await page(n > 1 ? `${MASA}/city/san-francisco/${n}` : `${MASA}/city/san-francisco`);
  const $ = cheerio.load(html);
  const pages = Math.max(1, ...$('a[href*="/city/san-francisco/"]').toArray().map((a) => Number(/\/city\/san-francisco\/(\d+)/.exec($(a).attr('href') || '')?.[1]) || 1));
  const total = Number(/([\d,]+)\s+murals?\s+in\s+San Francisco/i.exec($.text())?.[1]?.replace(/,/g, '')) || null;
  return { works: masaCards(html).filter((w) => /san francisco/i.test(w.city) || (w.lat != null && inSF(w.lat, w.lng))), pages, total };
}

export async function masaArtist(name) {
  const html = await page(`${MASA}/artists/san-francisco`);
  const $ = cheerio.load(html);
  const want = norm(name);
  const artists = $('ul.artist-list li').toArray().map((li) => ({
    name: $(li).attr('data-name') || '',
    alt: $(li).attr('data-alt-name') || '',
    search: $(li).attr('data-search') || '',
    url: $(li).find('a').attr('href'),
  }));
  const hit = artists.find((a) => [a.name, a.alt].some((x) => x && norm(x) === want))
    || artists.find((a) => norm(`${a.name} ${a.alt} ${a.search}`).includes(want) || (want.length > 3 && want.includes(norm(a.name))));
  if (!hit?.url) return { artist: null, works: [] };
  const $a = cheerio.load(await page(hit.url));
  const links = $a('ul.gallery-list li a[href*="/artwork/"]').toArray().map((a) => $a(a).attr('href')).filter(Boolean);
  // Each work's own page has its map point, neighbourhood and city.
  const works = [];
  for (let i = 0; i < Math.min(links.length, 40); i += 6) {
    const batch = await Promise.all(links.slice(i, i + 6).map((u) => page(u).then((h) => masaCards(h)[0] || null).catch(() => null)));
    works.push(...batch.filter(Boolean));
  }
  return { artist: { name: hit.name, url: hit.url }, works: works.filter((w) => (w.lat != null ? inSF(w.lat, w.lng) : /san francisco/i.test(w.city))), outside: works.filter((w) => w.lat != null && !inSF(w.lat, w.lng)).length };
}

// ---------- Street Art Cities ----------

const sacSlug = (name) => norm(name).replace(/\s+/g, '-');

async function sacMarker(url) {
  const html = await page(url);
  const $ = cheerio.load(html);
  const text = $('body').text().replace(/\s+/g, ' ');
  // The "Location" box: "2013 Chestnut St, San Francisco, CA 94123, USA" in its own element.
  let address = null;
  $('div, p, span').each((_, el) => {
    if (address) return;
    const t = $(el).clone().children().remove().end().text().replace(/\s+/g, ' ').trim();
    if (/^\d[^,]{1,60},\s*San Francisco,\s*CA\b/i.test(t)) address = t.replace(/,\s*USA$/i, '').replace(/,\s*San Francisco,\s*CA\s*\d{0,5}$/i, '');
  });
  let lat = null;
  let lng = null;
  $('a[href]').each((_, a) => {
    if (lat != null) return;
    const m = /(?:destination|query|q|daddr|ll)=(-?\d{1,2}\.\d{3,}),\s*(-?\d{2,3}\.\d{3,})/.exec(decodeURIComponent($(a).attr('href') || ''));
    if (m) [lat, lng] = [Number(m[1]), Number(m[2])];
  });
  if (lat == null) {
    const m = /"lat(?:itude)?"\s*:\s*(-?\d{1,2}\.\d+)\s*,\s*"(?:lng|lon|longitude)"\s*:\s*(-?\d{2,3}\.\d+)/.exec(html);
    if (m) [lat, lng] = [Number(m[1]), Number(m[2])];
  }
  const title = ($('h1').first().text() || ($('meta[property="og:title"]').attr('content') || '').replace(/\s+by\s+.*$/i, '') || '').replace(/\s*[|–-]\s*Street Art Cities.*$/i, '').trim() || null;
  const artists = $('a[href*="/artists/"]').toArray().map((a) => $(a).text().trim()).filter((t) => t && t.length < 60);
  return {
    source: 'Street Art Cities',
    title,
    artist: [...new Set(artists)].slice(0, 3).join(', ') || null,
    address,
    neighborhood: null,
    lat,
    lng,
    photo: $('meta[property="og:image"]').attr('content') || null,
    url,
    credit: /Pictures? by (@?[a-z0-9_.]+?)(?=\.?[A-Z\s,]|\.?$)/.exec(text)?.[1] || null,
  };
}

export async function sacArtist(name) {
  const url = `${SAC}/artists/${sacSlug(name)}`;
  let html;
  try {
    html = await page(url);
  } catch {
    return { artist: null, works: [] };
  }
  const $ = cheerio.load(html);
  const links = [...new Set($('a[href*="/markers/"]').toArray().map((a) => new URL($(a).attr('href'), SAC).toString()))];
  const works = [];
  for (let i = 0; i < Math.min(links.length, 40); i += 6) {
    const batch = await Promise.all(links.slice(i, i + 6).map((u) => sacMarker(u).catch(() => null)));
    works.push(...batch.filter(Boolean));
  }
  // The artist page also links other artists' work nearby: keep this artist's.
  const own = works.filter((w) => !w.artist || norm(w.artist).includes(norm(name)) || norm(name).includes(norm(w.artist)));
  const sf = own.filter((w) => (w.lat != null ? inSF(w.lat, w.lng) : Boolean(w.address)));
  return { artist: { name, url }, works: sf, outside: own.length - sf.length };
}

export async function sacRecent() {
  const html = await page(`${SAC}/cities/sanfrancisco`);
  const $ = cheerio.load(html);
  const links = [...new Set($('a[href*="/markers/"]').toArray().map((a) => new URL($(a).attr('href'), SAC).toString()))].slice(0, 36);
  const works = [];
  for (let i = 0; i < links.length; i += 6) {
    const batch = await Promise.all(links.slice(i, i + 6).map((u) => sacMarker(u).catch(() => null)));
    works.push(...batch.filter(Boolean));
  }
  return { works: works.filter((w) => (w.lat != null ? inSF(w.lat, w.lng) : Boolean(w.address))) };
}
