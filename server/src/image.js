import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import exifr from 'exifr';
import { IMAGES_DIR } from './jobs.js';
import { safeFetch } from './net.js';

const MAX_BYTES = 25 * 1024 * 1024;

export async function downloadImage(url) {
  const res = await safeFetch(url, { headers: { Accept: 'image/*' } });
  if (!res.ok) throw new Error(`Couldn't download the image (HTTP ${res.status})`);
  const type = res.headers.get('content-type') || '';
  if (!type.startsWith('image/')) throw new Error(`That link isn't an image (got ${type || 'unknown type'})`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_BYTES) throw new Error('Image is larger than 25 MB');
  return buf;
}

// Saves the original and a normalized JPEG (EXIF-rotated, ≤1568px long edge,
// the size Claude reads best) and pulls GPS from EXIF when the photo has it.
export async function prepareImage(jobId, buffer) {
  let meta;
  try {
    meta = await sharp(buffer).metadata();
  } catch {
    throw new Error('That file isn\'t an image this app can read. Use JPEG, PNG, WebP or GIF (HEIC: export as JPEG first).');
  }

  const originalPath = path.join(IMAGES_DIR, `${jobId}-original`);
  const workPath = path.join(IMAGES_DIR, `${jobId}.jpg`);
  await fs.writeFile(originalPath, buffer);
  const work = await sharp(buffer, { animated: false })
    .rotate()
    .resize({ width: 1568, height: 1568, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 88 })
    .toBuffer();
  await fs.writeFile(workPath, work);

  let gps = null;
  let taken = null;
  try {
    const ex = await exifr.parse(buffer, { gps: true, pick: ['latitude', 'longitude', 'DateTimeOriginal'] });
    if (ex?.latitude && ex?.longitude) gps = { lat: ex.latitude, lng: ex.longitude };
    if (ex?.DateTimeOriginal) taken = new Date(ex.DateTimeOriginal).toISOString();
  } catch {
    /* no EXIF — normal for Reddit images */
  }

  const workMeta = await sharp(work).metadata();
  return {
    workPath,
    originalPath,
    work,
    width: meta.width,
    height: meta.height,
    workWidth: workMeta.width,
    workHeight: workMeta.height,
    gps,
    taken,
  };
}

// Zoomed crop of the original, for reading signatures and small text.
// Region is given as fractions of width/height (0–1).
export async function cropOriginal(originalPath, { x, y, w, h }) {
  const buf = await fs.readFile(originalPath);
  const img = sharp(buf).rotate();
  const { data, info } = await img.toBuffer({ resolveWithObject: true });
  const W = info.width;
  const H = info.height;
  const clamp = (v) => Math.min(1, Math.max(0, Number(v) || 0));
  const left = Math.floor(clamp(x) * W);
  const top = Math.floor(clamp(y) * H);
  const width = Math.max(16, Math.min(W - left, Math.floor(clamp(w) * W)));
  const height = Math.max(16, Math.min(H - top, Math.floor(clamp(h) * H)));
  return sharp(data)
    .extract({ left, top, width, height })
    .resize({ width: 900, height: 900, fit: 'inside', withoutEnlargement: false })
    .sharpen()
    .jpeg({ quality: 90 })
    .toBuffer();
}

export async function normalizeForModel(buffer, maxEdge = 1024) {
  return sharp(buffer, { animated: false })
    .rotate()
    .resize({ width: maxEdge, height: maxEdge, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 82 })
    .toBuffer();
}
