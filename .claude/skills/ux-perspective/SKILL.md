---
name: ux-perspective
description: "Kullanıcı deneyimi bakış açısı: adım sayısını azaltma (tek dokunuşla tamamlama), mobil başparmak bölgesi, admin paneli navigasyonu (sol menü, klavye kısayolları), hata ve boş durumlar, erişilebilirlik, dış mekan kullanımı, gerçek kullanım verisine göre iyileştirme. Ekran, akış veya API tasarlarken ve kullanıcı geri bildirimini değerlendirirken kullan."
when_to_use: "Ekran tasarla, akış, kullanıcı deneyimi, UX, kaç adım, menü, navigasyon, buton yeri, kullanıcı şikayeti, dönüşüm oranı, onboarding."
---

# Kullanıcı deneyimi bakış açısı

Mimar ve geliştirici de kullanıcı gibi düşünür. Teknik olarak doğru ama kullanılması zor bir sistem başarısızdır.

## Kullanıcılarımız ve bağlamları

| Kullanıcı | Bağlam | Tasarım sonucu |
|---|---|---|
| **Vatandaş** | Sokakta, ayakta, tek el, güneş altında, acele, belki yaşlı, zayıf ağ | Büyük dokunma alanları, yüksek kontrast, tek elle kullanım, offline kuyruk, en az metin girişi |
| **Reviewer** | Masa başı, saatlerce, yüzlerce kayıt | Klavye kısayolları, toplu işlem, hızlı geçiş, yorgunluğu azaltan düzen |
| **Admin / annotator** | Sahada çekim + masa başı etiketleme | Sesli anlatım, hızlı düzeltme, net onay adımı |

## Vatandaş uygulaması ilkeleri

1. **Tek dokunuşla tamamlama hedefi:** Ana akış "aç → çek → gönder" 3 dokunuşu geçmemeli. Konum otomatik, kategori AI'dan öneri, not opsiyonel.
2. **Onay tek dokunuş olmalı:** Push bildiriminden doğrudan "Onaylıyorum / Hayır" seçilebilmeli (bildirim aksiyonları). Yanlışlıkla dokunuşa karşı 5 saniye "geri al" seçeneği olmalı.
3. **Başparmak bölgesi:** Birincil aksiyon ekranın alt kısmında olmalı (büyük telefonda üst köşeye ulaşılmaz).
4. **Bekleme şeffaf olmalı:** "Analiz ediliyor ~30 sn" + ilerleme. Kullanıcı uygulamadan çıkabilir, sonuç push ile gelir.
5. **Hata kullanıcının dilinde olmalı:** "Kanıt gönderilemedi, internet gelince otomatik denenecek" ✓ / "Error 503" ✗. Her hata ekranında bir sonraki adım yazmalı.
6. **Boş durum öğretir:** İlk açılışta "Nasıl çalışır?" 3 kartlık kısa tanıtım. Raporu yokken "İlk bildiriminizi oluşturun" gösterilir.
7. **Güven dili:** "Olası olay, %87". Suçlayıcı veya kesin dil kullanılmaz. Kullanıcıya raporunun ne olduğu (durum zaman çizelgesi) gösterilir.
8. **Erişilebilirlik:** Dinamik font, ekran okuyucu etiketleri, renk körlüğüne uygun durum rozetleri (renk + ikon + metin).

## Admin paneli ilkeleri

1. **Navigasyon:** Çok modül olduğu için **sol sabit menü** (daraltılabilir), üstte arama ve kullanıcı menüsü. Modüller rol bazında gösterilir.
2. **İnceleme ekranı hız için tasarlanır:**
   - Klavye: `J`/`K` (sonraki/önceki), `A` (doğrula), `R` (reddet), `O` (orijinali aç, gerekçe ister), `?` (kısayol listesi).
   - Karar sonrası otomatik olarak sıradaki kayda geçilir.
   - Kanıt + AI kutuları + kullanıcı geri bildirimi tek ekranda, kaydırmasız.
3. **Toplu işlem:** Benzer düşük riskli kayıtlarda çoklu seçim. Geri alınamayan işlemlerde onay ister.
4. **Durum görünürlüğü:** Kuyruk uzunluğu, bekleyen süre, bugünkü hedef.

## Gerçek kullanıma göre iyileştirme (veri döngüsü)

| Veri kaynağı | Ne söyler | Nerede |
|---|---|---|
| Huni metrikleri: kamera açıldı → çekildi → yüklendi → gönderildi → onaylandı | Kullanıcı nerede vazgeçiyor? | Business dashboard (Grafana), iş event'leri |
| Adım süreleri | Hangi adım yavaş veya kafa karıştırıcı? | OTel span'leri + iş metrikleri |
| Uygulama içi geri bildirim (👍/👎 + kısa metin) | Doğrudan şikayet ve öneri | notification veya ayrı uç (ticket'a dönüşür) |
| Reviewer verimi: kayıt başına süre, geri alma oranı | İnceleme ekranı sorunları | review-service metrikleri |
| Mağaza yorumları, destek talepleri | Genel memnuniyet | Aylık özet |
| Kullanılabilirlik testi (5 kişi, gerçek görev) | Gözle görülen sorunlar | Faz sonlarında |

**KVKK:** Ekran kaydı veya oturum kaydı (session replay) yapılmaz. Analitik event'lerinde kişisel veri olmaz, kullanıcı ID'si hash'lenir, açık rıza alınır. Self-host analitik tercih edilir.

**Kural:** Huni metriğinde bir adımda belirgin düşüş görülürse (ör. yükleme → gönderme arasında %30 kayıp), sorumlu agent (mobile / web) bir **UX ticket'ı** açar: veri + varsayım + önerilen değişiklik + başarı ölçütü. Değişiklik sonrası aynı metrik tekrar ölçülür.

## Kontrol listesi (her ekran ve akış için)

- [ ] Ana görev kaç dokunuş veya tıklama? Azaltılabilir mi?
- [ ] Tek elle, güneş altında, zayıf ağda kullanılabilir mi?
- [ ] Hata, boş ve yükleniyor durumları tasarlandı mı?
- [ ] Geri alınamayan işlemde onay var mı, yanlışlıkla işlemde "geri al" var mı?
- [ ] Ekran okuyucu ve dinamik font ile çalışıyor mu?
- [ ] Bu akışın başarısını hangi metrikle ölçeceğiz?
