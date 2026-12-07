# Ticket panosu

> Otomatik üretilir (`scripts/tickets.py board`). Elle düzenleme. Güncelleme: 2026-12-06

## Agent bazında

| Agent | todo | doing | review | blocked | done |
|---|---|---|---|---|---|
| architect | 6 | 0 | 0 | 1 | 2 |
| backend-core | 4 | 0 | 1 | 0 | 0 |
| backend-platform | 3 | 0 | 0 | 2 | 0 |
| ai-ml | 5 | 0 | 0 | 0 | 0 |
| mobile | 1 | 0 | 2 | 0 | 1 |
| web | 1 | 0 | 0 | 0 | 0 |
| devops | 4 | 0 | 0 | 0 | 2 |
| security | 2 | 0 | 0 | 0 | 0 |
| qa | 2 | 0 | 0 | 0 | 0 |
| insan | 1 | 0 | 0 | 0 | 2 |

## TODO (29)

| ID | Öncelik | Sahip | Başlık | Bağımlı | Hazır mı? | GitHub |
|---|---|---|---|---|---|---|
| [TG-0007](TG-0007.md) | P0 | architect | packages/contracts: 6 servis OpenAPI iskeleti + event JSON Schema + asyncapi.yaml | - | evet | - |
| [TG-0008](TG-0008.md) | P0 | backend-platform | packages/nest-common v0.1: JWT guard, problem+json, outbox, rabbit, pino, otel | TG-0005 | evet | - |
| [TG-0022](TG-0022.md) | P0 | architect | ADR uzlaştırma: ftm ADR 0001-0014 ↔ hedef mimari (adım adım ayrıştırma, galeri kaldırma, API üzerinden yükleme, durum eşlemesi, MinIO riski) | - | evet | - |
| [TG-0023](TG-0023.md) | P0 | backend-core | Durum makinesine AWAITING_USER_CONFIRMATION, NO_EVENT_FOUND, VERIFIED ekle (APPROVED_FOR_REVIEW eşlemesi, migration + rollback) | TG-0022 | bekliyor | - |
| [TG-0027](TG-0027.md) | P0 | ai-ml | İlk AI dilimi: ai-service iskeleti (FastAPI, RF-DETR hazır model + kural motoru, CPU) + compose'a ekleme | - | evet | - |
| [TG-0032](TG-0032.md) | P0 | qa | Faz 6 test matrisi: API integration + mobil + PostGIS (DST, saat dilimleri, saat kayması, geçersiz koordinat) | TG-0029, TG-0030, TG-0031, TG-0035 | bekliyor | - |
| [TG-0004](TG-0004.md) | P1 | insan | Claude Code yeniden başlat: workspace trust, MCP onayları, Hugging Face girişi | - | evet | - |
| [TG-0009](TG-0009.md) | P1 | ai-ml | packages/py-common v0.1: auth, outbox, consumer, structlog, otel (Python) | TG-0005 | evet | - |
| [TG-0010](TG-0010.md) | P1 | devops | CI: reusable workflow'lar, SonarQube, gitleaks/Semgrep/Trivy/Checkov | TG-0003, TG-0005 | evet | - |
| [TG-0011](TG-0011.md) | P1 | security | İlk threat model (STRIDE): docs/security/threat-model.md | - | evet | - |
| [TG-0012](TG-0012.md) | P1 | mobile | Kanıt imzası PoC: c2pa-swift / c2pa-android + donanım anahtarı + sunucu doğrulaması | - | evet | - |
| [TG-0014](TG-0014.md) | P1 | architect | ADR dosyaları: ARCHITECTURE.md'deki ADR-001..016'yı docs/adr/ altına ayrı dosyalar olarak yaz | - | evet | - |
| [TG-0015](TG-0015.md) | P1 | architect | UX ölçüm planı: huni event'leri, uygulama içi geri bildirim, reviewer verim metrikleri (KVKK uyumlu) | - | evet | - |
| [TG-0016](TG-0016.md) | P1 | security | Risk kaydı başlat: docs/security/risk-register.md (bilinen riskler + kalan skorlar) | - | evet | - |
| [TG-0019](TG-0019.md) | P1 | architect | Olay sözlüğü v0.1'i kesinleştir ve hukukçuya doğrulat (4 kategori, sebep etiketleri) | - | evet | - |
| [TG-0020](TG-0020.md) | P1 | ai-ml | Faz 1 eğitim verisi planı: CROSSWALK_OBSTRUCTION + DISABLED_PARKING için toplama ve etiketleme (CVAT, altın set ≥200) | - | evet | - |
| [TG-0024](TG-0024.md) | P1 | backend-core | POST /api/v1/reports/{id}/feedback (confirm/reject/correct) + timeline | TG-0023 | bekliyor | - |
| [TG-0026](TG-0026.md) | P1 | backend-platform | PUT .../evidence/{id}/content (API üzerinden yükleme) prod'da kapalı, sadece lokal geliştirmede açık | TG-0022 | bekliyor | - |
| [TG-0033](TG-0033.md) | P1 | devops | Faz 6: yerel harita tile sunucusu (compose, PMTiles/MBTiles), dış tile sunucusuna istek yok | - | evet | - |
| [TG-0036](TG-0036.md) | P1 | architect | TG-0035 için taslak delta: orijinal kanıt indirmede gerekçe kodu (docs/api/drafts/) + ADR-0011 notu | - | evet | - |
| [TG-0037](TG-0037.md) | P1 | backend-core | Faz 6: evidence finalize'da VerificationResult.fileTime değerini metadata_* kolonlarına yaz + EvidenceResponseDto alanları | TG-0029 | bekliyor | - |
| [TG-0039](TG-0039.md) | P1 | web | api-client: Faz 6 alanları (location.permissionStatus/permissionAccuracy/fixKind/deviceFix, deviceTimezone, yanıt alanları) + createReport için X-Client-Time | TG-0029 | bekliyor | - |
| [TG-0040](TG-0040.md) | P1 | backend-platform | Faz 6: API sürümü 0.6.0 -> 0.7.0 (version.ts, package.json) ve CLOCK_SKEW_WARNING_SEC env doğrulaması | TG-0029 | bekliyor | - |
| [TG-0041](TG-0041.md) | P1 | qa | Faz 6: TG-0029 entegrasyon testlerini services/api/test/ altına taşı (prisma/qa-handoff/) ve api.int-spec sürüm beklentisini güncelle | TG-0029 | bekliyor | - |
| [TG-0013](TG-0013.md) | P2 | devops | .mcp.json sürümlerini ve MCP Docker imajlarını pinle | - | evet | - |
| [TG-0017](TG-0017.md) | P2 | ai-ml | ALPR referans projesinden desenleri uygula: çok kareli plaka oylama, plateSource (real/unreadable), fast-alpr lisans kontrolü | - | evet | - |
| [TG-0021](TG-0021.md) | P2 | devops | scripts/gpu-on-demand.sh: GPU Droplet aç (snapshot+volume) → işle → destroy, unutulan GPU alarmı | - | evet | - |
| [TG-0038](TG-0038.md) | P2 | backend-core | tg_point() hata mesajı koordinat değeri içermesin (migration) | - | evet | - |
| [TG-0018](TG-0018.md) | P3 | ai-ml | Kural motoruna line_crossing (çizgi geçişi + yön) koşulu ve 'emniyet şeridi ihlali' olay tipi taslağı | - | evet | - |

## DOING (0)

_yok_

## REVIEW (3)

| ID | Öncelik | Sahip | Başlık | Bağımlı | Hazır mı? | GitHub |
|---|---|---|---|---|---|---|
| [TG-0029](TG-0029.md) | P0 | backend-core | Faz 6: migration + rollback (permissionStatus/Accuracy, deviceFixDistanceM, deviceTimezone, clockSkewSec, evidence metadata zaman kolonları), DTO, X-Client-Time, ST_DWithin repository | TG-0028 | evet | - |
| [TG-0030](TG-0030.md) | P0 | mobile | Faz 6 mobil: izin + hassasiyet, IANA saat dilimi, harita (MapProvider + yerel tile), manuel düzeltme, X-Client-Time, TG-0034 dahil | TG-0028, TG-0029, TG-0025 | bekliyor | - |
| [TG-0034](TG-0034.md) | P1 | mobile | Mobil: konum kaynağı her durumda 'device_gps' gönderiliyor (son bilinen konuma düşüldüğünde bile) | - | evet | - |

## BLOCKED (3)

| ID | Öncelik | Sahip | Başlık | Bağımlı | Hazır mı? | GitHub |
|---|---|---|---|---|---|---|
| [TG-0031](TG-0031.md) | P1 | backend-platform | Faz 6: sunucuda dosya metadata zamanı (EXIF/QuickTime), log redaction (koordinat + tg_point hata mesajı) | TG-0029, TG-0025 | bekliyor | - |
| [TG-0035](TG-0035.md) | P1 | backend-platform | Orijinal kanıt indirmede gerekçe zorunlu + audit (karar 7) | - | evet | - |
| [TG-0042](TG-0042.md) | P1 | architect | Faz 6: docs/api/openapi.json snapshot'ını 0.7.0 ile yenile, api-inventory ve drafts tablosunu güncelle | TG-0029 | bekliyor | - |

## DONE (7)

| ID | Öncelik | Sahip | Başlık | Bağımlı | Hazır mı? | GitHub |
|---|---|---|---|---|---|---|
| [TG-0001](TG-0001.md) | P0 | architect | Mimari v0.2, servis/uygulama dokümanları, SERVICE-MAP, OBSERVABILITY | - | - | - |
| [TG-0002](TG-0002.md) | P0 | insan | Agent ekibi, skill'ler, hook'lar, plugin'ler, CLAUDE.md | - | - | - |
| [TG-0003](TG-0003.md) | P0 | insan | Karar: repo public mi private mi? (SonarQube Cloud vs Community Build, YOLO AGPL) | - | - | - |
| [TG-0005](TG-0005.md) | P0 | devops | Monorepo iskeleti: pnpm + Turborepo + uv workspace, Lefthook, commitlint | - | - | - |
| [TG-0006](TG-0006.md) | P0 | devops | infra/compose: 14 container + profiller, .env.example, health check'ler, Makefile | TG-0005 | - | - |
| [TG-0025](TG-0025.md) | P0 | mobile | Mobilde galeriden kanıt yüklemeyi kapat (sadece uygulama içi kamera) | - | - | - |
| [TG-0028](TG-0028.md) | P0 | architect | Faz 6: alan sözlüğü + C2PA/EXIF eşleme tablosu, OpenAPI snapshot + taslak delta, eski dokümanlarda faz numarası düzeltme | - | - | - |
