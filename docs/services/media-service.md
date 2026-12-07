# media-service

> **Sahip agent:** Backend-Platform · **DB:** `media_db` · **Port:** 3000 · **Route:** `/api/v1/devices/*`, `/api/v1/capture-sessions`, `/api/v1/reports/{id}/evidence*`, `/api/v1/evidence/*`, `/api/v1/admin/evidence/*`

## Sorumluluk

- Kanıt yükleme izni (imzalı PUT URL), yükleme sonrası doğrulama (boyut, MIME, SHA-256).
- Kanıt metadata'sı: kaynak (`in_app_capture` / `gallery_import`), çekim zamanı, `derived_of` (bulanık türev).
- İndirme yetkisi: Varsayılan olarak **bulanık türev** verilir. Orijinale sadece gerekçeyle ve audit log'a yazılarak erişilir.
- Saklama süresi dolan dosyaların silinmesi (zamanlanmış iş).

**Yapmadıkları:** Görüntü işlemez (media-worker ve ai-service), rapor durumunu değiştirmez.

## Teknoloji

| Alan | Seçim |
|---|---|
| Framework | NestJS 11, Prisma 6 |
| S3 | `@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner` (SeaweedFS ve DO Spaces uyumlu) |
| Dosya tipi kontrolü | `file-type` (magic byte). Worker tarafında `ffprobe` ile ikinci kontrol |
| Zamanlanmış iş | `@nestjs/schedule` (saklama süresi temizliği) |
| Şifreleme | Orijinaller için SSE-C (müşteri anahtarı, KMS / Vault'tan) veya uygulama katmanında AES-256-GCM |
| Diğer | Auth, outbox, log ve OTel: `packages/nest-common` |

## İmajlar

| Amaç | İmaj |
|---|---|
| Build / Runtime | report-service ile aynı desen (`node:22-bookworm-slim` → distroless nonroot) |
| Yayın | `ghcr.io/<org>/trafik-gozu/media-service:<git-sha>` |
| Bağımlılık | `postgres`, `rabbitmq`, `seaweedfs` (prod'da S3), `keycloak` |

## Kanıt bütünlüğü (device-trust modülü)

Tüm tasarım: [security/CAPTURE-INTEGRITY.md](../security/CAPTURE-INTEGRITY.md). Bu servis L1-L6 katmanlarının sunucu tarafını uygular: cihaz kaydı ve attestation doğrulama, çekim oturumu ve nonce, C2PA imza doğrulama, bağlı yükleme, kopya kontrolü. **Galeri importu yoktur.** İmzasız veya attestation'sız yüklemeye bilet verilmez.

Ek tablolar: `capture_devices` (user_id, platform, public_key, key_id, trust_level, attestation_meta, assertion_counter, revoked_at), `capture_sessions` (nonce, device_id, user_id, expires_at, used_at), `evidence.integrity_level`, `evidence.integrity_flags`, `evidence.c2pa_manifest` (jsonb), `evidence.phash`.

Ek kütüphaneler: `c2pa-node` (manifest doğrulama), Apple App Attest doğrulayıcı, Google Play Integrity API client, Android key attestation zincir doğrulayıcı. **Bu kod security agent incelemesinden geçmeden merge edilmez.**

## API (dış, `/api/v1`)

| Method | Path | Rol | Açıklama |
|---|---|---|---|
| GET | `/devices/challenge` | CITIZEN+ | Cihaz kaydı için tek kullanımlık challenge (5 dk) |
| POST | `/devices/register` | CITIZEN+ | `{platform, keyId/publicKey, attestation, integrityToken}` → `{deviceId, trustLevel}`. `untrusted` ise çekim yapılamaz |
| POST | `/capture-sessions` | CITIZEN+ | Kamera açılırken çağrılır. `{deviceId, assertion\|integrityToken}` → `{sessionId, nonce, expiresAt}` (10 dk, tek kullanım) |
| POST | `/reports/{id}/evidence/uploads` | rapor sahibi | Body: `{sessionId, kind, mimeType, sizeBytes, sha256, capturedAt, manifestSignature, assertion}`. L6 kontrolleri geçerse `{evidenceId, putUrl, headers (x-amz-checksum-sha256 dahil), expiresAt}` (10 dk, tek kullanım) |
| POST | `/reports/{id}/evidence/{eid}/complete` | rapor sahibi | Dosyadan C2PA manifesti okunur ve tam doğrulanır: hash, imza = cihaz anahtarı, nonce, zaman penceresi. Ardından kopya kontrolü → `evidence.uploaded` veya `integrity.rejected` |
| GET | `/reports/{id}/evidence` | rapor sahibi | Kanıt listesi + durum (`uploaded`, `processing`, `ready`, `rejected`) |
| GET | `/evidence/{eid}/download-url` | sahibi / REVIEWER | Bulanık türev için kısa ömürlü GET URL (5 dk) |
| POST | `/admin/evidence/{eid}/original` | REVIEWER, ADMIN | Orijinal dosya (hedef tasarım, **taslak: TG-0036/TG-0035**). Gövde `{reasonCode, reasonNote?}`: `reasonCode` sabit enum, `reasonNote` isteğe bağlı kısa metin (≤200). **Gerekçe query string'e ve URL'ye konmaz** (access log, proxy ve tarayıcı geçmişinde kalır). `original_access_log` + `audit.recorded` yazılır, audit'e kod yazılır. Eksik veya geçersiz kod → 400 `VALIDATION_FAILED` |
| POST | `/admin/teaching/uploads` | ANNOTATOR, ADMIN | Öğretme medyası veya ses için imzalı URL (`teaching/` bucket'ı, rapora bağlı değil) |
| POST | `/admin/teaching/uploads/{eid}/complete` | ANNOTATOR, ADMIN | Hash doğrulama → `evidence.uploaded` (`purpose: teaching`) |

### Limitler

| Tür | Kabul edilen MIME | Max boyut | Max süre |
|---|---|---|---|
| Resim | image/jpeg, image/heic, image/png | 25 MB | - |
| Video | video/mp4, video/quicktime | 200 MB | 60 sn |
| Ses (admin) | audio/m4a, audio/mpeg | 20 MB | 5 dk |

### Dosya metadata zamanı (TG-0031, ftm monoliti: `services/api/src/modules/evidence/file-time.ts`)

Doğrulanmış orijinalin (SHA-256 eşleştikten sonra) **kendi iddia ettiği** çekim zamanı sunucuda okunur. Kaynak: `docs/location/gps-and-time.md` §6.4.

| Biçim | Kaynak | Sonuç |
|---|---|---|
| JPEG | Exif IFD `DateTimeOriginal` (0x9003) + `OffsetTimeOriginal` (0x9011) + isteğe bağlı `SubSecTimeOriginal` (0x9291) | `exif_original`. UTC = yerel saat − offset, offset dakika olarak. Offset yoksa değer UTC kabul edilir ve offset **NULL** kalır |
| MP4 / MOV | `moov/mvhd.creation_time` (1904 epoch'u, sürüm 0/1) | `quicktime_mvhd`, offset her zaman NULL. `0` = ayarlanmamış → `none` |
| PNG / WebP / HEIC | okunmaz | `null` (incelenmedi) |

- `DateTime` (0x0132, değiştirme zamanı) ve `DateTimeDigitized` **yedek olarak kullanılmaz**: `DateTimeOriginal` yoksa `none`.
- Bozuk veya okunamayan metadata kanıtı **reddetmez**: sonuç `none`. Ham metadata log'a yazılmaz.
- Değer sadece dosyanın iddiasıdır. Offset NULL iken ±14 saatlik belirsizlik vardır; karşılaştırma yapan kod bunu hesaba katmalı veya atlamalıdır.
- API: `EvidenceVerifierService.verifyAndPromote()` sonucunda `fileTime: { capturedAt, utcOffsetMinutes, source } | null`. DB'ye yazım ve API alanları (`metadataCapturedAt`, `metadataCapturedUtcOffsetMinutes`, `metadataTimeSource`) `reports` modülündedir (TG-0029/TG-0037).

### Log maskeleme (TG-0031, `services/api/src/modules/common/logging/redact.ts`)

Ham koordinat log, trace ve hata raporuna yazılmaz (Faz 6 kural 7). İki katman:
1. Yapısal alanlar: pino `redact` yolları `latitude`, `longitude`, `deviceFix` (en fazla 3 seviye derinlik).
2. Metin içindeki koordinatlar: `err` serializer'ı (mesaj, stack, Prisma `meta`) ve `req.url` taranır. Örnek: `tg_point()` hatası `coordinates out of range: longitude % latitude %` → değerler `[REDACTED]`. WKT `POINT(x y)` → `POINT([REDACTED])`.

Sınır: Sadece pino üzerinden yazılan log'lar kapsanır. `console.log` veya OTel span attribute'larına elle koordinat yazmak yine yasaktır. Kaynakta kapatma (DB fonksiyon mesajı): TG-0038.

## İç API

| Method | Path | Çağıran | Açıklama |
|---|---|---|---|
| GET | `/internal/evidence/{eid}` | ai-service, dataset | Metadata + iç okuma URL'i |
| POST | `/internal/evidence/{eid}/derivatives` | media-worker | Türev kaydı (thumbnail, blurred, frames) |

## Event'ler

| Yayınlar | Dinler |
|---|---|
| `evidence.uploaded`, `audit.recorded` | `evidence.processed` (durumu `ready` yapar), `user.deletion_requested` |

## S3 düzeni

```
evidence-raw/      {reportId}/{evidenceId}/original.<ext>      (şifreli, public erişim yok)
evidence-derived/  {reportId}/{evidenceId}/blurred.<ext>
                   {reportId}/{evidenceId}/thumb.jpg
                   {reportId}/{evidenceId}/frames/{n}.jpg
teaching/          {exampleId}/...                              (dataset-service adına)
```

**Önemli:** İmzalı URL telefonda açılır, bu yüzden S3 adresi telefonun erişebileceği bir adres olmalı. `S3_PUBLIC_ENDPOINT` (ör. `https://s3.<domain>` veya lokalde `http://192.168.x.x:8333`) ile `S3_INTERNAL_ENDPOINT` (`http://seaweedfs:8333`) ayrı tanımlanır. URL imzalanırken public endpoint kullanılır.

## Ortam değişkenleri

`DATABASE_URL`, `RABBITMQ_URL`, `S3_INTERNAL_ENDPOINT`, `S3_PUBLIC_ENDPOINT`, `S3_ACCESS_KEY/SECRET`, `S3_REGION`, `BUCKET_RAW`, `BUCKET_DERIVED`, `ORIGINAL_ENCRYPTION_KEY_REF`, `RETENTION_DAYS_RAW`, `OIDC_*`

## Bitti tanımı

- [ ] Yanlış hash, büyük dosya, yanlış MIME ve süresi geçmiş URL için negatif testler
- [ ] Orijinal erişiminde audit kaydının yazıldığı doğrulanmış
- [ ] Bucket'larda public erişim olmadığı test edilmiş
- [ ] SonarQube gate yeşil, Trivy temiz
