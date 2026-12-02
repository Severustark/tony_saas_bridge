import { setTimeout as sleep } from 'node:timers/promises';
import { scrape } from './scrape.js';
import { call1, call2 } from './wiro.js';
import * as fal from './fal.js';
import { matchedRivals, toNum } from './behavior.js';

const RIVALS = [
  ['trendyol.com', (q) => `https://www.trendyol.com/sr?q=${q}`],
  ['amazon.com.tr', (q) => `https://www.amazon.com.tr/s?k=${q}`],
  ['hepsiburada.com', (q) => `https://www.hepsiburada.com/ara?q=${q}`],
];
const SKIP_SEG = new Set(['dp', 'gp', 'p', 'tr', 'product', 'products', 'urun', 'urunler']);
const POLL_MS = 3000;
const FAL_TIMEOUT_MS = 10 * 60_000;

async function step(job, name, sourceUrl, fn) {
  const entry = { step: name, status: 'running', sourceUrl, ms: 0, cost: null };
  job.trace.push(entry);
  const t = Date.now();
  try {
    const out = await fn(entry);
    entry.status = 'ok';
    return out;
  } catch (e) {
    if (e.skip) {
      entry.status = 'skipped';
      entry.note = e.message;
      throw e;
    }
    entry.status = 'error';
    entry.error = String(e.message).slice(0, 120);
    console.error(`[${job.id}] ${name}:`, e.message);
    throw e;
  } finally {
    entry.ms = Date.now() - t;
  }
}

const skip = (note) => Object.assign(new Error(note), { skip: true });

function scrapeStep(job, name, url, type) {
  return step(job, name, url, async (entry) => {
    const rival = type === 'search';
    const r = await scrape(url, rival ? { type, maxLevel: 2 } : { type });
    entry.cost = r.cost;
    const why = r.notFound ? 'sayfa bulunamadı' : 'sayfa okunamadı';
    if (!r.ok) throw rival ? skip(why) : new Error(why);
    return r;
  }).catch(() => null);
}

function slugName(url) {
  const words = new URL(url).pathname.split('/').map((seg) => {
    let s = seg;
    try { s = decodeURIComponent(seg); } catch {}
    if (SKIP_SEG.has(s.toLowerCase())) return [];
    s = s.replace(/\.html?$/i, '').replace(/-pm?-\w+$/i, '').replace(/-p?\d{5,}$/i, '');
    return s.split(/[-_+\s]+/).filter(Boolean);
  });
  const score = (w) => w.filter((x) => /^\p{L}{2,}$/u.test(x)).length;
  const best = words.reduce((a, b) => (score(b) > score(a) ? b : a), []);
  return best.join(' ');
}

function absUrl(value, base) {
  const u = typeof value === 'string' && value ? URL.parse(value, base) : null;
  return u && /^https?:$/.test(u.protocol) ? u.href : null;
}

function rivalUrls(originUrl, query) {
  const host = new URL(originUrl).hostname;
  const q = encodeURIComponent(query);
  return RIVALS.filter(([d]) => host !== d && !host.endsWith(`.${d}`)).slice(0, 2).map(([, build]) => build(q));
}

function reviewsUrl(url) {
  const u = new URL(url);
  const on = (d) => u.hostname === d || u.hostname.endsWith(`.${d}`);
  const base = u.origin + u.pathname.replace(/\/+$/, '');
  if (on('trendyol.com')) return base.replace(/\/yorumlar$/, '');
  if (on('hepsiburada.com')) {
    if (!base.includes('-pm-')) return null;
    return base.includes('-yorumlari-pm-') ? base : base.replace('-pm-', '-yorumlari-pm-');
  }
  if (on('amazon.com.tr')) {
    const asin = u.pathname.match(/\/(?:dp|gp\/product|product-reviews)\/([A-Z0-9]{10})(?:\/|$)/i)?.[1];
    return asin ? `https://www.amazon.com.tr/dp/${asin}` : null;
  }
  return null;
}

function reviewsStep(job, origin) {
  const url = reviewsUrl(job.url);
  if (!url) return null;
  return step(job, 'yorumlar', url, async (entry) => {
    const r = await scrape(url, { type: 'reviews', maxLevel: 1 });
    entry.cost = r.cost;
    if (!r.ok) throw skip(origin ? 'Yorumlar ürün sayfasından alındı' : 'Yorum sayfası okunamadı');
    return { url, text: r.text };
  }).catch(() => null);
}

async function waitFal(kind, requestId) {
  const end = Date.now() + FAL_TIMEOUT_MS;
  let fails = 0;
  while (Date.now() < end) {
    try {
      const s = await fal.status(kind, requestId);
      if (s.status === 'done') return s;
      fails = 0;
    } catch (e) {
      if (e.final || ++fails >= 3) throw e;
    }
    await sleep(POLL_MS);
  }
  throw new Error(`fal ${kind} zaman aşımı`);
}

function falStep(job, kind, sourceUrl, start) {
  return step(job, `fal-${kind}`, sourceUrl, async (entry) => {
    const attempt = async () => {
      const requestId = await start();
      job.fal = { ...job.fal, [kind]: requestId };
      return waitFal(kind, requestId);
    };
    const r = await attempt().catch((e) => {
      if (kind !== 'image' || !e.final) throw e;
      console.error(`[${job.id}] fal-image tekrar deneniyor:`, e.message);
      return attempt();
    });
    entry.cost = r.mock ? 0 : Number(process.env[`FAL_${kind.toUpperCase()}_COST`]) || null;
    if (r.mock) return { remote: r.url, url: r.url };
    const url = await fal.download(r.url, job.id, kind).catch(() => r.url);
    return { remote: r.url, url };
  });
}

async function runMedia(job, originImg, scene, rivals) {
  try {
    const img = originImg || (await rivals).map((r) => r && absUrl(r.ogImage, r.url)).find(Boolean);
    if (!img) {
      job.trace.push({ step: 'fal-image', status: 'skipped', sourceUrl: null, ms: 0, cost: 0 });
      job.video = { status: 'skipped', url: null };
      return;
    }
    const image = await falStep(job, 'image', img, () => fal.startImage(img, scene, job.falMock));
    job.image = image.url;
    job.video = { status: 'running', url: null };
    const video = await falStep(job, 'video', image.remote, () => fal.startVideo(image.remote, job.falMock));
    job.video = { status: 'done', url: video.url };
  } catch {
    job.video = { status: 'error', url: null };
  }
}

const WORD_UNITS = 'gün|hafta|ay|y[ıi]l|saat|dakika|saniye|litre|gram|watt|volt|metre|metrekare|[iİ]nç|inch|derece|adet|parça|kişi|devir|kademe|program|mod|lümen|kat|bar';
const SYMBOL_UNITS = 'k?pa|lt?|ml|cl|gr?|[km]g|k?wh?|v|m?ah?|[kmg]?hz|dba?|[mck]?m|m[²³23]|[kmgt]b|mp|rpm|dk|sn|lm|nit|fps|°c?|k|tl|₺';
const SUFFIX = String.raw`(?:l[ıiuü][kğ]?\p{L}*|l[ae]r\p{L}*|[dt][ae]n?|[ynm]?[aeıiuü])?`;
const NUM = String.raw`\d+(?:[.,]\d+)*`;
const CLAIM_RE = new RegExp(String.raw`%\s*(${NUM})|(?<!\d|\d[.,])(${NUM})[\s-]*(?:(%)|(?:(${WORD_UNITS})${SUFFIX}|(${SYMBOL_UNITS}))(?![\p{L}\d²³]))`, 'giu');
const ALIAS = {
  lt: 'l', litre: 'l', gr: 'g', gram: 'g', watt: 'w', volt: 'v', metre: 'm', metrekare: 'm2', 'm²': 'm2', 'm³': 'm3',
  inch: 'inç', dakika: 'dk', saniye: 'sn', lümen: 'lm', derece: '°', '°c': '°', dba: 'db', devir: 'rpm', yil: 'yıl', '₺': 'tl',
};

function claims(text) {
  return [...text.matchAll(CLAIM_RE)].map((m) => {
    const unit = (m[1] ? '%' : m[3] ?? m[4] ?? m[5]).toLowerCase().replace(/\p{M}/gu, '');
    return { raw: m[0].trim(), key: `${toNum(m[1] ?? m[2])}|${ALIAS[unit] ?? unit}` };
  });
}

export function factCheck(text, job) {
  if (typeof text !== 'string' || !text) return text;
  const p = job.product ?? {};
  const source = [p.specs ?? [], `${p.price} TL`, job.factText ?? ''].flat().join('\n')
    .replace(/(?<=\p{Ll})(?=\p{Lu}\p{Ll}{2})/gu, ' ')
    .replace(/(\d)\s*(?:''|["″”])/g, '$1 inç ');
  const known = new Set(claims(source).map((c) => c.key));
  const bad = [];
  const kept = text.split(/(?<=[.!?…]\s+|\n)/u).filter((sentence) => {
    const missing = claims(sentence).filter((c) => !known.has(c.key));
    bad.push(...missing.map((c) => `doğrulanamadı: ${c.raw}`));
    return !missing.length;
  });
  if (!bad.length) return text;
  job.copy ??= {};
  const prev = [job.copy.check ?? []].flat().filter((c) => c && c !== 'yok');
  job.copy.check = [...new Set([...prev, ...bad])];
  return kept.join('').trim();
}

export function cleanActions(actions, job) {
  const min = matchedRivals(job)[0]?.price;
  const same = (a, b) => JSON.stringify(a ?? '').replace(/^"\s*|\s*"$/g, '') === JSON.stringify(b ?? '').replace(/^"\s*|\s*"$/g, '');
  return (Array.isArray(actions) ? actions : []).flatMap((a) => {
    if (!a?.change || !Array.isArray(a.evidence) || !a.evidence.length) return [];
    const { from } = a.change;
    let { to } = a.change;
    let { why } = a;
    if (a.type === 'price') {
      const price = toNum(to);
      if (price != null && min != null && price < min) {
        to = min;
        why = [why, 'rakip en düşük fiyatla eşitlendi'].filter(Boolean).join(' — ');
      }
      if (toNum(to) != null && toNum(to) === toNum(from)) return [];
    } else {
      to = Array.isArray(to) ? to.map((t) => factCheck(t, job)).filter(Boolean) : factCheck(to, job);
    }
    if (to == null || to === '' || (Array.isArray(to) && !to.length) || same(from, to)) return [];
    return [{ ...a, why, change: { ...a.change, to } }];
  });
}

export async function run(job) {
  const { url } = job;
  try {
    const origin = await scrapeStep(job, 'origin', url, 'product');
    const slug = origin ? '' : slugName(url);
    if (!origin && !slug) throw new Error('origin okunamadı, URL slug içermiyor');

    const reviewsJob = reviewsStep(job, origin);
    const one = await step(job, origin ? 'call1' : 'call1-slug', url, () => call1(origin
      ? { url, jsonld: origin.jsonld, ogTitle: origin.title, ogImage: origin.ogImage, text: origin.text }
      : { url, jsonld: null, ogTitle: slug, ogImage: '', text: `Sayfa okunamadı. URL'den ürün adı: ${slug}` }));

    const p = one?.p ?? {};
    p.name ||= origin?.title || slug;
    if (!origin) Object.assign(p, { price: null, stock: null, rating: null, rc: null, specs: [], img: null });
    const rv = origin && Array.isArray(one?.rv) ? one.rv : [];
    const qa = origin && Array.isArray(one?.qa) ? one.qa : [];
    job.product = p;

    const query = one?.sq || [p.brand, p.model].filter(Boolean).join(' ') || p.name;
    const rivals = Promise.all(rivalUrls(url, query).map((u, i) => scrapeStep(job, `rakip-${i + 1}`, u, 'search')));

    const originImg = origin && (absUrl(p.img, url) || absUrl(origin.ogImage, url));
    runMedia(job, originImg, one?.scene, rivals);

    const [comp1, comp2] = await rivals;
    const okCount = [origin, comp1, comp2].filter(Boolean).length;
    job.trace.push({ step: `${okCount}/3 kaynak`, status: okCount === 3 ? 'ok' : 'partial', sourceUrl: null, ms: 0, cost: 0 });

    const reviews = await reviewsJob;
    const two = await step(job, 'call2', url, () => call2({ p, rv, qa, url, comp1, comp2, reviews }));
    job.market = { m: two.m ?? [], range: two.range ?? null };
    job.voice = { plus: two.plus ?? [], minus: two.minus ?? [], faq: two.faq ?? [], note: two.note ?? null, qa: origin ? qa : null };
    job.copy = { ...two.copy, check: two.check ?? null };
    job.factText = [slug, origin?.title, origin?.text, JSON.stringify(origin?.jsonld ?? ''), reviews?.text].filter(Boolean).join(' ; ');
    job.copy.short = factCheck(job.copy.short, job);
    if (job.copy.faqA) job.copy.faqA = { ...job.copy.faqA, a: factCheck(job.copy.faqA.a, job) };
    job.fix = two.fix ?? [];
    job.status = 'done';
  } catch (e) {
    console.error(`[${job.id}] job:`, e.message);
    job.status = 'error';
    if (!job.product) job.video = { status: 'skipped', url: null };
  }
}
