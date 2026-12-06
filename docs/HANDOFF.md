# Devir: Başka bir Claude hesabına veya makineye taşıma

> Projenin bütün bilgisi bu repodadır. Sohbet geçmişine bağlı hiçbir şey yoktur. Yeni bir hesap veya makine aşağıdaki adımlarla aynı noktadan devam eder.

## 0. Çevrimdışı kural (2026-12-06)

**Hiçbir veri bilgisayardan dışarı çıkmaz.** Uzak MCP sunucuları (context7, github, huggingface) ve internete erişen MCP'ler (playwright, chrome-devtools) kaldırıldı. Uzak MCP içeren plugin'ler (expo, postgres-best-practices, hf-cli) kapatıldı, skill'leri `.claude/skills/` altına yerel kopya olarak alındı. WebSearch ve WebFetch yasak. Telemetri kapalı (`.claude/settings.json` → `env`). Paket kurulumu, model indirme, `docker pull` ve `git push` onay ister. **Tek istisna:** Claude Code'un model çağrıları.

## 1. Repoda olan (taşınması gereken tek şey bu klasör)

| Ne | Yer |
|---|---|
| Uygulama kodu, testler, altyapı | `apps/`, `services/`, `packages/`, `infrastructure/`, `scripts/` |
| Kurallar | `CLAUDE.md` (her oturumda otomatik yüklenir) |
| Agent'lar, skill'ler, hook'lar, sahiplik | `.claude/agents/`, `.claude/skills/`, `.claude/hooks/`, `.claude/ownership.json`, `.claude/settings.json` |
| MCP sunucuları | `.mcp.json` |
| Agent hafızaları | `.claude/agent-memory/<agent>/` (agent'lar çalıştıkça oluşur) |
| Durum, ticket'lar, günlük kayıt | `docs/STATUS.md`, `docs/tickets/`, `docs/tasks/` |
| Tasarım ve kararlar | `docs/ARCHITECTURE.md`, `docs/SERVICE-MAP.md`, `docs/EVENT-TAXONOMY.md`, `docs/security/CAPTURE-INTEGRITY.md`, `docs/adr/` |

## 2. Repoda OLMAYAN (yeni hesapta yeniden yapılacak)

| Ne | Neden yok | Ne yapılacak |
|---|---|---|
| `.env` dosyaları | Secret, Git'e girmez | Aynı makinede kalıyorsa dokunma. Yeni makinede `.env.example`'dan oluştur (`CHANGE_ME` → `openssl rand -hex 24`) |
| Docker volume'ları (DB, MinIO verisi) | Makineye özel | Aynı makinede kalıyorsa olduğu gibi durur. Yeni makinede `npm run backup` → kopyala → restore |
| Plugin marketplace kayıtları | Kullanıcı ayarlarında (`~/.claude/settings.json`) | Aşağıdaki komutlar |
| Ana oturum hafızası | `~/.claude/projects/.../memory/` (kişisel) | Önemli kararlar zaten `docs/` ve `CLAUDE.md`'de. Kişisel tercihler aşağıda özetlendi |
| MCP onayları, workspace trust | Hesap ve oturuma özel | İlk açılışta onayla |

> **Aynı makinede sadece Claude hesabı değişiyorsa:** `~/.claude` klasörü işletim sistemi kullanıcısına aittir, hesap değişince silinmez. Plugin'ler, hafıza ve marketplace kayıtları büyük ihtimalle yerinde kalır. Yine de aşağıdaki kontrol listesini uygula.

## 3. Yeni hesapta ilk açılış kontrol listesi

```bash
cd ftm
claude                                   # workspace trust → "Trust" (hook'lar ve izinler için şart)

# Plugin marketplace'leri (kullanıcı ayarına yazılır)
claude plugin marketplace add GoogleChrome/modern-web-guidance
# expo ve supabase plugin'leri KAPALI (uzak MCP içeriyor), skill'leri yerel kopya olarak repoda
claude plugin marketplace add trailofbits/skills
# huggingface hf-cli plugin'i KAPALI (Hub'a bağlanır)
# Plugin'ler proje ayarında zaten etkin (.claude/settings.json → enabledPlugins). Eksikse:
claude plugin list

# CLI araçları (macOS)
brew install pnpm uv ruff gh gitleaks trivy semgrep checkov hadolint oasdiff sops age
uv tool install "huggingface_hub[cli]"

# Ortam doğrulama
npm install
npm run infra:up && npm run infra:verify    # 70/70 beklenir
npm test
```

İlk mesaj olarak şunu yaz:

> "docs/STATUS.md ve docs/HANDOFF.md'yi oku, açık ticket'ları göster, kaldığımız yerden devam edelim."

## 4. Kullanıcı tercihleri (ana oturum hafızasından özet)

- **Modeller:** Fable kullanılmaz (pahalı). architect, ai-ml, security → opus. Diğer agent'lar → sonnet. Daha pahalı bir modele geçiş önerilecekse fiyat farkıyla önerilir, karar kullanıcınındır.
- **Hassas bilgi:** Ödeme ve fatura bilgisi, kart, IBAN, TC kimlik no, secret ve kişisel veri, kullanıcı onayı olmadan hiçbir dış servise gönderilmez (`sensitive_guard` hook'u).
- **Ortam:** Önce kullanıcının makinesinde geliştirici ortamı. Kubernetes yok. Bulut (DigitalOcean + Cloudflare) sonra.
- **Veri:** Hiçbir veri bilgisayardan dışarı çıkmaz (bkz. §0).
- **Dil:** Kullanıcıyla Türkçe. Kod, commit ve log İngilizce.
- **Maliyet:** Test aşamasında 7/24 GPU yok. GPU sadece gerektiğinde açılır ve kapatılır.

## 5. Bilinen açık noktalar

- TG-0003: repo public / private kararı bekleniyor
- `vidoe-resim` klasörü artık arşivdir. Yeni çalışma `ftm`'de yapılır.
- ftm'in mevcut dokümanları (`docs/architecture/`, ADR 0001-0014) **mevcut uygulamayı** anlatır. `docs/ARCHITECTURE.md` **hedef mimariyi** anlatır. Uzlaştırma TG-0022'dedir.
