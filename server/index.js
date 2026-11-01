import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import multer from 'multer';
import { config, capabilities } from './src/config.js';
import { ensureDirs, newId, createJob, getJob, subscribe, loadCase, listCases, requestStop, IMAGES_DIR } from './src/jobs.js';
import { runCase } from './src/analyze.js';
import { parseOptions } from './src/options.js';
import { todaySpend } from './src/spend.js';

await ensureDirs();

const app = express();
app.use(express.json({ limit: '1mb' }));
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });

app.get('/api/health', async (_req, res) => res.json({ ok: true, capabilities: capabilities(), spendToday: await todaySpend() }));

app.post('/api/cases', upload.single('photo'), async (req, res) => {
  const spent = await todaySpend();
  if (config.anthropicKey && spent >= config.dailyBudgetUsd) {
    return res.status(429).json({
      error: `Today's Claude budget is used up ($${spent.toFixed(2)} of $${config.dailyBudgetUsd.toFixed(2)}). It resets at midnight, or raise DAILY_BUDGET_USD in .env.`,
    });
  }
  const redditUrl = (req.body.redditUrl || '').trim();
  const context = (req.body.context || '').trim().slice(0, 4000);
  const options = parseOptions(req.body.options);
  const includeComments = req.body.includeComments === 'true';
  if (!redditUrl && !req.file) {
    return res.status(400).json({ error: 'Paste a Reddit link or upload a photo.' });
  }
  if (req.file && !req.file.mimetype.startsWith('image/') && !/\.(heic|heif)$/i.test(req.file.originalname)) {
    return res.status(400).json({ error: 'That file isn’t an image.' });
  }
  const id = newId();
  const job = createJob(id, {
    redditUrl: redditUrl || null,
    fileName: req.file?.originalname || null,
    context: context || null,
    includeComments,
    options,
  });
  runCase(job, { upload: req.file, redditUrl, context, includeComments, options });
  res.status(202).json({ id });
});

app.get('/api/cases', async (_req, res) => res.json({ cases: await listCases(30) }));

app.get('/api/cases/:id', async (req, res) => {
  const c = await loadCase(req.params.id);
  if (!c) return res.status(404).json({ error: 'Case not found' });
  const { id, createdAt, status, input, events, result, usage } = c;
  res.json({ id, createdAt, status, input, events, result, usage: usage || null });
});

app.post('/api/cases/:id/stop', (req, res) => {
  const job = getJob(req.params.id);
  if (!job) return res.status(404).json({ error: 'Case not found' });
  if (job.status !== 'running') return res.status(409).json({ error: 'This case already finished.' });
  requestStop(job, 'user');
  res.json({ ok: true });
});

app.get('/api/cases/:id/events', async (req, res) => {
  const live = getJob(req.params.id);
  if (live) return subscribe(live, res);
  const saved = await loadCase(req.params.id);
  if (!saved) return res.status(404).end();
  subscribe({ ...saved, listeners: new Set() }, res);
});

app.get('/api/cases/:id/image', (req, res) => {
  if (!/^[\w-]+$/.test(req.params.id)) return res.status(400).end();
  const p = path.join(IMAGES_DIR, `${req.params.id}.jpg`);
  if (!fs.existsSync(p)) return res.status(404).end();
  res.sendFile(p);
});

// Street View thumbnails for the results page, proxied so the key stays on the server.
app.get('/api/streetview', async (req, res) => {
  if (!config.mapsKey) return res.status(404).end();
  const lat = Number(req.query.lat);
  const lng = Number(req.query.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return res.status(400).end();
  const params = new URLSearchParams({
    size: '640x400',
    location: `${lat},${lng}`,
    heading: String(Number(req.query.heading) || 0),
    fov: String(Number(req.query.fov) || 90),
    pitch: String(Number(req.query.pitch) || 5),
    source: 'outdoor',
    key: config.mapsKey,
  });
  try {
    const r = await fetch(`https://maps.googleapis.com/maps/api/streetview?${params}`);
    if (!r.ok) return res.status(r.status).end();
    res.set('Content-Type', r.headers.get('content-type') || 'image/jpeg');
    res.set('Cache-Control', 'private, max-age=86400');
    res.send(Buffer.from(await r.arrayBuffer()));
  } catch {
    res.status(502).end();
  }
});

app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

// Production: serve the built client from client/dist.
if (fs.existsSync(config.clientDist)) {
  app.use(express.static(config.clientDist));
  app.get('*', (_req, res) => res.sendFile(path.join(config.clientDist, 'index.html')));
}

app.use((err, _req, res, _next) => {
  const msg = err?.code === 'LIMIT_FILE_SIZE' ? 'Photo is larger than 25 MB.' : err?.message || 'Server error';
  res.status(400).json({ error: msg });
});

// Bound to 127.0.0.1: reachable from this Mac only.
app.listen(config.port, '127.0.0.1', () => {
  const caps = capabilities();
  console.log(`\nWhere in San Francisco Assistant — server on http://127.0.0.1:${config.port}`);
  console.log(`  Claude (${caps.model}): ${caps.claude ? 'on' : 'OFF — set ANTHROPIC_API_KEY'}`);
  console.log(`  Google Lens (SerpApi): ${caps.lens ? 'on' : 'off'}   Cloud Vision: ${caps.vision ? 'on' : 'off'}   Street View: ${caps.streetView ? 'on' : 'off'}`);
  if (fs.existsSync(config.clientDist)) console.log(`  App: http://localhost:${config.port}`);
});
