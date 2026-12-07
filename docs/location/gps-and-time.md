# GPS, location and time — what is stored, what it means, how it can be abused

Review date: 2026-12-02 · Code: `locations/` (API), `apps/mobile/src/features/report/{location,time,media}.ts` · Tests: `location-time.int-spec`, `database-hardening.int-spec`, `time.spec`, mobile `report-time`/`report-drafts`/`report-submission`.

**Rule of this platform: nothing the device reports about *where* or *when* is represented as verified.** Values are stored as reported, labelled with their origin, and shown to reviewers as claims.

> **Faz 6 (GPS, tarih, zaman):** Kesinleşmiş alan sözlüğü [§6](#6-alan-sözlüğü-faz-6-tg-0028), C2PA / EXIF / QuickTime eşleme tablosu [§7](#7-c2pa-c2pametadata--exif--quicktime-eşleme-tablosu), tasarım kararları ve kalan riskler [§8](#8-faz-6-tasarım-kararları-ve-kalan-riskler) (TG-0028, 2026-12-06). §1-§5 bugünkü kodu anlatır. §6'da "uygulandı (TG-0029)" diye işaretli alanlar kodda vardır (API 0.6.0 → 0.7.0'a artırılırken snapshot yenilenir). Kanıt dosyası metadata zamanı için kolonlar TG-0029 migration'ındadır, API alanı ve doldurma TG-0031'dedir. Plan: [phase-6-gps-time](../phases/phase-6-gps-time.md). API taslağı: [phase-6-gps-time.overlay.json](../api/drafts/phase-6-gps-time.overlay.json).

## 1. The four different moments (never merged)

| Moment | Field | Who says so | Trust | Stored as |
|---|---|---|---|---|
| When the incident happened | `reports.incident_at` + `incident_utc_offset_min` | the citizen (default: the earliest evidence capture time), through the app | claim; validated only for plausibility (not in the future, ≤ 90 days old) | UTC instant + the offset the client wrote |
| When the media was captured | `evidence.captured_at` + `captured_utc_offset_min` | the **device clock** (camera: now; gallery: EXIF `DateTimeOriginal` with `OffsetTimeOriginal` when present — the gallery path is being removed, Faz 6 Karar 2 / TG-0025; afterwards camera capture time only) | untrusted (editable, clock may be wrong) | UTC instant + offset |
| *(Faz 6, planned)* What the **file itself** says | `evidence.metadata_captured_at` + `metadata_captured_utc_offset_min` + `metadata_time_source` | read by the **server** from the verified original (EXIF / QuickTime), TG-0031 | what the file claims, not proof | UTC instant + offset (§6.4) |
| When the GPS fix was taken | `locations.captured_at` | the device clock | untrusted | UTC instant |
| When the **server** received things | `reports.created_at` (draft), `evidence.uploaded_at` (verified file), `reports.submitted_at` (submission), `audit_logs.created_at` | the server clock | the only trustworthy times | UTC (`timestamptz`) |

A device whose clock is hours off therefore shows up as a visible gap between device time and server receipt time (tested: a photo "captured" 3 h before upload is stored unchanged, not "corrected").

**UTC and offsets.** Every instant is stored as `timestamptz` (UTC). The citizen's local clock is preserved by storing the **UTC offset in minutes** (`+03:00` → 180; allowed range ±14 h): `2026-12-01T10:15:00+03:00` is `07:15Z` with offset 180, so "10:15 on the citizen's clock" is never lost.
An ISO string **without** any offset is ambiguous: it is interpreted as **UTC** (never as the server's time zone, which would make results depend on where the container runs) and its offset is recorded as *unknown* (`NULL`). An offset of `0` means the client wrote `Z`/`+00:00` — it may simply be a UTC serialisation, not proof that the citizen was in UTC.
The mobile app now writes the device's UTC offset (DST-aware) instead of `Z`; older clients keep working. Rows created before this review have `NULL` offsets (not invented).

## 2. Coordinates

| Property | Rule |
|---|---|
| Datum / order | WGS-84 (SRID 4326), PostGIS `geography(Point,4326)`; (longitude, latitude) order inside PostGIS, the API uses `latitude`/`longitude` names |
| Validity | latitude −90…90, longitude −180…180, **validated before** the geography cast by `tg_point()` (a cast alone silently coerces `lat 91`); the API DTO rejects them with 400 first |
| Accuracy | `accuracy_m` metres, 0…100 000 (as reported by the OS; the app rounds to 0.01 m) |
| Origin | `source`: `device_gps`, `manual`, or `unknown` (not stated / legacy rows) |
| Mock provider | `mock_provider_detected`: Android reports mock-location providers; `NULL` = platform cannot tell (iOS, older rows) |
| Fix time | `captured_at` (device clock, not in the future) |
| Address/city/district | optional text; the app does **no reverse geocoding** (would send coordinates to Google/Apple) |

**Where the location comes from in the app:** the position of the *device when the report is being prepared* (high accuracy, 15 s timeout, last known fix ≤ 2 min old and ≤ 100 m accuracy as fallback). It is **not necessarily where the photo or video was taken**: a gallery item may be from yesterday elsewhere. The EXIF GPS inside the original file is preserved
but is **not compared** with the reported coordinates (recommended, §4). Manual location entry is supported by the API (`source: manual`), but the current app offers none. *(Faz 6: manual correction with an optional `deviceFix` whose distance — never the point — is stored, §6.2; the app sends `device_gps` even for a last-known fix, TG-0034.)*

**Missing or denied permission:** the editor explains and links to the system settings; without a location the review screen refuses to continue ("Konum bilgisi gerekli"), and the API refuses a report without `location` (400). A report can therefore not silently be created without a position.

## 3. PostGIS usage and tests

| Capability | Evidence |
|---|---|
| Point storage in lon/lat order, SRID 4326 | `location-time.int-spec` |
| Real-world distance on the spheroid | Istanbul–Ankara computed between 345 and 355 km (true ≈ 350 km) |
| Radius search (`ST_DWithin`) | finds the near report, excludes the distant one, wide radius finds both |
| Spatial index | `EXPLAIN` uses the GiST index `locations_point_idx`; at 200 000 locations: radius 500 m ≈ 11 ms, 10 nearest ≈ 5 ms ([index-review](../database/index-review.md)) |
| Runtime role can use PostGIS | the same query run as the least-privilege role |
| Invalid coordinates | 13 API cases (range, type, null, accuracy, enum, future fix time) + 6 database cases (incl. NaN, NULL) |

## 4. Abuse and spoofing — limitations and mitigations

| Scenario | What the platform does today | Residual risk / recommended mitigation |
|---|---|---|
| Mock-location app on Android | `mockProvider` flag stored and returned to reviewers | detection is advisory: root/Frida/emulator hide it; **iOS reports nothing**. Treat the flag as a hint, never as proof either way |
| GPS spoofing hardware/emulator, GPX replay | none | undetectable by the app. Mitigations that are *not* implemented: compare EXIF GPS with the reported point and flag a large distance; compare reported location with **network/IP geolocation** only as a weak signal; require corroboration (several reports); reviewer judgement |
| Device clock manipulation | device times are labelled untrusted; server times are authoritative; gaps are visible | add a reviewer warning when `abs(created_at − captured_at)` is large; consider an `X-Client-Time` skew measurement at request time (not implemented; **Faz 6 plan:** `clockSkewSec` + `timeWarnings`, §6.3 — catches wrong clocks, not a liar who also forges the header) |
| EXIF editing (time, GPS, device) | EXIF is preserved verbatim and **not trusted** | metadata is evidence *of what the file says*, not of the scene ([evidence-architecture](../media/evidence-architecture.md) §4) |
| Re-using an old or someone else's media | incident time must be ≤ 90 days old; the same file cannot appear twice **in one report** | **no cross-report/cross-user duplicate detection** — a global lookup on `sha256` (indexed per report today) would flag re-submitted files; recommended |
| Reporting a place the user is not at | – | nothing prevents it; reviewer verification and corroboration are the control. *Faz 6:* a manual point shows `deviceFixDistanceM` ("claim vs. measurement") when the app had a fix; a missing `deviceFix` is itself visible (§6.2, §8) |
| Location of a *bystander* (privacy) | location is personal data: shown only to the reporter and authorised reviewers; no reverse geocoding; push payloads must not contain it ([phase-7-readiness](../notifications/phase-7-readiness.md)) | – |
| Excessive/flood reporting | rate limits, idempotency, per-category limits | – |

## 5. Findings

| # | Finding | Class |
|---|---|---|
| G1 | Incident, device-capture, GPS-fix and server-receipt times are separate, UTC-stored, with the client offset preserved | **PASS** |
| G2 | Coordinates validated in API **and** database; provenance recorded; nothing marked verified | **PASS** |
| G3 | PostGIS queries correct and indexed (tested, measured) | **PASS** |
| G4 | The reported location is the device position at preparation time, not necessarily the capture place; EXIF GPS is not compared | **WARNING** |
| G5 | Mock-location detection is advisory only and absent on iOS | **WARNING** |
| G6 | No cross-user duplicate-media detection | **WARNING** |
| G7 | Legacy rows have unknown offset/source | **WARNING** (honest `NULL`/`unknown`) |
| G8 | Real GPS hardware and permission dialogs on devices were not tested (mocks only) | **NOT VERIFIED** |

## 6. Alan sözlüğü (Faz 6, TG-0028)

Faz 6'nın kesinleşmiş alan listesi budur. Kaynaklar: [phase-6-gps-time](../phases/phase-6-gps-time.md) §0 (kararlar), §2 (kurallar), §3 (alanlar). **Mevcut** diye işaretli alanlar 2026-12-06'da `services/api/prisma/schema.prisma`, `reports/dto/*.ts`, `locations.repository.ts`, `common/time.ts` ve `docs/api/openapi.json` (API 0.6.0) okunarak doğrulandı. **Yeni** alanlar henüz kodda yoktur. TG-0029 (rapor, konum, `X-Client-Time`) ve TG-0031 (kanıt metadata zamanı) uygular. API yüzeyi: [phase-6-gps-time.overlay.json](../api/drafts/phase-6-gps-time.overlay.json) ([taslak kuralları](../api/drafts/README.md)).

### 6.1 Ortak kurallar

1. **Adlandırma:** API'de camelCase. Prisma'da camelCase, kolon adı `@map` ile snake_case. Offset alanları mevcut kurala uyar: Prisma'da `…UtcOffsetMin`, kolonda `…_utc_offset_min`, API'de `…UtcOffsetMinutes`.
2. **Kanonik biçim (kural 4):** Koordinat ondalık derece (WGS84, SRID 4326). Mesafe ve doğruluk metre. Zaman API'de offset'li ISO-8601, DB'de `timestamptz(3)` (UTC) artı ayrı offset kolonu (dakika, `smallint`, −840…840).
3. **Yeni enum benzeri alanlar `VARCHAR + CHECK`** olur (kural 10, `ALTER TYPE … ADD VALUE` yok). İstemciler yanıttaki bilinmeyen enum değerlerini yok sayar. Bu kural ileride değer eklemeyi kırıcı olmaktan çıkarır.
4. **Tüm yeni kolonlar NULL olabilir.** NULL = "bilinmiyor / kaydedilmedi" (eski istemci, eski satır). Değer uydurulmaz, geriye doldurulmaz (kural 9).
5. **Kaynak:** *istemci* = iddia, platform doğrulamaz. *sunucu* = sunucunun ölçtüğü veya dosyadan okuduğu değer. Dosyadan okunan değer de dosyanın iddiasıdır, sahnenin kanıtı değildir.
6. **Görünürlük:** Yeni alanlar sadece rapor/kanıt **detay** yanıtlarında yer alır. Bu yanıtları raporu yapan vatandaş ve (gönderilmiş raporlarda) REVIEWER/ADMIN görür. Liste özetine (`ReportSummaryResponseDto`) konum veya zaman metadata'sı eklenmez (kural 6).
7. **Geçersiz girdi:** Tüm doğrulama hataları `400 VALIDATION_FAILED`, `details[].field` ile alan yolu (Karar 6, [error-handling](../api/error-handling.md)). Hata mesajı gönderilen değeri tekrar etmez (koordinat log'a ve yanıta sızmaz, kural 7).
8. **Log ve trace:** Ham koordinat (`latitude`, `longitude`, `deviceFix.*`) log'a, trace attribute'una ve hata raporuna yazılmaz (TG-0031 redaction). `deviceTimezone`, izin alanları ve `clockSkewSec` kişisel veri sayılmaz ama log'a gerek olmadıkça yazılmaz.

### 6.2 Konum: `locations` · `LocationInputDto` · `LocationResponseDto`

| API alanı | DB kolonu (Prisma alanı) | Tip | Kaynak | Durum | Anlam ve kural |
|---|---|---|---|---|---|
| `latitude`, `longitude` | `point` (`Unsupported("geography(Point, 4326)")`) | girdi: number, −90…90 / −180…180 | istemci | mevcut | PostGIS içinde (boylam, enlem) sırası. API DTO ve `tg_point()` aralığı doğrular. Geçersiz (aralık dışı, NaN, metin) → 400 (Karar 6) |
| `accuracyM` | `accuracy_m` (`accuracyM`, `Decimal(8,2)`) | number, 0…100 000 | istemci | mevcut | Yatay doğruluk, metre (işletim sisteminin bildirdiği) |
| `source` | `source` (`LocationSource` enum: `DEVICE_GPS`, `MANUAL`, `UNKNOWN`) | girdi: `device_gps` \| `manual`; yanıt: + `unknown` | istemci | mevcut | Koordinatın nereden geldiği. Girdide yoksa `unknown`. Yeni değer eklenmez (kural 10). Tazelik bilgisi `fixKind`'tadır |
| `capturedAt` | `captured_at` (`capturedAt`) | ISO-8601 → `timestamptz(3)` | istemci (cihaz saati) | mevcut | GPS fix zamanı. Gelecekte olamaz (5 dk tolerans, `CLOCK_SKEW_MS`). Offset'i saklanmaz |
| `mockProvider` | `mock_provider_detected` (`mockProviderDetected`) | boolean, null | istemci | mevcut | Android sahte konum sağlayıcısı bayrağı. iOS bildirmez (null). Kanıt değil, ipucu |
| `address`, `city`, `district` | aynı adlar | metin (500/100/100) | istemci | mevcut | Uygulama ters geocoding yapmaz |
| `permissionStatus` | `permission_status` (`permissionStatus`, `VarChar(16)`) + CHECK | `granted` \| `denied` \| `undetermined`, null | istemci | **uygulandı** (TG-0029) | Konum seçildiği veya alındığı andaki ön plan konum izni. `source = device_gps` iken sadece `granted` kabul edilir (aksi 400). Null = bildirilmedi |
| `permissionAccuracy` | `permission_accuracy` (`permissionAccuracy`, `VarChar(16)`) + CHECK | `precise` \| `approximate` \| `unknown`, null | istemci | **uygulandı** (TG-0029) | Hassas / yaklaşık konum yetkisi. `permissionStatus` `granted` değilse yok veya `unknown` olmalı (aksi 400). `unknown` = istemci bildirdi ama platform söylemedi. Null = bildirilmedi |
| `fixKind` | `fix_kind` (`fixKind`, `VarChar(16)`) + CHECK | `fresh` \| `last_known`, null | istemci | **uygulandı** (TG-0029; §3'e ek, TG-0034 için) | `fresh` = yeni alınan fix. `last_known` = işletim sisteminin son bilinen konumu (bugünkü uygulama: ≤ 2 dk, ≤ 100 m). Sadece `source = device_gps` ile (aksi 400). Null = bildirilmedi |
| `deviceFix` `{latitude, longitude}` | **kolon yok** | girdi nesnesi (`DeviceFixInputDto`) | istemci | **uygulandı** (TG-0029), sadece girdi | Manuel düzeltmede cihazın o anki GPS noktası. Sadece `source = manual` ile (aksi 400). Koordinat kuralları `latitude`/`longitude` ile aynı. **Saklanmaz, loglanmaz, yanıtta dönmez** (Karar 5). Sadece aynı istekte mesafe hesabına girer |
| `deviceFixDistanceM` | `device_fix_distance_m` (`deviceFixDistanceM`, `Int`) + CHECK `0…20 040 000` | integer, null (sadece yanıt) | **sunucu** | **uygulandı** (TG-0029) | `ROUND(ST_Distance(manuel nokta, deviceFix))`, geography üzerinde metre. Sadece `source = manual` ve `deviceFix` varken dolu. Diğer durumlarda null |

**Güncelleme (`PATCH`):** Bugünkü kodda `location` gönderilince tüm konum kolonları birlikte değişir (`LocationsRepository.update`). Yeni alanlar da bu kurala uyar. `deviceFix` yoksa `device_fix_distance_m` NULL olur, eski mesafe kalmaz.

**Expo eşlemesi (mobil, TG-0030 ve TG-0034).** Kaynak: yerel `node_modules`, `expo-location` 58.0.23 ve `expo-modules-core` tip tanımları (`PermissionsInterface.d.ts`, `Location.types.d.ts`). Mobil agent kendi lock dosyasındaki sürümle yeniden doğrular.

| Platform alanı | Expo değeri | Gönderilen değer |
|---|---|---|
| `permissionStatus` | `LocationPermissionResponse.status`: `'granted'` / `'denied'` / `'undetermined'` | aynı metin |
| `permissionAccuracy` (iOS 14+) | `ios.accuracy`: `'full'` / `'reduced'` (iOS 14 öncesi her zaman `'full'`) | `precise` / `approximate` |
| `permissionAccuracy` (Android) | `android.accuracy`: `'fine'` / `'coarse'` / `'none'` | `precise` / `approximate` / `unknown` |
| `permissionAccuracy` (alan yok) | – | `unknown` |
| `fixKind` | `getCurrentPositionAsync` sonucu / `getLastKnownPositionAsync` sonucu | `fresh` / `last_known` |
| `mockProvider` | `LocationObject.mocked` (Android) | aynı boolean, yoksa gönderilmez |

**Örnek akışlar:**

| Durum | `source` | `permissionStatus` / `permissionAccuracy` | `fixKind` | `deviceFix` | Sonuç |
|---|---|---|---|---|---|
| Taze GPS | `device_gps` | `granted` / `precise` | `fresh` | – | normal |
| Zaman aşımı, son bilinen konum | `device_gps` | `granted` / `precise` | `last_known` | – | reviewer konumun eski olabileceğini görür |
| Yaklaşık izin, kullanıcı pini düzeltti | `manual` | `granted` / `approximate` | – | gönderilir | `deviceFixDistanceM` hesaplanır |
| İzin reddedildi, haritadan seçim | `manual` | `denied` / `unknown` | – | – | mesafe null |
| GPS yok | konum boş kalır, kullanıcıdan manuel seçim istenir | | | | **koordinat uydurulmaz** (kural 9). API konumsuz raporu bugün de reddeder |

### 6.3 Rapor: `reports` · `CreateReportDto` · `ReportResponseDto`

| API alanı | DB kolonu (Prisma alanı) | Tip | Kaynak | Durum | Anlam ve kural |
|---|---|---|---|---|---|
| `incidentAt` | `incident_at` (`incidentAt`) | offset'li ISO-8601 → `timestamptz(3)` | istemci | mevcut | Olayın olduğu iddia edilen an. Gelecekte olamaz (5 dk), en fazla 90 gün eski |
| `incidentUtcOffsetMinutes` (yanıt) | `incident_utc_offset_min` (`incidentUtcOffsetMin`, `SmallInt`) | integer, null | `incidentAt` metninden türetilir | mevcut | Offset **birincil kayıttır** (kural 5). Offset'siz metin UTC kabul edilir, offset NULL (`common/time.ts`) |
| `createdAt` | `created_at` | `timestamptz(3)` | **sunucu** | mevcut | Taslağın sunucuya ulaştığı an. Güvenilir referans (kural 2) |
| `submittedAt` | `submitted_at` | `timestamptz(3)`, null | **sunucu** | mevcut | DRAFT → SUBMITTED anı |
| `deviceTimezone` | `device_timezone` (`deviceTimezone`, `VarChar(64)`) | IANA adı, null | istemci, sunucu doğrular | **uygulandı** (TG-0029) | Sadece `POST /reports` ile gelir, `PATCH` ile değişmez. Desen `^[A-Za-z][A-Za-z0-9_+-]*(/[A-Za-z0-9_+-]+)*$` ve sunucunun `Intl` saat dilimi verisinde tanınmalı (aksi 400). Gönderildiği gibi saklanır. Offset bundan **yeniden hesaplanmaz** (kural 5) |
| `clockSkewSec` | `clock_skew_sec` (`clockSkewSec`, `Int`) + CHECK `−315 360 000…315 360 000` (±10 yıl) | integer, null (sadece yanıt) | **sunucu** | **uygulandı** (TG-0029) | `round((X-Client-Time − sunucu alım anı) / 1 s)`. Pozitif = cihaz saati ileride. Ağ gecikmesi değeri birkaç saniye negatife çeker. Sadece taslak ilk oluşturulurken (201) ölçülür. Idempotent tekrar (200), `PATCH` ve `submit` değiştirmez (kural 1). ±10 yılı aşan değer sınırda sabitlenir. Başlık yoksa NULL |
| `timeWarnings` | **kolon yok** | dizi: `clock_skew`, `timezone_offset_mismatch` (sadece yanıt, her zaman var) | **sunucu**, okuma anında | **uygulandı** (TG-0029, türetilmiş) | `clock_skew`: `abs(clockSkewSec) > CLOCK_SKEW_WARNING_SEC`. `timezone_offset_mismatch`: `deviceTimezone`'un `incidentAt` anındaki offset'i ≠ `incidentUtcOffsetMinutes` (ikisi de doluysa). Reddetmez, reviewer'a ipucu verir (kural 5). Eşik değişirse eski raporlar da yeni eşikle değerlendirilir |

**`X-Client-Time` başlığı** (sadece `POST /api/v1/reports`):

- Biçim: offset'li ISO-8601 (`Z` kabul), ör. `2026-12-06T10:15:00.000+03:00`, en fazla 40 karakter. Offset'siz veya bozuk değer → 400 `VALIDATION_FAILED` (`field: "X-Client-Time"`). Başlık yoksa `clockSkewSec` NULL olur, istek kabul edilir (eski istemciler).
- Mobil başlığı her denemenin **gönderim anında** üretir, taslağın hazırlandığı anda değil. Böylece çevrimdışı hazırlanıp geç gönderilen taslak haksız yere `clock_skew` almaz (kural 1).
- Idempotency karşılaştırması bugünkü gibi kategori ve kanıt hash'leriyle yapılır. `X-Client-Time`, `deviceTimezone` ve izin alanları karşılaştırmaya girmez. Yeniden denemede değişmeleri `IDEMPOTENCY_CONFLICT` üretmez.

**Yapılandırma:** `CLOCK_SKEW_WARNING_SEC` (isteğe bağlı, varsayılan `300`). Sadece `timeWarnings` hesabında kullanılır. Kodda var olan `CLOCK_SKEW_MS` (5 dk, "gelecek zamana tolerans") ile karıştırılmamalı. İkisi ayrı kavramdır, ayrı adlandırılır.

### 6.4 Kanıt: `evidence` · `EvidenceMetadataDto` · `EvidenceResponseDto`

| API alanı | DB kolonu (Prisma alanı) | Tip | Kaynak | Durum | Anlam ve kural |
|---|---|---|---|---|---|
| `capturedAt` | `captured_at` (`capturedAt`) | ISO-8601 → `timestamptz(3)`, null | istemci (cihaz saati) | mevcut | Uygulama içi kameranın çekim anı. Galeri kapanınca (Karar 2, TG-0025) istemci EXIF okumaz |
| `capturedUtcOffsetMinutes` (yanıt) | `captured_utc_offset_min` (`capturedUtcOffsetMin`, `SmallInt`) | integer, null | `capturedAt` metninden | mevcut | Cihazın bildirdiği offset |
| `uploadedAt` | `uploaded_at` | `timestamptz(3)`, null | **sunucu** | mevcut | Doğrulanmış dosyanın sunucuya alındığı an. Güvenilir referans |
| `durationSeconds`, `width`, `height`, `fps` | `duration_ms`, `width`, `height`, `fps` | sayı, null | **sunucu** (konteyner başlıkları) | mevcut | Dosyanın kendi başlık iddiası |
| `metadataCapturedAt` | `metadata_captured_at` (`metadataCapturedAt`, `Timestamptz(3)`) | ISO-8601, null | **sunucu** (dosyadan) | **yeni**: kolon TG-0029 migration'ında eklendi, API alanı ve doldurma TG-0031 | Doğrulanmış orijinalden okunan çekim zamanı. Kaynağı `metadataTimeSource`'tadır |
| `metadataCapturedUtcOffsetMinutes` | `metadata_captured_utc_offset_min` (`metadataCapturedUtcOffsetMin`, `SmallInt`) + CHECK `−840…840` | integer, null | **sunucu** | **yeni**: kolon TG-0029 migration'ında eklendi, API alanı ve doldurma TG-0031 | EXIF `OffsetTimeOriginal`'dan. Dosyada yoksa NULL. `quicktime_mvhd` için her zaman NULL |
| `metadataTimeSource` | `metadata_time_source` (`metadataTimeSource`, `VarChar(16)`) + CHECK | `exif_original` \| `quicktime_mvhd` \| `none`, null | **sunucu** | **yeni**: kolon TG-0029 migration'ında eklendi, API alanı ve doldurma TG-0031 | `none` = dosya incelendi, kullanılabilir zaman yok. NULL = incelenmedi (yükleme bekliyor, eski satır, desteklenmeyen biçim) |

**Okuma kuralları (TG-0031):**

1. Sadece **doğrulanmış orijinal** okunur (SHA-256 eşleştikten sonra). İstemciden gelen metadata zamanı kabul edilmez.
2. `exif_original`: Exif IFD `DateTimeOriginal` (§7). `DateTime` (0x0132, dosya değiştirme zamanı) veya `DateTimeDigitized` yedek olarak **kullanılmaz**. `DateTimeOriginal` yoksa sonuç `none` olur.
3. `OffsetTimeOriginal` varsa: yerel saat − offset = UTC. Offset dakika olarak saklanır. Yoksa projenin genel kuralı uygulanır: değer UTC kabul edilir, offset NULL. **Uyarı:** Bu durumda değer aslında yerel duvar saati olabilir. Karşılaştırma yapan kod, offset NULL iken ±14 saatlik belirsizliği hesaba katmalı veya karşılaştırmayı atlamalıdır.
4. `quicktime_mvhd`: `moov/mvhd.creation_time` (1904-01-01T00:00:00Z'den beri saniye). Spesifikasyona göre UTC'dir ama bazı cihazlar yerel saat yazar. Bu yüzden offset NULL tutulur ve aynı uyarı geçerlidir. `0` değeri "ayarlanmamış" demektir → `none`. Mevcut `mp4-duration.ts` `mvhd`'yi zaten okuyor, aynı yerden genişletilir.
5. Okunamayan veya bozuk metadata kanıtı reddetmez. Sonuç `none` olur, kanıt geçerli kalır. Hata kodu log'a yazılabilir, ham metadata yazılmaz.
6. Orijinal dosya değiştirilmez (EXIF GPS dahil korunur). Küçük resimler metadata'sız kalır (mevcut davranış). Orijinal indirme gerekçe ister (Karar 7, TG-0035).

### 6.5 Eklenmeyecek alanlar

| Alan | Neden |
|---|---|
| `deviceCapturedAt` | `evidence.capturedAt` ile aynı şey |
| `serverReceivedAt` | `evidence.uploadedAt` ve `reports.createdAt` ile aynı şey |
| `altitudeM`, `courseDeg`, hız | Karar 4: veri minimizasyonu, değer çoğu zaman boş gelir |
| `deviceFix` noktasının kendisi | Karar 5: sadece mesafe saklanır |
| Dosyadaki EXIF GPS koordinatı | Faz 6 kapsamında yok. Orijinal dosyada korunur. Bildirilen noktayla karşılaştırma önerisi G4 olarak açık (§4, §5) |
| Fix zamanının offset'i (`locations.captured_at` için) | Fix zamanı mutlak bir andır. Yerel saati olay ve kanıt offset'lerinden okunur |
| Yeni `LocationSource` değerleri (ör. `last_known`) | Kural 10 (`ALTER TYPE … ADD VALUE` yok). Ayrıca "nereden" ile "ne kadar taze" ayrı sorulardır, tazelik `fixKind`'tadır |

### 6.6 Uygulama notları (TG-0029, backend-core)

Migration: `services/api/prisma/migrations/20261206100000_phase6_gps_time` (rollback: `prisma/rollbacks/20261206100000_phase6_gps_time.down.sql`, `npm run migration:rollback-check -- 20261206100000_phase6_gps_time`). Sözlükten ayrılan veya sözlüğe eklenen ayrıntılar:

| Konu | Uygulama |
|---|---|
| Alanlar arası kurallar (§6.2) | API'de `ReportsService` (`assertLocationConsistency`) 400 `VALIDATION_FAILED` üretir (`details[].field`: `location.permissionStatus`, `location.permissionAccuracy`, `location.fixKind`, `location.deviceFix`). **Ek savunma:** aynı kurallar `locations` üzerinde CHECK olarak da var (`locations_permission_consistency_chk`, `locations_gps_needs_permission_chk`, `locations_fix_kind_source_chk`, `locations_device_fix_source_chk`). API'nin yazmayacağı kombinasyonu veritabanı da reddeder. Mevcut satırlar etkilenmez (yeni kolonlar NULL) |
| Değer CHECK'leri | `permission_status`, `permission_accuracy`, `fix_kind`, `metadata_time_source` kapalı liste (VARCHAR + CHECK, enum tipi yok). `device_fix_distance_m` 0…20 040 000. `clock_skew_sec` ±315 360 000. `device_timezone` için DB'de biçim CHECK'i (API'deki desenin aynısı, `Intl` doğrulaması sadece API'de) |
| `deviceFix` | Mesafe tek SQL ifadesinde hesaplanır (`ROUND(ST_Distance(tg_point(manuel), tg_point(deviceFix)))::int`), nokta bind parametresi olarak kalır, hiçbir kolona yazılmaz. `PATCH`'te konum gönderilince `deviceFix` yoksa mesafe NULL olur |
| `X-Client-Time` biçimi | Sıkı: `YYYY-MM-DDTHH:MM:SS[.fff]` + `Z` veya `±hh:mm` (iki nokta zorunlu, `+0300` kabul edilmez). Olmayan tarih (31 Şubat), 24. saat, ±14:00 üstü offset, 40 karakter üstü → 400, `field: "X-Client-Time"`. Doğrulama idempotent tekrarda da çalışır (bozuk başlık her zaman 400) ama tekrarda değer **saklanmaz** |
| `CLOCK_SKEW_WARNING_SEC` | `ConfigService` ile okunur (`reports.service.ts`), geçersiz/boşsa 300. `src/config/env.ts` doğrulaması backend-platform'un yoludur: oraya ekleme için ticket açıldı (şimdilik yanlış değer sessizce 300'e düşer) |
| `findNear` | `LocationsRepository.findNear(lat, lng, radiusM, limit?)`: `ST_DWithin` (GiST `locations_point_idx`), yakından uzağa, sadece `{id, distanceM}` döner (koordinat dönmez). Yarıçap ≤ 50 km, limit ≤ 500, koordinatlar TS'te doğrulanır (`tg_point` hatası koordinatı mesaja yazar, bu yüzden DB'ye gitmeden reddedilir). Henüz hiçbir endpoint kullanmıyor |
| Kanıt metadata zamanı | Kolonlar migration'da var (`evidence.metadata_*`), `EvidenceResponseDto` alanları ve doldurma TG-0031'de. Doğrulanmış kanıt değişmezlik trigger'ı bu kolonları kapsamaz |

## 7. C2PA `c2pa.metadata` / EXIF / QuickTime eşleme tablosu

**Amaç:** Platformun kanonik alanlarının, dosya metadata'sında (EXIF, QuickTime) ve ileride C2PA manifest'inde hangi alana karşılık geldiğini tek yerde tutmak. C2PA'da standart bir `gps` veya `capturedAt` assertion'ı yoktur. EXIF/XMP alanları `c2pa.metadata` assertion'ı içinde taşınır (phase-6-gps-time §2 kural 4).

**Doğrulama durumu:** Bu tablo çevrimdışı hazırlandı. Repoda EXIF (CIPA DC-008), XMP veya C2PA spesifikasyon metni yok, web erişimi kapalı (kural 0). Tag numaraları ve XMP anahtarları uzman bilgisiyle yazıldı, **yerel bir kaynakla doğrulanmadı.** Kullanım öncesi iki kontrol gerekir: (1) TG-0031, kullandığı EXIF okuyucunun tag tanımlarıyla karşılaştırır. (2) C2PA manifest okuma veya üretme işi başlamadan, insanın sağlayacağı C2PA spesifikasyon sürümüyle `c2pa.metadata` anahtarları ve izinli alan listesi kontrol edilir. Gerekirse eski sürümlerdeki ayrı EXIF assertion'ı da bu kontrolde ele alınır.

| Platform alanı (kanonik biçim) | EXIF (IFD · tag · tip) | XMP / `c2pa.metadata` anahtarı | Dönüşüm | Faz 6'da kullanım |
|---|---|---|---|---|
| `latitude` (ondalık derece, WGS84, −90…90) | GPS IFD · `GPSLatitudeRef` 0x0001 (ASCII `N`/`S`) + `GPSLatitude` 0x0002 (3 × RATIONAL: derece, dakika, saniye) | `exif:GPSLatitude` (XMP GPSCoordinate metni, ör. `41,0.492N`) | `±(d + m/60 + s/3600)`, `S` → negatif. Tersi: mutlak değer → d/m/s, işaret → Ref | Okunmaz, saklanmaz (§6.5). Platform konumu cihaz fix'inden gelir |
| `longitude` (ondalık derece, −180…180) | GPS IFD · `GPSLongitudeRef` 0x0003 (`E`/`W`) + `GPSLongitude` 0x0004 (3 × RATIONAL) | `exif:GPSLongitude` | aynı, `W` → negatif | Okunmaz |
| Datum (WGS84 varsayılır) | GPS IFD · `GPSMapDatum` 0x0012 (ASCII) | `exif:GPSMapDatum` | WGS84 değilse dönüştürülmez, değer "bilinmeyen datum" sayılır | Okunmaz |
| `accuracyM` (metre) | GPS IFD · `GPSHPositioningError` 0x001F (RATIONAL, metre, EXIF 2.31+) | `exif:GPSHPositioningError` | birebir metre | Okunmaz |
| `location.capturedAt` (fix zamanı, UTC) | GPS IFD · `GPSDateStamp` 0x001D (ASCII `YYYY:MM:DD`) + `GPSTimeStamp` 0x0007 (3 × RATIONAL: saat, dakika, saniye), ikisi de UTC | `exif:GPSTimeStamp` (tek tarih-saat değeri) | tarih + saat birleştirilir, UTC | Okunmaz |
| `metadataCapturedAt` + `metadataCapturedUtcOffsetMinutes`, kaynak `exif_original` | Exif IFD · `DateTimeOriginal` 0x9003 (ASCII `YYYY:MM:DD HH:MM:SS`, yerel duvar saati, bölge bilgisi yok) + `OffsetTimeOriginal` 0x9011 (ASCII `±HH:MM`, EXIF 2.31+) + isteğe bağlı `SubSecTimeOriginal` 0x9291 | `exif:DateTimeOriginal` + `exif:OffsetTimeOriginal` (XMP'de offset tarih değerinin içinde de taşınabilir, doğrulanmalı) | yerel saat − offset = UTC. `+03:00` → 180. Offset yoksa §6.4 kural 3 | **Okunur** (TG-0031) |
| `metadataCapturedAt`, kaynak `quicktime_mvhd` | – (ISO BMFF `moov/mvhd.creation_time`: sürüm 0'da uint32, sürüm 1'de uint64, 1904-01-01T00:00:00Z'den beri saniye) | eşleme belirlenmedi | Unix saniyesi = değer − 2 082 844 800. `0` → `none`. Offset NULL | **Okunur** (TG-0031) |
| `evidence.capturedAt` (cihaz çekim anı) | Kamera aynı EXIF alanlarını yazabilir, ama API bu değeri istemcinin beyanı olarak alır | – | – | İstemci beyanı. `metadataCapturedAt` ile karşılaştırılabilir (öneri, §8) |
| `deviceTimezone` (IANA) | karşılığı yok. EXIF sadece offset taşır | standart anahtar bilinmiyor | – | Sadece istemciden |
| Rakım | GPS IFD · `GPSAltitudeRef` 0x0005 + `GPSAltitude` 0x0006 | `exif:GPSAltitudeRef`, `exif:GPSAltitude` | – | **Toplanmaz** (Karar 4). Platform C2PA manifest'i üretirse yazmaz |
| Yön, hareket yönü, hız | GPS IFD · `GPSImgDirectionRef` 0x0010 / `GPSImgDirection` 0x0011, `GPSTrackRef` 0x000E / `GPSTrack` 0x000F, `GPSSpeedRef` 0x000C / `GPSSpeed` 0x000D | `exif:GPSImgDirection`, `exif:GPSTrack`, `exif:GPSSpeed` (+ Ref) | – | **Toplanmaz** (Karar 4) |
| `permissionStatus`, `permissionAccuracy`, `fixKind`, `mockProvider`, `deviceFixDistanceM`, `clockSkewSec` | karşılığı yok | karşılığı yok | – | Platforma özgü. C2PA'ya yazılmaz. Gerekirse ayrı ADR ile özel assertion |
| Sunucu zamanları (`uploadedAt`, `createdAt`, `submittedAt`) | dosyada yok | C2PA'da bağımsız zaman kaynağı imzaya eklenen zaman damgasıdır (RFC 3161 TSA) | – | Dış TSA kural 0 ile çelişir. Yerel TSA ayrı karar ister (ADR) |

**Kanonik → kaynak yönü (ileride manifest üretimi):** Sadece "Okunur" veya izin verilen alanlar yazılır. Toplanmayan alanlar (rakım, yön, hız) manifest'e de yazılmaz. Koordinatın C2PA manifest'ine yazılması orijinal dosyadaki EXIF GPS gibi kişisel veridir. Bulanık türeve manifest konmaz veya konumsuz konur. Bu ayrı bir KVKK kararıdır (ADR).

## 8. Faz 6 tasarım kararları ve kalan riskler

Kullanıcı kararları (Karar 0-7) [phase-6-gps-time §0](../phases/phase-6-gps-time.md#0-kararlar-kullanıcı-onayı-2026-12-06)'dadır. Aşağıdakiler architect'in TG-0028'de kesinleştirdiği ayrıntılardır. İnsan itiraz ederse uygulama başlamadan (TG-0029 öncesi) değiştirilir.

| Konu | Seçilen | Alternatifler (neden seçilmedi) |
|---|---|---|
| Son bilinen konum (TG-0034) | Ayrı `fixKind` alanı (`fresh` / `last_known`) | `LocationSource`'a yeni değer: `ALTER TYPE` gerekir (kural 10), "nereden" ile "ne kadar taze" karışır. Fix yaşını sunucuda `X-Client-Time − capturedAt` ile hesaplamak: çevrimdışı taslakta yaş şişer |
| Alanlar arası çelişki (`device_gps` + izin yok, `deviceFix` + `device_gps`) | 400 `VALIDATION_FAILED` | Kabul edip bayraklamak: doğru çalışan bir istemci bu durumu üretemez. Reddetmek istemci hatasını erken gösterir. Saat dilimi ve offset uyuşmazlığı ise meşru olabilir (seyahat, DST), o yüzden kural 5 gereği sadece uyarı verir |
| Saat kayması ölçüm anı | Sadece taslak ilk oluşturulurken | Her istekte güncellemek: idempotent tekrar ilk ölçümü değiştirmemeli (kural 1). `submit` anında ölçmek: taslak sunucuda zaten var, ek bilgi getirmez |
| Uyarıların saklanması | Okuma anında türetilir (`timeWarnings`) | Bayrağı kolona yazmak: eşik değişince eski kayıtlar tutarsız kalır (kural 1) |
| `deviceTimezone` güncellemesi | Sadece oluşturmada | `PATCH` ile değiştirilebilir yapmak: cihazın gönderim anındaki dilimi tek anlamlı değerdir |
| Dosya zamanında offset yoksa | UTC kabul, offset NULL (proje kuralı) | Kanıtın cihaz offset'ini varsaymak: değer uydurmak olur (kural 9). Hiç saklamamak: reviewer'ın göreceği bilgi kaybolur |

### Çok perspektifli değerlendirme (özet)

| Mercek | Bulgu | Öneri / önlem | Etki |
|---|---|---|---|
| UX | Reviewer ham sayılarla (saniye, metre) karar vermek zorunda kalabilir | Reviewer ekranında "İddia / Ölçüm" sütunları ve `timeWarnings` için tek satır açıklama (web, admin-web var olduğunda) | Karar süresi kısalır. Yanlış yorum azalır |
| Güvenlik | `X-Client-Time` ve izin alanları istemci beyanıdır. Saldırgan başlığı sunucu saatine uydurup kaymayı gizleyebilir | Alanlar "ipucu" olarak etiketlenir, hiçbir karar tek başına bunlara dayanmaz. Bütünlük ve attestation (CAPTURE-INTEGRITY) ana kontrol olarak kalır | Yanlış güven duygusu oluşmaz |
| Risk / maliyet | Yeni bağımlılık yok (PostGIS, `Intl` mevcut). Migration ekleyici, geri alınabilir | – | Düşük |
| KVKK | `deviceFix` noktası saklansaydı ikinci bir konum verisi oluşurdu | Saklanmaz, sadece metre. Rakım ve yön toplanmaz. Liste özetine koordinat girmez | Veri minimizasyonu |
| İşletilebilirlik | Eşik yanlış ayarlanırsa her rapor uyarı alabilir | `CLOCK_SKEW_WARNING_SEC` config'te. Okuma anında hesaplandığı için değişiklik geriye dönük düzelir | Geri alma yeniden dağıtım gerektirmez |
| Performans | Ek yük: istek başına bir `ST_Distance` ve bir `Intl` doğrulaması | İhmal edilebilir. Liste sorguları değişmez | – |
| Bakım | İki benzer adlı sabit (`CLOCK_SKEW_MS`, `CLOCK_SKEW_WARNING_SEC`) | Bu dokümanda ayrımı yazılı. Kodda ad ve yorumla ayrılır | Karışıklık riski düşer |

### Kalan riskler

| Risk | Olasılık | Etki | Önlem | Kalan | Sahip |
|---|---|---|---|---|---|
| Sahte konum (GPX, emülatör, root) tespit edilemez | Orta | Yüksek | Bayraklar ipucudur. Reviewer ve çoklu ihbar korelasyonu. Attestation (hedef mimari) | Orta, **kabul edilen risk** (§4) | security |
| İstemci `X-Client-Time`'ı bilerek uydurur | Düşük | Düşük | Sunucu zamanları güvenilir referans kalır (`createdAt`, `uploadedAt`) | Düşük | backend-core |
| Offset'siz dosya zamanı yanlış karşılaştırılır | Orta | Orta | §6.4 kural 3. Karşılaştırma offset NULL iken yapılmaz veya ±14 saat belirsizlikle yapılır | Düşük | backend-platform (TG-0031) |
| §7 tablosunda yanlış tag veya anahtar | Düşük | Orta | Doğrulama durumu yazılı. TG-0031 kütüphaneyle ve C2PA işi spesifikasyonla doğrular | Düşük | architect |
| Mobil, API'den önce yayınlanır, yeni alanlar 400 alır | Düşük | Yüksek | Dağıtım sırası: önce API, sonra mobil (kural 10) | Düşük | devops, mobile |

**Açık öneri (Faz 6 kapsamı dışı):** Kanıt düzeyinde `metadataCapturedAt` ile `capturedAt` farkı büyükse kanıta da uyarı eklenebilir (ör. `EvidenceResponseDto.timeWarnings`). Önce TG-0031 verisiyle gerçek fark dağılımı ölçülmeli.
