---
name: project-phase-numbering
description: ftm "Faz N" vs hedef mimari yol haritası (H0-H7) çakışması; Faz 7 çakışması hâlâ açık
metadata:
  type: project
---

"Faz N" her zaman ftm fazıdır (1-5 uygulandı, 6 = GPS/zaman, 7 = bildirimler). ARCHITECTURE.md §13'teki hedef yol haritası 2026-12-06'da (TG-0028) H0-H7 paketlerine çevrildi (eski "Faz 6" = mobile-admin/VLM artık H6).

**Why:** Kullanıcı Karar 1 (2026-12-06): Faz 6 = GPS/zaman. Eski dokümanlar vidoe-resim planını ve görev metnindeki "Phase 6 = AI" anlamını taşıyordu.

**How to apply:** Yeni dokümanda faz anarken ftm numarasını kullan, hedef paket için "H<n>" yaz. Açık kalan çakışma: CLAUDE.md ve AGENTS.md §"Bulut (Faz 7)" diyor ama ftm Phase 7 = bildirimler (docs/notifications/phase-7-readiness.md). CLAUDE.md ve `.claude/agents/mobile.md` ("Faz 6'ya kadar") korumalı; insan kararı bekleniyor. Uzlaştırma TG-0022. İlgili: [[project-offline-spec-verification]]
