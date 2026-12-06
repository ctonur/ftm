---
name: api-contract
description: "API veya event sözleşmesi ekleme/değiştirme prosedürü (contract-first). Yeni endpoint, alan, event ya da servisler arası çağrı eklerken veya bir servisin API'sinin nasıl çalıştığını belgelerken kullan."
when_to_use: "Endpoint ekle, endpoint değiştir, yeni event, OpenAPI güncelle, api-client üret, breaking change, servis API dokümanı."
---

# Sözleşme önce (contract-first)

Sözleşmenin tek kaynağı `packages/contracts/`. Kod sözleşmeye uyar, tersi değil.

```
packages/contracts/
├── openapi/<servis>.yaml          # report, media, review, notification, dataset, ai (internal)
├── events/<event-type>.schema.json # JSON Schema (draft 2020-12), CloudEvents zarfının data alanı
├── asyncapi.yaml                   # event kanalları ve hangi servis yayınlar/tüketir
└── CHANGELOG.md
```

## Adımlar

1. **Sahip kontrolü:** Sözleşme dosyaları architect'e aittir. Architect değilsen günün görev dosyasına `architect` için görev aç (`task-log`) ve sözleşme gelene kadar endpoint kodlama.
2. **Tasarım kuralları** (her endpoint):
   - Yol `/api/v1/...`, isimler çoğul ve kebab-case. Admin uçları `/api/v1/admin/...`, iç uçlar `/internal/...` (dışarı açılmaz).
   - Hatalar `application/problem+json` (RFC 9457) ve ortak `Problem` şeması.
   - POST'larda `Idempotency-Key` header'ı. Listelerde cursor pagination (`cursor`, `limit`, yanıtta `nextCursor`).
   - `security` alanı ve rol bilgisi (`x-roles: [REVIEWER]`) her operasyonda var.
   - `operationId` benzersiz ve camelCase (client üretimi buna dayanır).
   - Örnek (`example`) her şemada var.
3. **Event ekliyorsan:** `events/<type>.schema.json` + `asyncapi.yaml` güncellenir. Zarf: `{id,type,source,time,subject,correlationId,schemaVersion,data}`. Kırıcı değişiklikte `schemaVersion` artar, tüketiciler iki sürümü bir süre birlikte destekler.
4. **Doğrula:**
   ```bash
   npx @stoplight/spectral-cli lint packages/contracts/openapi/<servis>.yaml
   oasdiff breaking <(git show HEAD:packages/contracts/openapi/<servis>.yaml) packages/contracts/openapi/<servis>.yaml
   ```
   Breaking change varsa PR'a `breaking-change-approved` etiketi gerekir; insan onayı olmadan yapma.
5. **Haritayı güncelle:** Yeni senkron çağrı veya event → `docs/SERVICE-MAP.md` (tablo + mermaid + event matrisi).
6. **Client'ı üret:** `pnpm --filter @tg/api-client generate` (web agent'ının scripti).
7. **Servis dokümanını güncelle:** `docs/services/<servis>.md` içindeki API tablosu. "Nasıl çalışır" bölümünde her önemli endpoint için kısa akış yazılır:

   ```markdown
   ### POST /reports/{id}/submit — nasıl çalışır
   1. JWT'den kullanıcı alınır, rapor sahipliği kontrol edilir (değilse 404).
   2. Ön koşullar: en az 1 `ready` kanıt + konum. Değilse 422 problem+json.
   3. Transaction: durum DRAFT→SUBMITTED, status_history, outbox(`report.submitted`).
   4. Tüm kanıtlar processed ise ayrıca PROCESSING + outbox(`analysis.requested`).
   5. Yanıt 202 + güncel rapor.
   Çağırdığı: yok (senkron). Yayınladığı: report.submitted, analysis.requested.
   ```
8. **CHANGELOG:** `packages/contracts/CHANGELOG.md`'ye tarihli satır.

## Kod tarafında uyum

- NestJS: `@nestjs/swagger` dekoratörleri sözleşmeyle aynı `operationId` ve şemaları üretmeli. `daily-sync` sapmayı yakalar.
- FastAPI: Pydantic modelleri ve `operation_id` sözleşmeyle aynı.
