# TONY — kısa bağlam (her oturumda otomatik okunur, kısa tut)
Ürün linki → Satış Kiti (dashboard + PDF). Node 26 LTS + Express + cheerio + @fal-ai/client. Build yok, DB yok, TS yok.
Dosyalar: server.js, src/{scrape,wiro,fal,pipeline}.js, public/index.html (vanilla JS, html2pdf CDN).
Roller: Wiro=LLM (2 çağrı, https://llm.wiro.ai/v1/chat/completions, json_object), Scrape.do=veri (geoCode=tr → render → super merdiveni), fal=1 görsel + 1 video 5sn (queue, asenkron).
Detaylı şema/prompt: TONY_MIMARI.md — SADECE istenen bölümü oku, tamamını okuma.

## Çalışma kuralları
- Sadece istenen dosyayı yaz/düzenle. Diğer dosyaları açma, repo taraması yapma.
- data/, media/, node_modules/ klasörlerini ASLA okuma (ham HTML çok büyük).
- Açıklama yazma, özet yazma; sadece kod ve en fazla 1 satır not.
- Düzenlemede tüm dosyayı yeniden yazma, yalnızca değişen kısmı düzenle.
- Test için komutu çalıştırma; komutu ver, ben çalıştırırım.
- Yorum satırı minimum. Yeni bağımlılık ekleme.
- Anahtarlar sadece process.env'de. Kişi adı/profil verisi işleme (KVKK). Ham HTML diske yazma.
- Onay endpoint'i ADMIN_TOKEN ister; herkese açık görünüm salt okunur.
