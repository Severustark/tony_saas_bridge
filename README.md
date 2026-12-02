# TONY

TONY, e-ticaret kategori yöneticisine bir ürün linkinden onaylanabilir bir Satış Kiti çıkarır: ürünün piyasada nerede durduğunu, müşterinin neden vazgeçtiğini ve ürün sayfasının nasıl daha çok satacağını, her içgörüsü kaynağıyla birlikte gösterir.

## Kurulum

Node.js 26 veya üzeri gerekir.

1. `npm i`
2. `.env.example` dosyasını `.env` adıyla kopyalayın ve anahtarları doldurun.
3. `npm run dev`
4. `http://localhost:3000` adresini açın. Onay ekranı için `?admin=1` ekleyin ve `ADMIN_TOKEN` değerini girin.

Render'a deploy için `render.yaml` Blueprint olarak kullanılır; gizli anahtarlar Render panelinden girilir.

## Mimari

- **Wiro yönetir:** LLM çağrılarıyla ürünü analiz eder, Satış Kiti'ni ve aksiyon önerilerini yazar.
- **Scrape.do getirir:** ürün, yorum ve rakip sayfalarının verisini toplar.
- **fal üretir:** ürün için bir görsel ve bir kısa video oluşturur.

Sunucu Node.js ve Express, arayüz tek dosya vanilla JS'tir. Veritabanı ve build adımı yoktur; kitler bellekte tutulur ve sunucu yeniden başlayınca silinir.

## Faz 2

Canlı Optimizasyon (Faz 2) şu anda **simülasyon verisiyle** çalışır. Görüntüleme, sepet, satın alma ve site içi arama rakamları ile aksiyon sonrası sonuçlar gerçek ölçüm değildir.
