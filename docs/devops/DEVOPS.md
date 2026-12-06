# DevOps: Altyapı, CI/CD, Kod Kalitesi ve Code Review

> **Sahip agent:** DevOps (+ Security Reviewer: salt okunur denetim) · **Yollar:** `infra/`, `.github/`, `sonar-project.properties`

---

## 1. Araç seti

| Kategori | Araç | Ne için |
|---|---|---|
| Kod barındırma | **GitHub** (organization, private veya public repo) | Repo, PR, Actions, Packages |
| Container registry | **GHCR** (`ghcr.io/<org>/trafik-gozu/*`) | GitHub ile entegre. Alternatif: DOCR |
| CI/CD | **GitHub Actions** | Build, test, tarama, deploy |
| Monorepo build | **Turborepo** (TS) + **uv** (Python) | Sadece değişen paketleri build eder ve test eder (`turbo --filter=...[origin/main]`) |
| Kod kalitesi | **SonarQube** (bkz. §3) | Bug, code smell, coverage, duplikasyon, security hotspot |
| SAST | **Semgrep** (OWASP, TS, Python, Dockerfile kuralları) | Güvenlik açıkları |
| Secret taraması | **gitleaks** (pre-commit + CI) | Commit'lenmiş anahtarlar |
| Bağımlılık ve imaj CVE taraması | **Trivy** (fs, image, config) | CVE, yanlış yapılandırma |
| IaC taraması | **Checkov** | Terraform, Dockerfile, Compose |
| Dockerfile lint | **hadolint** | Dockerfile en iyi pratikleri |
| SBOM | **Syft** (SPDX / CycloneDX) | Yazılım bileşen listesi |
| İmaj imzalama | **Cosign** (keyless, GitHub OIDC) | Tedarik zinciri güvenliği |
| DAST | **OWASP ZAP** (baseline + API scan, OpenAPI ile) | Staging'e karşı çalışan güvenlik testi |
| API sözleşmesi | **oasdiff** (breaking change), **Spectral** (OpenAPI lint), **Schemathesis** (contract fuzz) | Sözleşme disiplini |
| Bağımlılık güncelleme | **Renovate** | Otomatik PR, imaj digest güncelleme |
| Git hook'ları | **Lefthook** + **commitlint** (Conventional Commits) | Lokal hızlı kontroller |
| Sürüm | **release-please** | Servis bazlı changelog ve tag |
| Mobil güvenlik | **MobSF** | APK / IPA statik analiz |
| AI code review | **Claude Code GitHub Action** (`/code-review`) veya benzeri | Danışman niteliğinde ilk inceleme. İnsan onayının yerini tutmaz |
| IaC | **Terraform** (VM, ağ, firewall, DNS, S3, yönetilen DB) | Altyapı kodla kurulur |
| Konfigürasyon | **Ansible** | VM sertleştirme, Docker kurulumu, kullanıcılar |
| Çalıştırma | **Docker Compose** (+ profiller) | Lokal, staging, prod |
| Reverse proxy | **Traefik v3** | TLS (Let's Encrypt), routing, rate limit |
| Secret yönetimi | **SOPS + age** (repoda şifreli `.env.<ortam>.enc`) | İleride Vault veya Infisical |
| Gözlemlenebilirlik | **OpenTelemetry Collector, Prometheus, Grafana, Loki** | Metrik, log, trace |
| Hata izleme | **GlitchTip** (self-hosted, Sentry SDK uyumlu) | Uygulama hataları |
| Uptime | **Uptime Kuma** (ayrı küçük VM veya harici) | Dışarıdan erişilebilirlik kontrolü |
| Yedekleme | **pgBackRest** veya **WAL-G** (Postgres → S3), **restic** (volume'lar) | Şifreli, test edilmiş yedek |
| Edge ve DNS | **Cloudflare**: DNS, proxy (turuncu bulut), WAF, DDoS, rate limit, Bot Fight | Origin VM'ler sadece Cloudflare IP'lerini kabul eder (DO Cloud Firewall) |
| Admin erişimi | **Cloudflare Zero Trust**: Tunnel (`cloudflared`) + Access (SSO + MFA) | admin-web, Grafana, RabbitMQ UI, CVAT, MLflow ve SonarQube'a public port açılmaz. Erişim için Access politikası (e-posta + MFA) gerekir |
| Bulut | **DigitalOcean**: Droplet (App VM, GPU Droplet), VPC, Cloud Firewall, Managed PostgreSQL, Spaces (+ CDN), Monitoring | Terraform `digitalocean/digitalocean` provider |

---

## 2. Code review süreci

### 2.1 Branch ve PR kuralları

- **Trunk-based geliştirme:** `main` korumalı, kısa ömürlü `feat/*`, `fix/*`, `chore/*` branch'leri.
- **Conventional Commits** (`feat(report): ...`). Commitlint ile zorunlu.
- **PR boyutu:** Hedef 400 satırın altı. Büyük işler parçalara bölünür.
- **Merge:** Squash merge. PR başlığı commit mesajı olur.
- **Branch protection (`main`):**
  - PR zorunlu, doğrudan push yasak, force-push yasak.
  - **En az 1 insan onayı.** `CODEOWNERS` tarafından belirlenen sahip onayı zorunlu.
  - Tüm zorunlu kontroller yeşil olmalı (aşağıda).
  - Branch güncel olmalı (merge queue önerilir).
  - İmzalı commit (opsiyonel, önerilir).
  - Yeni commit gelince eski onaylar düşer (stale review dismissal).

### 2.2 Zorunlu kontroller (required status checks)

| Check | Başarısız olursa |
|---|---|
| `lint` (ESLint, ruff, hadolint, Spectral) | Merge engellenir |
| `typecheck` (tsc, mypy) | Merge engellenir |
| `test` (unit + integration, coverage raporu üretir) | Merge engellenir |
| `sonarqube` (quality gate) | Merge engellenir |
| `security` (gitleaks, Semgrep, Trivy fs, Checkov) | HIGH veya CRITICAL bulgu varsa engellenir |
| `contracts` (oasdiff breaking change) | Breaking change varsa `breaking-change-approved` etiketi ve Architect onayı gerekir |
| `ai-review` | **Danışman.** Merge'ü engellemez, yorum bırakır |

### 2.3 CODEOWNERS (agent sahipliğiyle uyumlu)

```
/docs/                        @org/architects
/packages/contracts/          @org/architects
/services/report-service/     @org/backend
/services/review-service/     @org/backend
/services/media-service/      @org/backend
/services/notification-service/ @org/backend
/packages/nest-common/        @org/backend
/services/ai-service/         @org/ml
/services/media-worker/       @org/ml
/services/dataset-service/    @org/ml
/apps/mobile-*/               @org/mobile
/apps/admin-web/              @org/web
/infra/  /.github/            @org/devops
**/auth/**  **/security/**    @org/security
```

### 2.4 İnceleme katmanları

```
1. Lokal (Lefthook):   format, lint, gitleaks, commitlint  (saniyeler)
2. CI otomatik:        lint, tip, test, SonarQube, Semgrep, Trivy, Checkov, oasdiff
3. AI review:          diff üzerinde bug ve güvenlik yorumları (danışman)
4. Security Reviewer:  auth, upload, kanıt erişimi ve KVKK'ya dokunan PR'larda zorunlu
                       (`security-review` etiketi otomatik eklenir)
5. İnsan sahibi:       CODEOWNERS onayı, mimari uyum, "bu doğru problemi mi çözüyor?"
```

### 2.5 PR şablonu (`.github/pull_request_template.md`)

```markdown
## Ne ve neden
## İlgili doküman / ADR
## Test
- [ ] Unit  - [ ] Integration  - [ ] E2E (gerekiyorsa)
## Kontrol listesi
- [ ] OpenAPI / event şeması güncellendi (gerekiyorsa)
- [ ] Log'larda PII (plaka, yüz, konum, token) yok
- [ ] Migration geri alınabilir
- [ ] Yeni env değişkeni `.env.example`'a eklendi
```

---

## 3. SonarQube

### 3.1 Hangi sürüm?

| Seçenek | PR analizi ve PR yorumu | Maliyet | Ne zaman |
|---|---|---|---|
| **SonarQube Cloud** | Var | Public (açık kaynak) repolar için ücretsiz. Private için küçük projelerde ücretsiz katman var | **Repo public olacaksa önerilen** (YOLO / AGPL kararı açık kaynağı gerektiriyor) |
| **SonarQube Community Build** (self-host) | **Yok**: sadece ana branch analizi | Ücretsiz | Repo private ve bütçe yoksa. PR'da gate CI'dan kontrol edilir |
| SonarQube Server Developer Edition (self-host) | Var | Ücretli (satır sayısına göre) | Private repo + self-host + PR yorumu isteniyorsa |
| Community Build + `sonarqube-community-branch-plugin` | Var (resmi değil) | Ücretsiz | **Önerilmez**: SonarSource desteklemez, yükseltme ve veri taşıma riski var |

**Karar (2026-12-06): Repo private.** Başlangıçta SonarQube **Community Build** self-host (lokal, `quality` profili), sadece `main` analizi. PR analizi gerekirse Developer Edition veya SonarQube Cloud'un private katmanı değerlendirilir. *(Önceki not:)* Repo public olacaksa SonarQube Cloud kullanılır. Private kalacaksa Community Build self-host edilir (`quality` profili, VPN arkasında). Ücretsiz sürümde PR analizi olmadığı için PR'da şu yapılır: Semgrep + coverage eşiği CI'da kontrol edilir, `main` analizi her merge'de çalışır, gate kırmızıysa bir sonraki iş onu düzeltmektir.

### 3.2 Self-host kurulumu (Community Build)

```yaml
# infra/compose/quality.yml  (profil: quality)
services:
  sonarqube:
    image: sonarqube:community        # digest ile pinlenir
    depends_on: [sonar-db]
    environment:
      SONAR_JDBC_URL: jdbc:postgresql://sonar-db:5432/sonar
      SONAR_JDBC_USERNAME: sonar
      SONAR_JDBC_PASSWORD_FILE: /run/secrets/sonar_db_password
    volumes: [sonar_data:/opt/sonarqube/data, sonar_ext:/opt/sonarqube/extensions, sonar_logs:/opt/sonarqube/logs]
    networks: [internal]              # dışarı açık değil, VPN ile erişilir
  sonar-db:
    image: postgres:16-alpine
```

Host ayarı: `vm.max_map_count=524288`, `fs.file-max=131072` (SonarQube'un gömülü Elasticsearch'ü için).

### 3.3 Monorepo yapılandırması

Her servis SonarQube'da ayrı bir proje olarak tanımlanır (`trafik-gozu_report-service` gibi). Böylece kalite servis bazında izlenir.

```properties
# services/report-service/sonar-project.properties
sonar.projectKey=trafik-gozu_report-service
sonar.sources=src
sonar.tests=test
sonar.javascript.lcov.reportPaths=coverage/lcov.info
sonar.exclusions=**/*.spec.ts,**/generated/**,prisma/migrations/**

# services/ai-service/sonar-project.properties
sonar.projectKey=trafik-gozu_ai-service
sonar.sources=app
sonar.tests=tests
sonar.python.version=3.12
sonar.python.coverage.reportPaths=coverage.xml
```

### 3.4 Quality Gate ("Trafik Gözü Gate", yeni kod için)

| Metrik | Eşik |
|---|---|
| Yeni kodda coverage | ≥ %80 (ai-service model kodu için ≥ %60) |
| Yeni kodda duplikasyon | ≤ %3 |
| Yeni bug / vulnerability | 0 (Blocker, Critical, Major) |
| Security hotspot'ları incelenmiş | %100 |
| Maintainability rating | A |

### 3.5 CI adımı

```yaml
- uses: SonarSource/sonarqube-scan-action@v5   # sürüm ve SHA pinlenir
  with:
    projectBaseDir: services/report-service
  env:
    SONAR_TOKEN: ${{ secrets.SONAR_TOKEN }}
    SONAR_HOST_URL: ${{ vars.SONAR_HOST_URL }}  # Cloud için gerekmez
- uses: SonarSource/sonarqube-quality-gate-action@v1
  with: { scanMetadataReportFile: services/report-service/.scannerwork/report-task.txt }
```

> Self-host SonarQube VPN arkasındaysa, GitHub'ın hosted runner'ı ona erişemez. Çözüm olarak ya **self-hosted runner** (VPN içinde) kullanılır ya da SonarQube Cloud seçilir.

---

## 4. CI/CD pipeline

```
┌─ PR açıldığında (sadece değişen servisler, turbo/uv filtreleriyle) ────────┐
│ lint ─ typecheck ─ test(+coverage) ─ sonarqube ─ semgrep ─ gitleaks       │
│ trivy fs ─ checkov ─ hadolint ─ oasdiff/spectral ─ ai-review (danışman)   │
└────────────────────────────────────────────────────────────────────────────┘
┌─ main'e merge sonrası ────────────────────────────────────────────────────┐
│ docker build (multi-stage, non-root, platform: linux/amd64)               │
│ → trivy image (CRITICAL/HIGH = fail) → syft SBOM → cosign sign + attest   │
│ → push ghcr.io/<org>/trafik-gozu/<svc>:<sha>                              │
│ → deploy STAGING (otomatik) → smoke test → ZAP baseline + API scan        │
│ → Schemathesis contract test                                               │
└────────────────────────────────────────────────────────────────────────────┘
┌─ release (tag, release-please) ───────────────────────────────────────────┐
│ GitHub Environment "production": manuel onay (required reviewers)         │
│ → deploy PROD → smoke test → hata olursa otomatik rollback (önceki tag)   │
└────────────────────────────────────────────────────────────────────────────┘
┌─ zamanlanmış ─────────────────────────────────────────────────────────────┐
│ nightly: ai-service tam altın set regresyonu, trivy image (yayındaki tag'ler) │
│ haftalık: Renovate, yedekten geri yükleme testi                           │
└────────────────────────────────────────────────────────────────────────────┘
```

**Reusable workflow'lar:** `.github/workflows/_node-service.yml`, `_python-service.yml`, `_docker-publish.yml`, `_deploy.yml`. Her servisin workflow'u bunları birkaç satırla çağırır. Tüm üçüncü parti action'lar **commit SHA ile pinlenir**.

**Mobil:** `mobile-ci.yml`: lint, typecheck, Jest, SonarQube, EAS build (`preview` profili) → MobSF taraması → TestFlight / Play internal.

---

## 5. Ortamlar ve deploy

| Ortam | Altyapı | Deploy |
|---|---|---|
| **local** | Geliştirici makinesi, `infra/compose` | `make up` (= `docker compose --profile dev up`) |
| **staging** | 1 DO Droplet (4-8 vCPU, 16 GB), VM içinde Postgres, Spaces bucket'ı (`-staging`) | main merge sonrası otomatik |
| **prod** | DO **App Droplet** (8 vCPU / 16-32 GB) + **GPU Droplet** (sadece ai-service GPU ve vllm, kapatılabilir) + **DO Managed PostgreSQL** + **DO Spaces**. Hepsi aynı VPC'de, önünde Cloudflare | Tag + manuel onay |

**Yol:** Önce sadece lokal çalışılır (Faz 0-6). Repolar açılınca CI devreye girer. Staging ve prod Faz 7'de kurulur.

```
Kullanıcı ─► Cloudflare (DNS, WAF, TLS) ─► DO Cloud Firewall (sadece CF IP'leri, 443)
            ─► App Droplet: traefik ─► servisler ──VPC──► Managed PG, GPU Droplet
Admin ─► Cloudflare Access (SSO + MFA) ─► Tunnel ─► admin-web, Grafana, RabbitMQ UI...
CI    ─► Cloudflare Access service token ─► Tunnel SSH ─► docker compose pull/up
```

### Düşük maliyetli test ortamı (staging)

İlk test aşamasında amaç, maliyeti en aza indirmek. **7/24 GPU açık tutulmaz.**

| Bileşen | Test ortamında | Not |
|---|---|---|
| Uygulama | **Tek CPU Droplet** (4 vCPU / 8 GB) üzerinde tüm compose (servisler, Postgres, Valkey, RabbitMQ, SeaweedFS, Keycloak) | Managed DB ve ayrı sunucu yok. Yedek: günlük `pg_dump` → Spaces |
| AI (CPU) | ai-service CPU imajı aynı makinede, VLM kapalı | Faz 1 olayları dedektör + kural ile CPU'da çalışır (yavaş ama yeterli) |
| AI (GPU) | **GPU Droplet sadece gerektiğinde açılır** (toplu analiz, VLM testi, eğitim), iş bitince **destroy** edilir | Veri ve model Droplet diskinde değil, **Volume veya Spaces'ta** |
| Eğitim | Kiralık GPU, saatlik. Tahmini süre ve maliyet önceden hesaplanır | `vlm-training-recipe` skill'i |

**GPU aç-kapa akışı** (script: `scripts/gpu-on-demand.sh`, TG-0021):
1. `doctl` ile GPU Droplet'i snapshot'tan oluştur, Volume'u bağla (insan onayı ister: ücret doğurur).
2. ai-service GPU ve vLLM container'larını başlat, RabbitMQ'ya VPC üzerinden bağlan.
3. Kuyruk boşalınca veya eğitim bitince sonuçları Spaces'a yaz, Droplet'i destroy et.
4. Unutulan GPU'ya karşı alarm: GPU Droplet'i X saatten uzun açıksa Telegram uyarısı.

> **Serverless GPU (RunPod, Modal) ve harici Vision API:** Sadece kendi çektiğimiz veya sentetik, blur'lu test videolarıyla ve insan onayıyla kullanılabilir. **Gerçek kullanıcı verisi gönderilmez** (KVKK yurt dışı aktarım). Fiyatlar sık değiştiği için karar öncesi güncel fiyat sayfası kontrol edilir.

### Deploy mekanizması (Kubernetes olmadan)

```
GitHub Actions ──(Cloudflare Tunnel SSH, Access service token)──► Droplet
  1. sops -d .env.prod.enc > .env          (age anahtarı runner secret'ında)
  2. docker compose pull                   (yeni :sha imajları)
  3. docker compose up -d --wait           (health check'ler geçene kadar bekler)
  4. smoke test (curl /health, kritik akış)
  5. başarısızsa: önceki IMAGE_TAG ile up -d (rollback)
```

- Migration'lar ayrı bir one-shot container ile, servisler başlamadan önce çalışır (`depends_on: condition: service_completed_successfully`).
- Kesintisiz deploy gerekirse Traefik ile blue-green yapılır: 2 kopya + health check + label değişimi.

### Terraform modülleri (`infra/terraform`)

| Modül | Provider | Kaynaklar |
|---|---|---|
| `do-network` | digitalocean | `digitalocean_vpc`, `digitalocean_firewall` (443 sadece Cloudflare IP'lerine açık, SSH kapalı) |
| `do-droplet` | digitalocean | App Droplet, GPU Droplet, `digitalocean_ssh_key`, tag'ler |
| `do-postgres` | digitalocean | `digitalocean_database_cluster` (pg 16), servis başına DB ve kullanıcı, `database_firewall` (sadece VPC) |
| `do-spaces` | digitalocean | `digitalocean_spaces_bucket` (raw, derived, teaching, backups) + lifecycle + CORS |
| `cf-dns` | cloudflare | A/CNAME kayıtları (`api`, `auth`, `s3`, `admin`), proxied |
| `cf-security` | cloudflare | WAF managed rules, rate limiting kuralları, SSL "Full (strict)", HSTS |
| `cf-zero-trust` | cloudflare | Tunnel, Access application'ları ve politikaları (admin araçları) |

Terraform state, DO Spaces üzerindeki S3 backend'de şifreli tutulur. Token'lar (`DIGITALOCEAN_TOKEN`, `CLOUDFLARE_API_TOKEN`) en az yetki ilkesine göre oluşturulur ve GitHub Environment secret'larında saklanır.

### Ansible (`infra/ansible`)

Rol listesi: `base` (kullanıcılar, SSH sadece anahtarla, `ufw`, `fail2ban`, `unattended-upgrades`), `docker` (rootless veya userns-remap, log rotasyonu), `nvidia` (sadece GPU VM: sürücü + container toolkit), `tailscale`, `node-exporter`.

---

## 6. Container güvenlik standardı (tüm servisler)

```yaml
x-secure: &secure
  read_only: true
  tmpfs: [/tmp]
  cap_drop: [ALL]
  security_opt: [no-new-privileges:true]
  user: "10001:10001"
  restart: unless-stopped
  logging: { driver: json-file, options: { max-size: "10m", max-file: "5" } }
  deploy: { resources: { limits: { cpus: "1.0", memory: 512M } } }
```

- Ağlar: `public` (sadece traefik), `internal` (`internal: true`, dışarı çıkış yok), `egress` (sadece dışarı çıkması gereken servisler: notification için Expo push gibi).
- Sadece traefik 80 ve 443 portlarını dışarı açar. Postgres, RabbitMQ, Valkey ve SeaweedFS'in portları dışarı açılmaz.

---

## 7. Gözlemlenebilirlik

> Ayrıntılar: [OBSERVABILITY.md](OBSERVABILITY.md). Trace, span, log, metrik, dashboard'lar, alarmlar ve "sorun nasıl görülür" akışı orada.

| Sinyal | Araç | Not |
|---|---|---|
| Trace | OTel SDK → Collector → (Tempo veya Jaeger, opsiyonel) | `correlation_id` = trace ID |
| Metrik | Prometheus | Servis RED metrikleri, RabbitMQ kuyruk uzunluğu ve DLQ, GPU (dcgm-exporter) |
| Log | Loki (Docker log driver veya Alloy) | JSON log, PII redaction |
| Hata | GlitchTip | Backend, web ve mobil |
| Alarm | Grafana Alerting → Telegram / Slack / e-posta | DLQ > 0, analiz p95 > 60 sn, 5xx > %1, disk > %80, yedek başarısız |

---

## 8. Yedekleme ve felaket kurtarma

| Veri | Yöntem | RPO / RTO hedefi |
|---|---|---|
| Postgres | Yönetilen DB'de PITR. VM içindeyse pgBackRest / WAL-G → S3 (şifreli) | 5 dk / 1 saat |
| S3 (kanıt) | Versioning + başka bölgeye replikasyon (KVKK uygunsa) | 24 saat / 4 saat |
| Keycloak realm | Gece realm export → S3 | 24 saat |
| Konfigürasyon | Git (SOPS ile şifreli) | - |

**Kural:** Geri yükleme testi yapılmamış yedek, yedek sayılmaz. Haftalık otomatik restore testi staging'e yapılır.

---

## 9. Faz 0 DevOps teslimatları (checklist)

- [ ] Monorepo iskeleti, Turborepo, uv workspace, Lefthook, commitlint
- [ ] `infra/compose`: 14 container + profiller, `.env.example`, health check'ler, ağlar
- [ ] Custom imajlar: `postgres` (PostGIS + pgvector), `keycloak` (realm import: 4 rol, 3 client: `mobile-user`, `mobile-admin`, `admin-web`, servis client'ları)
- [ ] Reusable workflow'lar + branch protection + CODEOWNERS + PR şablonu
- [ ] SonarQube (Cloud veya self-host) + quality gate + 8 proje
- [ ] Renovate config (digest pinning)
- [ ] `make` hedefleri: `up`, `down`, `logs`, `migrate`, `seed`, `test`, `lint`
