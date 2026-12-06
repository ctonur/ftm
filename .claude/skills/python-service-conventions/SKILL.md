---
name: python-service-conventions
description: "Trafik Gözü Python servis standartları (FastAPI, uv, Pydantic v2, SQLAlchemy 2, aio-pika, ruff, mypy strict, pytest). ai-service, dataset-service, media-worker ve py-common'da kod yazarken kullan."
paths:
  - "services/ai-service/**/*.py"
  - "services/dataset-service/**/*.py"
  - "services/media-worker/**/*.py"
  - "packages/py-common/**/*.py"
---

# Python servis standartları

## Yapı

```
services/<svc>/
├── pyproject.toml        # uv, ruff, mypy, pytest yapılandırması
├── uv.lock
├── app/
│   ├── main.py           # FastAPI app, lifespan (model yükleme, broker bağlantısı), otel
│   ├── config.py         # pydantic-settings (eksik env → açılışta hata)
│   ├── api/              # router'lar (dış ve /internal ayrı)
│   ├── domain/           # saf iş mantığı (I/O yok, test edilebilir)
│   ├── adapters/         # Detector, Tracker, VlmJudge... arayüz implementasyonları
│   ├── events/           # publisher (outbox), consumer'lar (idempotent)
│   ├── db/               # SQLAlchemy modelleri, Alembic migration'ları
│   └── export_openapi.py # daily-sync için: app.openapi() → YAML
└── tests/                # unit/, integration/ (Testcontainers), golden/ (ai-service)
```

## Kurallar

- Python 3.12, `uv` ile bağımlılık yönetimi. `pip install` kullanılmaz.
- `ruff` (lint + format) ve `mypy --strict` temiz olmalı. `# type: ignore` için gerekçe yorumu şart.
- Arayüzler `typing.Protocol` ile tanımlanır. Adaptörler domain'i import eder, tersi olmaz.
- Async I/O: `httpx.AsyncClient`, `aio-pika`, SQLAlchemy async. CPU-yoğun inference event loop'u bloklamaz (`run_in_executor` / ayrı process).
- Ortak parçalar `py_common` paketinden: JWT doğrulama (JWKS cache), servis token'ı, outbox, consumer base (idempotency + traceparent), structlog (PII redaction), otel bootstrap, problem+json handler.
- Loglarda görüntü, plaka metni, ham GPS, imzalı URL olmaz.
- Model dosyaları açılışta indirilir, SHA-256 doğrulanır. Ağırlıklar repoya ve imaja girmez.
- `operation_id` sözleşmeyle aynı.

## Test

- `uv run pytest -q --cov=app --cov-report=xml` (SonarQube `coverage.xml` dosyasını okur).
- ai-service: `tests/golden/` küçük altın set (her PR'da), tam set nightly'de. Kural motoru için tablo tabanlı testler.
- Integration testleri Testcontainers (Postgres + pgvector, RabbitMQ) ile.

## Dockerfile deseni (devops agent'ı yazar)

```dockerfile
FROM ghcr.io/astral-sh/uv:python3.12-bookworm-slim AS build
WORKDIR /app
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project
COPY app ./app
RUN uv sync --frozen --no-dev

FROM python:3.12-slim-bookworm
RUN useradd -u 10001 -m app
WORKDIR /app
COPY --from=build /app /app
ENV PATH="/app/.venv/bin:$PATH"
USER 10001
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
```
