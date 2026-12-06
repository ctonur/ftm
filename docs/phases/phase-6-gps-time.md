# Faz 6: GPS, tarih ve zaman metadata'sı

> **Kaynak:** Master Development Prompts, Phase 6 + hedef mimari kuralları (`docs/ARCHITECTURE.md`, `docs/security/CAPTURE-INTEGRITY.md`).
> **Ticket'lar:** TG-0028 … TG-0033 (`docs/tickets/`). Faz 7'ye otomatik geçilmez.

## 1. Mevcut durum (ftm, 2026-12-06)

| Gereksinim | Durum | Nerede |
|---|---|---|
| Enlem/boylam, PostGIS `geography(Point,4326)` + GiST index | ✅ Var | `Location.point` |
| GPS doğruluğu (metre) | ✅ Var | `Location.accuracyM` |
| Konum alınma zamanı | ✅ Var (cihaz saati, güvenilmez olarak işaretli) | `Location.capturedAt` |
| Konum kaynağı (`DEVICE_GPS` / `MANUAL` / `UNKNOWN`) | ✅ Var | `LocationSource` |
| Sahte konum bayrağı (Android mock) | ✅ Var | `Location.mockProviderDetected` |
| Kullanıcının bildirdiği olay zamanı + UTC offset | ✅ Var | `Report.incidentAt`, `incidentUtcOffsetMin` |
| Sunucuya gönderim zamanı | ✅ Var | `Report.submittedAt` |
| Rakım, yön (heading) | ❌ Yok | |
| Konum izin durumu | ❌ Yok | |
| Cihaz saat dilimi (IANA, ör. `Europe/Istanbul`) | ❌ Yok (sadece offset var) | |
| Cihaz çekim zamanı (kanıt bazında) | ⚠️ Kontrol edilecek | `Evidence` |
| Kanıt dosyası oluşturma zamanı (EXIF/QuickTime) | ⚠️ Kontrol edilecek | `Evidence` / media işleme |
| Sunucu alım zamanı (ayrı) | ❌ Yok (`createdAt` var, anlamı netleştirilecek) | |
| Harita önizleme + sağlayıcı soyutlaması | ❌ Yok | mobil |
| Manuel düzeltme akışı | ⚠️ Enum var, UI akışı kontrol edilecek | mobil |

**Sonuç:** Faz 6 sıfırdan değil, **eksikleri tamamlama** işidir. Mevcut alanlar ve migration'lar korunur.

## 2. Hedef mimariden gelen ek kurallar

1. **Cihaz saati ve GPS bağımsız kanıt değildir.** Güvenilir referans **sunucu alım zamanıdır.** Cihaz zamanı ile sunucu zamanı arasındaki fark > 10 dk ise bütünlük bayrağı (`clock_skew`) kaydedilir (kanıt bütünlüğü seviye B'ye düşer, ileride `CAPTURE-INTEGRITY.md`).
2. **Manuel konum bütünlüğü düşürür.** `MANUAL` kaynaklı konum reviewer'a açıkça gösterilir, inceleme önceliği artar. Cihaz konumu ile manuel konum arasındaki mesafe kaydedilir.
3. **Konum ileride imzalanacak.** Konum ve zaman alanları, C2PA manifestinin `gps` ve `capturedAt` assertion'larıyla **aynı ad ve formatta** tutulur (ISO-8601 UTC, WGS84, metre). Faz 6'da alan adları buna göre seçilir.
4. **Konum sadece çekim anında alınır.** Arka planda sürekli konum takibi yapılmaz. Kullanıcının ev veya iş konumu ayrıca saklanmaz.
5. **KVKK:** Ham koordinat, log'a, trace'e ve hata raporuna yazılmaz (`nest-common` / pino redaction). Reviewer tam koordinatı görür. Herhangi bir istatistik veya harita çıktısında konum yuvarlanır (ör. 100 m ızgara).
6. **Harita sağlayıcısı soyutlaması:** `MapProvider` arayüzü. Varsayılan MapLibre + OpenStreetMap tabanlı tile. **Not:** `tile.openstreetmap.org` kullanım politikası yoğun uygulama trafiğine izin vermez. Geliştirmede kullanılabilir, prod için kendi tile sunucusu veya bir sağlayıcı seçilir (devops, `risk-cost-perspective`).
7. **Tekrar tespiti için hazırlık:** `ST_DWithin(point, :p, 30)` ile "aynı noktada son 1 saatte rapor var mı?" sorgusu (repository'de ve index'li). Faz 6'da sorgu ve testi yazılır, ürün kuralı sonra eklenir.
8. **Türkiye'de yaz saati uygulaması yok (2016'dan beri UTC+3),** ama testler DST'li saat dilimleriyle de yapılır (ör. `Europe/Berlin`, `America/New_York`), çünkü cihaz başka bir saat diliminde ayarlı olabilir.
9. **Koordinat uydurulmaz.** GPS yoksa konum boş kalır ve kullanıcıdan manuel seçim istenir. Varsayılan bir koordinat (ör. şehir merkezi) asla yazılmaz.

## 3. Agent dağılımı

| Ticket | Agent | İş |
|---|---|---|
| TG-0028 | architect | Konum ve zaman alanları için sözleşme (OpenAPI + alan sözlüğü), C2PA uyumlu adlandırma, `docs/location/gps-and-time.md` güncellemesi |
| TG-0029 | backend-core | Prisma migration (+ rollback): `altitudeM`, `headingDeg`, `permissionStatus`, `deviceTimezone`, `deviceCapturedAt`, `fileCreatedAt`, `serverReceivedAt`, `clockSkewSec`. Doğrulama kuralları, `ST_DWithin` repository sorgusu |
| TG-0030 | mobile | İzin akışı, doğruluk uyarısı, GPS yok durumu, harita önizleme (`MapProvider` + MapLibre), manuel düzeltme (MANUAL olarak işaretli), saat dilimi ve offset yakalama |
| TG-0031 | backend-platform | Kanıt dosyasından oluşturma zamanının çıkarılması (EXIF / QuickTime), sunucu alım zamanı, log redaction'da koordinat maskesi |
| TG-0032 | qa | Test matrisi (aşağıda): API integration + mobil + PostGIS sorgu testleri |
| TG-0033 | devops | Harita tile stratejisi (geliştirme ve prod), risk ve maliyet notu |

Bağımlılık: TG-0028 → (TG-0029, TG-0030, TG-0031 paralel) → TG-0032. TG-0033 bağımsız.

## 4. Test matrisi

| Test | Katman | Beklenen |
|---|---|---|
| Geçerli GPS | mobil + API | Konum `DEVICE_GPS`, doğruluk kayıtlı |
| İzin reddedildi | mobil | Açıklama ekranı + manuel seçim yolu, `permissionStatus=denied` |
| Düşük doğruluk (> 50 m) | mobil | Uyarı + "yine de kullan / haritadan düzelt" |
| GPS yok | mobil | Konum boş, manuel seçim istenir, **koordinat uydurulmaz** |
| Geçersiz koordinat (lat > 90, NaN) | API | 422 problem+json |
| Manuel konum | API + mobil | `MANUAL`, cihaz konumuna mesafe kaydedilir |
| UTC dönüşümü | API | Tüm zamanlar DB'de UTC, offset ve IANA saat dilimi korunur |
| DST (`Europe/Berlin` mart/ekim geçişi) | API + birim | Doğru UTC |
| Farklı saat dilimleri (`Europe/Istanbul`, `America/New_York`) | API | Doğru UTC ve gösterim |
| Saat kayması (cihaz +2 saat ileri) | API | `clockSkewSec` kaydı, bayrak |
| Sunucu zamanı | API | `serverReceivedAt` istemciden bağımsız, sunucu saatiyle |
| PostGIS yakınlık sorgusu | integration | `ST_DWithin` 30 m içindeki raporu bulur, dışındakini bulmaz, index kullanılır (EXPLAIN) |
| Log'da koordinat yok | integration | Log çıktısında ham lat/lng bulunmaz |

## 5. Nasıl çalıştırılır?

Ana oturumda:

```
"architect agent'ı Faz 6'yı docs/phases/phase-6-gps-time.md'ye göre başlatsın (TG-0028)"
→ sonra: "backend-core TG-0029, mobile TG-0030, backend-platform TG-0031'i paralel yapsın"
→ sonra: "qa agent'ı TG-0032 test matrisini çalıştırsın, security agent'ı konum/KVKK değişikliklerini incelesin"
```

**Bitti tanımı:** Tüm ticket'lar `done`. `npm test`, `npm run test:api:integration`, `npm run infra:verify` ve `npm run docs:check` geçiyor. `docs/location/gps-and-time.md` ve API dokümanı güncel. Test raporu `docs/testing/reports/` altında.
