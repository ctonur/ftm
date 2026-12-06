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
| GET | `/admin/evidence/{eid}/original?reason=...` | REVIEWER, ADMIN | Orijinal dosya. `reason` en az 10 karakter. `original_access_log` + `audit.recorded` yazılır |
| POST | `/admin/teaching/uploads` | ANNOTATOR, ADMIN | Öğretme medyası veya ses için imzalı URL (`teaching/` bucket'ı, rapora bağlı değil) |
| POST | `/admin/teaching/uploads/{eid}/complete` | ANNOTATOR, ADMIN | Hash doğrulama → `evidence.uploaded` (`purpose: teaching`) |

### Limitler

| Tür | Kabul edilen MIME | Max boyut | Max süre |
|---|---|---|---|
| Resim | image/jpeg, image/heic, image/png | 25 MB | - |
| Video | video/mp4, video/quicktime | 200 MB | 60 sn |
| Ses (admin) | audio/m4a, audio/mpeg | 20 MB | 5 dk |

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
