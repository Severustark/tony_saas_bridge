const BASE = () => process.env.WIRO_BASE_URL || 'https://llm.wiro.ai/v1';
const MODEL = () => (process.env.WIRO_MODEL || '').toLowerCase();

const SYS1 = `Türkçe e-ticaret sayfasından YALNIZCA JSON çıkar. Uydurma; yoksa null. Kişi adı/kullanıcı adı yazma.
Şema: {"p":{"name","brand","model","price","cur","stock","rating","rc","specs":[str≤8],"img"},
"rv":[str≤25, kısa yorum özü],"qa":[{"q","a"}≤8],"sq":"marka+model arama sorgusu",
"scene":"ürünü DEĞİŞTİRMEDEN gerçekçi kullanım sahnesi, İngilizce, ≤35 kelime, yorumlarda en çok övülen kullanım anına göre"}`;

const SYS2 = `Sadece JSON. Uydurma. Her madde kaynak URL'si taşır. Metin yalnızca specs'teki özellikleri kullanır.
Şema: {"m":[{"site","url","price","stock","match":bool}],"range":{"min","max","pos":"ucuz|orta|pahalı"},
"plus":[{"t","n","src"}×3],"minus":[{"t","n","src"}×3],"faq":[{"q","src"}≤5],
"copy":{"title":≤90kr,"short":≤300kr,"faqA":{"q","a"}},
"fix":[{"issue","action"}≤3],"check":"metinde specs dışı iddia var mı: yok|liste"}`;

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
  if (process.env.WIRO_REASONING_EFFORT) body.reasoning_effort = process.env.WIRO_REASONING_EFFORT;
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
      tokens = Math.ceil(tokens * 1.5);
      lastErr = new Error('Wiro: yanıt token sınırında kesildi');
      continue;
    }
    try {
      return JSON.parse(content);
    } catch (e) {
      lastErr = new Error(`Wiro: JSON parse hatası (${finish})`);
      if (finish === 'length') tokens = Math.ceil(tokens * 1.5);
    }
  }
  throw lastErr;
}

export function call1({ url, jsonld, ogTitle, ogImage, text }) {
  const user = `URL:${url}\nJSONLD:${typeof jsonld === 'string' ? jsonld : JSON.stringify(jsonld ?? null)}\nOG:${ogTitle ?? ''} ${ogImage ?? ''}\nTEXT:${text ?? ''}`;
  return wiroLLM(SYS1, user, 1200);
}

export function call2({ p, rv, qa, url, comp1, comp2 }) {
  const user = `PRODUCT:${JSON.stringify(p)}\nRV:${JSON.stringify(rv)}\nQA:${JSON.stringify(qa)}\nORIGIN:${url}\nCOMP1 ${comp1?.url ?? ''}:${comp1?.text ?? ''}\nCOMP2 ${comp2?.url ?? ''}:${comp2?.text ?? ''}`;
  return wiroLLM(SYS2, user, 1800);
}
