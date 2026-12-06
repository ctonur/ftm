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
