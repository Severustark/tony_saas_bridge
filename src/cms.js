import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { rng, simulate, toNum } from './behavior.js';

const DATA = path.join(import.meta.dirname, '..', 'data');
const UPLIFT = { price: [0.08, 0.18], stock: [0.05, 0.12], content: [0.04, 0.1], category: [0.03, 0.08] };
const CONFIDENCE = { düşük: 0.6, orta: 0.85, yüksek: 1 };

const fileOf = (jobId) => path.join(DATA, jobId, 'cms_export.json');
let queue = Promise.resolve();

function skuOf(job) {
  const p = URL.parse(job.url)?.pathname ?? '';
  return p.match(/-pm?-(\w+)\/?$/i)?.[1] || p.match(/\/(?:dp|gp\/product)\/([A-Z0-9]{10})/i)?.[1] || job.product?.model || job.id;
}

export async function readExport(jobId) {
  try {
    return JSON.parse(await readFile(fileOf(jobId), 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
}

function append(jobId, payload) {
  const work = queue.then(async () => {
    const items = await readExport(jobId);
    await mkdir(path.dirname(fileOf(jobId)), { recursive: true });
    await writeFile(fileOf(jobId), JSON.stringify([...items, payload], null, 2));
  });
  queue = work.catch(() => {});
  return work;
}

// mode: "export" | "webhook" | "webhook-error" (dosyaya her durumda yazılır)
export async function push(job, action) {
  const payload = {
    sku: skuOf(job), field: action.change.field, value: action.change.to,
    approvedBy: 'category-manager', approvedAt: new Date().toISOString(), source: 'TONY',
  };
  await append(job.id, payload);
  const hook = process.env.CMS_WEBHOOK_URL;
  if (!hook) return { mode: 'export', payload };
  try {
    const res = await fetch(hook, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload), signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return { mode: 'webhook', payload };
  } catch (e) {
    console.error(`[${job.id}] CMS webhook:`, e.message);
    return { mode: 'webhook-error', payload };
  }
}

export function measure(job, action) {
  const rand = rng(`${job.id}:${action.id}`);
  const week = (job.behavior ?? simulate(job, job.id)).daily.slice(-7);
  const sum = (k) => week.reduce((t, d) => t + d[k], 0);
  const views = sum('views');
  const price = toNum(job.product?.price);
  const isPrice = action.type === 'price' && /price|fiyat/i.test(action.change.field);
  const newPrice = (isPrice && toNum(action.change.to)) || price;

  const [lo, hi] = UPLIFT[action.type] ?? UPLIFT.category;
  const size = (lo + rand() * (hi - lo)) * (CONFIDENCE[action.impact?.confidence] ?? 0.6);
  const lift = isPrice && price && newPrice > price ? -size : size;

  const stats = (purchases, cart, unit) => ({
    conversion: views ? Number(((purchases / views) * 100).toFixed(2)) : 0,
    revenue: unit ? Math.round(purchases * unit) : null,
    addToCart: cart,
  });
  const before = stats(sum('purchases'), sum('addToCart'), price);
  const after = stats(Math.round(sum('purchases') * (1 + lift)), Math.round(sum('addToCart') * (1 + lift * 0.6)), newPrice);
  const pct = (k) => (before[k] && after[k] != null ? Number((((after[k] - before[k]) / before[k]) * 100).toFixed(1)) : null);

  return {
    simulated: true, days: 7, before, after,
    uplift: { conversion: pct('conversion'), revenue: pct('revenue'), addToCart: pct('addToCart') },
  };
}
