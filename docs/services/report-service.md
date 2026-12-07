# report-service

> **Sahip agent:** Backend-Core · **DB:** `report_db` · **Port:** 3000 · **Route:** `/api/v1/reports*`, `/api/v1/users/me`, `/api/v1/consents`

## Sorumluluk

- Vatandaş raporlarının yaşam döngüsü ve **durum makinesinin tek sahibi**.
- Kullanıcı profili (Keycloak `sub`'a bağlı ince bir profil) ve KVKK rızaları.
- Analiz orkestrasyonu: Kanıtlar hazır olunca `analysis.requested` yayınlar, sonucu `analysis_runs` tablosuna yazar.
- Kullanıcı geri bildirimi (confirm / reject / correct).

**Yapmadıkları:** Dosya saklamaz (media-service), push göndermez (notification-service), inceleme kararı vermez (review-service).

## Teknoloji

| Alan | Seçim |
|---|---|
| Runtime | Node.js 22 LTS, TypeScript (strict) |
| Framework | NestJS 11, `@nestjs/swagger` (OpenAPI üretimi) |
| ORM | Prisma 6 + PostGIS için `$queryRaw` (geography alanları) |
| Doğrulama | `class-validator` + `class-transformer` (DTO), Zod (event şemaları) |
| Auth | `@nestjs/passport` + `passport-jwt` + `jwks-rsa` (Keycloak JWKS) |
| Mesajlaşma | `packages/nest-common`: outbox relay + `amqplib` (publisher confirm) |
| Durum makinesi | Saf TS sınıfı `ReportStateMachine` (izinli geçiş tablosu + guard'lar) |
| Gözlemlenebilirlik | `nestjs-pino` (JSON log, PII redaction), OpenTelemetry SDK |
| Test | Jest, Supertest, Testcontainers (Postgres + RabbitMQ) |

## İmajlar

| Amaç | İmaj |
|---|---|
| Build | `node:22-bookworm-slim` (pnpm, `prisma generate`) |
| Runtime | `gcr.io/distroless/nodejs22-debian12:nonroot`. *Prisma'nın OpenSSL gereksinimi Faz 0'da doğrulanacak. Uyumsuzsa `node:22-bookworm-slim` + `USER node` kullanılır* |
| Yayın | `ghcr.io/<org>/trafik-gozu/report-service:<git-sha>` |
| Bağımlılık | `postgres`, `rabbitmq`, `keycloak` (JWKS) |

## API (dış, `/api/v1`)

| Method | Path | Rol | Açıklama |
|---|---|---|---|
| GET | `/users/me` | CITIZEN+ | Profil |
| DELETE | `/users/me` | CITIZEN | Hesap ve veri silme talebi → `user.deletion_requested` |
| POST | `/consents` | CITIZEN | Aydınlatma metni ve açık rıza (versiyonlu) |
| POST | `/reports` | CITIZEN | Rapor oluştur (DRAFT) |
| GET | `/reports` | CITIZEN | Raporlarım (cursor pagination, `status` filtresi) |
| GET | `/reports/{id}` | sahibi | Detay, durum, AI özeti, kanıt referansları |
| PATCH | `/reports/{id}` | sahibi | Taslağı güncelle veya iptal et (sadece DRAFT) |
| PUT | `/reports/{id}/location` | sahibi | Konum: lat, lng, accuracy, kaynak (`device` / `manual`) |
| POST | `/reports/{id}/submit` | sahibi | DRAFT → SUBMITTED (en az 1 kanıt ve konum şart) |
| GET | `/reports/{id}/timeline` | sahibi | Durum geçmişi |
| POST | `/reports/{id}/feedback` | sahibi | `{decision: confirm\|reject\|correct, correctedCategory?, comment?}` |
| GET | `/health/live`, `/health/ready` | - | Health check (dışarı açık değil) |

### Faz 6 (GPS ve zaman) alanları — `POST /reports` nasıl çalışır

Bugünkü uygulama modüler monolittir (`services/api`, `ReportsController`/`ReportsService`). Sözleşme taslağı: `docs/api/drafts/phase-6-gps-time.overlay.json`, alan sözlüğü: `docs/location/gps-and-time.md` §6.

1. `Idempotency-Key` (zorunlu UUID) ve isteğe bağlı `X-Client-Time` (cihaz saati, offset'li ISO-8601, gönderim anında üretilir) okunur. Bozuk veya offset'siz `X-Client-Time` → 400 `VALIDATION_FAILED` (`field: "X-Client-Time"`). Başlık yoksa `clockSkewSec` NULL kalır.
2. Gövde doğrulanır: koordinatlar (`latitude` −90…90, `longitude` −180…180; aralık dışı, metin, NaN → 400 `VALIDATION_FAILED`), `permissionStatus`, `permissionAccuracy`, `fixKind`, `deviceFix`, `deviceTimezone` (IANA deseni + sunucunun `Intl` verisi).
3. Alanlar arası kurallar (aksi 400): `source=device_gps` iken `permissionStatus` sadece `granted`. `permissionAccuracy` ancak `granted` iken `precise`/`approximate` olabilir. `fixKind` sadece `device_gps` ile. `deviceFix` sadece `manual` ile.
4. Aynı `Idempotency-Key` varsa mevcut rapor döner (200). **`clockSkewSec`, `deviceTimezone` ve izin alanları bu durumda değişmez, karşılaştırmaya da girmez.**
5. Yeni taslak: tek transaction'da konum + rapor + durum geçmişi + kanıt kayıtları + audit. `clockSkewSec = round((X-Client-Time − sunucu alım anı) / 1 sn)` (pozitif = cihaz saati ileride, ±10 yıla sabitlenir). Manuel konumda `deviceFix` ile manuel nokta arasındaki mesafe aynı SQL ifadesinde hesaplanıp `device_fix_distance_m`'ye yazılır, **cihaz noktasının kendisi hiçbir yere yazılmaz.**
6. Yanıt 201 (veya tekrarda 200). Detayda `deviceTimezone`, `clockSkewSec`, `timeWarnings` (`clock_skew`, `timezone_offset_mismatch`; her zaman var, okuma anında türetilir, eşik `CLOCK_SKEW_WARNING_SEC`, varsayılan 300 sn) ve konumda `permissionStatus`, `permissionAccuracy`, `fixKind`, `deviceFixDistanceM` bulunur. Liste özetine hiçbiri eklenmez.
Hatalar: 400, 401, 403, 409 (`IDEMPOTENCY_CONFLICT`). `PATCH /reports/{id}` `deviceTimezone` kabul etmez (400); `location` gönderilirse aynı kurallar işler ve `deviceFix` yoksa mesafe NULL olur.

**Ortam değişkeni (isteğe bağlı):** `CLOCK_SKEW_WARNING_SEC` (varsayılan `300`, sadece `timeWarnings` hesabında; `CLOCK_SKEW_MS` = gelecek zamana 5 dk tolerans ile karıştırılmaz).

**Yakınlık sorgusu (iç):** `LocationsRepository.findNear(lat, lng, radiusM, limit?)` — `ST_DWithin` + GiST `locations_point_idx`, sadece `{id, distanceM}` döner. Henüz bir endpoint'e bağlı değil.

## İç API (`/internal`, servis JWT'si)

| Method | Path | Çağıran | Açıklama |
|---|---|---|---|
| POST | `/internal/reports/{id}/transitions` | review-service | `{to: VERIFIED\|REJECTED\|CLOSED, reason, actorId}` |
| GET | `/internal/reports/{id}` | review, dataset | Tam detay (admin görünümü için) |
| POST | `/internal/reports/{id}/reanalyze` | review-service | FAILED → PROCESSING |

## Event'ler

| Yayınlar | Dinler |
|---|---|
| `report.submitted`, `report.status_changed`, `analysis.requested`, `feedback.received`, `audit.recorded` | `evidence.uploaded`, `evidence.processed`, `analysis.completed`, `analysis.failed`, `review.decided`, `category.published` |

## Ortak kurallar

- Hatalar RFC 9457 (`application/problem+json`) formatında döner.
- Tüm POST isteklerinde `Idempotency-Key` header'ı zorunlu. Anahtar Valkey'de 24 saat tutulur.
- `X-Correlation-ID` header'ı alınır, yoksa üretilir. Log'a ve event'e taşınır.
- Kullanıcı kimliği **sadece** JWT `sub` alanından alınır. Body'deki userId yok sayılır.
- Sahiplik kontrolü: Kullanıcı sadece kendi raporunu görebilir. Başkasının raporu istenirse `404` döner (varlığı ifşa edilmez).

## Ortam değişkenleri

`DATABASE_URL`, `RABBITMQ_URL`, `VALKEY_URL`, `OIDC_ISSUER`, `OIDC_AUDIENCE`, `SERVICE_CLIENT_ID/SECRET`, `OTEL_EXPORTER_OTLP_ENDPOINT`, `LOG_LEVEL`

## Bitti tanımı (Definition of Done)

- [ ] OpenAPI `packages/contracts/openapi/report.yaml` ile birebir uyumlu (CI'da oasdiff kontrolü)
- [ ] Durum makinesindeki her geçiş için unit test, izinsiz geçiş için negatif test
- [ ] Outbox + idempotent consumer için entegrasyon testi (Testcontainers)
- [ ] SonarQube quality gate yeşil (yeni kodda coverage ≥ %80)
- [ ] Health check'ler, non-root imaj, Trivy'de CRITICAL/HIGH bulgu yok
