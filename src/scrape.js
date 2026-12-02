import * as cheerio from 'cheerio';

const ENDPOINT = 'https://api.scrape.do/';
const DEFAULT_LEVELS = [
  { geoCode: 'tr' },
  { render: 'true', geoCode: 'tr' },
  { render: 'true', super: 'true', geoCode: 'tr' },
];
const HOST_LEVELS = {
  'hepsiburada.com': [
    { super: 'true', geoCode: 'tr' },
    { render: 'true', super: 'true', geoCode: 'tr' },
  ],
};
const LIMITS = { product: 10000, reviews: 10000, search: 3000 };
const BLOCK_RE = /captcha|are you a robot|robot olmad|access denied|erişim engellendi/i;
const LOGIN_RE = /giriş yap|oturum aç|\bsign[ -]?in\b|\blog ?in\b/i;
const REVIEW_SEL = '[data-hook="review-body"],[class*="single-review-text-container"],[itemprop="reviewBody"]';
const PRICE_RE = /\d[\d.,]*\s?(TL|₺)/i;
const AUTHOR_SEL = [
  '[itemprop="author"]', '[itemprop="reviewedBy"]', '[rel="author"]',
  '[class*="author"]', '[class*="Author"]', '[class*="username"]', '[class*="user-name"]',
  '[class*="userName"]', '[class*="reviewer"]', '[class*="Reviewer"]', '[class*="profile"]',
  '[class*="avatar"]', '[class*="nickname"]', '[class*="commenter"]', '[class*="review-user"]',
].join(',');
const CARD_SEL = '[class*="product"],[class*="prd"],[class*="p-card"],[data-component-type="s-search-result"],[class*="item-card"]';
const RESULT_SEL = '[data-component-type="s-search-result"],li[class*="productListContent"],a.product-card';
const DROP_KEYS = new Set(['author', 'reviewer', 'creator', 'reviewedBy', 'publisher']);

const domainLevel = new Map();
const cache = new Map();

function strip(node) {
  if (Array.isArray(node)) return node.map(strip);
  if (node && typeof node === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(node)) if (!DROP_KEYS.has(k)) out[k] = strip(v);
    return out;
  }
  return node;
}

function findPrice(node) {
  if (Array.isArray(node)) return node.some(findPrice);
  if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) {
      if ((k === 'price' || k === 'lowPrice') && v !== '' && v != null) return true;
      if (findPrice(v)) return true;
    }
  }
  return false;
}

function findName(node) {
  if (Array.isArray(node)) return node.some(findName);
  if (node && typeof node === 'object') {
    if (typeof node.name === 'string' && node.name.trim() && /Product/i.test(JSON.stringify(node['@type'] ?? ''))) return true;
    return Object.values(node).some(findName);
  }
  return false;
}

function reviewBodies(node, out = new Set()) {
  if (Array.isArray(node)) node.forEach((n) => reviewBodies(n, out));
  else if (node && typeof node === 'object') {
    if (typeof node.reviewBody === 'string' && node.reviewBody.trim()) out.add(node.reviewBody.replace(/\s+/g, ' ').trim());
    Object.values(node).forEach((n) => reviewBodies(n, out));
  }
  return out;
}

function extract(html, type) {
  const $ = cheerio.load(html);
  const jsonld = [];
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      const j = JSON.parse($(el).contents().text());
      const flat = (n) => Array.isArray(n) ? n.flatMap(flat) : n && typeof n === 'object' ? [n, ...(n['@graph'] ? flat(n['@graph']) : [])] : [];
      jsonld.push(...flat(j));
    } catch {}
  });
  const clean = strip(jsonld);
  const ogTitle = $('meta[property="og:title"]').attr('content')?.trim() || '';
  const ogImage = $('meta[property="og:image"]').attr('content')?.trim() || '';
  const h1 = $('h1').first().text().trim();
  const title = ogTitle || h1 || $('title').first().text().trim();
  $(AUTHOR_SEL).remove();
  $('script, style, svg, noscript, header, footer, nav, iframe').remove();
  const full = $('body').text().replace(/\s+/g, ' ').trim();
  const reviews = type === 'reviews' ? reviewBodies(clean) : new Set();
  if (type === 'reviews') {
    $(REVIEW_SEL).each((_, el) => {
      const t = $(el).text().replace(/\s+/g, ' ').trim();
      if (t) reviews.add(t);
    });
  }
  const cards = type === 'search'
    ? $(RESULT_SEL).toArray().map((el) => $(el).text().replace(/\s+/g, ' ').trim().slice(0, 400)).filter((t) => PRICE_RE.test(t))
    : [];
  const items = reviews.size ? [...reviews] : cards;
  const body = items.length ? items.map((t, i) => `[${i + 1}] ${t}`).join('\n') : full;
  const hasPrice = findPrice(clean) || PRICE_RE.test(full);
  const hasName = !!(findName(clean) || ogTitle || h1);
  const hasCard = type === 'search' ? $(CARD_SEL).length >= 1 : true;
  return {
    title, ogImage, jsonld: clean, fullLen: full.length, hasPrice, hasName, hasCard,
    text: body.slice(0, LIMITS[type] ?? LIMITS.product),
    blocked: (type === 'reviews' && LOGIN_RE.test(title)) || BLOCK_RE.test(`${title} ${full.slice(0, 800)}`) || (full.length < 4000 && BLOCK_RE.test(full)),
  };
}

function judge(x, type) {
  if (x.fullLen <= 1500 || x.blocked) return false;
  if (type === 'reviews') return true;
  if (!x.hasPrice) return false;
  return type === 'search' ? x.hasCard : x.hasName;
}

async function hit(url, params) {
  const p = new URLSearchParams({ token: process.env.SCRAPEDO_TOKEN || process.env.SCRAPE_DO_TOKEN || '', url, ...params });
  const res = await fetch(`${ENDPOINT}?${p}`, { signal: AbortSignal.timeout(100000) });
  const cost = Number(res.headers.get('scrape.do-request-cost')) || 0;
  const remaining = res.headers.get('scrape.do-remaining-credits');
  return { status: res.status, html: await res.text(), cost, remaining: remaining == null ? null : Number(remaining) };
}

export async function scrape(url, { type = 'product', maxLevel = Infinity } = {}) {
  const ttl = Number(process.env.CACHE_TTL_MIN) || 0;
  const ck = `${type}|${url}`;
  const c = cache.get(ck);
  if (ttl > 0 && c && Date.now() - c.t < ttl * 60000) return c.v;

  const host = new URL(url).hostname.replace(/^www\./, '');
  const levels = ((maxLevel > 1 && HOST_LEVELS[host]) || DEFAULT_LEVELS).slice(0, maxLevel);
  const start = Math.min(domainLevel.get(host) ?? 0, levels.length - 1);
  const trace = [];
  let cost = 0, remaining = null, last = null;

  for (let lv = start; lv < levels.length; lv++) {
    let r;
    try {
      r = await hit(url, levels[lv]);
    } catch (e) {
      trace.push({ level: lv + 1, error: e.message });
      continue;
    }
    cost += r.cost;
    if (r.remaining != null) remaining = r.remaining;
    trace.push({ level: lv + 1, status: r.status, cost: r.cost, remaining: r.remaining });

    if (r.status === 404 || r.status === 410) {
      return { ok: false, notFound: true, url, level: lv + 1, cost, remaining, fetchedAt: new Date().toISOString(), trace };
    }
    if (r.status < 200 || r.status >= 300) continue;

    const x = extract(r.html, type);
    r.html = null;
    last = { x, lv };
    trace[trace.length - 1].why = { len: x.fullLen, blocked: x.blocked, price: x.hasPrice, name: x.hasName, card: x.hasCard };
    if (judge(x, type)) {
      domainLevel.set(host, Math.max(lv, domainLevel.get(host) ?? 0));
      const v = {
        ok: true, url, level: lv + 1, cost, remaining, fetchedAt: new Date().toISOString(),
        title: x.title, ogImage: x.ogImage, jsonld: x.jsonld, text: x.text, hasPrice: x.hasPrice, trace,
      };
      if (ttl > 0) cache.set(ck, { t: Date.now(), v });
      return v;
    }
  }

  return {
    ok: false, url, level: last ? last.lv + 1 : 0, cost, remaining, fetchedAt: new Date().toISOString(),
    title: last?.x.title ?? '', ogImage: last?.x.ogImage ?? '', jsonld: last?.x.jsonld ?? [], text: last?.x.text ?? '',
    hasPrice: last?.x.hasPrice ?? false, trace,
  };
}
