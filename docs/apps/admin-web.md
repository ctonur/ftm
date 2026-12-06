# admin-web: Admin ve İnceleme Paneli

> **Sahip agent:** Web · **Yol:** `apps/admin-web` · **Container:** Evet (statik dosyalar nginx'ten servis edilir) · **Adres:** `https://admin.<domain>`
> Prod'da sadece VPN veya IP allowlist arkasından erişilir.

## Modüller

| Modül | Rol | İçerik |
|---|---|---|
| İnceleme kuyruğu | REVIEWER | Öncelikli liste, claim, karar ekranı. **Karar = doğrula/reddet + hazır sebep etiketi** (1-9 kısayolları, kategoriye göre liste). Serbest metin opsiyonel. Karar sonrası otomatik sıradaki kayıt |
| Rapor detayı | REVIEWER | Kanıt oynatıcı + **kutu overlay'i** (analiz sonucundaki bbox'lar canvas'ta çizilir), kare kare gezinme, AI açıklaması, kural sonucu, kullanıcı geri bildirimi, harita |
| Orijinal görüntüleme | REVIEWER | Gerekçe modali → kısa ömürlü URL. Görüntülenen içerik filigranlıdır (reviewer ID + zaman) |
| Kategoriler | ADMIN | Kural YAML editörü (Monaco + şema doğrulama), VLM prompt'u, versiyon geçmişi, yayınlama |
| Öğretme örnekleri | ANNOTATOR | Medya ve ses yükleme, transkript, etiket düzeltme ve onay, "CVAT'ta aç" |
| Dataset ve eğitim | ADMIN | Snapshot, sınıf dağılımı grafiği, eğitim başlatma, metrikler |
| Modeller | ADMIN | Versiyon karşılaştırma (altın set), terfi ve geri alma |
| Kullanıcılar | ADMIN | Rol atama, devre dışı bırakma |
| Audit log | ADMIN | Filtrelenebilir, sadece okuma |
| Ayarlar ve metrikler | ADMIN | Feature flag'ler (VLM, harici AI), saklama süresi, dashboard |

## Teknoloji

| Alan | Seçim |
|---|---|
| Framework | **React 19 + Vite + TypeScript** (SPA) |
| Router | React Router |
| Sunucu state | TanStack Query, tablolar için TanStack Table |
| Form | React Hook Form + Zod (`packages/validation`) |
| UI | Tailwind CSS + shadcn/ui (Radix tabanlı, erişilebilir) |
| Auth | `oidc-client-ts` + `react-oidc-context` (Authorization Code + PKCE, public client). Token bellekte tutulur, localStorage'a yazılmaz |
| API client | `packages/api-client` |
| Harita | MapLibre GL JS + OSM tabanlı tile |
| Video / overlay | HTML5 video + canvas overlay (kendi bileşenimiz) |
| Editör | Monaco Editor (YAML + JSON Schema doğrulama) |
| Grafikler | Recharts |
| Test | Vitest + Testing Library, E2E: **Playwright** |
| Kalite | ESLint, Prettier, `tsc`, SonarQube |

## İmajlar

| Amaç | İmaj |
|---|---|
| Build | `node:22-bookworm-slim` (`pnpm build`) |
| Runtime | `nginxinc/nginx-unprivileged:1-alpine` (port 8080, non-root) |
| Yayın | `ghcr.io/<org>/trafik-gozu/admin-web:<git-sha>` |

**Runtime yapılandırma:** API ve OIDC adresleri build'e gömülmez. Container açılırken `/config.js` dosyası env'den üretilir, böylece aynı imaj her ortamda çalışır.

**nginx güvenlik header'ları:** `Content-Security-Policy` (sadece kendi origin + API + Keycloak + tile sunucusu), `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Permissions-Policy`.

## Kullandığı API'ler

| Servis | Endpoint'ler |
|---|---|
| review | `/admin/reports*`, `/admin/review-queue*`, `/admin/audit-logs`, `/admin/users*`, `/admin/settings`, `/admin/metrics` |
| dataset | `/admin/violation-categories*`, `/admin/examples*`, `/admin/dataset-candidates`, `/admin/datasets*`, `/admin/training-runs*`, `/admin/models*` |
| media | `/evidence/{eid}/download-url`, `/admin/evidence/{eid}/original`, `/admin/teaching/uploads` |

## Bitti tanımı

- [ ] Playwright: giriş → kuyruk → claim → karar → audit'te görünüyor
- [ ] Rol bazlı menü ve route guard testleri (sunucu da 403 döndürüyor)
- [ ] CSP ihlali olmadan çalışıyor
- [ ] Lighthouse erişilebilirlik ≥ 90
