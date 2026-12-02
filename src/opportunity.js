import { list, matchedRivals, toNum } from './behavior.js';

const SIM = 'simülasyon';
const STOP = new Set(['ürün', 'ürünü', 'ürünün', 'daha', 'biraz', 'bazı', 'fazla', 'kadar', 'için', 'gibi', 'olması', 'değil', 'sonra', 'kullanıcı', 'yorum']);
const TYPES = new Set(['price', 'stock', 'content', 'category']);

const round = (n, d = 1) => Number(n.toFixed(d));
const level = (v, mid, high) => (v >= high ? 3 : v >= mid ? 2 : 1);
const lower = (s) => String(s ?? '').toLocaleLowerCase('tr');

function conversion(days) {
  const sum = (k) => days.reduce((t, d) => t + d[k], 0);
  const views = sum('views');
  return views ? (sum('purchases') / views) * 100 : 0;
}

function conversionDrop(behavior) {
  const before = conversion(behavior.daily.slice(0, -5));
  const after = conversion(behavior.daily.slice(-5));
  const drop = before ? ((before - after) / before) * 100 : 0;
  if (drop < 8) return [];
  return [{
    type: 'conversionDrop', severity: level(drop, 20, 30),
    metric: { name: 'dönüşüm düşüşü', value: round(drop), unit: '%' },
    evidence: [
      { label: 'Önceki 9 gün dönüşüm', value: `%${round(before, 2)}`, src: SIM },
      { label: 'Son 5 gün dönüşüm', value: `%${round(after, 2)}`, src: SIM },
    ],
  }];
}

function priceGap(job) {
  const price = toNum(job.product?.price);
  const rivals = matchedRivals(job);
  if (!(price > 0) || !rivals.length) return [];
  const gap = ((price - rivals[0].price) / rivals[0].price) * 100;
  if (gap < 3) return [];
  return [{
    type: 'priceGap', severity: level(gap, 7, 15),
    metric: { name: 'en ucuz rakibe göre fiyat farkı', value: round(gap), unit: '%' },
    evidence: [
      { label: 'Bizim fiyat', value: price, src: job.url },
      ...rivals.slice(0, 3).map((r) => ({ label: `${r.site || 'Rakip'} fiyatı`, value: r.price, src: r.url })),
    ],
  }];
}

function copyText(job) {
  const c = job.copy ?? {};
  const a = job.approved ?? {};
  return lower([
    a['copy.title'] ?? c.title, a['copy.short'] ?? c.short,
    a['copy.faqA.q'] ?? c.faqA?.q, a['copy.faqA.a'] ?? c.faqA?.a,
  ].filter(Boolean).join(' '));
}

function unansweredComplaint(job) {
  const text = copyText(job);
  return list(job.voice?.minus).filter((x) => x.t).filter((x) => {
    const stems = (lower(x.t).match(/\p{L}{4,}/gu) ?? []).filter((w) => !STOP.has(w)).map((w) => w.slice(0, 5));
    if (!stems.length) return !text.includes(lower(x.t));
    return stems.filter((s) => text.includes(s)).length < stems.length / 2;
  }).map((x) => {
    const n = toNum(x.n);
    return {
      type: 'unansweredComplaint', severity: level(n ?? 0, 4, 10),
      metric: { name: 'şikâyetin geçtiği yorum', value: n, unit: 'yorum' },
      evidence: [{ label: 'Şikâyet (ürün metninde yanıtı yok)', value: String(x.t), src: x.src ?? null }],
    };
  });
}

function zeroResultSearch(behavior) {
  return behavior.searches.filter((s) => s.resultCount <= 1).map((s) => ({
    type: 'zeroResultSearch', severity: level(s.count, 50, 120),
    metric: { name: 'sonuçsuz veya tek sonuçlu arama', value: s.count, unit: 'arama' },
    evidence: [
      { label: 'Arama terimi', value: s.term, src: SIM },
      { label: 'Sonuç sayısı', value: s.resultCount, src: SIM },
    ],
  }));
}

// Eşik aşılmadığında: eşiğine oranla en güçlü 2 metrik
function watch(job, behavior) {
  const before = conversion(behavior.daily.slice(0, -5));
  const after = conversion(behavior.daily.slice(-5));
  const sum = (k) => behavior.daily.reduce((t, d) => t + d[k], 0);
  const carts = sum('addToCart');
  const abandon = carts ? (sum('cartAbandon') / carts) * 100 : 0;
  const change = before ? ((after - before) / before) * 100 : 0;
  const price = toNum(job.product?.price);
  const rival = matchedRivals(job)[0];
  const items = [
    { score: -change / 8, name: 'dönüşüm değişimi (son 5 gün)', value: change, src: SIM },
    { score: abandon / 80, name: 'sepet terk oranı', value: abandon, src: SIM },
  ];
  if (price > 0 && rival) {
    const gap = ((price - rival.price) / rival.price) * 100;
    items.push({ score: gap / 3, name: 'en ucuz rakibe göre fiyat farkı', value: gap, src: rival.url });
  }
  return items.sort((a, b) => b.score - a.score).slice(0, 2).map((x) => ({
    type: 'watch', severity: 1,
    metric: { name: x.name, value: round(x.value), unit: '%' },
    evidence: [{ label: x.name, value: `%${round(x.value)}`, src: x.src }],
  }));
}

const isOut = (v) => v === false || /out[\s_-]*of[\s_-]*stock|sold[\s_-]*out|tükendi|stokta yok|^yok$/i.test(String(v ?? '').trim());

function stockRisk(job, behavior) {
  const stock = job.product?.stock;
  const s = String(stock ?? '').trim();
  const left = typeof stock === 'number' ? stock : toNum(s.match(/^\d+$|son\s+\d+/i)?.[0]);
  const out = isOut(stock) || left === 0;
  const low = !out && ((left != null && left <= 10) || /limited|low[\s_-]*stock|az kaldı|tükenmek üzere|sınırlı/i.test(s));
  if (!out && !low) return [];
  const sold = behavior.daily.slice(-5).reduce((t, d) => t + d.purchases, 0) / 5;
  return [{
    type: 'stockRisk', severity: out ? 3 : 2,
    metric: { name: 'kalan stok', value: out ? 0 : left, unit: 'adet' },
    evidence: [
      { label: 'Stok durumu', value: out ? 'Tükendi' : s, src: job.url },
      { label: 'Son 5 gün ortalama satış/gün', value: round(sold), src: SIM },
      ...matchedRivals(job).filter((r) => isOut(r.stock)).map((r) => ({ label: `${r.site || 'Rakip'} stok`, value: 'Tükendi', src: r.url })),
    ],
  }];
}

export function detect(job, behavior) {
  const seq = {};
  const found = [
    ...conversionDrop(behavior), ...priceGap(job), ...stockRisk(job, behavior),
    ...unansweredComplaint(job), ...zeroResultSearch(behavior),
  ];
  return (found.length ? found : watch(job, behavior)).map((s) => {
    seq[s.type] = (seq[s.type] ?? 0) + 1;
    return { id: `${s.type}-${seq[s.type]}`, ...s };
  }).sort((a, b) => b.severity - a.severity);
}

// Verilen sinyallere dayanmayan veya uygulanamayan aksiyonları eler
export function cleanActions(raw, signals) {
  const ids = new Set(signals.map((s) => s.id));
  return list(raw?.actions)
    .map((a) => ({ ...a, evidence: list(a.evidence).filter((id) => ids.has(id)) }))
    .filter((a) => TYPES.has(a.type) && a.title && a.evidence.length && a.change?.field && a.change.to != null && a.change.to !== '')
    .slice(0, 5)
    .map((a, i) => ({ ...a, id: `a${i + 1}` }));
}
