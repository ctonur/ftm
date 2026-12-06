# Faz 6: GPS, tarih ve zaman metadata'sı

> **Kaynak:** Master Development Prompts, Phase 6 + hedef mimari kuralları + architect geçmiş incelemesi (2026-12-06).
> **Ticket'lar:** TG-0025, TG-0028 … TG-0035. Faz 7'ye otomatik geçilmez.
> **Faz numarası:** Faz 6 = GPS/zaman. Eski dokümanlarda "Phase 6 = AI servisi" geçen yerler TG-0028'de düzeltildi. Hedef mimarinin yol haritası artık H0-H7 paketleriyle anılır ([ARCHITECTURE §13](../ARCHITECTURE.md#13-yol-haritası)).

## 0. Kararlar (kullanıcı onayı, 2026-12-06)

| # | Karar |
|---|---|
| 0 | **Hiçbir veri bilgisayardan dışarı çıkmaz.** Harita tile'ları dahil her şey yerelden servis edilir |
| 1 | Faz 6 = GPS/zaman. Eski dokümanlardaki faz numaraları düzeltilir |
| 2 | **Galeri Faz 6'dan önce kapatılır** (TG-0025). EXIF'ten zaman okuma sadece sunucu tarafı doğrulama için kalır |
| 3 | **ftm yöntemi:** Kod önce, OpenAPI snapshot (`docs/api/openapi.json`) + taslak değişiklik dosyası. `packages/contracts/` açılmaz |
| 4 | **Rakım ve yön toplanmaz** (veri minimizasyonu, değer genelde boş gelir) |
| 5 | **Manuel konumda cihaz noktası saklanmaz.** Sunucu sadece mesafeyi hesaplar ve saklar |
| 6 | Geçersiz koordinat → **400 `VALIDATION_FAILED`** (ftm hata formatı, error-handling.md) |
| 7 | **Orijinal kanıtı indirmek için gerekçe zorunlu** (orijinal dosya EXIF GPS taşır) |

## 1. Mevcut durum (doğrulanmış, architect incelemesi)

| Gereksinim | Durum | Nerede |
|---|---|---|
| Enlem/boylam, PostGIS `geography(Point,4326)` + GiST | ✅ Var | `schema.prisma` `Location.point` |
| GPS doğruluğu (m) | ✅ Var | `Location.accuracyM` |
| Konum fix zamanı | ✅ Var (cihaz saati, güvenilmez) | `Location.capturedAt` |
| Konum kaynağı enum | ✅ Var, **ama mobil her durumda `device_gps` gönderiyor** | `LocationSource`, mobil hata: TG-0034 |
| Sahte konum bayrağı (Android) | ✅ Var (API'de `mockProvider`) | `Location.mockProviderDetected` |
| Olay zamanı + UTC offset | ✅ Var | `Report.incidentAt`, `incidentUtcOffsetMin` (API: `…Minutes`) |
| Kanıt bazında cihaz çekim zamanı + offset | ✅ **Var** | `Evidence.capturedAt`, `capturedUtcOffsetMin` |
| Sunucu alım zamanı | ✅ **Var** | `Evidence.uploadedAt` (sunucu `now`), `Report.createdAt`, `submittedAt` |
| Gönderim zamanı | ✅ Var | `Report.submittedAt` |
| Dosya metadata zamanı (EXIF / QuickTime) sunucuda | ❌ **Yok** (sadece video süresi okunuyor; istemcide galeri EXIF'i `capturedAt`'e karışıyor) | TG-0031 |
| İzin durumu ve hassasiyeti | ❌ Yok (mobilde var, sunucuya gitmiyor) | TG-0029, TG-0030 |
| Cihaz saat dilimi (IANA) | ❌ Yok (`expo-localization` kurulu değil) | TG-0029, TG-0030 |
| Saat kayması ölçümü | ❌ Yok (mevcut `CLOCK_SKEW_MS=5dk` "gelecek zamana tolerans" anlamında, karıştırılmamalı) | TG-0029 |
| Harita önizleme + sağlayıcı soyutlaması | ❌ Yok | TG-0030, TG-0033 |
| Manuel düzeltme UI'ı | ❌ **Yok** (API destekliyor, taslak oluşunca konum kilitleniyor) | TG-0030 |
| Yakınlık sorgusu | ⚠️ SQL düzeyinde test edilmiş, **repository metodu yok** | TG-0029 |
| Log'da koordinat maskesi | ⚠️ Redaction listesinde yok. İstek gövdesi zaten loglanmıyor. `tg_point` DB hata mesajı koordinat sızdırabilir (doğrulanmadı) | TG-0031 |

## 2. Kurallar

1. **Saat kayması istek anında ölçülür.** İstemci `X-Client-Time` başlığı gönderir, sunucu alım anıyla farkı `clockSkewSec` olarak kaydeder. Çevrimdışı taslaklar ve geç gönderim haksız yere bayraklanmaz. Idempotent tekrar ilk ölçümü değiştirmez. Bayrak eşiği config'tedir ve okuma anında hesaplanır.
2. **Cihaz saati ve GPS bağımsız kanıt değildir.** Güvenilir referans sunucu zamanıdır (`uploadedAt`, `createdAt`).
3. **Manuel konum:** İstemci `deviceFix {latitude, longitude}` gönderebilir. Sunucu `ST_Distance` ile `deviceFixDistanceM` hesaplar, **noktayı saklamaz.** Reviewer ekranında "iddia / ölçüm" ayrımıyla gösterilir.
4. **Kanonik biçim:** Ondalık derece (WGS84), metre, offset'li ISO-8601. C2PA'da standart `gps`/`capturedAt` assertion'ı yoktur. İleride `c2pa.metadata` (EXIF/XMP alanları: `exif:GPSLatitude`, `exif:GPSHPositioningError`, `exif:DateTimeOriginal` + `exif:OffsetTimeOriginal`) ile eşleme tablosu kullanılır. Tablo `docs/location/gps-and-time.md`'ye eklenir.
5. **Offset birincil kayıttır, IANA ek bilgidir.** Offset IANA'dan yeniden hesaplanmaz. Uyuşmazlık reddedilmez, bayraklanır.
6. **Konum sadece çekim anında alınır.** Arka plan takibi yok. Liste özetine (summary) koordinat eklenmez.
7. **KVKK:** Ham koordinat log, trace ve hata raporuna yazılmaz (`modules/common/logging/logger.config.ts` redaction). İstatistikte konum yuvarlanır.
8. **Harita:** `MapProvider` arayüzü + MapLibre. **Tile'lar yerelden servis edilir** (ör. PMTiles/MBTiles dosyası + compose'da yerel tile sunucusu). `tile.openstreetmap.org` dahil hiçbir dış tile sunucusuna istek atılmaz (kural 0: konum bilgisi dışarı sızar).
9. **Koordinat uydurulmaz.** GPS yoksa konum boş kalır, manuel seçim istenir.
10. **Migration'lar ekleyici ve geri alınabilir:** Sadece null olabilen kolonlar + CHECK. `ALTER TYPE … ADD VALUE` kullanılmaz (rollback'te geri alınamaz). Yeni değerler `VARCHAR + CHECK`. `rollbacks/<ts>.down.sql` + `verify-migration-rollback.sh`. Dağıtım sırası: önce API, sonra mobil (sunucu bilinmeyen alanları reddeder).

## 3. Alanlar (TG-0028 kesinleştirir)

> **Kesinleşti (TG-0028, 2026-12-06):** Tam alan sözlüğü (DB kolonu, tip, kaynak, doğrulama ve alanlar arası kurallar): [gps-and-time §6](../location/gps-and-time.md#6-alan-sözlüğü-faz-6-tg-0028). C2PA / EXIF eşleme tablosu: [§7](../location/gps-and-time.md#7-c2pa-c2pametadata--exif--quicktime-eşleme-tablosu). API taslağı: [phase-6-gps-time.overlay.json](../api/drafts/phase-6-gps-time.overlay.json). Aşağıdaki tabloya eklenenler: `fixKind` (TG-0034), sadece girdi olan `deviceFix`, `X-Client-Time` başlığı ve okuma anında türetilen `timeWarnings`. Sözlük ile bu tablo çelişirse sözlük geçerlidir.

| Tablo / DTO | Yeni alan | Tip | Kaynak |
|---|---|---|---|
| `locations` / `LocationInputDto` | `permissionStatus` | `granted \| denied \| undetermined` (VARCHAR+CHECK) | istemci |
| | `permissionAccuracy` | `precise \| approximate \| unknown` | istemci (Expo alan adları mobile tarafından doğrulanır) |
| | `deviceFixDistanceM` | int, null | **sunucu** (sadece `source=manual` ve `deviceFix` varsa) |
| `reports` | `deviceTimezone` | VARCHAR(64), IANA, null | istemci, sunucu `Intl` ile doğrular |
| | `clockSkewSec` | int, null | **sunucu** (`X-Client-Time`) |
| `evidence` | `metadataCapturedAt`, `metadataCapturedUtcOffsetMinutes` | timestamptz / smallint, null | **sunucu** (dosyadan) |
| | `metadataTimeSource` | `exif_original \| quicktime_mvhd \| none` | **sunucu** |

**Eklenmeyecekler:** `deviceCapturedAt` (= mevcut `Evidence.capturedAt`), `serverReceivedAt` (= mevcut `uploadedAt`), `altitudeM`, `courseDeg` (karar 4).

## 4. Agent dağılımı ve sıra

```
TG-0025 mobile        galeriyi kapat ─────────────┐
TG-0028 architect     alan sözlüğü + snapshot     │
   └─ TG-0029 backend-core   migration + rollback, DTO, X-Client-Time, ST_DWithin repo
        ├─ TG-0030 mobile           izin/hassasiyet, IANA, harita (yerel tile), manuel düzeltme, TG-0034 dahil
        └─ TG-0031 backend-platform dosya metadata zamanı, log maskesi, tg_point sızıntısı ┘ (TG-0025'e de bağlı)
             └─ TG-0032 qa      test matrisi
TG-0033 devops        yerel tile sunucusu (compose)
TG-0035 backend-platform  orijinal kanıt indirmede gerekçe zorunlu
```

## 5. Test matrisi

| Test | Katman | Beklenen |
|---|---|---|
| Geçerli GPS | mobil + API | `device_gps`, doğruluk kayıtlı |
| Son bilinen konuma düşüş | mobil | Kaynak doğru işaretli (TG-0034) |
| İzin reddedildi / yaklaşık izin | mobil | Açıklama + manuel seçim, `permissionStatus`/`permissionAccuracy` doğru |
| GPS yok | mobil | Konum boş, manuel seçim, **koordinat uydurulmaz** |
| Geçersiz koordinat (lat > 90, NaN) | API | **400 `VALIDATION_FAILED`** |
| Manuel konum | API | `manual`, `deviceFixDistanceM` hesaplandı, cihaz noktası **DB'de yok** |
| UTC dönüşümü, offset ve IANA korunur | API | DB'de UTC |
| DST (`Europe/Berlin` mart/ekim) ve farklı saat dilimleri | API + birim | Doğru UTC |
| Saat kayması (`X-Client-Time` +2 saat) | API | `clockSkewSec ≈ 7200`. Çevrimdışı geç gönderim kaymayı **yükseltmez** |
| Idempotent tekrar | API | `clockSkewSec` değişmez |
| Dosya metadata zamanı (EXIF JPEG, QuickTime MP4) | integration | `metadataTimeSource` doğru |
| PostGIS yakınlık | integration | 30 m içi bulunur, dışı bulunmaz, index kullanılır (EXPLAIN) |
| Log'da koordinat yok | integration | Ham lat/lng log'da yok (`tg_point` hatası dahil) |
| Harita dışarı istek atmıyor | mobil + ağ | Tile istekleri sadece yerel adrese gider |
| Orijinal indirme gerekçesiz | API | Reddedilir |

## 6. Bitti tanımı

Tüm ticket'lar `done`. `npm test`, `npm run test:api:integration`, `npm run infra:verify`, `npm run migration:rollback-check`, `npm run docs:check` geçiyor. `docs/location/gps-and-time.md`, `docs/api/openapi.json` ve test raporu güncel. Sonuçlar PASS / WARNING / FAIL / NOT VERIFIED olarak raporlanır; çalıştırılmamış test PASS sayılmaz.
