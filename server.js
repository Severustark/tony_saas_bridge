import express from 'express';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { call3, checkModel } from './src/wiro.js';
import * as pipeline from './src/pipeline.js';
import { simulate } from './src/behavior.js';
import { cleanActions, detect } from './src/opportunity.js';
import * as cms from './src/cms.js';

const ROOT = import.meta.dirname;
const PORT = process.env.PORT || 3000;
const LIMIT = Number(process.env.RATE_LIMIT_PER_HOUR) || 10;
const HOUR = 3_600_000;

const jobs = new Map();
const hits = new Map();
const app = express();

for (const dir of ['data', 'media']) mkdirSync(path.join(ROOT, dir), { recursive: true });

if (process.env.TRUST_PROXY === '1') app.set('trust proxy', 1);
app.get('/healthz', (req, res) => res.type('text').send('ok'));
app.use(express.json({ limit: '32kb' }));
app.use(express.static(path.join(ROOT, 'public')));
app.use('/media', express.static(path.join(ROOT, 'media')));

function rateLimit(req, res, next) {
  const now = Date.now();
  const recent = (hits.get(req.ip) || []).filter((t) => now - t < HOUR);
  if (recent.length >= LIMIT) return res.status(429).json({ error: 'Saatlik limit doldu' });
  hits.set(req.ip, [...recent, now]);
  next();
}

setInterval(() => {
  const now = Date.now();
  for (const [ip, ts] of hits) if (now - ts.at(-1) >= HOUR) hits.delete(ip);
}, HOUR).unref();

const sha = (s) => createHash('sha256').update(s).digest();

function admin(req, res, next) {
  const token = process.env.ADMIN_TOKEN;
  const given = req.get('authorization') || '';
  if (!token || !timingSafeEqual(sha(given), sha(`Bearer ${token}`))) return res.status(401).json({ error: 'Yetkisiz' });
  next();
}

function findJob(req, res, next) {
  req.job = jobs.get(req.params.id);
  if (!req.job) return res.status(404).json({ error: 'Kit bulunamadı' });
  next();
}

function parseUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) return null;
  const u = URL.parse(value.trim());
  return u && /^https?:$/.test(u.protocol) ? u.href : null;
}

app.post('/api/kit', (req, res, next) => {
  req.kitUrl = parseUrl(req.body?.url);
  if (!req.kitUrl) return res.status(400).json({ error: 'Geçerli bir http/https linki girin' });
  next();
}, rateLimit, (req, res) => {
  const job = {
    id: randomUUID(), url: req.kitUrl, falMock: req.body.fal === false, status: 'running', trace: [],
    product: null, market: null, voice: null, copy: null, fix: null,
    image: null, video: { status: 'pending', url: null }, approved: {},
  };
  jobs.set(job.id, job);
  pipeline.run(job).catch((e) => {
    console.error('pipeline:', e.message);
    job.status = 'error';
  });
  res.status(202).json({ jobId: job.id });
});

app.get('/api/kit/:id', findJob, (req, res) => {
  const { status, trace, product, market, voice, copy, fix, image, video, approved } = req.job;
  res.json({ status, trace, product, market, voice, copy, fix, image, video, approved });
});

app.post('/api/kit/:id/approve', admin, findJob, (req, res) => {
  const { field, value } = req.body || {};
  if (typeof field !== 'string' || !/^(?:[a-z][\w.]{0,60}|fix:\d{1,2})$/i.test(field) || typeof value !== 'string' || value.length > 5000) {
    return res.status(400).json({ error: 'Geçersiz field/value' });
  }
  req.job.approved[field] = value;
  res.json({ approved: req.job.approved });
});

function loadActions(job) {
  if (job.actions || job.actionTries >= 2) return null;
  job.actionsPending ??= (async () => {
    try {
      if (job.signals.length) job.actionTries = (job.actionTries ?? 0) + 1;
      const raw = job.signals.length ? await call3(job.signals, job.product, job.copy) : null;
      job.actions = pipeline.cleanActions(cleanActions(raw, job.signals), job);
    } catch (e) {
      console.error(`[${job.id}] call3:`, e.message);
    } finally {
      job.actionsPending = null;
    }
  })();
  return job.actionsPending;
}

app.get('/api/kit/:id/live', findJob, async (req, res, next) => {
  const { job } = req;
  if (job.status !== 'done') return res.status(409).json({ error: 'Kit henüz hazır değil' });
  try {
    job.behavior ??= simulate(job, job.id);
    job.signals ??= detect(job, job.behavior);
    await loadActions(job);
    res.json({
      behavior: job.behavior, signals: job.signals, actions: job.actions ?? [], applied: job.applied ?? [],
      simulated: true, ...(job.actions ? {} : { actionsError: 'Aksiyonlar üretilemedi' }),
    });
  } catch (e) {
    next(e);
  }
});

app.post('/api/kit/:id/actions/:aid/approve', admin, findJob, async (req, res, next) => {
  const { job } = req;
  const action = job.actions?.find((a) => a.id === req.params.aid);
  if (!action) return res.status(404).json({ error: 'Aksiyon bulunamadı' });
  job.approving ??= new Set();
  if (job.approving.has(action.id)) return res.status(409).json({ error: 'Aksiyon zaten onaylandı' });
  job.approving.add(action.id);
  try {
    const { mode, payload } = await cms.push(job, action);
    const entry = { actionId: action.id, title: action.title, type: action.type, mode, payload, result: cms.measure(job, action) };
    (job.applied ??= []).push(entry);
    res.json({ entry, applied: job.applied });
  } catch (e) {
    job.approving.delete(action.id);
    next(e);
  }
});

app.get('/api/kit/:id/export', findJob, async (req, res, next) => {
  try {
    const items = await cms.readExport(req.job.id);
    if (!items.length) return res.status(404).json({ error: 'Henüz onaylanmış aksiyon yok' });
    res.attachment('cms_export.json').json(items);
  } catch (e) {
    next(e);
  }
});

app.get('/kit/:id',(req, res) => res.sendFile('index.html', { root: path.join(ROOT, 'public') }));

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const code = err.status || 500;
  res.status(code).json({ error: code < 500 ? 'Geçersiz istek' : 'Sunucu hatası' });
});

try {
  await checkModel();
} catch (e) {
  console.warn('checkModel:', e.message);
}
app.listen(PORT, '0.0.0.0', () => console.log(`TONY http://localhost:${PORT}`));
