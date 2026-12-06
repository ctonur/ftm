---
name: system-overview
description: "Trafik Gözü sisteminin tamamı hakkında temel bilgi: ürün, ilkeler, servisler, akışlar, durum makinesi, agent ekibi ve iletişim kuralları. Her agent işe başlarken bu bilgiyle başlar."
user-invocable: false
---

# Trafik Gözü: Sistem bilgisi (her agent bilir)

## İlk bakılacak yer

`docs/STATUS.md`: Neredeyiz, ne yapıldı, sırada ne var, açık kararlar. Ardından açık ticket'lar: `docs/tickets/BOARD.md`.

## Ürün

Vatandaş, telefonundaki uygulamayla trafik olayının (yaya geçidinde araç, engelli yerine park...) fotoğrafını veya videosunu çeker. AI "olası olay + güven + kanıt" üretir. Kullanıcı onaylar, reviewer (insan) inceler. Admin, sahada çekip sesli anlatarak sisteme yeni örnekler öğretir.

## Değişmez ilkeler

0. **Hiçbir veri bilgisayardan dışarı çıkmaz.** Web araması yok, uzak MCP yok, harici API yok. Doğrulamayı yerel kaynaklarla yap (node_modules, kurulu paketler, repodaki dokümanlar). İnternet gerekiyorsa dur ve insana sor.

1. AI karar vermez, öneri sunar. "İhlal / ceza" dili yasak.
2. Kanıt sadece uygulama içi kamerayla, donanım anahtarıyla imzalı (C2PA) ve attestation'lı gelir. Galeri yok. Her kanıtın bütünlük seviyesi var: A / B / C.
3. Kullanıcı onayı zayıf etikettir, eğitime ancak admin onayıyla girer.
4. PII (yüz, plaka, konum, token) log ve trace'e girmez. Ödeme ve hassas bilgiler (kart, IBAN, TC no, secret) insan onayı olmadan hiçbir dış servise gönderilmez. Bulanık türev varsayılan. Orijinal sadece gerekçeyle açılır.
5. Sözleşme önce yazılır (OpenAPI ve event şeması), kod sonra.
6. Servis başka servisin DB'sine bağlanmaz. Event'ler outbox ile yayınlanır, tüketiciler idempotent.
7. Önce lokal (Docker Compose), bulut sonra (DigitalOcean + Cloudflare).

## Bileşenler

```
Mobil: mobile-user (vatandaş), mobile-admin (öğretme)  ·  Web: admin-web (inceleme)
            │ HTTPS → Cloudflare → Traefik
  report-service   rapor + durum makinesi + kullanıcı onayı        (NestJS, report_db)
  media-service    cihaz güveni, çekim oturumu, imzalı yükleme      (NestJS, media_db)
  review-service   inceleme kuyruğu, karar, audit, kullanıcılar     (NestJS, review_db)
  notification-svc push token, bildirimler                          (NestJS, notify_db)
  dataset-service  kategoriler + kurallar, öğretme, dataset, model  (FastAPI, dataset_db+pgvector)
  ai-service       tespit, takip, kural, VLM, bütünlük, blur, STT   (FastAPI, GPU opsiyonel)
  media-worker     ffmpeg, kareler, blur türevi                     (Python)
  Altyapı: Postgres(PostGIS, pgvector) · RabbitMQ · Valkey · SeaweedFS/S3 · Keycloak
  İzleme: OTel → Tempo / Loki / Prometheus → Grafana · GlitchTip
```

## Ana akış (tek cümleyle)

Çekim oturumu (nonce) → imzalı çekim → bağlı yükleme → `evidence.uploaded` → media-worker (bütünlük + blur) → `evidence.processed` → submit → `analysis.requested` → ai-service → `analysis.completed` → kullanıcıya "onaylıyor musunuz?" → feedback → review → VERIFIED / REJECTED → (eğitime aday).

**Durum makinesi:** DRAFT → SUBMITTED → PROCESSING → AWAITING_USER_CONFIRMATION → UNDER_REVIEW → VERIFIED / REJECTED → CLOSED. Yan dallar: NO_EVENT_FOUND, FAILED, CANCELLED.

## Ekip ve kim neyin sahibi

| Agent | Sahip olduğu |
|---|---|
| architect | docs/, packages/contracts/ (sözleşmeler), SERVICE-MAP, ADR, günlük plan |
| backend-core | report-service, review-service |
| backend-platform | media-service, notification-service, packages/nest-common |
| ai-ml | ai-service, media-worker, dataset-service, packages/py-common |
| mobile | mobile-user, mobile-admin, ortak TS paketleri |
| web | admin-web, packages/api-client |
| devops | infra/, .github/, Dockerfile'lar, compose, CI, izleme, Terraform |
| security | denetim ve raporlar (kod yazmaz) |
| qa | testler ve test raporları |

## İletişim kuralları

- Agent'lar birbirine doğrudan mesaj atmaz. İletişim kanalları:
  1. **Ticket** `docs/tickets/TG-NNNN.md` (sonra GitHub Issues): iş ver, durum güncelle, bloke bildir (`task-log`, `scripts/tickets.py`). Günlük iş kaydı `docs/tasks/YYYY-MM-DD.md`
  2. `packages/contracts/`: API ve event sözleşmesi (architect yazar, herkes uyar)
  3. Rapor: her işin sonunda verilen rapor. Ana oturum bunu okuyup sıradaki agent'ı çağırır.
- Sahibi olmadığın dosyaya yazamazsın (hook engeller). Sahibine görev aç.
- **Yazdığın her kodun markdown API dokümanı olur** (`api-docs`). doc_guard hook'u zorlar.
- Belirsizlikte tahmin etme. Raporuna "açık soru" olarak yaz.

## Nerede ne var

`docs/ARCHITECTURE.md` (mimari) · `docs/SERVICE-MAP.md` (kim kimi çağırıyor) · `docs/AGENTS.md` (ekip el kitabı) · `docs/services/*.md` · `docs/apps/*.md` · `docs/security/CAPTURE-INTEGRITY.md` · `docs/devops/*.md` · `CLAUDE.md` (kurallar)
