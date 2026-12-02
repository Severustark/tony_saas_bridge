const BASE = () => process.env.WIRO_BASE_URL || 'https://llm.wiro.ai/v1';
const MODEL = () => (process.env.WIRO_MODEL || '').toLowerCase();

const SYS1 = `Türkçe e-ticaret sayfasından YALNIZCA JSON çıkar. Uydurma; yoksa null. Kişi adı/kullanıcı adı yazma.
Şema: {"p":{"name","brand","model","price","cur","stock","rating","rc","specs":[str≤8],"img"},
"rv":[str≤25, kısa yorum özü],"qa":[{"q","a"}≤8],"sq":"kısa arama sorgusu: marka + seri/model adı + ayırt edici boyut, ≤5 kelime; uzun stok kodu ve renk yok",
"scene":"İngilizce, ≤40 kelime. Ürünün kategorisine uygun TEK premium ortam ve yorumlarda en çok övülen kullanım bağlamı. Kalabalık, aile, çocuk, poz veren insan YOK; gerekirse sadece eller. Sade, düzenli, tek renk paleti (mermer/ahşap tezgah, minimal masa, banyo rafı). Sadece sahneyi tarif et."}`;

const SYS2 = `Sadece JSON. Uydurma. Her madde kaynak URL'si taşır. copy metni yalnızca specs'teki özellikleri kullanır. Kişi adı/kullanıcı adı yazma.
m: ORIGIN ve verisi dolu her COMP için birer satır; site = URL'deki mağaza adı (ör. Trendyol), "ORIGIN/COMP" yazma. COMP'ta PRODUCT ile aynı marka+model olan teklifi seç (match:true, birden çoksa en ucuzu); yoksa en yakın teklifi match:false yaz. Aksesuar, yedek parça, farklı model/boyut match:false'tur.
plus/minus/faq SADECE REVIEWS, RV ve QA'dan üretilir, specs'ten ASLA. n = maddenin kaç yorumda geçtiği (REVIEWS'teki [no] maddelerini say, tahmin etme; RV aynı yorumların özetidir, iki kez sayma).
src tam URL'dir: REVIEWS'ten geldiyse REVIEWS URL'si, RV/QA'dan geldiyse ORIGIN. faq yalnızca müşterinin gerçekten sorduğu veya yorumda belirsiz kalan konulardır; specs'i soruya çevirme, yoksa boş dizi.
fix: her şikâyet/soru için ürün sayfasına konacak somut içerik aksiyonu (SSS cevabı, başlık vurgusu veya görsel sahnesi).
Yorum yoksa plus, minus, faq boş dizi ve note:"yorum bulunamadı"; varsa note:null.
Şema: {"m":[{"site","url","price","stock","match":bool}],"range":{"min","max","pos":"ucuz|orta|pahalı"},
"plus":[{"t","n","src"}≤3],"minus":[{"t","n","src"}≤3],"faq":[{"q","n","src"}≤5],"note":str|null,
"copy":{"title":≤90kr,"short":≤300kr,"faqA":{"q","a"}},
"fix":[{"issue","action"}≤8],"check":copy metninde specs dışı iddia yoksa tam olarak "yok", varsa iddiaların dizisi}`;

function splitModel() {
  const id = MODEL();
  if (!id || !id.includes('/')) throw new Error('WIRO_MODEL "owner/model" formatında olmalı');
  return id;
}

export async function checkModel() {
  const id = splitModel();
  const res = await fetch(`${BASE()}/models/${id}`);
  if (!res.ok) throw new Error(`Wiro model sorgusu başarısız: HTTP ${res.status}`);
  const j = await res.json();
  const modes = j?.capabilities?.structured_output_modes;
  if (!Array.isArray(modes) || !modes.includes('json_object')) {
    throw new Error(`Wiro modeli ${id} json_object desteklemiyor`);
  }
  return true;
}

function auth() {
  const key = process.env.WIRO_API_KEY;
  const secret = process.env.WIRO_API_SECRET;
  return `Bearer ${secret ? `${key}:${secret}` : key}`;
}

async function request(system, user, maxTokens) {
  const body = {
    model: splitModel(),
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    response_format: { type: 'json_object' },
    temperature: 0.2,
    max_completion_tokens: maxTokens,
  };
  body.reasoning_effort = process.env.WIRO_REASONING_EFFORT || 'low';
  const res = await fetch(`${BASE()}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: auth() },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const t = await res.text().catch(() => '');
    throw new Error(`Wiro HTTP ${res.status}: ${t.slice(0, 300)}`);
  }
  const j = await res.json();
  const ch = j?.choices?.[0];
  return { content: ch?.message?.content || '', finish: ch?.finish_reason };
}

export async function wiroLLM(system, user, maxTokens = 1200) {
  let tokens = maxTokens;
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    const { content, finish } = await request(system, user, tokens);
    if (finish === 'length' && !content.trim()) {
      tokens *= 2;
      lastErr = new Error('Wiro: yanıt token sınırında kesildi');
      continue;
    }
    try {
      return JSON.parse(content);
    } catch (e) {
      lastErr = new Error(`Wiro: JSON parse hatası (${finish})`);
      if (finish === 'length') tokens *= 2;
    }
  }
  throw lastErr;
}

export function call1({ url, jsonld, ogTitle, ogImage, text }) {
  const user = `URL:${url}\nJSONLD:${typeof jsonld === 'string' ? jsonld : JSON.stringify(jsonld ?? null)}\nOG:${ogTitle ?? ''} ${ogImage ?? ''}\nTEXT:${text ?? ''}`;
  return wiroLLM(SYS1, user, 2500);
}

export function call2({ p, rv, qa, url, comp1, comp2, reviews }) {
  const user = `PRODUCT:${JSON.stringify(p)}\nRV:${JSON.stringify(rv)}\nQA:${JSON.stringify(qa)}\nORIGIN:${url}\nREVIEWS ${reviews?.url ?? ''}:${reviews?.text ?? ''}\nCOMP1 ${comp1?.url ?? ''}:${comp1?.text ?? ''}\nCOMP2 ${comp2?.url ?? ''}:${comp2?.text ?? ''}`;
  return wiroLLM(SYS2, user, 5000);
}

const SYS3 = `E-ticaret kategori yöneticisine aksiyon öner. Sadece JSON, Türkçe. Uydurma; SADECE verilen SIGNALS'tan üret, sinyal yoksa actions boş dizi.
evidence yalnızca SIGNALS içindeki id'lerdir. src "simülasyon" olan veriyi gerçek ölçüm gibi sunma.
change.from PRODUCT/COPY'deki mevcut değerdir (yoksa null); change.to doğrudan uygulanabilir yeni değerdir. Fiyatta to sayıdır ve sinyaldeki en ucuz rakip fiyatının altına inmez. İçerikte PRODUCT.specs dışı özellik iddia etme.
Sinyal varsa en az 1 aksiyon üret; change.field ve change.to hep dolu olur. zeroResultSearch için type "category", field "searchSynonyms", to = aranan terim. Kargo, garanti, iade bilgisi uydurma.
Stok miktarını/durumunu değiştirme; stockRisk için type "stock", field "replenishmentRequest", to = "tedarik talebi aç".
impact.est kaba tahmindir. risk: aksiyonun olası olumsuz etkisi, tek cümle.
Şema: {"actions":[{"id","type":"price|stock|content|category","title","why","evidence":[signal id],
"change":{"field","from","to"},"impact":{"metric":"conversion|revenue","est":"+x%","confidence":"düşük|orta|yüksek"},"risk"}≤5]}`;

export function call3(signals, product, copy) {
  const user = `SIGNALS:${JSON.stringify(signals)}\nPRODUCT:${JSON.stringify(product)}\nCOPY:${JSON.stringify(copy)}`;
  return wiroLLM(SYS3, user, 2500);
}
