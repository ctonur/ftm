# review-service

> **Sahip agent:** Backend-Core · **DB:** `review_db` · **Port:** 3000 · **Route:** `/api/v1/admin/reports*`, `/api/v1/admin/review-queue`, `/api/v1/admin/audit-logs`, `/api/v1/admin/users*`, `/api/v1/admin/settings`, `/api/v1/admin/metrics`

## Sorumluluk

- **İnceleme kuyruğu:** Öncelik puanı hesaplanır (AI ile kullanıcı çelişkisi, düşük güven, rastgele kalite örneklemi).
- **Reviewer kararları:** VERIFIED veya REJECTED, not ve etiket kalitesi. Karar report-service'e komut olarak gönderilir.
- **Audit log deposu:** Tüm servislerden gelen `audit.recorded` event'lerini append-only saklar.
- **Kullanıcı yönetimi:** Keycloak Admin REST API üzerinden yapılır (rol atama, devre dışı bırakma).
- Sistem ayarları ve metrikler.

## Teknoloji

| Alan | Seçim |
|---|---|
| Framework | NestJS 11, Prisma 6 |
| Keycloak | `@keycloak/keycloak-admin-client` (service account, sadece `manage-users` yetkisi) |
| Read model | `report.submitted`, `report.status_changed` ve `feedback.received` event'lerinden oluşturulan `report_view` tablosu |
| Audit | `audit_logs` tablosu. DB kullanıcısının bu tabloda sadece `INSERT` ve `SELECT` yetkisi vardır (UPDATE ve DELETE yok) |
| Diğer | `packages/nest-common` |

## İmajlar

| Amaç | İmaj |
|---|---|
| Build / Runtime | `node:22-bookworm-slim` → `gcr.io/distroless/nodejs22-debian12:nonroot` |
| Yayın | `ghcr.io/<org>/trafik-gozu/review-service:<git-sha>` |
| Bağımlılık | `postgres`, `rabbitmq`, `keycloak`, `report-service` (iç API) |

## API (dış, `/api/v1/admin`)

| Method | Path | Rol | Açıklama |
|---|---|---|---|
| GET | `/reports` | REVIEWER, ADMIN | Filtre: durum, kategori, tarih, bölge, ID |
| GET | `/review-queue` | REVIEWER | Öncelik sırasına göre. `reason` filtresi: `conflict`, `low_confidence`, `random_sample`, `failed` |
| POST | `/review-queue/{itemId}/claim` | REVIEWER | Kaydı üstlen (aynı kaydı 2 reviewer incelemesin diye, 15 dk kilit) |
| GET | `/reports/{id}` | REVIEWER | Detay + AI analizleri + kanıt (report-service iç API'si üzerinden birleştirilir) |
| GET | `/review-reasons?category=...` | REVIEWER | Kategoriye göre hazır sebep etiketleri (dataset-service'ten gelen sürümlü liste, cache'li) |
| POST | `/reports/{id}/review` | REVIEWER | `{verdict: VERIFIED\|REJECTED, reasonCode, correctedCategory?, labelQuality: good\|ambiguous\|bad, trainingCandidate: bool, note?}`. **`reasonCode` zorunlu**, serbest metin (`note`) opsiyonel. Etiketler: `docs/EVENT-TAXONOMY.md` |
| PATCH | `/reports/{id}/status` | ADMIN | Kurallara bağlı manuel geçiş (ör. FAILED → yeniden analiz) |
| GET | `/audit-logs` | ADMIN | Sadece okuma. Filtre: aktör, eylem, hedef, tarih |
| GET / PATCH | `/users`, `/users/{id}` | ADMIN | Listeleme, rol atama, devre dışı bırakma |
| GET / PATCH | `/settings` | ADMIN | Ör. `externalAiEnabled`, `vlmEnabled`, `retentionDays` |
| GET | `/metrics` | ADMIN | Günlük rapor sayısı, onay ve ret oranları, ortalama inceleme süresi, kategori bazında AI precision |

## Öncelik puanı

Puan, aşağıdaki ağırlıkların toplamıdır:

```
priority = 40·conflict(AI ↔ kullanıcı)
         + 30·(1 − confidence)
         + 20·integrity_penalty   (A=0, B=0.5, C=1; bkz. security/CAPTURE-INTEGRITY.md)
         + 10·age_hours/24
```

**Rastgele örneklem:** VERIFIED olan kayıtların %5'i ikinci bir reviewer'a gider. Böylece reviewer'lar arası uyum ölçülür.

## Event'ler

| Yayınlar | Dinler |
|---|---|
| `review.decided`, `audit.recorded` | `report.submitted`, `report.status_changed`, `feedback.received`, `audit.recorded` (tümü) |

## Bitti tanımı

- [ ] Claim kilidi yarış koşulu testi (2 reviewer aynı anda claim ederse)
- [ ] `audit_logs` üzerinde UPDATE ve DELETE'in DB seviyesinde reddedildiği test edilmiş
- [ ] Rol matrisi testi (CITIZEN → 403)
- [ ] SonarQube gate yeşil
