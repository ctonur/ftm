# Servis Haritası: Kim Kimi Çağırıyor?

> **Sahip agent:** Architect. Yeni bir senkron çağrı veya event eklendiğinde **önce bu dosya güncellenir**, sonra kod yazılır.
> Canlı doğrulama: Grafana'daki **Service Graph** (Tempo) gerçek trafiği gösterir. Bu dokümanla çelişiyorsa ya kod ya da doküman yanlıştır.

## 1. Genel görünüm

```mermaid
flowchart LR
  subgraph Clients
    MU[mobile-user]
    MA[mobile-admin]
    AW[admin-web]
  end
  T[traefik]
  MU & MA & AW -->|HTTPS| T
  T --> RS[report-service]
  T --> MS[media-service]
  T --> RV[review-service]
  T --> NS[notification-service]
  T --> DS[dataset-service]
  T --> KC[keycloak]

  RV -->|sync /internal| RS
  DS -->|sync /internal| MS
  MW[media-worker] -->|sync /v1/blur| AI[ai-service]
  MW -->|sync /internal| MS
  AI -->|sync /internal| DS
  AI -->|sync /internal| MS
  AI -.->|ops. HTTP| VL[vllm]

  RS & MS & RV & NS & DS & AI & MW <-->|events| MQ[(rabbitmq)]
```

## 2. Senkron çağrılar (HTTP)

| Çağıran → Çağrılan | Endpoint | Neden | Auth |
|---|---|---|---|
| Client → report-service | `/api/v1/reports*`, `/users/me`, `/consents` | Rapor işlemleri | Kullanıcı JWT |
| Client → media-service | `/api/v1/devices/*`, `/api/v1/capture-sessions`, `/api/v1/reports/{id}/evidence*`, `/evidence/*`, `/admin/evidence/*`, `/admin/teaching/*` | Yükleme ve indirme | Kullanıcı JWT |
| Client → review-service | `/api/v1/admin/reports*`, `/review-queue*`, `/audit-logs`, `/users*`, `/settings`, `/metrics` | İnceleme ve admin | Kullanıcı JWT (REVIEWER / ADMIN) |
| Client → notification-service | `/api/v1/push-tokens*`, `/notifications*`, `/notification-preferences` | Bildirim | Kullanıcı JWT |
| Client → dataset-service | `/api/v1/violation-categories`, `/admin/violation-categories*`, `/admin/examples*`, `/admin/datasets*`, `/admin/training-runs*`, `/admin/models*` | Kategori ve öğretme | Kullanıcı JWT |
| review-service → report-service | `GET /internal/reports/{id}`, `POST /internal/reports/{id}/transitions`, `POST /internal/reports/{id}/reanalyze` | Detay, karar uygulama | Servis JWT |
| review-service → keycloak | Admin REST API | Kullanıcı ve rol yönetimi | Service account |
| dataset-service → media-service | `GET /internal/evidence/{eid}` | Örnek medyasına erişim | Servis JWT |
| media-worker → ai-service | `POST /v1/blur` | Yüz ve plaka blur | Servis JWT |
| media-worker → media-service | `POST /internal/evidence/{eid}/derivatives` | Türev kaydı | Servis JWT |
| ai-service → dataset-service | `POST /internal/examples/similar`, `GET /internal/categories/active` | Few-shot örnekleri, kurallar | Servis JWT |
| ai-service → media-service | `GET /internal/evidence/{eid}` | Kare ve dosya okuma | Servis JWT |
| ai-service → vllm | `POST /v1/chat/completions` | VLM yorumu (opsiyonel) | İç ağ + API key |
| dataset-service → ai-service | `POST /v1/embed` | Onaylı örnek için vektör | Servis JWT |

**Yasak:** Döngüsel senkron bağımlılık. A, B'yi çağırıyorsa B, A'yı senkron çağıramaz; event kullanır. Yeni bir senkron çağrı eklemek Architect onayı ister.

## 3. Asenkron (event) matrisi

| Event | report | media | review | notification | dataset | ai | media-worker |
|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| `report.submitted` | **P** | | C | | | | |
| `report.status_changed` | **P** | | C | C | | | |
| `evidence.uploaded` | C | **P** | | | | | C |
| `evidence.processed` | C | C | | | | | **P** |
| `analysis.requested` | **P** | | | | | C | |
| `analysis.completed/failed` | C | | | | | **P** | |
| `feedback.received` | **P** | | C | | C | | |
| `review.decided` | C | | **P** | | C | | |
| `category.published` | C | | | | **P** | C | |
| `example.created` | | | | | **P** | C | |
| `example.enriched` | | | | | C | **P** | |
| `model.promoted` | | | | | **P** | C | |
| `user.deletion_requested` | **P** | C | C | C | C | | |
| `audit.recorded` | P | P | **C** | P | P | | |

P = yayınlar (publish), C = tüketir (consume).

## 4. Bağımlılık sırası (açılış ve test için)

```
postgres, rabbitmq, valkey, seaweedfs → keycloak → (migration job'ları)
  → media-service, dataset-service → ai-service → media-worker
  → report-service → review-service, notification-service → traefik
```

Compose dosyasında `depends_on: condition: service_healthy` bu sırayla yazılır.
