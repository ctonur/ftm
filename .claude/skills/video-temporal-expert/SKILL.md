---
name: video-temporal-expert
description: "Video ve zamansal davranış modelleri uzmanlığı: takip tabanlı davranış çıkarımı, niyet tahmini (yaya geçecek mi, araç duruyor mu, yol verdi mi), eylem tanıma (VideoMAE, SlowFast, X3D), zamansal olay tespiti, çizgi geçişi ve bölge kuralları, olay seviyesinde değerlendirme. Videoda 'insan davranışı' ve 'olay' anlama işlerinde kullan."
user-invocable: false
---

# Video ve zamansal davranış uzmanı

## Neden önemli?

Tek bir kare "araç yaya geçidinin üstünde" der. Video ise şunları söyler: **duruyor mu, geçiyor mu, yayaya yol verdi mi, ne kadar süre orada kaldı?** Ürünün ileri olay tipleri (yayaya yol vermeme, kırmızıda geçme, emniyet şeridi ihlali) zamansal modelleme gerektirir.

## Yaklaşım katmanları (basitten karmaşığa)

| Katman | Yöntem | Ne zaman |
|---|---|---|
| 1. Takip + geometri | Dedektör → ByteTrack → track başına yörünge. Durağanlık (merkez kayması < eşik, N saniye), bölgeye giriş ve çıkış, çizgi geçişi (yörünge vektörlerinin çapraz çarpımı), hız (piksel/sn → homografi ile m/sn) | **İlk tercih.** Açıklanabilir, ucuz, veri az |
| 2. Kural + durum makinesi | Track başına durum (`APPROACHING → ON_CROSSWALK → STOPPED → LEFT`), olaylar arası ilişki (yaya geçitte VE araç geçitten geçti) | Çoklu nesne etkileşimleri |
| 3. Yörünge modelleri | Yörünge dizisi üzerinde küçük sekans modeli (GRU, Transformer) ile niyet tahmini (yaya geçecek mi) | Kurallar yetersiz kalınca, etiketli yörünge verisi varsa |
| 4. Klip tabanlı eylem tanıma | VideoMAE, SlowFast, X3D gibi modellerin fine-tune edilmesi (klip → eylem sınıfı) | Görsel ipucu gereken davranışlar (telefonla konuşma, kemer takmama) |
| 5. Video-VLM | Kısa klip + soru → yapılandırılmış cevap | Nadir ve açıklama isteyen olaylar, karar destek (tek başına karar vermez) |

**Kural:** Bir üst katmana ancak alt katmanın ölçülmüş başarısızlığıyla geçilir.

## Kritik teknik noktalar

- **Örnekleme:** Olay süresine göre fps seçilir (durma tespiti için 2-5 fps yeter, çizgi geçişi için daha yüksek). Değişken fps'li telefon videosunda zaman damgasıyla çalışılır, kare indeksiyle değil.
- **Takip kalitesi:** ID switch davranış sonucunu bozar. MOTA, IDF1 ve HOTA ölçülür. Kısa kayıplar için track buffer ayarlanır.
- **Kamera hareketi:** Telefon el ile tutuluyor. Kamera hareketi telafi edilir (global hareket kestirimi veya homografi) yoksa "araç hareket ediyor" yanlış çıkar. Sensör verisi (jiroskop) burada yardımcı olur.
- **Temas noktası:** Bölge ilişkisi için kutu merkezi değil, alt-orta nokta (tekerlek teması) kullanılır. Perspektif için `perception-3d-expert` skill'ine bak.
- **Olay seviyesinde değerlendirme:** Kare doğruluğu değil, olay doğruluğu ölçülür: olay precision ve recall, zamansal IoU, olay başlangıç ve bitiş hatası. Dilim bazlı rapor (gece, yağmur, kalabalık).
- **Veri:** Davranış örnekleri nadirdir. Hard negative'ler (geçide yaklaşıp duran araç) bilinçli toplanır. Klip seviyesinde etiket kılavuzu yazılır.

## İnceleme kontrol listesi

- [ ] Davranış kuralı açık ve test edilebilir mi (tablo tabanlı testler)?
- [ ] Kamera hareketi ve değişken fps ele alındı mı?
- [ ] Takip metrikleri (IDF1 / HOTA) ve olay metrikleri raporlandı mı?
- [ ] Daha basit katman denendi mi?

## Güncel bilgi

Roboflow supervision (zone, line counter), Ultralytics tracking, MMAction2, Hugging Face video sınıflandırma modelleri, MOT benchmark'ları. Aylık takip: video foundation modelleri, video-VLM'ler, takip algoritmaları.
