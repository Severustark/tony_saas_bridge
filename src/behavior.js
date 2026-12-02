const DAY = 86_400_000;

export const list = (v) => (Array.isArray(v) ? v.filter(Boolean) : []);

export function toNum(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const s = String(v ?? '').match(/\d[\d.,]*/)?.[0];
  if (!s) return null;
  const i = Math.max(s.lastIndexOf('.'), s.lastIndexOf(','));
  const decimal = i >= 0 && /^\d{1,2}$/.test(s.slice(i + 1));
  return Number(decimal ? `${s.slice(0, i).replace(/[.,]/g, '')}.${s.slice(i + 1)}` : s.replace(/[.,]/g, ''));
}

const hostOf = (u) => URL.parse(String(u ?? ''))?.hostname.replace(/^www\./, '') ?? '';

// match:true rakipler, ucuzdan pahalıya; kendi sitemiz hariç
export function matchedRivals(job) {
  const own = hostOf(job.url);
  return list(job.market?.m)
    .filter((r) => r.match === true && (!hostOf(r.url) || hostOf(r.url) !== own))
    .map((r) => ({ site: r.site || hostOf(r.url), url: r.url ?? null, stock: r.stock, price: toNum(r.price) }))
    .filter((r) => r.price > 0)
    .sort((a, b) => a.price - b.price);
}

export function rng(seed) {
  let a = 2166136261;
  for (const c of String(seed)) a = Math.imul(a ^ c.charCodeAt(0), 16777619);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const tokens = (s) => String(s ?? '').toLocaleLowerCase('tr').replace(/[^\p{L}\p{N}\s-]/gu, ' ').split(/\s+/).filter(Boolean);

// Ürün adında, metin ve özelliklerde en çok tekrar eden marka dışı kelime (örn. "airfryer")
function productWord(job) {
  const p = job.product ?? {};
  const brand = new Set(tokens(p.brand));
  const text = tokens([job.copy?.title, job.copy?.short, job.copy?.faqA?.q, job.copy?.faqA?.a, ...list(p.specs)].join(' '));
  const freq = (w) => text.filter((t) => t.startsWith(w)).length;
  const words = tokens(p.name).filter((w) => /^\p{L}{3,}$/u.test(w) && !brand.has(w));
  return words.reduce((a, b) => (freq(b) > freq(a) ? b : a), words[0] ?? 'ürün');
}

function searchTerms(job, rand, dailyViews) {
  const p = job.product ?? {};
  const words = (s, n) => tokens(s).slice(0, n).join(' ');
  const head = words(p.name, 3) || 'ürün';
  const word = productWord(job);
  const topic = (t) => tokens(t).filter((w) => !w.startsWith('ürün') && w !== word).slice(0, 2).join(' ');
  const minus = list(job.voice?.minus).map((x) => topic(x.t)).filter(Boolean).map((t) => `${word} ${t}`);
  const terms = [...new Set([
    ...minus, head, words([p.brand, p.model].filter(Boolean).join(' '), 5), words(p.brand, 3),
    ...['fiyat', 'yorum', 'indirim', 'kargo', 'garanti', 'taksit', 'yedek parça'].map((s) => `${head} ${s}`),
  ].filter(Boolean))].slice(0, 8);
  const complaints = terms.filter((t) => minus.includes(t));
  const others = terms.filter((t) => !minus.includes(t));
  const zero = new Set([...complaints, ...others.toReversed()].slice(0, 2));
  return terms.map((term) => {
    const complaint = complaints.includes(term);
    const share = complaint ? 0.12 : 0.3 / (others.indexOf(term) + 1);
    return {
      term,
      count: Math.max(3, Math.round(dailyViews * share * (0.7 + rand() * 0.6))),
      resultCount: zero.has(term) ? 0 : complaint ? Math.floor(rand() * 4) : 4 + Math.floor(rand() * 30),
    };
  }).sort((a, b) => b.count - a.count);
}

export function simulate(job, seed = job.id) {
  const rand = rng(seed);
  const price = toNum(job.product?.price);
  const cheapest = matchedRivals(job)[0]?.price ?? null;
  const pressured = (price > 0 && cheapest != null && cheapest < price) || list(job.voice?.minus).length > 0;
  const drop = pressured ? 0.18 + rand() * 0.07 : 0;

  const baseViews = 600 + Math.min(toNum(job.product?.rc) ?? 0, 2000) * 0.4 + rand() * 400;
  const cartRate = 0.08 + rand() * 0.04;
  const buyRate = 0.3 + rand() * 0.1;
  const noise = () => 0.96 + rand() * 0.08;
  const now = Date.now();

  const daily = Array.from({ length: 14 }, (_, i) => {
    const date = new Date(now - (13 - i) * DAY);
    const weekend = [0, 6].includes(date.getUTCDay()) ? 1.15 : 1;
    const views = Math.round(baseViews * weekend * noise());
    const addToCart = Math.round(views * cartRate * noise() * (i >= 9 ? 1 - drop : 1));
    const purchases = Math.round(addToCart * buyRate * noise());
    return { date: date.toISOString().slice(0, 10), views, addToCart, purchases, cartAbandon: addToCart - purchases };
  });

  const mobile = 62 + Math.floor(rand() * 14);
  const tablet = 2 + Math.floor(rand() * 4);
  return {
    simulated: true,
    days: 14,
    daily,
    searches: searchTerms(job, rand, baseViews),
    devices: { mobile, desktop: 100 - mobile - tablet, tablet },
  };
}
