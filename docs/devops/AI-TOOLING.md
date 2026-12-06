# AI Geliştirme Araçları: Agent'lar, Skill'ler, MCP'ler, Plugin'ler

> **Sahip:** İnsan (bu dosya ve `.claude/` sadece insan tarafından değiştirilir). Agent'lar öneri yapar.

## 1. Agent → skill → MCP haritası

| Agent | Uzmanlık skill'leri | Proje skill'leri | MCP |
|---|---|---|---|
| architect | architecture-expert | api-contract, daily-sync, task-log, knowledge-refresh | github, context7 |
| backend-core | typescript, node-backend, postgres, messaging, architecture, testing | nest-conventions, api-contract, observability, task-log, knowledge-refresh | context7, github |
| backend-platform | yukarıdakiler + appsec | aynı | context7, github |
| ai-ml | python, cv-ml, postgres, messaging, architecture, testing | python-service-conventions, api-contract, observability, task-log, knowledge-refresh | context7, github |
| mobile | typescript, react-native, appsec, architecture, testing | expo-conventions, api-contract, task-log, knowledge-refresh | context7, github |
| web | typescript, react-web, architecture, testing + **Chrome Modern Web Guidance** | api-contract, task-log, knowledge-refresh | context7, github, playwright, chrome-devtools |
| devops | devops, architecture | observability, security-scan, task-log, knowledge-refresh | context7, github, grafana, sonarqube |
| security | appsec, devops, architecture | security-scan, task-log, knowledge-refresh | github, sonarqube, context7 |
| qa | testing, typescript, python | test-suite, api-contract, task-log, knowledge-refresh | playwright, sonarqube, grafana, github, context7 |

**Neden kendi uzmanlık skill'lerimizi yazdık?** Topluluk skill'leri genel amaçlı. Bizimkiler projenin kararlarını içeriyor (outbox, sahiplik, PII kuralları, Baseline hedefi, bütünlük katmanları). Topluluk skill'leri bunların **yanına** eklenir, yerine geçmez.

## 2. MCP sunucuları (`.mcp.json`)

| MCP | Ne için | Kim | Gereken | Durum |
|---|---|---|---|---|
| **context7** | Kütüphanelerin güncel dokümanı ("API uydurma" sorununu çözer) | herkes | - | Hazır |
| **github** (resmi, uzak) | Issue, PR, Actions, code scanning alarmları. Repo açılınca görevler GitHub Issues'a da taşınır | architect, devops, security, qa | `GITHUB_MCP_PAT` env (fine-grained, sadece bu repo, en az yetki) | Repo açılınca |
| **playwright** (Microsoft) | Admin-web'i gerçek tarayıcıda gezmek, E2E yazmak | web, qa | Node | Hazır |
| **chrome-devtools** (Google) | Konsol, network, performans trace'i, Core Web Vitals | web | Chrome. `--no-usage-statistics` ile telemetri kapalı | Hazır |
| **grafana** (Grafana Labs) | Dashboard, Loki logları, Tempo trace'leri, alarmlar. "Neden yavaş?" sorusunu agent sorgulayabilir | devops, qa | Lokal observability profili + service account token | Faz 0 sonrası |
| **sonarqube** (SonarSource) | Quality gate, issue'lar, hotspot'lar | qa, security, devops | `SONARQUBE_TOKEN` (+ Cloud ise `SONARQUBE_ORG`) | Repo açılınca |
| **huggingface** (resmi, `huggingface.co/mcp`) | Model, dataset ve Space arama, model kartı ve lisans okuma, makaleler | ai-ml | Hugging Face hesabı (ilk kullanımda OAuth girişi) | Hazır |
| digitalocean, cloudflare | Altyapı sorgulama | devops | Faz 7 | Sonra eklenecek |

> **KVKK kuralı (Hugging Face):** Kanıt medyası, yüz, plaka ve kullanıcı verisi Hub'a yüklenmez, HF Jobs veya Inference Endpoints'te işlenmez. `hf upload`, `hf repo create`, `hf jobs`, `hf endpoints` ve `hf auth login` komutları `.claude/settings.json` içinde `ask` (insan onayı) listesindedir. Hub'dan sadece model ve açık veri seti **indirilir**.
| Trivy MCP | - | - | - | **Eklenmedi.** CLI yeterli, araç zinciri saldırılarına karşı pinlenmiş CLI tercih ediliyor |

**Yapılacak (devops görevi):** `.mcp.json`'daki `@latest` sürümler ve Docker imajları (`mcp/grafana`, `mcp/sonarqube`) **pinlenmeli**. İmaj adları ve parametreleri kurulumda resmi repolardan doğrulanmalı.

**Güvenlik:**
- Token'lar `.mcp.json`'a yazılmaz, `${ENV}` ile shell ortamından gelir.
- GitHub PAT'i sadece bu repoya, en az yetkiyle oluşturulur (başta salt okunur).
- MCP araç çağrıları da izin sisteminden geçer.

## 3. Plugin ve topluluk skill'leri

### Kurulu plugin'ler (proje kapsamı, `.claude/settings.json` → `enabledPlugins`)

| Plugin | Kaynak (resmi) | Ne | Kim |
|---|---|---|---|
| `modern-web-guidance@googlechrome` | GoogleChrome/modern-web-guidance | Modern HTML/CSS/JS (Baseline) | web |
| `expo@expo-plugins` | expo/skills | 20+ Expo skill'i (router, dev-client, native modül, EAS, upgrade) + **Expo MCP** (`mcp.expo.dev`) | mobile |
| `postgres-best-practices@supabase-agent-skills` | supabase/agent-skills | Postgres performans ve şema pratikleri. Supabase docs MCP'si (`mcp.supabase.com`, sadece `features=docs`) birlikte gelir | backend-core, backend-platform, ai-ml |
| `differential-review@trailofbits` | trailofbits/skills | Değişiklik bazlı güvenlik incelemesi | security |
| `insecure-defaults@trailofbits` | 〃 | Sabit kodlanmış secret ve güvensiz varsayılanlar | security |
| `sharp-edges@trailofbits` | 〃 | Hataya açık API ve yapılandırmalar | security |
| `static-analysis@trailofbits` | 〃 | CodeQL, Semgrep, SARIF | security |
| `supply-chain-risk-auditor@trailofbits` | 〃 | npm ve PyPI bağımlılık tedarik zinciri riski | security, devops |
| `agentic-actions-auditor@trailofbits` | 〃 | GitHub Actions'taki AI agent entegrasyonlarının güvenliği (Claude Code Action kullanacağız) | security, devops |
| `fp-check@trailofbits` | 〃 | Yanlış pozitif doğrulama | security |
| `cvss-scoring@trailofbits` | 〃 | CVSS v4 skorlaması | security |
| `semgrep-rule-creator@trailofbits` | 〃 | Projeye özel Semgrep kuralları | security |
| `open-sourcing@trailofbits` | 〃 | Repo public olmadan önce: secret geçmişi, lisans | security, devops |
| `property-based-testing@trailofbits` | 〃 | Hypothesis / fast-check | qa |
| `testing-handbook-skills@trailofbits` | 〃 | Trail of Bits AppSec Testing Handbook | qa, security |
| `modern-python@trailofbits` | 〃 | Modern Python (uv). **SessionStart hook'u** PATH'e shim ekler: çıplak `python`/`pip` çağrılarında `uv` önerir (bizim uv kuralımızla uyumlu) | ai-ml |

| `hf-cli@huggingface-skills` | huggingface/skills | Hugging Face Hub CLI: model ve dataset indirme, repo yönetimi, keşif | ai-ml |

### Projeye kopyalanan resmi skill'ler (pinli, `SOURCE.md` dosyasında commit numarası var)

| Skill | Kaynak | Kim |
|---|---|---|
| `security-audit` | cloudflare/security-audit-skill (MIT) | security: 6 aşamalı denetim (keşif → kapsam tabanlı av → bağımsız doğrulama → yapılandırılmış bulgu → kayıt doğrulama → rapor). Varsayılan rehber modu, tam denetim sadece açıkça istenince |
| `huggingface-vision-trainer` | huggingface/skills | ai-ml: Nesne tespiti fine-tune (RT-DETR v2, D-FINE, DETR), SAM/SAM2, COCO veri hazırlığı, mAP |
| `trl-training` | huggingface/skills (Apache-2.0) | ai-ml: VLM ve LLM LoRA / SFT eğitimi (ileride VLM'i anlatımlarla eğitmek için) |
| `hf-mem` | huggingface/skills (MIT) | ai-ml, devops: Bir model hangi GPU'ya sığar (GPU droplet boyutlandırma) |
| `huggingface-datasets` | huggingface/skills | ai-ml: Hub'daki açık veri setlerini inceleme |
| `huggingface-papers` | huggingface/skills | ai-ml: Makale okuma (aylık `knowledge-refresh` için) |
| `react-best-practices` | vercel-labs/agent-skills (MIT) | web |
| `composition-patterns` | vercel-labs/agent-skills (MIT) | web, mobile |
| `react-native-skills` | vercel-labs/agent-skills (MIT) | mobile |
| `skill-creator` | anthropics/skills (Apache-2.0) | insan / architect: yeni skill yazma ve iyileştirme |
| `webapp-testing` | anthropics/skills (Apache-2.0) | qa, web: Playwright ile lokal web uygulaması testi |

### Bilerek kurulmayanlar

- **Trail of Bits:** akıllı kontrat, C/C++, Rust, Lean, YARA, tarot gibi yığınımızla ilgisiz olanlar. `gh-cli` plugin'i GitHub isteklerini yakalayıp yönlendiriyor, MCP ile çakışmaması için kurulmadı.
- **Anthropic:** `document-skills`, `example-skills` paketinin geri kalanı (art, slack-gif vb.), `academy-guide`, `discernment-nudge`.
- **Supabase:** `supabase` (Supabase kullanmıyoruz).
- **Vercel:** deploy/CLI skill'leri (Vercel kullanmıyoruz), `web-design-guidelines` (çalışma anında uzak dosya çekiyor).

**Güncelleme:** `claude plugin marketplace update <ad>` + `claude plugin update <plugin>`. Aylık `knowledge-refresh`'te security agent'ı değişiklikleri inceledikten sonra yapılır.

Listeler: [github.com/topics/claude-skills](https://github.com/topics/claude-skills), [github.com/topics/agent-skills](https://github.com/topics/agent-skills), VoltAgent/awesome-agent-skills, officialskills.sh.

### Kurmadan önce inceleme prosedürü (zorunlu)

Bir skill agent'ın talimatlarını değiştirir. Script içerebilir, `allowed-tools` ile araçları önceden onaylayabilir. "Resmi" etiketi, her skill'in denetlendiği anlamına gelmez.

1. **security agent'ı** skill klasörünü okur:
   - `SKILL.md` talimatları
   - script'ler
   - `allowed-tools`
   - dış ağ çağrıları
   - telemetri
2. Proje kurallarıyla çelişen talimat (ör. "testleri atla", "her şeyi onayla") varsa kurulmaz.
3. Belirli bir commit'e pinlenir (`owner/repo#<sha>` veya kopyalanıp `.claude/skills/` altına alınır).
4. Hangi agent'a verileceği bu dosyaya yazılır.
5. Aylık `knowledge-refresh`'te güncellemeler aynı prosedürle incelenir.

## 4. "AI'yı eğitmek" ne demek?

Agent'lar her ay **model olarak eğitilmez**. Bilgi üç yerde birikir ve her oturumda agent'a yüklenir:

| Katman | Nerede | Ne zaman güncellenir | Kim günceller |
|---|---|---|---|
| Proje bilgisi | `CLAUDE.md`, `docs/` | Karar değiştikçe | architect / insan |
| Uzmanlık | `.claude/skills/*-expert` | Aylık `knowledge-refresh` önerisiyle | insan (onaylar) |
| Deneyim | `.claude/agent-memory/<agent>/MEMORY.md` | Her iş sonrası + aylık temizlik | agent'ın kendisi |

## 5. Aylık ritim (her ayın ilk iş günü)

1. SessionStart hook'u eksik aylık raporları hatırlatır.
2. Her agent `knowledge-refresh` çalıştırır → `docs/knowledge/YYYY-MM/<agent>.md`.
3. architect raporları `README.md`'de özetler, mimari etkiler için ADR açar.
4. İnsan skill güncelleme önerilerini inceler ve uygular.
5. security, yeni ve güncellenen topluluk skill'lerini ve MCP sürümlerini inceler.

**Otomasyon (repo açıldıktan sonra):** GitHub Actions'ta aylık cron + Claude Code GitHub Action, her agent için `knowledge-refresh` çalıştırıp PR açar. İnsan PR'ı inceleyip merge eder.
