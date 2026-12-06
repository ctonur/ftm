---
name: daily-sync
description: "Gün sonu senkronu. Tüm servislerin OpenAPI'sini koddan dışa aktarır, sözleşmeyle karşılaştırır (sapma raporu), birleşik OpenAPI ve HTML API dokümanı üretir, günün görev dosyasına değişiklik özeti yazar. \"Bugünkü OpenAPI güncel mi?\", gün sonu raporu, standup özeti için kullan."
when_to_use: "Gün sonu, günlük rapor, OpenAPI güncelle, API dokümanı üret, sözleşme sapması, standup."
---

# Günlük senkron (her gün, gün sonunda)

## 1. OpenAPI dışa aktar ve doğrula

```bash
scripts/openapi-export.sh
```

Script şunları yapar (henüz var olmayan servisleri atlar):
- Her NestJS servisinden `pnpm --filter <svc> openapi:export` → `build/openapi/<svc>.yaml`
- Her FastAPI servisinden `uv run python -m app.export_openapi` → `build/openapi/<svc>.yaml`
- Koddan üretilen ile `packages/contracts/openapi/<svc>.yaml` arasında `oasdiff diff` → **sapma raporu**
- Tüm sözleşmeleri birleştirir: `build/openapi/openapi.bundle.yaml` (Redocly CLI)
- HTML dokümanı: `build/api-docs/index.html` (Redoc)
- Günün snapshot'ı: `packages/contracts/snapshots/YYYY-MM-DD/` (sadece değişiklik varsa)

## 2. Markdown API referansını ve panoyu üret

```bash
scripts/openapi-to-md.py      # packages/contracts/openapi/*.yaml → docs/api/<servis>.md
scripts/tickets.py board      # docs/tickets/BOARD.md
```

## 3. Günün özetini yaz

`docs/tasks/YYYY-MM-DD.md` sonuna şu bölümü ekle:

```markdown
## Gün sonu özeti (daily-sync)
- API değişiklikleri: <oasdiff changelog özeti, servis bazında>
- Sözleşme-kod sapmaları: <yoksa "yok"; varsa servis + endpoint + sahibine açılan ticket>
- Doküman: docs/api/ yeniden üretildi (<değişen dosyalar>)
- Biten ticket'lar: <TG listesi>
- Yarına kalan / bloke: <TG listesi + neden>
- Test / güvenlik durumu: <qa ve security raporlarından tek satır>
```

## 4. docs/STATUS.md'yi güncelle

"Son güncelleme" tarihini değiştir. Bugün biten önemli işleri "Tamamlananlar" tablosunun en üstüne tek satır olarak ekle. "Sırada ne var", "Açık kararlar" ve "Bilinen riskler" bölümlerini BOARD.md ve risk kaydına göre düzelt. Özet kalsın, ayrıntıya link ver.

## 5. Sapma varsa

Kod sözleşmeden farklıysa: Hangisinin doğru olduğuna architect karar verir. Ya sözleşme düzeltilir, ya da servis sahibine `P1` ticket açılır (`scripts/tickets.py new`). Sapma gün sonunda açık kalmaz, en azından görevi açılmış olur.

## Zamanlama

- **Lokal:** Gün sonunda architect agent'ına "daily-sync çalıştır" de. Ya da Claude Code'da zamanlanmış görev kur.
- **Repo açıldıktan sonra:** `.github/workflows/nightly-openapi.yml` (cron, her gün 18:00 TR) aynı scripti çalıştırır, `build/api-docs`'u artefakt olarak yükler, sapma varsa issue açar.
