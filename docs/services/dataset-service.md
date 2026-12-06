# dataset-service

> **Sahip agent:** AI/ML · **DB:** `dataset_db` (pgvector) · **Port:** 8000 · **Route:** `/api/v1/violation-categories`, `/api/v1/admin/violation-categories*`, `/api/v1/admin/examples*`, `/api/v1/admin/datasets*`, `/api/v1/admin/training-runs*`, `/api/v1/admin/models*`

## Sorumluluk

- **İhlal kategorileri:** Kod, ad, açıklama, kural YAML'ı, VLM prompt'u ve **reviewer sebep etiketleri** (etiket → standart eğitim cevabı eşlemesi). Hepsi versiyonlu. Başlangıç tanımları: `docs/EVENT-TAXONOMY.md`. Yayınlanınca `category.published` event'i gider.
- **Eğitim önerisi:** 500-1.000 yeni insan kararlı kayıt birikince veya uyuşmazlık eşiği aşılınca "eğitim önerilir" bildirimi üretir. Eğitimi insan başlatır.
- **Öğretme örnekleri:** Medya + ses veya metin anlatım → (ai-service zenginleştirir) → admin onayı → few-shot hafızası.
- **Eğitim adayları:** VERIFIED ve "eğitime aday" işaretli raporlar.
- **Dataset:** Snapshot (DVC), split'ler (video ve konum bazında, sızıntı önlemi).
- **Eğitim:** Eğitim başlatma (GPU VM'de job), MLflow takibi, **altın test seti kapısı**, model terfisi.

Neden Python? MLflow, DVC ve CVAT SDK'ları Python. Embedding sorguları için pgvector'ın Python desteği de olgun.

## Teknoloji

| Alan | Seçim |
|---|---|
| Runtime | Python 3.12, `uv` (bağımlılık ve lock) |
| Framework | FastAPI, Pydantic v2 |
| ORM / migration | SQLAlchemy 2 (async) + Alembic, `pgvector` Python paketi |
| Mesajlaşma | `packages/py-common`: outbox + `aio-pika` |
| MLOps | `mlflow` client, `dvc[s3]`, `cvat-sdk` |
| Eğitim tetikleme | MVP: GPU VM'de `docker run` (SSH veya küçük bir agent servisi). İleride Nomad veya K8s Job |
| Auth | `python-jose` / `pyjwt` + JWKS cache |
| Test | pytest, pytest-asyncio, Testcontainers |
| Kalite | ruff (lint ve format), mypy (strict) |

## İmajlar

| Amaç | İmaj |
|---|---|
| Build | `ghcr.io/astral-sh/uv:python3.12-bookworm-slim` |
| Runtime | `python:3.12-slim-bookworm`, non-root kullanıcı |
| Yayın | `ghcr.io/<org>/trafik-gozu/dataset-service:<git-sha>` |
| Training imajı | `ghcr.io/<org>/trafik-gozu/training:<git-sha>` (taban: `nvidia/cuda:12-cudnn-runtime-ubuntu24.04` + PyTorch + ultralytics) |
| Bağımlılık | `postgres`, `rabbitmq`, `mlflow` (profil: `mlops`), `cvat` (profil: `mlops`), S3 |

## API

### Herkese açık (CITIZEN+)

| Method | Path | Açıklama |
|---|---|---|
| GET | `/violation-categories` | Aktif kategoriler: kod, ad, açıklama, ikon (kurallar ve prompt'lar dönmez) |

### Admin (ANNOTATOR, ADMIN)

| Method | Path | Açıklama |
|---|---|---|
| GET / POST / PATCH | `/admin/violation-categories[/{code}]` | Yeni versiyon oluşturur. `ruleYaml` şema doğrulamasından geçer |
| POST | `/admin/violation-categories/{code}/publish` | Versiyonu aktifleştir → `category.published` |
| POST | `/admin/examples` | `{evidenceIds[], narrationAudioEvidenceId?, narrationText?, categoryCode?}` → `example.created` |
| GET | `/admin/examples` | Filtre: durum, kategori |
| GET / PATCH | `/admin/examples/{id}` | Transkript, çıkarılan yapılandırılmış etiket. Düzeltilip `approved: true` ile onaylanır |
| POST | `/admin/examples/{id}/annotate` | CVAT görevi açar, URL döner |
| GET | `/admin/dataset-candidates` | Eğitime aday raporlar |
| POST | `/admin/datasets/snapshots` | Snapshot dondurur (DVC commit), split'leri üretir |
| GET | `/admin/datasets` | Versiyonlar ve istatistikler (sınıf dağılımı) |
| POST | `/admin/training-runs` | `{datasetVersion, baseModel, epochs, imgsz}` |
| GET | `/admin/training-runs/{id}` | Durum, log bağlantısı, metrikler |
| GET | `/admin/models` | Versiyonlar + altın test setinde karşılaştırma |
| POST | `/admin/models/{id}/promote` | `{stage: production\|archived}`. Kapıdan geçmezse `412` döner. Başarılıysa `model.promoted` |

### İç API

| Method | Path | Çağıran | Açıklama |
|---|---|---|---|
| POST | `/internal/examples/similar` | ai-service | `{embedding, categoryCode, k}` → en benzer onaylı örnekler (few-shot) |
| GET | `/internal/categories/active` | ai-service | Kural YAML'ları ve prompt'lar |

## Altın test seti kapısı

Yeni model aşağıdaki koşulların hepsini sağlamıyorsa terfi edilemez:

- Kategori bazında precision, mevcut prod modelinden en fazla 1 puan düşük olabilir.
- Recall ≥ mevcut prod modeli.
- Altın set değişmez ve sadece ADMIN tarafından, versiyonlanarak güncellenir.

## Event'ler

| Yayınlar | Dinler |
|---|---|
| `category.published`, `example.created`, `model.promoted`, `audit.recorded` | `example.enriched`, `feedback.received`, `review.decided` |

## Bitti tanımı

- [ ] Kural YAML şema doğrulaması + örnek kurallar için testler
- [ ] Split'te aynı video veya aynı konumun (50 m) train ve test'e birlikte düşmediğini doğrulayan test
- [ ] Kapı mantığı için unit test
- [ ] ruff, mypy ve SonarQube temiz
