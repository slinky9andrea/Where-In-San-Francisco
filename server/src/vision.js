import fs from 'node:fs/promises';
import sharp from 'sharp';
import { config } from './config.js';
import { fetchJson } from './net.js';
import { withoutReddit } from './reddit-filter.js';
import { isSfSource } from './lens.js';

// Google Cloud Vision: web detection (reverse image search), landmark
// detection (with coordinates), text detection (signs, artist signatures)
// and logo detection. Runs alongside Lens as a second opinion.

// Vision sometimes answers "Bad image data." for a perfectly valid JPEG. When
// that happens, try the same photo another way: as PNG, as the original file,
// then (for Reddit posts) by public URL so Vision downloads it itself.
const BAD_IMAGE = /bad image data|image processing error|invalid image/i;

export async function runVision({ workPath, originalPath, publicUrl }) {
  if (!config.visionKey) return { skipped: 'Add GOOGLE_CLOUD_API_KEY to .env to run Cloud Vision.' };
  const attempts = [
    { label: 'JPEG', image: async () => ({ content: (await fs.readFile(workPath)).toString('base64') }) },
    { label: 'PNG', image: async () => ({ content: (await sharp(workPath).png().toBuffer()).toString('base64') }) },
  ];
  if (originalPath) {
    attempts.push({
      label: 'original file',
      image: async () => {
        const buf = await fs.readFile(originalPath);
        if (buf.length > 9 * 1024 * 1024) throw new Error('original too large');
        return { content: buf.toString('base64') };
      },
    });
  }
  if (publicUrl) attempts.push({ label: 'image URL', image: async () => ({ source: { imageUri: publicUrl } }) });

  const tried = [];
  for (const a of attempts) {
    let image;
    try {
      image = await a.image();
    } catch {
      continue;
    }
    try {
      const out = await annotate(image);
      if (tried.length) out.note = `Vision rejected the ${tried.join(' and ')}; succeeded with the ${a.label}.`;
      return out;
    } catch (err) {
      if (!BAD_IMAGE.test(err.message)) throw err;
      tried.push(a.label);
    }
  }
  throw new Error(`Vision rejected the photo in every format tried (${tried.join(', ')}).`);
}

async function annotate(image) {
  const body = await fetchJson(
    `https://vision.googleapis.com/v1/images:annotate?key=${encodeURIComponent(config.visionKey)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        requests: [
          {
            image,
            features: [
              { type: 'WEB_DETECTION', maxResults: 20 },
              { type: 'LANDMARK_DETECTION', maxResults: 5 },
              { type: 'TEXT_DETECTION' },
              { type: 'LOGO_DETECTION', maxResults: 5 },
            ],
            imageContext: { webDetectionParams: { includeGeoResults: true } },
          },
        ],
      }),
    },
  );
  const r = body.responses?.[0] || {};
  if (r.error) throw new Error(r.error.message);
  const web = r.webDetection || {};
  return {
    bestGuess: (web.bestGuessLabels || []).map((l) => l.label),
    entities: (web.webEntities || [])
      .filter((e) => e.description)
      .slice(0, 12)
      .map((e) => ({ description: e.description, score: Number((e.score || 0).toFixed(2)) })),
    // Reddit pages/copies that carry this exact image are dropped (self-referential);
    // Reddit pages that only partly match stay, since they can be other posts.
    ...(() => {
      const pages = (web.pagesWithMatchingImages || []).map((p) => ({
        title: (p.pageTitle || '').replace(/<[^>]+>/g, ''),
        url: p.url,
        full: Boolean(p.fullMatchingImages?.length),
      }));
      const [fullKept, fullReddit] = withoutReddit(pages.filter((p) => p.full), (p) => p.url);
      const [copiesKept, copiesReddit] = withoutReddit((web.fullMatchingImages || []).map((i) => i.url));
      return {
        pages: [...fullKept, ...pages.filter((p) => !p.full)].slice(0, 12),
        fullMatches: copiesKept.slice(0, 8),
        redditCopies: [...fullReddit, ...copiesReddit],
      };
    })(),
    similarImages: (web.visuallySimilarImages || []).slice(0, 10).map((i) => i.url),
    landmarks: (r.landmarkAnnotations || []).map((l) => ({
      name: l.description,
      score: Number((l.score || 0).toFixed(2)),
      lat: l.locations?.[0]?.latLng?.latitude,
      lng: l.locations?.[0]?.latLng?.longitude,
    })),
    text: r.textAnnotations?.[0]?.description?.trim().slice(0, 1500) || '',
    logos: (r.logoAnnotations || []).map((l) => l.description),
  };
}

export function visionForModel(v) {
  if (!v || v.skipped) return v?.skipped || 'Cloud Vision not run.';
  const lines = [];
  if (v.landmarks.length) lines.push('Landmarks: ' + v.landmarks.map((l) => `${l.name} (${l.score}) @ ${l.lat},${l.lng}`).join('; '));
  if (v.bestGuess.length) lines.push(`Vision's one-word label for the image (often generic or an architectural term, not a place): ${v.bestGuess.join('; ')}`);
  if (v.entities.length) lines.push('Web entities: ' + v.entities.map((e) => `${e.description} (${e.score})`).join('; '));
  const sf = v.pages.filter((p) => isSfSource(p.url));
  if (sf.length) lines.push('MATCHES FROM SAN FRANCISCO SOURCES (read these first with fetch_page):\n' + sf.map((p) => `- ${p.title} — ${p.url}`).join('\n'));
  const full = v.pages.filter((p) => p.full);
  const loose = v.pages.filter((p) => !p.full);
  if (full.length) lines.push('Pages carrying this exact image (strong leads — read them):\n' + full.map((p, i) => `${i + 1}. ${p.title} — ${p.url}`).join('\n'));
  if (v.fullMatches?.length) lines.push('Exact copies of this image (the file names can include the original post title):\n' + v.fullMatches.join('\n'));
  if (loose.length) lines.push('Loosely related pages (partial matches, often noise):\n' + loose.map((p, i) => `${i + 1}. ${p.title} — ${p.url}`).join('\n'));
  if (v.redditCopies?.length) lines.push(`(${v.redditCopies.length} Reddit cop${v.redditCopies.length === 1 ? 'y' : 'ies'} of this photo were left out: they are the question being solved, not an answer.)`);
  if (v.text) lines.push(`Text detected in photo (OCR):\n${v.text}`);
  if (v.logos.length) lines.push('Logos: ' + v.logos.join('; '));
  return lines.join('\n\n') || 'Cloud Vision returned nothing useful.';
}
