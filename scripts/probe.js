import { scrape } from '../src/scrape.js';

const URLS = `https://www.hepsiburada.com/apple-airpods-pro-2-nesil-magsafe-sarj-kutusu-usb-c-mtjv3tu-a-pm-HBC00004XM0O7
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
https://www.vatanbilgisayar.com/jbl-flip6-bluetooth-hoparlor-siyah.html`.split('\n').filter((u) => !process.env.PROBE_ONLY || u.includes(process.env.PROBE_ONLY));

let total = 0;
for (const url of URLS) {
  const host = new URL(url).hostname.replace(/^www\./, '');
  try {
    const r = await scrape(url, { type: 'product' });
    total += r.cost || 0;
    const status = r.ok ? '' : r.notFound ? ' [404]' : ' [FAIL]';
    if (!r.ok && process.env.PROBE_TRACE) console.log(JSON.stringify(r.trace));
    console.log(`${host} | L${r.level} | cost ${r.cost} | text ${r.text?.length ?? 0} | ${(r.title || '-').slice(0, 60)} | fiyat ${r.hasPrice ? 'evet' : 'hayır'}${status} | kalan ${r.remaining ?? '?'}`);
  } catch (e) {
    console.log(`${host} | HATA | ${e.message}`);
  }
}
console.log(`toplam kredi: ${total}`);
