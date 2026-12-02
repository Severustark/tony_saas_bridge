# TONY — Mimari ve Kodlama Spesifikasyonu (VS Code AI asistanına verin)

> Bu dosyayı repo köküne koyun. AI asistanına her seferinde **tek bir dosyayı** yazdırın: "TONY_MIMARI.md'ye göre `src/scrape.js`'i yaz" gibi. Böylece hem kodlama token'ı hem sponsor kredisi az harcanır.

## 0. Hedef
Girdi: tek bir ürün linki. Çıktı: herkese açık bir **Satış Kiti dashboard'u** ve tek tıkla inen **PDF**.
Dashboard bölümleri: Pazar kartı · Müşteri sesi · Kaynak izi · Ürün sayfası metni · Ürün görseli · Ürün videosu (5–8 sn) · (isteğe bağlı) Seslendirme · Human Approval.
Sponsor rolleri: **Wiro yönetir** (kaynak seçimi, çıkarma, analiz, metin) · **Scrape.do veriyi getirir** (en az 2 kaynak, canlı) · **fal içeriği üretir** (görsel ve video).

## 1. Teknoloji (en az bağımlılık)
- **Node 26 LTS** + Express (`--env-file` yerleşik, dotenv gerekmez). Tek bir statik `public/index.html` (vanilla JS). Build adımı yok.
- Bağımlılıklar: `express`, `cheerio`, `@fal-ai/client`. Hepsi bu kadar.
- PDF: istemci tarafında `html2pdf.js` (CDN). Sunucu tarafında PDF motoru ve sunucu maliyeti yok.
- Durum: bellek içinde `Map` (DB yok). Deploy: Render veya Railway (uzun istekte zaman aşımı sorunu yok).
- `.env`: `SCRAPEDO_TOKEN`, `WIRO_API_KEY`, `WIRO_BASE_URL=https://llm.wiro.ai/v1`, `WIRO_MODEL=owner/model`, `FAL_KEY`, `FAL_IMAGE_MODEL`, `FAL_VIDEO_MODEL`, `ADMIN_TOKEN`, `RATE_LIMIT_PER_HOUR=5`.
- Anahtarlar **yalnızca sunucuda** tutulur, frontend'e asla gitmez.

## 2. Dosya yapısı
```
server.js          # Express, rate limit, job API
src/scrape.js      # Scrape.do + kredi merdiveni + sadeleştirme
src/wiro.js        # Wiro LLM sarmalayıcı (2 çağrı)
src/fal.js         # fal kuyruk: görsel → video (asenkron)
src/pipeline.js    # akışı yöneten orkestrasyon
public/index.html  # dashboard + ilerleme + onay + PDF
```

## 3. Akış (toplam: 2 Wiro çağrısı + 3 Scrape.do isteği + 2 fal işi)
```
POST /api/kit {url} → {jobId}            (istemci 2 sn'de bir GET /api/kit/:id ile yoklar)

1. scrape(url)                        → origin sayfası (sadeleştirilmiş metin + JSON-LD + og:image)
2. Wiro ÇAĞRI-1 (origin)              → product, reviews, qa, searchQuery, scenePrompt
3. Paralel olarak:
   a) fal: imageEdit(og:image, scenePrompt) → videoFromImage(sahne)   [asenkron, request_id job'a yazılır]
   b) scrape(arama-1), scrape(arama-2)  → rakip fiyat/stok metinleri
4. Wiro ÇAĞRI-2 (rakipler + reviews)  → market, voice, copy, opportunities
5. Job = done (video ayrıca bitince güncellenir)
```
Her adım `job.trace.push({step, status, sourceUrl, ms})` yazar. Bu kayıt ekranda **"ajan izi"** olarak gösterilir.

## 4. Scrape.do — kredi merdiveni (`src/scrape.js`)
Endpoint: `https://api.scrape.do/?token=...&url=<encodeURIComponent>&...`
Ucuz denemeden pahalıya doğru ilerle, ilk başarılı yanıtta dur:
1. `geoCode=tr` (render yok). Kitapyurdu, Decathlon, Arzum, Petlebi, Vatan gibi sitelerde çoğu zaman yeter.
2. `render=true&geoCode=tr`. JS ile yüklenen pazaryerleri için.
3. `render=true&super=true&geoCode=tr`. Bot korumalı sayfalar için (Amazon, Hepsiburada). En pahalı adım.

**Başarı ölçütü (HTTP 200 tek başına yeterli değil).** Bir yanıtın başarılı sayılması için şunların hepsi sağlanmalı:
- HTTP 2xx.
- Sadeleştirilmiş metin > 1500 karakter.
- Gövdede `captcha|robot|access denied|erişim engellendi` geçmiyor.
- **Ürün adı bulunuyor:** JSON-LD `name`, `og:title` ya da `<h1>` değerlerinden biri dolu.
- **Fiyat bulunuyor:** JSON-LD `offers.price` var ya da metinde `\d[\d.,]*\s?(TL|₺)` deseni geçiyor.

Bu ölçüt sağlanmazsa merdivende bir üst seviyeye geçilir. Arama sayfalarında ürün adı yerine fiyat ve ≥1 ürün kartı aranır.
> Dikkat: Scrape.do başarısız istekten kredi düşmez, ancak `2XX, 400, 404, 410` kodlarını başarılı sayıp ücretlendirir. Bu yüzden 404 dönen bir sayfada merdiveni tekrar denemeyin, doğrudan "kaynak yok" deyin.

**Kredi takibi:** Her yanıtta `Scrape.do-Request-Cost` ve `Scrape.do-Remaining-Credits` header'ları okunur ve `trace`'e yazılır. Tahmini tablo kullanılmaz. Scrape.do bazı domain'lerde varsayılan olarak `super`/`render` uyguladığı için gerçek maliyet bu header'dan alınır. `probe` çıktısı da domain başına maliyeti bu header'dan yazdırır.
**Domain hafızası:** Bir domain hangi seviyede başarılı olduysa bellekte tutulur, o domain'in sonraki isteği doğrudan o seviyeden başlar (boşa deneme kredisi harcanmaz).
> `geoCode`'un hangi planda `super` gerektirdiği için Scrape.do dokümanına bakın: https://scrape.do/industries/ecommerce/

**Sadeleştirme (LLM token'ını azaltan asıl adım):**
- `script[type="application/ld+json"]` içeriği ayrı alınır. Fiyat, stok ve puan çoğu zaman buradadır; bu yapılandırılmış veri LLM'e olduğu gibi gider.
- `og:image` ve `og:title` meta etiketleri alınır.
- `script, style, svg, noscript, header, footer, nav, iframe` kaldırılır, kalan `body.text()` boşlukları sıkıştırılarak alınır.
- Kesme sınırları: origin metni **10.000 karakter**, arama sayfaları **3.000 karakter**.
- **KVKK:** Yorum sahibi adı ve profili LLM'e gönderilmez. Prompt'ta "isim/kullanıcı adı çıkarma" kuralı yer alır, çıktıda isim alanı bulunmaz.

**Rakip aramaları:** Origin domain'i hariç tutulur, listeden ilk 2 kaynak kullanılır:
```
trendyol:    https://www.trendyol.com/sr?q=QUERY
hepsiburada: https://www.hepsiburada.com/ara?q=QUERY
amazon:      https://www.amazon.com.tr/s?k=QUERY
```
`QUERY` = Wiro ÇAĞRI-1'in döndürdüğü `searchQuery` (marka + model kodu, kısa).

**Önbellek:** Yalnızca test sırasında aynı URL'nin tekrar çekilmemesi için `CACHE_TTL_MIN` kullanılır. **Sahnede 0 olmalı** (yönergeye göre önceden kaydedilmiş veri kabul edilmiyor).
**Saklama (KVKK):** Ham HTML **hiçbir zaman diske yazılmaz**, yalnızca bellekte işlenip atılır. Diske giden tek dosya `data/<jobId>/sources.json` ve içeriği şudur:
`[{url, fetchedAt (ISO), level, cost, text}]`
`text` alanı sadeleştirilmiş metindir. Kaydetmeden önce yorum bloklarındaki kullanıcı adları ve profil satırları atılır (yorum kartlarındaki yazar/kullanıcı elemanları cheerio ile kaldırılır). Emin olunamayan durumda o kaynağın `text` alanı yerine Wiro'nun çıkardığı yapılandırılmış veri (isim içermeyen) kaydedilir.
Teslim klasöründeki "Veriler" kısmı bu dosyalardan doldurulur.

## 5. Wiro — yalnızca 2 çağrı (`src/wiro.js`)
Wiro Direct LLM Gateway kullanılır (OpenAI uyumlu, ek SDK gerekmez, `fetch` yeterli):
```
POST ${WIRO_BASE_URL}/chat/completions        # https://llm.wiro.ai/v1/chat/completions
Authorization: Bearer ${WIRO_API_KEY}         # Signature projesinde: Bearer KEY:SECRET
{ "model": "owner/model", "messages": [...],
  "response_format": {"type":"json_object"}, "max_completion_tokens": N }
```
- Model kimliği küçük harfle `owner/model` formatında yazılır (`WIRO_MODEL`).
- **Başlangıçta 1 kez JSON desteği doğrulanır:** `GET ${WIRO_BASE_URL}/models/{owner}/{model}` (anahtar gerekmez), ardından `capabilities.structured_output_modes` içinde `json_object` aranır. Yoksa sunucu açılırken hata verir. Desteklenmeyen modda istek atmak HTTP 400 `unsupported_capability` döndürür (ücretlendirilmez).
- `wiroLLM(system, user, maxTokens)` → parse edilmiş JSON döner. Ucuz ve hızlı bir model seçin. Ayarlar: `temperature 0.2`; ÇAĞRI-1 için `max_completion_tokens 1200`, ÇAĞRI-2 için `1800`. Bu sınır reasoning token'larını da kapsar; reasoning destekleyen modelde `reasoning_effort: "low"` verilir.
- `finish_reason: "length"` dönüp içerik boşsa sınır 1,5 katına çıkarılıp 1 kez tekrar denenir. JSON parse hatasında da yalnızca 1 tekrar yapılır.
- Çıktılarda kısa anahtarlar kullanılır (aşağıda). Bu, çıktı token'ını düşürür.

**ÇAĞRI-1 system:**
```
Türkçe e-ticaret sayfasından YALNIZCA JSON çıkar. Uydurma; yoksa null. Kişi adı/kullanıcı adı yazma.
Şema: {"p":{"name","brand","model","price","cur","stock","rating","rc","specs":[str≤8],"img"},
"rv":[str≤25, kısa yorum özü],"qa":[{"q","a"}≤8],"sq":"marka+model arama sorgusu",
"scene":"ürünü DEĞİŞTİRMEDEN gerçekçi kullanım sahnesi, İngilizce, ≤35 kelime, yorumlarda en çok övülen kullanım anına göre"}
```
user: `URL:{url}\nJSONLD:{jsonld}\nOG:{ogTitle} {ogImage}\nTEXT:{text}`

**ÇAĞRI-2 system:**
```
Sadece JSON. Uydurma. Her madde kaynak URL'si taşır. Metin yalnızca specs'teki özellikleri kullanır.
Şema: {"m":[{"site","url","price","stock","match":bool}],"range":{"min","max","pos":"ucuz|orta|pahalı"},
"plus":[{"t","n","src"}×3],"minus":[{"t","n","src"}×3],"faq":[{"q","src"}≤5],
"copy":{"title":≤90kr,"short":≤300kr,"faqA":{"q","a"}},
"fix":[{"issue","action"}≤3],"check":"metinde specs dışı iddia var mı: yok|liste"}
```
user: `PRODUCT:{p JSON}\nRV:{rv}\nQA:{qa}\nORIGIN:{url}\nCOMP1 {url}:{text}\nCOMP2 {url}:{text}`
`match` alanı, rakip sonucun aynı model olup olmadığını gösterir. `match:false` olan satırlar fiyat aralığına dahil edilmez.
`fix` alanı TONY'nin farkıdır: **şikâyet/soru → içerik aksiyonu** eşlemesi.

## 6. fal — asenkron (`src/fal.js`)
- `@fal-ai/client` ile `fal.queue.submit(model, {input})` çağrılır, `request_id` job'a yazılır. İstemci `/api/kit/:id` üzerinden ilerlemeyi görür (sunucu `fal.queue.status` ile yoklar).
- **Görsel:** `FAL_IMAGE_MODEL` = image-edit modeli; girdi `image_url = p.img` (gerçek ürün fotoğrafı) ve `prompt = scene + " Keep the product exactly as is: same shape, color, logo, no added features."`. **1 görsel** üretilir.
- **Video:** `FAL_VIDEO_MODEL` = image-to-video modeli; görsel bitince başlar. **5 sn**, en düşük uygun çözünürlük, prompt'a "subtle camera motion, product unchanged" eklenir. **1 video** üretilir.
- Fiyat/hız dengesine göre en ucuz uygun modeli fal model sayfasından seçin; model adlarını env'den okuyun ki kod değiştirmeden geçilebilsin.
- Seslendirme isteğe bağlı: zaman kalırsa `copy.short` metni fal'da bir TTS modeline gönderilir.
- Çıktılar `media/<jobId>/` klasörüne indirilir (teslim klasöründeki "Medya" için).

## 7. Sunucu (`server.js`)
- `POST /api/kit` → URL doğrulanır (http/https), IP başına saatlik limit (`Map<ip, timestamps>`) uygulanır, `jobId` döner, `pipeline.run(job)` beklenmeden başlatılır.
- `GET /api/kit/:id` → `{status, trace, product, market, voice, copy, fix, image, video:{status,url}, approved}`. **Herkese açık, salt okunur.**
- `POST /api/kit/:id/approve {field, value}` → **yalnızca `Authorization: Bearer ${ADMIN_TOKEN}` header'ı ile** çalışır, aksi hâlde 401 döner. Onaylanan/düzenlenen metin `job.approved` içine yazılır.
- `POST /api/kit` (yeni kit oluşturma) herkese açıktır ama rate limit'e tabidir; onay yetkisi vermez.
- Hata yönetimi: bir rakip kaynak başarısız olursa job yine de devam eder (`trace`'te "2/3 kaynak" yazar). Origin başarısızsa job `error` durumuna geçer.

## 8. Arayüz (`public/index.html`, tek dosya)
- Üstte link kutusu ve "Satış Kiti Oluştur" butonu, altında 15 test ürünü için hızlı seçim menüsü (§10).
- **Ajan izi** paneli: adımlar canlı tikleniyor (Scrape.do ✓ hepsiburada 4.1 sn …).
- Kartlar: Pazar kartı (tablo + fiyat aralığında ürünün konumunu gösteren çubuk) · Müşteri sesi (artılar, eksiler, sorular; her maddede **kaynak linki** ve geçme sayısı `n`) · Ürün sayfası metni · Fırsatlar (`fix`) · Görsel · Video (ilerleme çubuğu, sonra `<video>`).
- **İki görünüm, aynı sayfa:**
  - `/kit/:id` → herkese açık, salt okunur Satış Kiti. Onay butonu görünmez; onaylı metinler "Onaylı" etiketiyle gösterilir.
  - `/kit/:id?admin=1` → kategori yöneticisi görünümü. Sayfa ADMIN_TOKEN'ı sorar ve `sessionStorage`'da tutar. **Onayla / Düzenle** butonları bu görünümde çıkar (Human Approval). Token yalnızca header'da gönderilir, URL'ye yazılmaz.
- "PDF İndir" butonu `html2pdf` ile `#kit` alanını indirir. PDF'te video yerine kapak görseli ve video linki yer alır; onaylı metinler "Onaylı" etiketiyle görünür.
- Sahnede kullanım: işlem başlar başlamaz video ilerlemesi görünür olmalı (yönerge: video işini sunumun başında başlatın).

## 9. Kurallar (kodda karşılığı)
| Kural | Karşılığı |
|---|---|
| Kişisel veri yok | Prompt kuralı + şemada isim alanı yok + kaydetmeden önce yazar elemanları silinir |
| Görsel/video ürünü değiştiremez | fal prompt kilidi + ÇAĞRI-2'deki `check` alanı |
| Anahtarlar sunucuda | Yalnızca `process.env` |
| Herkese açık link ≠ onay yetkisi | Onay endpoint'i `ADMIN_TOKEN` ister |
| Ham HTML saklanmaz | Sadece `sources.json` (temiz metin, URL, zaman) |
| Kullanım limiti | IP başına saatlik limit |
| Canlı veri | Sahnede `CACHE_TTL_MIN=0` |

## 10. Test ürünleri (15)
```
https://www.hepsiburada.com/apple-airpods-pro-2-nesil-magsafe-sarj-kutusu-usb-c-mtjv3tu-a-pm-HBC00004XM0O7
https://www.trendyol.com/philips/premium-airfryer-xxl-rapid-air-teknolojisi-7-2-lt-1-4-kg-fat-removal-teknolojisi-hd9650-90-p-14262809
https://www.trendyol.com/la-roche-posay/anthelios-uvmune-400-invisible-fluid-tum-cilt-tipleri-icin-yuksek-koruma-spf50-yuz-gunes-kremi-50ml-p-5770567
https://www.toyzzshop.com/lego-classic-yaratici-yapim-kutusu-10698
https://www.amazon.com.tr/Logitech-Performans-Kablosuz-Ergonomik-Bluetooth/dp/B07W5JKHFZ
https://www.arzum.com.tr/minio-turk-kahmaksorgul-2peu
https://www.petlebi.com/kedi-urunleri/royal-canin-sterilised-37-kisirlastirilmis-kedi-mamasi-2kg.html
https://www.mediamarkt.com.tr/tr/product/_sony-playstation-5-dualsense-controller-ios-kablolu-ve-kablosuz-oyun-kolu-beyaz-153347180.html
https://www.hepsiburada.com/stanley-classic-termos-1-l-yesil-pm-HBC00006Q7YW3
https://www.kitapyurdu.com/kitap/atomik-aliskanliklar/540793.html
https://www.hepsiburada.com/xiaomi-mi-robot-vacuum-s10t-8000pa-akilli-robot-supurge-pm-HBC000034F8D5
https://www.decathlon.com.tr/p/yoga-mati-5-mm-kahverengi/_/R-p-360462
https://www.amazon.com.tr/Oral-B-Pro3-3500-Edilebilir-F%C4%B1r%C3%A7as%C4%B1-Hediyeli/dp/B09DGPF71X
https://www.trendyol.com/tefal/c38506-titanyum-2x-xl-force-tava-28-cm-p-102321755
https://www.vatanbilgisayar.com/jbl-flip6-bluetooth-hoparlor-siyah.html
```
**Kredi dostu test sırası:**
1. Önce `scripts/probe.js` ile her URL için **yalnızca Scrape.do** çalıştırın. Hangi domain'in hangi seviyede açıldığını görün ve domain hafızasını doldurun (Wiro/fal kredisi harcanmaz).
2. Ardından `FAL_ENABLED=false` ile 15 ürünün Wiro çıktısını doğrulayın.
3. fal'ı yalnızca 2–3 üründe uçtan uca deneyin.

## 11. Kodlama sırası (VS Code'da her biri ayrı bir istem)
1. `src/scrape.js` + `scripts/probe.js` → 15 URL'yi test et
2. `src/wiro.js` (2 prompt yukarıda hazır)
3. `src/fal.js`
4. `src/pipeline.js` + `server.js`
5. `public/index.html`
6. Deploy + `.env` + `BILGI.txt`

Saat 15:30'dan sonra yeni özellik eklenmez, yalnızca farklı linklerle test yapılır. Teslim 16:30'a kadar Drive'daki `TONY/` klasörüne yapılır: BILGI.txt, repo linki ve zip, `data/` örnekleri ve PDF'ler, `media/` içeriği.
