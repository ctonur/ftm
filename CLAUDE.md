# Trafik Gözü: Agent ve Geliştirici Kuralları

Görüntü ve videolardan trafik olaylarını (yaya geçidinde araç, engelli yerine park...) tespit edip **insan onayına sunan** platform. Mimari: `docs/ARCHITECTURE.md`. Kim kimi çağırıyor: `docs/SERVICE-MAP.md`.

**Durum:** Faz 0. Önce her şey lokal çalışacak (Docker Compose). Repolar sonra açılacak. Bulut: DigitalOcean + Cloudflare (Faz 7).

## Agent ekibi

| Agent | Sahip olduğu yollar | Model |
|---|---|---|
| `architect` | `docs/`, `packages/contracts/` | opus |
| `backend-core` | `services/report-service`, `services/review-service` | sonnet |
| `backend-platform` | `services/media-service`, `services/notification-service`, `packages/nest-common` | sonnet |
| `ai-ml` | `services/ai-service`, `services/media-worker`, `services/dataset-service`, `packages/py-common` | opus |
| `mobile` | `apps/mobile-user`, `apps/mobile-admin`, `packages/shared-types`, `packages/validation` | sonnet |
| `web` | `apps/admin-web`, `packages/api-client` | sonnet |
| `devops` | `infra/`, `.github/`, `scripts/`, Dockerfile'lar, SonarQube config | sonnet |
| `security` | `docs/security/` (salt okunur denetçi, kod düzeltmez) | opus |
| `qa` | `tests/` ve tüm test dosyaları | sonnet |

Her agent'ın ayrıntılı görevi, kimden iş alıp kime verdiği ve örnek akış: `docs/AGENTS.md`. Tüm agent'lara `system-overview` skill'i önceden yüklüdür (sistemin tamamı hakkında temel bilgi).

Sahiplik `.claude/ownership.json` dosyasında tanımlıdır ve **hook ile zorlanır**. Başkasının yoluna yazmaya çalışan agent engellenir. Böyle bir değişiklik gerekiyorsa sahibine görev açılır.

## Altın kurallar

0. **Hiçbir veri bilgisayardan dışarı çıkmaz** (kullanıcı kararı, 2026-12-06). Web arama/erişim kapalı, uzak MCP sunucuları kaldırıldı, telemetri kapalı. Paket kurulumu, model indirme, `docker pull` ve `git push` insan onayı ister. Uygulamanın kendisi de dışarı bağlanmaz (container'larda outbound internet yok, harita tile'ları yerelden). **Tek istisna:** Claude Code'un model çağrıları (konuşma ve okunan dosyalar Anthropic'e gider, kapatılamaz).

1. **Sözleşme önce.** Endpoint ve event'ler önce `packages/contracts/` altında tanımlanır (architect), sonra kodlanır. Skill: `api-contract`.
2. **Servis başka servisin DB'sine bağlanmaz.** Veri event ile veya `/internal/*` API ile alınır. Yeni senkron çağrı → önce `docs/SERVICE-MAP.md`.
3. **Event yayını sadece outbox ile, tüketiciler idempotent.**
4. **AI asla "ihlal var / ceza" demez.** Kullanılacak dil: "olası olay + güven + kanıt". Durum adları resmi bir kurum onayı ima etmez.
5. **PII:** Log, trace ve hata raporlarında token, plaka metni, yüz, ham GPS ve imzalı URL yer almaz.
6. **Secret'lar repoda düz metin olarak bulunmaz.** `.env` dosyalarına agent'lar yazamaz ve okuyamaz. Örnek değerler `.env.example`'a yazılır.
7. **Doğrulanmadan "bitti" denmez.** Lint, tip ve test komutları çalıştırılır, çıktısı raporlanır. Çalıştırılamadıysa "çalıştırılamadı" yazılır.
8. **Güncel API kullan.** Kütüphane API'lerini hafızadan uydurma. Context7 MCP ile veya resmi dokümandan doğrula. Paket sürümlerini lock dosyası belirler.
9. **Geri dönüşü zor işlemler insana bırakılır:** `git push`, `terraform apply`, volume silme, prod deploy.
10. **Her iş bir ticket'tır.** `docs/tickets/TG-NNNN.md`, sahibi bir agent. Sonra GitHub Issues'a aktarılır (`scripts/tickets.py`, skill: `task-log`). Başka agent'a iş vermek = ona ticket açmak.
11. **Yazılan her kodun markdown API dokümanı olur.** Servis dokümanı/README, paket README'si (public API tablosu), uygulama dokümanı, TSDoc/docstring. Sözleşmeden `docs/api/*.md` otomatik üretilir. Skill: `api-docs`. `doc_guard` hook'u, doküman güncellenmeden agent'ın bitirmesine izin vermez.
12. **Hassas bilgi onaysız paylaşılmaz.** Ödeme ve fatura bilgisi, kart numarası, IBAN, TC kimlik numarası, secret ve token, kişisel veri: insan onayı olmadan hiçbir dış servise, MCP'ye, web aramasına veya ağ komutuna gönderilmez. `sensitive_guard` hook'u tespit edince onay ister. Ücret doğuran işlemler (bulut kaynağı oluşturma, ücretli API, HF Jobs, `terraform apply`) de onay ister.
13. **Süreklilik:** Projenin güncel özeti `docs/STATUS.md`'dedir. İşe başlamadan oku, gün sonunda architect günceller.
14. **Her agent işini bitirince** kısa bir rapor verir. İlk satırı tek satırlık özettir ve otomatik olarak günün görev dosyasına düşer.

## Token tasarrufu

- **Her iş için yeni sohbet** ("+"), iş bitince `/clear`. Eski uzun sohbetleri devam ettirme.
- Ana sohbet yöneticidir: işi agent'a verir, sadece kısa raporu okur. Dosyaları ana sohbette uzun uzun okuma.
- Agent'larda tur sınırı (`maxTurns`) ve effort ayarlı. Test çıktısı özetlenir, yapıştırılmaz.

## Günlük ritim

| Zaman | Ne | Kim |
|---|---|---|
| Gün başı | `docs/tasks/YYYY-MM-DD.md` oluşturulur, dünden kalan açık görevler taşınır, günün görevleri sahiplere dağıtılır | architect (`task-log`) |
| Gün içi | Her agent kendi görevini DOING/DONE yapar. Her bitişte hook otomatik iş kaydı düşer | herkes |
| Değişiklik sonrası | Lint/test (`test-suite`), güvenliğe dokunan değişiklikte tarama (`security-scan`) | qa, security |
| Gün sonu | `daily-sync`: OpenAPI dışa aktarma, sözleşme-kod sapması, birleşik API dokümanı, gün özeti | architect |
| Ayın ilk iş günü | `knowledge-refresh`: alandaki yenilikler, CVE ve deprecation'lar, hafıza temizliği, skill güncelleme önerisi | her agent |

Her agent **kendi alanının uzmanı ve mimarıdır.** Dil ve alan bilgisi `*-expert` skill'lerinde, projeye özgü deneyim `.claude/agent-memory/<agent>/` altında birikir.

## Dokümanlar

- Servisler: `docs/services/*.md` (her birinde API, teknoloji, imajlar, event'ler, "nasıl çalışır", bitti tanımı)
- Uygulamalar: `docs/apps/*.md`
- DevOps: `docs/devops/DEVOPS.md` (CI/CD, SonarQube, code review, Cloudflare + DO), `docs/devops/OBSERVABILITY.md` (trace, log, metrik, alarm)
- Güvenlik: `docs/security/CAPTURE-INTEGRITY.md` (kanıt bütünlüğü, kötüye kullanım önleme)
- AI araçları: `docs/devops/AI-TOOLING.md` (agent → skill → MCP haritası, topluluk skill'i inceleme prosedürü, aylık bilgi yenileme)
- Aylık bilgi raporları: `docs/knowledge/YYYY-MM/<agent>.md`
- Kararlar: `docs/adr/`
- Görevler: `docs/tasks/`, test raporları: `docs/testing/reports/`, güvenlik raporları: `docs/security/reports/`

## Komutlar (Faz 0 sonunda doldurulacak)

```bash
make up            # lokal tüm sistem (docker compose)
make test          # tüm testler
make lint
scripts/openapi-export.sh   # günlük OpenAPI senkronu
```

## Dil

Dokümanlar ve kullanıcıya görünen metinler Türkçe. Kod, identifier'lar, commit mesajları (Conventional Commits) ve log anahtarları İngilizce.
