---
name: test-suite
description: "Monorepo'daki testleri çalıştırma ve raporlama (lint, typecheck, unit, integration, contract, E2E, coverage, SonarQube gate). \"Testleri çalıştır\", \"her şey çalışıyor mu\", coverage, flaky test, kalite kontrolü için kullan."
when_to_use: "Test çalıştır, unit test, e2e, coverage, kalite kapısı, regresyon, flaky."
---

# Test paketi

## 1. Kapsamı belirle

```bash
git diff --name-only origin/main...HEAD 2>/dev/null || git status --porcelain
```

- Değişen paketler: `pnpm turbo run test --filter=...[origin/main]` (TS) ve değişen Python servisleri.
- "Hepsi" istendiyse tüm paketler.

## 2. Çalıştır (sırayla, ilk kırmızıda durma, hepsini topla)

| Katman | TS (NestJS, Expo, web) | Python |
|---|---|---|
| Lint | `pnpm turbo run lint` | `uv run ruff check` |
| Tip | `pnpm turbo run typecheck` | `uv run mypy app` |
| Unit | `pnpm turbo run test -- --coverage` | `uv run pytest tests/unit --cov=app --cov-report=xml` |
| Integration | `pnpm --filter <svc> test:int` (Testcontainers, Docker gerekir) | `uv run pytest tests/integration` |
| Contract | `schemathesis run packages/contracts/openapi/<svc>.yaml --url http://localhost:<port>` (compose ayaktayken) | aynı |
| E2E backend | `pnpm --filter @tg/e2e test` (`tests/e2e`, compose ayakta) | - |
| Web E2E | `pnpm --filter admin-web exec playwright test` | - |
| Mobil E2E | `maestro test apps/mobile-user/.maestro` (cihaz/emülatör gerekir) | - |
| AI regresyon | - | `uv run pytest tests/golden` (ai-service) |

Docker, cihaz ya da compose gerektiren bir katman çalıştırılamıyorsa raporda **"çalıştırılamadı: <neden>"** yaz. Asla "geçti" deme.

## 3. Coverage ve kalite kapısı

- Yeni kodda coverage ≥ %80 (ai-service model kodu ≥ %60).
- SonarQube erişilebilirse quality gate durumu (`sonar-scanner` + gate API). Erişilemiyorsa coverage eşiğini lokal hesapla.

## 4. Flaky kontrolü

Başarısız test 3 kez tekrar çalıştırılır. Sonuç tutarsızsa "flaky" olarak işaretle, `test.skip` + görev aç (karantina). Sessizce silme.

## 5. Rapor: `docs/testing/reports/YYYY-MM-DD.md`

```markdown
# Test raporu: YYYY-MM-DD (commit <sha>)
Özet: <N> test, <F> başarısız, <S> atlandı | coverage (yeni kod): %<x>

| Paket | Lint | Tip | Unit | Integ. | Contract | E2E | Coverage |
|---|---|---|---|---|---|---|---|

## Başarısız testler
| Test | Hata özeti | Muhtemel sahip | Görev |
## Çalıştırılamayanlar
## Flaky / karantina
```

Her başarısız test için sahibine `task-log` ile görev aç.
