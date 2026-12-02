import express from 'express';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { checkModel } from './src/wiro.js';
import * as pipeline from './src/pipeline.js';

const ROOT = import.meta.dirname;
const PORT = Number(process.env.PORT) || 3000;
const LIMIT = Number(process.env.RATE_LIMIT_PER_HOUR) || 10;
const HOUR = 3_600_000;

const jobs = new Map();
const hits = new Map();
const app = express();

if (process.env.TRUST_PROXY) app.set('trust proxy', Number(process.env.TRUST_PROXY) || 1);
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
    id: randomUUID(), url: req.kitUrl, status: 'running', trace: [],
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
  if (typeof field !== 'string' || !/^[a-z][\w.]{0,60}$/i.test(field) || typeof value !== 'string' || value.length > 5000) {
    return res.status(400).json({ error: 'Geçersiz field/value' });
  }
  req.job.approved[field] = value;
  res.json({ approved: req.job.approved });
});

app.get('/kit/:id', (req, res) => res.sendFile('index.html', { root: path.join(ROOT, 'public') }));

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
app.listen(PORT, () => console.log(`TONY http://localhost:${PORT}`));
