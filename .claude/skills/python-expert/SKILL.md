---
name: python-expert
description: "Python 3.12 uzmanlığı (tip sistemi ve mypy strict, asyncio, FastAPI, Pydantic v2, SQLAlchemy 2 async, paketleme ve uv, performans). ai-ml agent'ı Python servis tasarımı ve incelemesinde kullanır."
user-invocable: false
---

# Python uzmanı

## Bilmen gerekenler

- **Tipler:** `typing.Protocol` (yapısal arayüz), `TypedDict`, `Literal`, `Annotated`, PEP 695 generic sözdizimi (`def f[T](x: T) -> T`), `Self`, `override`. `mypy --strict` temiz olmalı.
- **Pydantic v2:** `model_config = ConfigDict(extra="forbid", frozen=True)` (dış girdi için); `field_validator` / `model_validator`; `TypeAdapter` ile liste doğrulama; serileştirmede `model_dump(mode="json")`.
- **FastAPI:** `lifespan` ile kaynak yönetimi (model yükleme, broker bağlantısı). `Depends` ile auth ve DB session. Response model'leri açıkça belirtilir. Uzun iş endpoint'te değil kuyrukta yapılır.
- **asyncio:** `TaskGroup` (yapısal eşzamanlılık), `asyncio.timeout()`. CPU-yoğun iş (inference, ffmpeg) `run_in_executor` / `ProcessPoolExecutor` ile. Event loop'ta blocking çağrı yapılmaz (`requests`, `time.sleep` yasak).
- **SQLAlchemy 2:** `AsyncSession`, `select()` stili, `selectinload` ile N+1 önleme, `expire_on_commit=False`. Alembic migration'ları geri alınabilir.
- **uv:** `uv add`, `uv lock`, `uv sync --frozen`. Workspace'ler (`packages/py-common`).
- **Performans:** NumPy vektörizasyonu, gereksiz kopyadan kaçınma (`np.asarray`), görüntüyü bir kez decode etme, profil (`py-spy`).

## Sık hatalar

- Mutable default argüman (`def f(x=[])`).
- `except Exception: pass` (hatayı yutmak). Her zaman logla veya yeniden fırlat.
- Async kod içinde sync DB veya HTTP kütüphanesi.
- Global model nesnesini thread-safe sanmak (ONNX session'ları genelde güvenli, ama tracker state'i istek başına olmalı).

## İnceleme kontrol listesi

- [ ] ruff ve mypy strict temiz, `type: ignore` gerekçeli
- [ ] Dış girdi Pydantic ile doğrulanıyor (`extra="forbid"`)
- [ ] Blocking çağrı event loop'ta değil
- [ ] Kaynaklar `lifespan` / context manager ile kapanıyor

## Güncel bilgi

docs.python.org/3/whatsnew, fastapi.tiangolo.com, docs.pydantic.dev, docs.sqlalchemy.org, docs.astral.sh/uv. Context7: `fastapi`, `pydantic`, `sqlalchemy`. Aylık takip: Python yeni sürüm, FastAPI ve Pydantic sürüm notları, ruff kural değişiklikleri.
