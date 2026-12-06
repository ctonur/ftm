# Trafik Gözü: Sistem Mimarisi (v0.2)

> **Durum:** Hedef mimari (target architecture). v0.1'in yerini alır.
> **Okuyucu:** Ekip üyeleri ve kodlama agent'ları. Çelişki olursa **bu doküman ve bağlı servis dokümanları** geçerlidir.
> **Sürüm numaraları:** Bu dokümanda major sürüm verilir. Kesin sürüm ve imaj digest'i `docker-compose` dosyalarında pinlenir ve ADR'de kayıt altına alınır.

## Doküman haritası

| Doküman | İçerik |
|---|---|
| **ARCHITECTURE.md** (bu dosya) | Sistem tasarımı, kararlar, servis haritası, akışlar |
| [EVENT-TAXONOMY.md](EVENT-TAXONOMY.md) | Olay tipleri (4 kategori), kurallar, sınıflar, reviewer sebep etiketleri, VLM şeması |
| [services/report-service.md](services/report-service.md) | Rapor, durum makinesi, kullanıcı geri bildirimi |
| [services/media-service.md](services/media-service.md) | Kanıt yükleme, imzalı URL, hash, orijinal erişim |
| [services/review-service.md](services/review-service.md) | İnceleme kuyruğu, kararlar, audit, kullanıcı yönetimi |
| [services/notification-service.md](services/notification-service.md) | Push, bildirim geçmişi, tercihler |
| [services/dataset-service.md](services/dataset-service.md) | İhlal kategorileri, öğretme örnekleri, dataset, model terfisi |
| [services/ai-service.md](services/ai-service.md) | Tespit, takip, kural motoru, VLM, OCR, blur, STT, embedding |
| [services/media-worker.md](services/media-worker.md) | ffmpeg: kare çıkarma, thumbnail, bulanık türev |
| [apps/mobile-user.md](apps/mobile-user.md) | Vatandaş uygulaması (Expo) |
| [apps/mobile-admin.md](apps/mobile-admin.md) | Sahada öğretme uygulaması (Expo) |
| [apps/admin-web.md](apps/admin-web.md) | Admin ve inceleme paneli (React + Vite) |
| [devops/DEVOPS.md](devops/DEVOPS.md) | Altyapı, CI/CD, SonarQube, code review, güvenlik araçları |

---

## 1. Ürün ilkeleri

1. **AI karar vermez, öneri sunar.** Çıktı her zaman "olası olay + güven skoru + kanıt" şeklindedir. Son kararı insan verir. Hiçbir durum adı resmi bir kurumun kabulünü ima etmez.
2. **Kanıt bütünlüğü.** Kanıt sadece uygulama içinden, donanım anahtarıyla imzalı (C2PA) ve attestation'lı olarak yüklenir. Her kanıta bütünlük seviyesi (A / B / C) verilir. İmza "sahne gerçek" demek değildir. Ekrandan yeniden çekim ve AI üretimi ayrıca kontrol edilir. Bkz. [security/CAPTURE-INTEGRITY.md](security/CAPTURE-INTEGRITY.md).
3. **Kullanıcı onayı zayıf etikettir.** Eğitime ancak admin incelemesinden sonra aday olur.
4. **Gizlilik varsayılan olarak açık.** Bulanık türev dosya üretilir. Orijinal şifreli saklanır, sadece gerekçeyle ve audit log'a yazılarak açılır.
5. **Bulut bağımsız.** Her şey Docker Compose ile lokalde ve on-prem'de çalışır. Prod sağlayıcısı (DO, yurt içi bulut ya da kendi sunucu) sonradan seçilir.
6. **Harici AI API varsayılan olarak kapalı.** Ayarla açılabilir (KVKK: yurt dışı aktarım).

---

## 2. Karar özeti (ADR listesi)

| ADR | Karar | Gerekçe |
|---|---|---|
| 001 | **Monorepo** (pnpm workspaces + Turborepo, Python için uv) | Agent'lar sözleşmeyi ve tüketicisini aynı anda görür. Atomik PR yapılabilir. İleride repolara bölünebilir |
| 002 | **Baştan mikroservis:** 5 iş servisi + AI servisi + 1 worker | Servis sınırları modüler monolitteki modül sınırlarıyla aynı |
| 003 | **Kubernetes yok.** Docker Compose kullanılır (lokal, staging, prod) | 14 container için Compose yeterli. Büyüyünce Swarm / Nomad, en son K8s |
| 004 | **RabbitMQ** event ve iş kuyruğu + her serviste **transactional outbox** | Mikroservisler arası async iletişim, retry, DLQ ve GPU backpressure |
| 005 | **NestJS + Prisma** (iş servisleri), **Python + FastAPI** (AI, dataset, worker) | TS ekibi için NestJS, ML ekosistemi için Python |
| 006 | **React Native + Expo** (2 ayrı app), **React + Vite** (admin web) | Tek dil (TS), ortak `packages/*` |
| 007 | **PostgreSQL** tek instance, **servis başına ayrı DB ve kullanıcı**. PostGIS + pgvector. MongoDB yok | Basit operasyon, sahiplik net |
| 008 | **S3 uyumlu depolama:** lokal/on-prem **SeaweedFS**, prod'da yönetilen S3 (DO Spaces vb.) | MinIO topluluk sürümü bakım moduna girdi ve arşivlendi |
| 009 | **Keycloak** (OIDC + PKCE). Roller: `CITIZEN`, `REVIEWER`, `ANNOTATOR`, `ADMIN` | Standart, self-host edilebilir |
| 010 | **Traefik v3** reverse proxy: routing, TLS, rate limit. **JWT doğrulamasını her servis kendisi yapar** | Ayrı bir API gateway servisi yazılmaz. Defense in depth |
| 011 | **RF-DETR** (Apache-2.0), `Detector` arayüzü arkasında. **Repo private** (karar: 2026-12-06), bu yüzden AGPL lisanslı Ultralytics YOLO kullanılmaz | Kapalı kaynak üründe AGPL ihlali riski sıfır. Ticari YOLO lisansı alınırsa tek adaptör değişikliğiyle geçilebilir |
| 012 | **VLM opsiyonel** (feature flag). MVP'de YOLO + kural motoru yeterli | GPU maliyeti ciddi düşer |
| 013 | **Galeri importu YOK.** Vatandaş kanıtı sadece uygulama içi kamerayla, sunucu nonce'lu çekim oturumunda, donanım anahtarıyla (Secure Enclave / StrongBox) imzalanarak (C2PA) yüklenir. Admin öğretme medyası bu kuralın dışındadır (kanıt değil). *(Önceki karar "galeri + source alanı" idi, güvenlik gereksinimiyle değiştirildi)* | Arkadan yükleme, sahte istemci ve kanıt manipülasyonunu engellemek. Ayrıntılar: [security/CAPTURE-INTEGRITY.md](security/CAPTURE-INTEGRITY.md) |
| 014 | **SonarQube** kalite kapısı + PR code review zorunlu | Ayrıntılar: [DEVOPS.md](devops/DEVOPS.md) |
| 016 | **Kanıt bütünlüğü katmanları** (attestation, donanım anahtarı, nonce, C2PA, bağlı yükleme, AI bütünlük kontrolü, RASP, itibar) ve her kanıta **bütünlük seviyesi** (A / B / C / reddedildi) | Kriptografi "uygulamadan değiştirilmeden geldi" der, "sahne gerçek" demez. Bu yüzden ekrandan yeniden çekim ve AI üretimi gibi durumlar AI kontrolü ve insan incelemesiyle yakalanır |

---

## 3. Sistem görünümü

```
   [Vatandaş App]   [Admin App]      [Tarayıcı: Admin Web]
     Expo/RN          Expo/RN          React (statik)
         │                │                  │
         └────────────────┴──────────────────┘
                          │ HTTPS (TLS 1.3, prod'da pinning)
                          ▼
 ┌─────────────────── public network ───────────────────┐
 │  traefik  (:443)  TLS · routing · rate limit         │
 │     ├── auth.<domain>     → keycloak                  │
 │     ├── s3.<domain>       → seaweedfs (sadece imzalı URL) │
 │     ├── admin.<domain>    → admin-web                 │
 │     └── api.<domain>/api/v1/*  → servisler (aşağıda)  │
 └───────────────────────────┬──────────────────────────┘
 ┌─────────────────── internal network ─────────────────────────────────┐
 │                                                                      │
 │  report-service ─┐  media-service ─┐  review-service ─┐               │
 │  notification-svc┤  dataset-service┤                  │               │
 │                  └─────────┬───────┴──────────────────┘               │
 │                            ▼                                          │
 │            rabbitmq (exchange: events, topic)                         │
 │                 │                    │                                │
 │          media-worker          ai-service ──(ops.)──► vllm (GPU)      │
 │          (ffmpeg)              (YOLO, ByteTrack, kural, OCR,          │
 │                                 blur, whisper, embedding)             │
 │                                                                      │
 │  postgres (report_db, media_db, review_db, notify_db, dataset_db,    │
 │            keycloak_db)   valkey   seaweedfs   keycloak              │
 └──────────────────────────────────────────────────────────────────────┘
   Opsiyonel profiller: vllm · mlflow · cvat · observability · mailpit
```

---

## 4. Container kataloğu

### 4.1 Bizim yazdığımız (8)

| # | Container | Dil | Port (iç) | Sahip olduğu DB | Doküman |
|---|---|---|---|---|---|
| 1 | `report-service` | NestJS | 3000 | `report_db` | [→](services/report-service.md) |
| 2 | `media-service` | NestJS | 3000 | `media_db` | [→](services/media-service.md) |
| 3 | `review-service` | NestJS | 3000 | `review_db` | [→](services/review-service.md) |
| 4 | `notification-service` | NestJS | 3000 | `notify_db` | [→](services/notification-service.md) |
| 5 | `dataset-service` | FastAPI | 8000 | `dataset_db` (pgvector) | [→](services/dataset-service.md) |
| 6 | `ai-service` | FastAPI | 8000 | yok (stateless) | [→](services/ai-service.md) |
| 7 | `media-worker` | Python | - | yok | [→](services/media-worker.md) |
| 8 | `admin-web` | React + nginx | 8080 | - | [→](apps/admin-web.md) |

### 4.2 Hazır altyapı (6)

| Container | İmaj | Not |
|---|---|---|
| `traefik` | `traefik:v3` | Tek giriş noktası |
| `keycloak` | `quay.io/keycloak/keycloak:26` (custom build, realm import ile) | |
| `postgres` | `ghcr.io/<org>/trafik-gozu/postgres:16` (`postgis/postgis:16` + `postgresql-16-pgvector`) | Port dışarı açılmaz |
| `rabbitmq` | `rabbitmq:4-management-alpine` | Yönetim arayüzü sadece VPN'den erişilir |
| `valkey` | `valkey/valkey:8-alpine` | Cache, rate limit, idempotency |
| `seaweedfs` | `chrislusf/seaweedfs` (S3 gateway modu) | Prod'da yönetilen S3 ile değiştirilir |

**MVP toplamı: 14 container.**

### 4.3 Opsiyonel profiller (`docker compose --profile <x>`)

| Profil | Container'lar |
|---|---|
| `gpu` | `vllm` (`vllm/vllm-openai`), ai-service'in GPU varyantı |
| `mlops` | `mlflow` (`ghcr.io/mlflow/mlflow`), `cvat` (kendi compose'u: server, ui, db, redis) |
| `observability` | `otel/opentelemetry-collector-contrib`, `prom/prometheus`, `grafana/loki`, `grafana/grafana`, `glitchtip/glitchtip` |
| `dev` | `axllent/mailpit` |
| `quality` | `sonarqube:community` + kendi Postgres'i (self-host seçilirse, bkz. DEVOPS) |

Mobil uygulamalar container **değildir**. Telefonda çalışır ve `api.<domain>` adresine bağlanır.

---

## 5. Servisler arası iletişim

### 5.1 Kurallar

1. **Servis başka servisin veritabanına bağlanmaz.** Veri ihtiyacı event ile (kendi read model'ine kopyalanarak) veya iç API ile karşılanır.
2. **Uzun işler kuyrukla yapılır.** Video analizi, blur ve transkripsiyon böyle çalışır. İstek hemen `202 Accepted` döner.
3. **Event yayınlarken outbox kullanılır.** DB yazımı ve event aynı transaction'da kaydedilir. Relay, kayıtları RabbitMQ'ya publisher confirm ile gönderir.
4. **Tüketiciler idempotent'tir.** `processed_events(event_id)` tablosu tutulur. Aynı mesaj iki kez gelirse sonuç değişmez.
5. **Senkron iç çağrı** sadece `/internal/*` yollarıyla yapılır. Servis kimliği için Keycloak client-credentials JWT kullanılır. Bu yollar Traefik'ten dışarı açılmaz.
6. **Her istek ve event `correlation_id` taşır** (`X-Correlation-ID` header'ı ve event zarfı). OpenTelemetry trace'i bu ID üzerinden servisleri birbirine bağlar.

### 5.2 Event zarfı (CloudEvents uyumlu)

```json
{
  "id": "uuid", "type": "report.submitted", "source": "report-service",
  "time": "2026-12-04T10:00:00Z", "subject": "report/<id>",
  "correlationId": "uuid", "schemaVersion": 1, "data": { }
}
```

Şemalar: `packages/contracts/events/*.schema.json`. Mesajda dosya taşınmaz, sadece ID ve S3 key'i taşınır.

### 5.3 Event kataloğu

| Event | Üretici | Tüketiciler |
|---|---|---|
| `report.submitted` | report | review (read model) |
| `report.status_changed` | report | notification, review |
| `evidence.uploaded` | media | media-worker, report |
| `evidence.processed` | media-worker | media, report |
| `analysis.requested` | report | ai-service (kuyruk: `q.analysis`, prefetch=1) |
| `analysis.completed` / `analysis.failed` | ai-service | report |
| `feedback.received` | report | review, dataset |
| `review.decided` | review | report, dataset |
| `audit.recorded` | tüm servisler | review (audit deposu) |
| `category.published` | dataset | report, ai-service (kural ve prompt cache'i) |
| `example.created` | dataset | ai-service (transkripsiyon ve embedding işi) |
| `example.enriched` | ai-service | dataset |
| `model.promoted` | dataset | ai-service (modeli yeniden yükler) |

### 5.4 Kuyruk topolojisi

- **Exchange:** `events` (topic) ve `events.dlx` (dead-letter).
- **Kuyruk adı:** Her tüketici için `q.<servis>.<amaç>` şeklinde. Tüm kuyruklar **quorum queue**'dur.
- **Retry:** Delay kuyrukları ile 30 sn, 2 dk ve 10 dk sonra tekrar denenir. Yine olmazsa `q.<...>.dlq` kuyruğuna düşer ve admin uyarısı gider.
- **Yetkiler:** Her servisin kendi RabbitMQ kullanıcısı vardır. Sadece kendi kuyruklarını okuyabilir, sadece kendi event tiplerini yayınlayabilir.

---

## 6. Ana akışlar

### 6.1 Rapor ve analiz

```
App ─POST /reports ─────────────────► report-service      (DRAFT)
App ─POST /reports/{id}/evidence/uploads ► media-service  (imzalı PUT URL)
App ─PUT dosya ─────────────────────► seaweedfs/S3        (API'den geçmez)
App ─POST .../evidence/{eid}/complete► media-service      (HEAD + hash doğrulama)
        └─ outbox ► evidence.uploaded ─► media-worker: kareler, thumbnail,
                                         ai-service /v1/blur → bulanık türev
                                       ◄─ evidence.processed
App ─POST /reports/{id}/submit ─────► report-service      (SUBMITTED)
        report-service: tüm kanıtlar processed ise → PROCESSING + analysis.requested
ai-service ◄─ q.analysis: YOLO → ByteTrack → kural motoru → (ops.) VLM → füzyon
        └─► analysis.completed {objects, rule_result, vlm, confidence, review_hint}
report-service: analysis_runs'a yazar
        → AWAITING_USER_CONFIRMATION (olay varsa) | NO_EVENT_FOUND
notification-service ◄─ report.status_changed → push: "Olası olay tespit edildi, onaylıyor musunuz?"
App ─POST /reports/{id}/feedback {confirm|reject|correct} → UNDER_REVIEW
review-service ◄─ feedback.received → kuyruk önceliği hesaplanır
        (AI ile kullanıcı çelişirse ve güven düşükse yüksek öncelik)
Reviewer ─POST /admin/reports/{id}/review → review.decided
        → report: VERIFIED | REJECTED → CLOSED
        → dataset: VERIFIED + "eğitime aday" ise dataset_candidates'e eklenir
```

### 6.2 Öğretme (admin)

```
Admin App/Web ─ medya yükle (media-service) + ses veya metin
   ─POST /admin/examples ─► dataset-service ─► example.created
ai-service: /transcribe (whisper) + LLM ile yapılandırılmış etiket çıkarımı + embedding
   ─► example.enriched ─► dataset-service (AWAITING_APPROVAL)
Admin düzeltir ve onaylar ─PATCH /admin/examples/{id}
   → knowledge_examples (few-shot hafızası, aynı gün etkili)
   → gerekirse CVAT görevi (kutu ve maske)
Haftalık: dataset snapshot (DVC) → training-job (GPU) → MLflow → altın test seti kapısı
   → POST /admin/models/{id}/promote → model.promoted → ai-service modeli yeniden yükler
```

---

## 7. Durum makinesi (report-service sahibidir)

```
DRAFT ──► SUBMITTED ──► PROCESSING ──┬──► AWAITING_USER_CONFIRMATION ──► UNDER_REVIEW ──┬──► VERIFIED ──► CLOSED
  │                                   ├──► NO_EVENT_FOUND ──► CLOSED                       └──► REJECTED ──► CLOSED
  └──► CANCELLED                      └──► FAILED (3 retry sonrası, admin yeniden tetikleyebilir)
```

- Geçişleri sadece `report-service`'teki `ReportStateMachine` yapar. Diğer servisler iç API'den **komut** gönderir (`POST /internal/reports/{id}/transitions`).
- Her geçiş `report_status_history` tablosuna yazılır: kim, ne zaman, neden, correlation_id.
- Faz 4'teki mevcut statülerle eşleme ADR-015'te yapılır. `APPROVED_FOR_REVIEW` adı, kurum onayı izlenimi verdiği için `VERIFIED` (iç inceleme doğruladı) ile değiştirildi.

---

## 8. Veri sahipliği

| DB | Sahip | Ana tablolar |
|---|---|---|
| `report_db` (PostGIS) | report-service | profiles, consents, reports, report_status_history, report_locations, analysis_runs, detections, user_feedback, evidence_refs (read model), outbox, processed_events |
| `media_db` | media-service | capture_devices, capture_sessions, evidence (integrity_level, c2pa_manifest, phash, sha256, derived_of, s3_key, status), upload_tickets, original_access_log, outbox |
| `review_db` | review-service | review_queue_items, admin_reviews, audit_logs (append-only), settings, report_view (read model), outbox |
| `notify_db` | notification-service | push_tokens, notification_preferences, notifications, outbox |
| `dataset_db` (pgvector) | dataset-service | violation_categories (versiyonlu: rule_yaml, vlm_prompt), knowledge_examples (+embedding), dataset_candidates, datasets, dataset_items (split video ve konum bazında), training_runs, model_versions, outbox |
| `keycloak_db` | keycloak | |

---

## 9. AI yaklaşımı (özet)

Ayrıntılar: [services/ai-service.md](services/ai-service.md).

- **Pipeline:** Dedektör (YOLO) → takip (ByteTrack) → alan (segmentasyon veya poligon) → YAML kural motoru → (opsiyonel) VLM → füzyon.
- **Öğrenme:** Few-shot hafızası (pgvector, anında etkili) + periyodik fine-tune (MLflow terfi kapısı) + active learning (çelişkili ve düşük güvenli vakalar admin kuyruğuna gider).
- **Gizlilik:** Plaka OCR sadece kanıt amaçlıdır. Araç sahibi sorgulanmaz.

---

## 10. Güvenlik (özet)

| Katman | Önlem |
|---|---|
| Mobil | TLS, prod'da certificate pinning, App Attest / Play Integrity, `expo-secure-store`, PKCE. Mobilde mTLS yok |
| Edge | Traefik: TLS, HSTS, rate limit. Prod'da önünde Cloudflare WAF |
| Servis | JWT doğrulama (issuer, audience, JWKS) her serviste yapılır. Kullanıcı kimliği sadece token'dan alınır. `/internal/*` dışarı kapalıdır |
| Ağ | Compose `public` ve `internal` ağları ayrı. DB, MQ ve S3'ün iç portları dışarı açılmaz |
| Veri | Servis başına ayrı DB kullanıcısı. Orijinal kanıt şifreli. Audit log append-only. Loglarda token, plaka, yüz ve ham konum yok |
| Tedarik zinciri | gitleaks, Semgrep, SonarQube, Trivy, Checkov, Syft, Cosign, ZAP. Bkz. [DEVOPS.md](devops/DEVOPS.md) |
| KVKK | Aydınlatma, açık rıza, saklama süresi, silme akışı, yurt dışı aktarım değerlendirmesi. **Hukuk onayı MVP öncesi şart** |

---

## 11. Dağıtım topolojisi

| Ortam | Yapı |
|---|---|
| **Lokal** | Geliştirici makinesinde `docker compose up`. Expo host'ta çalışır, telefon LAN IP'si üzerinden bağlanır |
| **Staging** | 1 VM (Compose) + yönetilen veya VM içi Postgres |
| **Prod (başlangıç)** | **App VM** (tüm CPU container'ları) + **GPU VM** (ai-service GPU, vllm). İkisi özel ağda. GPU VM'in portları internete açık değil |
| **Prod (büyüme)** | Yönetilen Postgres + S3 → çoklu VM + Swarm/Nomad → gerekirse K8s |

Ayrıntılar: [devops/DEVOPS.md](devops/DEVOPS.md).

---

## 12. Monorepo yapısı

```
trafik-gozu/
├── apps/
│   ├── mobile-user/          # Expo (vatandaş)
│   ├── mobile-admin/         # Expo (sahada öğretme)
│   └── admin-web/            # React + Vite
├── services/
│   ├── report-service/       # NestJS
│   ├── media-service/        # NestJS
│   ├── review-service/       # NestJS
│   ├── notification-service/ # NestJS
│   ├── dataset-service/      # FastAPI
│   ├── ai-service/           # FastAPI
│   └── media-worker/         # Python
├── packages/
│   ├── contracts/            # openapi/*.yaml, events/*.schema.json
│   ├── api-client/           # OpenAPI'den üretilen TS client
│   ├── shared-types/  validation/ (Zod)
│   ├── nest-common/          # auth guard, outbox, rabbit, logger, otel, problem+json
│   └── py-common/            # aynısı, Python için
├── infra/
│   ├── compose/              # docker-compose.yml + profiller + .env.example
│   ├── images/               # postgres, keycloak custom imajları
│   ├── terraform/            # VM, ağ, firewall, DNS, S3
│   └── ansible/              # VM sertleştirme, docker kurulumu
├── docs/                     # bu klasör + adr/
├── .github/                  # workflows, CODEOWNERS, PR template
├── sonar-project.properties
└── CLAUDE.md                 # agent kuralları
```

---

## 13. Yol haritası

> **Numaralandırma (TG-0028, 2026-12-06):** Bu tablo hedef mimarinin **iş paketleri** sırasıdır ve **H0-H7** olarak anılır. ftm faz numaralarıyla aynı şey değildir. ftm'de Faz 1-5 uygulandı (mobil uygulama iskeleti ve lokal ortam, backend ve veritabanı, kimlik doğrulama, raporlama akışı, medya yükleme; [test raporları](testing/README.md)). **Faz 6 = GPS, tarih ve zaman** ([phase-6-gps-time](phases/phase-6-gps-time.md)). Faz 7 = bildirimler ([phase-7-readiness](notifications/phase-7-readiness.md)). Eski dokümanlarda "Faz 6" diye anılan mobile-admin / VLM paketi burada **H6**'dır. İlk AI dilimi TG-0027'de ayrıca planlanır. Paketlerin ftm fazlarıyla uzlaştırması: TG-0022.

| Paket | İçerik |
|---|---|
| **H0** | Monorepo iskeleti, Compose (14 container), Keycloak realm, CI kalite ve güvenlik hattı, SonarQube |
| **H1** | media-service + media-worker: yükleme, hash, blur türevi |
| **H2** | report-service: durum makinesi, analiz isteği. ai-service: YOLO + kural motoru (VLM kapalı) |
| **H3** | mobile-user: çek, yükle, onayla. notification-service |
| **H4** | review-service + admin-web: inceleme kuyruğu, karar, audit |
| **H5** | dataset-service + öğretme akışı (admin web), few-shot hafızası |
| **H6** | mobile-admin, VLM (GPU profili), MLflow, CVAT, ilk fine-tune |
| **H7** | Staging/prod VM'leri, gözlemlenebilirlik, pentest, KVKK, mağaza hazırlığı |

---

## 14. Agent sahipliği

| Agent | Sahip olduğu yollar |
|---|---|
| Architect | `docs/`, `packages/contracts/` |
| Backend-Core | `services/report-service`, `services/review-service` |
| Backend-Platform | `services/media-service`, `services/notification-service`, `packages/nest-common` |
| AI/ML | `services/ai-service`, `services/media-worker`, `services/dataset-service`, `packages/py-common` |
| Mobile | `apps/mobile-user`, `apps/mobile-admin`, `packages/shared-types`, `packages/validation` |
| Web | `apps/admin-web`, `packages/api-client` (sadece üretim scripti) |
| DevOps | `infra/`, `.github/`, `sonar-project.properties` |
| Security Reviewer | Salt okunur, tüm repo |
| QA | `tests/` ve her servisteki `test/e2e` klasörleri |
