# Proje durumu (yaşayan özet)

> **Amaç:** Bir agent veya insan sisteme ilk kez ya da aylar sonra baktığında, "neredeyiz, ne yapıldı, sırada ne var?" sorusunun cevabını 2 dakikada bulsun.
> **Güncelleyen:** architect, her gün sonu `daily-sync` ile. Ayrıntılar bağlantılı dosyalardadır, bu dosya sadece özettir.
> **Son güncelleme:** 2026-12-06 (ftm ile birleştirme)

## Şu an neredeyiz?

**Ana repo: `ftm`.** Faz 1-5 uygulaması çalışıyor ve test edildi: Expo mobil uygulama, NestJS modüler monolit API, Keycloak OIDC, MinIO imzalı yükleme, PostGIS. Agent ekibi, skill'ler, hook'lar ve hedef mimari dokümanları `vidoe-resim`'den buraya taşındı.

**Lokal geliştirme ortamı (senin makinen, Kubernetes yok):** Docker Compose ile çalışıyor.
- `npm run infra:verify` → **70/70 geçti** (2026-12-06)
- `npm test` → API 155/155, mobil 134/134 geçti

**Mevcut ↔ hedef:** Mevcut uygulama modüler monolittir (ADR-0007). `docs/ARCHITECTURE.md` hedef mimariyi (mikroservisler, AI, inceleme, kanıt bütünlüğü) anlatır. Geçiş adım adım yapılır, uzlaştırma ADR'ları TG-0022'de.

## Tamamlananlar (en yeni üstte)

| Tarih | Ne | Ayrıntı |
|---|---|---|
| 2026-12-06 | **Çevrimdışı kural:** hiçbir veri dışarı çıkmaz (uzak MCP'ler ve plugin MCP'leri kapalı, web yasak, telemetri kapalı). Faz 6 planı architect geçmiş incelemesine ve 7 karara göre düzeltildi | `CLAUDE.md` kural 0, `docs/phases/phase-6-gps-time.md` |
| 2026-12-06 | **ftm ile birleştirme:** agent'lar, skill'ler, hook'lar, dokümanlar ftm'e taşındı. Sahiplik haritası monolit modüllerine uyarlandı. ftm ilk commit (`092b431`) | `.claude/ownership.json`, `docs/HANDOFF.md` |
| 2026-12-06 | Bakış açısı skill'leri (UX, güvenlik, risk/maliyet), hassas bilgi koruma hook'u, model seçimi (opus/sonnet) | `docs/AGENTS.md` §5, `.claude/hooks/sensitive_guard.py` |
| 2026-12-05 | Ticket sistemi, doküman zorunluluğu (doc_guard), OpenAPI → markdown üreticisi | `docs/tickets/`, `.claude/skills/api-docs` |
| 2026-12-05 | Resmi plugin'ler (Chrome, Expo, Supabase, Trail of Bits, Hugging Face) ve CLI araçları | `docs/devops/AI-TOOLING.md` |
| 2026-12-04 | Mimari v0.2, servis ve uygulama dokümanları, kanıt bütünlüğü tasarımı, gözlemlenebilirlik | `docs/ARCHITECTURE.md`, `docs/security/CAPTURE-INTEGRITY.md` |
| 2026-12-04 | 9 agent, skill'ler, hook'lar, CLAUDE.md | `.claude/`, `docs/AGENTS.md` |

## Sırada ne var?

Güncel liste: [tickets/BOARD.md](tickets/BOARD.md). Öncelik sırası:

1. **TG-0022 (architect):** ADR uzlaştırma (ftm ADR 0001-0014 ↔ hedef mimari)
2. **TG-0027 (ai-ml):** İlk AI dilimi. Lokalde çek → yükle → "olası olay %X" (CPU, VLM yok)
3. **TG-0023 / TG-0024 (backend-core):** Yeni durumlar + kullanıcı onayı endpoint'i
4. **TG-0025 (mobile), TG-0026 (backend-platform):** Galeriyi kapatma, API üzerinden yüklemeyi kapatma
5. **Faz 6 (GPS, tarih ve zaman):** TG-0028 → TG-0029/0030/0031 → TG-0032. Plan: `docs/phases/phase-6-gps-time.md`

## Faz 6 durumu (2026-12-06 akşam, commit EDİLMEDİ)

- `review`: TG-0029 (API), TG-0030 + TG-0034 (mobil), TG-0040 (sürüm 0.7.0), TG-0041 (testler `test/` altına taşındı)
- `blocked`: TG-0031 (DB yazımı → TG-0037), TG-0035 (önce TG-0036 architect taslağı), TG-0042 (canlı API 0.6.0 imajında; imaj yeniden kurulmalı)
- Doğrulanmadı: son sürümle entegrasyon testleri (DB kapalı), `docs:check` FAIL (`docs/tickets/MEMORY.md` kırık link)
- Devam sırası: 1) `tg-api` imajını yeniden kur (insan) 2) TG-0042 3) entegrasyon testleri 4) kırık linki düzelt 5) ticket bazında commit
- Açık kararlar: TG-0036 soruları, MapLibre kurulumu, `expo-image-picker` kaldırma, tile biçimi (raster/vektör)
- Dağıtım sırası: önce API, sonra mobil (API bilinmeyen alanı 400 ile reddediyor)

## Açık kararlar (insan bekleniyor)

| Konu | Ticket | Etkisi |
|---|---|---|
| ~~Repo public / private~~ | TG-0003 | **Karar: private** (2026-12-06). RF-DETR, SonarQube Community Build |
| Prod hosting (DO / yurt içi) | - | KVKK yurt dışı aktarım |
| e-Devlet entegrasyonu | - | Kurum başvurusu gerekli, MVP sonrası |

## Bilinen riskler (özet)

Tam liste: `docs/security/risk-register.md` (TG-0016). Öne çıkanlar: KVKK yurt dışı aktarım, C2PA mobil SDK'larının erken sürümde olması, ekrandan yeniden çekim saldırısı.

## Bir şeyi anlamak için nereye bakılır?

| Soru | Yer |
|---|---|
| Sistem nasıl çalışıyor? | `docs/ARCHITECTURE.md`, `docs/SERVICE-MAP.md` |
| Bir servis ne yapıyor, API'si ne? | `docs/services/<servis>.md`, `docs/api/<servis>.md` |
| Neden böyle karar verildi? | `docs/adr/` (ve ARCHITECTURE.md §2) |
| Kim ne yapıyor, ne yaptı? | `docs/tickets/` (her ticket'ın Log bölümü), `docs/tasks/<gün>.md` (otomatik iş günlüğü) |
| Kurallar neler? | `CLAUDE.md`, `docs/AGENTS.md` |
| Test ve güvenlik durumu? | `docs/testing/reports/`, `docs/security/reports/` |
| Bir agent geçmişte ne öğrendi? | `.claude/agent-memory/<agent>/MEMORY.md` |
