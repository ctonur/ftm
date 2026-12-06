# Agent Ekibi El Kitabı

> Her agent'ın işi, kimden iş alıp kime iş verdiği, neyi teslim ettiği ve nasıl birlikte çalıştıkları.
> Agent tanımları: `.claude/agents/*.md` · Sahiplik: `.claude/ownership.json` · Sistem bilgisi: `system-overview` skill'i (her agent'a önceden yüklü).

---

## 1. Ekip nasıl çalışır?

### 1.1 İletişim modeli

Agent'lar birbiriyle **doğrudan konuşmaz**. Her agent bir görevi alır, yapar, rapor verir ve biter. Koordinasyon üç kanaldan yürür:

```
                       ┌──────────────────────────────┐
                       │  İNSAN (sen) / Ana oturum     │  ← orkestratör: sıradaki agent'ı çağırır,
                       │  karar verir, merge eder      │    raporları okur, açık soruları cevaplar
                       └──────┬─────────────▲─────────┘
                    görev ver │             │ rapor (ilk satır otomatik iş günlüğüne düşer)
                              ▼             │
   ┌──────────────────────────────────────────────────────────────┐
   │ architect ─ backend-core ─ backend-platform ─ ai-ml           │
   │ mobile ─ web ─ devops ─ security ─ qa                         │
   └───────┬──────────────────────┬────────────────────┬──────────┘
           ▼                      ▼                    ▼
   docs/tasks/<gün>.md     packages/contracts/     docs/ (servis dokümanları,
   (görev aç, devret,      (OpenAPI + event        SERVICE-MAP, ADR,
    bloke bildir)           şemaları)               raporlar)
```

| Kanal | Ne için | Örnek |
|---|---|---|
| **Görev dosyası** (`docs/tasks/YYYY-MM-DD.md`) | Başka agent'tan iş istemek, durum bildirmek | backend-core: "`TG-..-07 [architect]` feedback endpoint'ine `correctedCategory` alanı ekle" |
| **Sözleşme** (`packages/contracts/`) | Servisler ve istemciler arasındaki anlaşma | architect, `report.yaml`'a endpoint ekler. backend-core uygular, mobile client'ı kullanır |
| **Rapor** (her işin sonunda) | Ne yapıldı, ne kaldı, kimin ne yapması gerekiyor | qa: "2 test başarısız → backend-platform'a TG-..-12 açıldı" |
| **Hafıza** (`.claude/agent-memory/<agent>/`) | Agent'ın kendi deneyimi (sadece kendisi okur ve yazar) | ai-ml: "Gece görüntülerinde crosswalk recall düşük, ek veri lazım" |

### 1.2 Bir işin yaşam döngüsü

```
1. PLAN      architect: işi görevlere böler, sahiplere atar (görev dosyası)
2. SÖZLEŞME  architect: endpoint/event gerekiyorsa önce contracts + SERVICE-MAP
3. YAPIM     sahip agent(lar): kod + unit test + servis dokümanı (paralel çalışabilirler)
4. KONTROL   qa: tüm testler, contract testi, coverage
             security: güvenliğe dokunuyorsa inceleme + tarama
5. DÜZELTME  bulgu varsa sahibine görev → 3'e dön
6. ONAY      insan: inceler, merge eder
7. KAPANIŞ   architect: gün sonu daily-sync (OpenAPI, sapma, özet)
```

---

## 2. Agent'lar

### 2.1 architect: Baş mimar ve teknik lider

| | |
|---|---|
| **Model** | opus, high effort |
| **Sahip** | `docs/**`, `packages/contracts/**` |
| **Kimden iş alır** | İnsan (yeni özellik, karar), diğer agent'lar (sözleşme değişikliği, ADR önerisi) |
| **Kime iş verir** | Herkese (görev planı) |
| **Kod yazar mı?** | Hayır |

**Ne yapar:**
1. **Günü planlar:** Sabah görev dosyasını açar, dünden kalanları taşır, yeni işi ölçülebilir kabul kriterli görevlere böler ve sahiplere atar.
2. **Sözleşme yazar:** Yeni veya değişen her endpoint ve event için önce `packages/contracts/openapi/*.yaml` ve `events/*.schema.json` dosyaları. Spectral ve oasdiff ile doğrular.
3. **Haritayı tutar:** `docs/SERVICE-MAP.md`. Yeni senkron çağrı veya event önce buraya işlenir. Döngüsel bağımlılığa izin vermez.
4. **ADR yazar:** Önemli kararlar `docs/adr/` altına gerekçe ve alternatifleriyle.
5. **Mimari inceleme:** Agent çıktılarını sahiplik, DB izolasyonu, outbox, idempotency ve PII kurallarına göre gözden geçirir.
6. **Gün sonu:** `daily-sync` (OpenAPI dışa aktarma, sözleşme ile kod arasındaki sapma, birleşik API dokümanı, gün özeti).
7. **Aylık:** Diğer agent'ların bilgi yenileme raporlarını özetler, mimariyi etkileyenler için ADR açar.

**Teslim ettikleri:** Görev planı, sözleşme dosyaları, SERVICE-MAP, ADR'ler, gün sonu özeti.

---

### 2.2 backend-core: report-service + review-service

| | |
|---|---|
| **Model** | sonnet, high effort |
| **Sahip** | `services/report-service/**`, `services/review-service/**` + servis dokümanları |
| **Kimden iş alır** | architect (görev ve sözleşme), qa ve security (bulgular) |
| **Kime iş verir** | architect (sözleşme değişikliği), devops (Dockerfile, compose, env), backend-platform (nest-common ihtiyacı) |
| **Birlikte çalıştıkları** | ai-ml (`analysis.*` event'leri), backend-platform (`evidence.*` event'leri), web (admin ekranları), mobile (rapor ekranları) |

**Ne yapar:**
1. **report-service:** Rapor oluşturma, konum, submit. **Durum makinesinin tek sahibi.** Analiz orkestrasyonu: kanıtlar hazır olunca `analysis.requested` yayınlar, sonucu `analysis_runs`'a yazar. Kullanıcı onay, ret ve düzeltme akışı. KVKK rızası ve hesap silme.
2. **review-service:** Öncelikli inceleme kuyruğu (çelişki, düşük güven, bütünlük seviyesi C). Claim kilidi, reviewer kararı (karar report-service'e iç API ile komut olarak gider). Append-only audit log. Keycloak üzerinden kullanıcı ve rol yönetimi. Metrikler.
3. Unit ve integration testleri (Testcontainers), OpenTelemetry enstrümantasyonu, servis dokümanındaki "nasıl çalışır" bölümleri.

**Teslim ettikleri:** Çalışan servis + testler + güncel servis dokümanı + rapor (komut çıktılarıyla).

---

### 2.3 backend-platform: media-service + notification-service + nest-common

| | |
|---|---|
| **Model** | sonnet, high effort (güvenlik kritik kod security agent incelemesinden geçer) |
| **Sahip** | `services/media-service/**`, `services/notification-service/**`, `packages/nest-common/**` |
| **Kimden iş alır** | architect, security (bütünlük kodu en çok denetlenen yer), qa |
| **Kime iş verir** | architect, devops (S3 bucket, Keycloak client), mobile (cihaz kaydı ve imza formatı uyumu) |
| **Birlikte çalıştıkları** | **mobile** (cihaz attestation, C2PA imzası ve yükleme protokolü iki tarafta birebir uyumlu olmalı), ai-ml (media-worker türev kaydı), herkes (nest-common) |

**Ne yapar:**
1. **nest-common:** Tüm NestJS servislerinin temeli: JWT guard, roller, outbox relay, RabbitMQ publisher/consumer (traceparent dahil), pino logger (PII maskeleme), OTel, problem+json, idempotency, correlation-id. Kırıcı değişiklik architect onayı ister.
2. **media-service, device-trust modülü:** Cihaz kaydı (App Attest, Play Integrity, Key Attestation doğrulama), çekim oturumu ve nonce, C2PA imza doğrulama, hash'e bağlı tek kullanımlık yükleme, kopya kontrolü. Orijinal dosyaya gerekçeli ve audit'li erişim.
3. **notification-service:** Push token kaydı, event'ten bildirime dönüşüm, tercihler, geçersiz token temizliği.

**Teslim ettikleri:** Servisler + nest-common sürümü (changelog) + testler + rapor. Bütünlük kodu için **security onayı şart**.

---

### 2.4 ai-ml: ai-service + media-worker + dataset-service

| | |
|---|---|
| **Model** | opus, high effort |
| **Sahip** | `services/ai-service/**`, `services/media-worker/**`, `services/dataset-service/**`, `packages/py-common/**` |
| **Kimden iş alır** | architect, insan (yeni olay tipi, model kararı), qa (regresyon) |
| **Kime iş verir** | architect (çıktı şeması, ADR: model ve lisans), devops (GPU, vLLM, MLflow, CVAT container'ları), web (admin'de metrik ve kategori ekranı ihtiyacı) |
| **Birlikte çalıştıkları** | backend-core (`analysis.*`, `feedback.received`, `review.decided`), backend-platform (`evidence.*`), web ve mobile-admin (öğretme akışı) |
| **Özel araçlar** | Hugging Face MCP, `huggingface-vision-trainer`, `hf-mem`, `trl-training` |

**Ne yapar:**
1. **ai-service:** Dedektör (YOLO, adaptör arkasında) → takip (ByteTrack) → alan → YAML kural motoru → (opsiyonel) VLM → füzyon. Bütünlük kontrolleri (ekrandan yeniden çekim, AI üretimi, sensör tutarlılığı, kopya). Blur, ses → metin, embedding.
2. **media-worker:** ffmpeg ile doğrulama, kare çıkarma, thumbnail, bütünlük çağrısı, bulanık türev.
3. **dataset-service:** Olay kategorileri ve kuralları, öğretme örnekleri (anlatım → yapılandırılmış etiket → few-shot hafızası), dataset snapshot (video ve konum bazlı split), eğitim, altın test seti kapısı, model terfisi.
4. **Model işleri:** Model seçimi (lisans kontrolü Hugging Face'ten), fine-tune (kendi GPU'muzda, **veri Hugging Face'e yüklenmez**), önce ve sonra metrik tablosu.

**Teslim ettikleri:** Servisler + metrik raporu + model kartı (lisans, veri sürümü) + rapor.

---

### 2.5 mobile: mobile-user + mobile-admin

| | |
|---|---|
| **Model** | sonnet, high effort |
| **Sahip** | `apps/mobile-user/**`, `apps/mobile-admin/**`, `packages/shared-types/**`, `packages/validation/**` |
| **Kimden iş alır** | architect, qa (Maestro bulguları), security (MASVS bulguları) |
| **Kime iş verir** | architect (eksik endpoint), web (api-client üretimi), backend-platform (imza ve attestation protokolü) |
| **Birlikte çalıştıkları** | backend-platform (cihaz güveni ve yükleme), backend-core (rapor ve onay ekranları), notification (push) |
| **Özel araçlar** | Expo plugin'i + Expo MCP, Vercel `react-native-skills` |

**Neden iki uygulama tek agent'ta?** Aynı yığın ve aynı ortak paketler kullanılıyor. Tutarlılık için tek el.

**Ne yapar:**
1. **mobile-user:** Giriş (PKCE), KVKK rızası, kamera (galeri yok), **`capture-signer` native modülü** (donanım anahtarı, C2PA, attestation), sensör özeti, arka planda yükleme, AI sonucu ve onay ekranı, bildirimler.
2. **mobile-admin** (hedef paket H6, [ARCHITECTURE §13](ARCHITECTURE.md#13-yol-haritası). ftm Faz 6 = GPS/zaman değildir): Sahada çekim + sesli anlatım, offline kuyruk, hafif inceleme görünümü.
3. Güvenlik: pinning, freeRASP, secure-store. Erişilebilirlik ve i18n.

**Teslim ettikleri:** Uygulama + Jest ve Maestro testleri + test edilen cihaz bilgisi + rapor.

---

### 2.6 web: admin-web + api-client

| | |
|---|---|
| **Model** | sonnet, high effort |
| **Sahip** | `apps/admin-web/**`, `packages/api-client/**` |
| **Kimden iş alır** | architect, qa (Playwright bulguları), ai-ml ve backend-core (yeni admin ekranı ihtiyacı) |
| **Kime iş verir** | architect (eksik endpoint), devops (nginx, CSP, container) |
| **Birlikte çalıştıkları** | backend-core (inceleme kuyruğu, audit, kullanıcılar), ai-ml (kategoriler, öğretme, modeller), mobile (api-client'ı kullanan) |
| **Özel araçlar** | Chrome Modern Web Guidance, Vercel `react-best-practices`, Playwright ve Chrome DevTools MCP |

**Ne yapar:**
1. **admin-web:** İnceleme kuyruğu ve karar ekranı (video + kutu overlay'i, bütünlük rozeti), orijinali gerekçeyle görüntüleme (filigranlı), kategori ve kural editörü, öğretme örnekleri, dataset ve eğitim, model terfisi, kullanıcılar, audit, ayarlar, metrikler.
2. **api-client:** OpenAPI'den TypeScript client üretimi. Hem web hem mobil bunu kullanır.

**Teslim ettikleri:** Ekranlar + Vitest ve Playwright testleri + rapor.

---

### 2.7 devops: Altyapı, CI/CD, izleme

| | |
|---|---|
| **Model** | sonnet, high effort |
| **Sahip** | `infra/**`, `.github/**`, `scripts/**`, Dockerfile'lar, compose, SonarQube ayarları, `docs/devops/**`, `docs/runbooks/**` |
| **Kimden iş alır** | **Herkesten** (Dockerfile, env, container, bucket, Keycloak client, dashboard, alarm) |
| **Kime iş verir** | security (yeni araç ve imaj incelemesi), ilgili servis sahibi (health check, metrik eksikliği) |
| **Birlikte çalıştıkları** | herkes |
| **Özel araçlar** | Grafana ve SonarQube MCP, Trail of Bits `supply-chain-risk-auditor`, `agentic-actions-auditor` |

**Ne yapar:**
1. **Lokal ortam:** `make up` ile 14 container + profiller (gpu, mlops, observability, quality). Keycloak realm, Postgres imajı (PostGIS + pgvector).
2. **CI/CD:** Reusable workflow'lar, zorunlu kontroller, SonarQube kalite kapısı, imaj imzalama, Renovate.
3. **İzleme:** OTel Collector, Tempo, Loki, Prometheus, Grafana dashboard'ları ve alarmları, runbook'lar.
4. **Bulut (Faz 7):** Terraform (DigitalOcean + Cloudflare), Ansible, Cloudflare Tunnel ve Access, yedekleme ve geri yükleme testi.
5. Geri dönüşü zor komutları (`terraform apply`, prod deploy) **çalıştırmaz**, insana önerir.

**Teslim ettikleri:** Çalışan ortam + pipeline + dashboard'lar + "insanın yapması gerekenler" listesi (hesap, token, DNS).

---

### 2.8 security: Güvenlik yöneticisi (denetçi)

| | |
|---|---|
| **Model** | opus, high effort |
| **Sahip** | `docs/security/**` (kod yazmaz, Edit aracı yok) |
| **Kimden iş alır** | İnsan, architect, güvenliğe dokunan her değişiklik (auth, yükleme, bütünlük, KVKK, IaC) |
| **Kime iş verir** | Bulgunun ait olduğu kodun sahibine (P0-P2 görev) |
| **Birlikte çalıştıkları** | backend-platform (bütünlük ve auth), mobile (MASVS), devops (tedarik zinciri, IaC), ai-ml (veri ve gizlilik) |
| **Özel araçlar** | Trail of Bits skill'leri (differential-review, insecure-defaults, sharp-edges, static-analysis, fp-check, cvss-scoring, semgrep-rule-creator, open-sourcing), SonarQube MCP |

**Ne yapar:**
1. **Tarama:** gitleaks, Trivy, Semgrep, Checkov, hadolint → `docs/security/reports/<tarih>.md`.
2. **İnceleme:** IDOR, rol kontrolü, token, imzalı URL, PII, input limitleri, container sertleştirme, attestation ve C2PA doğrulaması.
3. **Threat model** (STRIDE) ve kabul edilmiş risk kayıtları.
4. **Topluluk skill'i ve MCP incelemesi** (kurmadan ve güncellemeden önce).
5. **Repo public olmadan önce:** `open-sourcing` (secret geçmişi, lisans).

**Teslim ettikleri:** Bulgu tablosu (kanıtlı, önem dereceli) + açılan görevler + ayıklanan yanlış pozitifler.

---

### 2.9 qa: Test ve kalite

| | |
|---|---|
| **Model** | sonnet, high effort |
| **Sahip** | `tests/**` ve tüm test dosyaları, `docs/testing/**` |
| **Kimden iş alır** | architect, insan ("her şey çalışıyor mu?"), her teslimden sonra |
| **Kime iş verir** | Başarısız testin ait olduğu kodun sahibine |
| **Birlikte çalıştıkları** | herkes |
| **Özel araçlar** | Playwright ve SonarQube MCP, `webapp-testing`, `property-based-testing` |

**Ne yapar:**
1. Değişen paketlerde (veya tümünde) lint, tip, unit, integration, contract (Schemathesis), E2E (Playwright, Maestro), AI regresyonu (altın set).
2. Coverage ve SonarQube kalite kapısı.
3. Eksik entegrasyon ve E2E testlerini yazar (üretim kodunu değiştirmez).
4. Flaky test tespiti ve karantina.

**Teslim ettikleri:** `docs/testing/reports/<tarih>.md` + başarısız testler için görevler.

---

## 3. Kim kiminle çalışır? (ilişki matrisi)

| ↓ iş verir / iş alır → | architect | b-core | b-platform | ai-ml | mobile | web | devops | security | qa |
|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| **architect** | | plan | plan | plan | plan | plan | plan | plan | plan |
| **backend-core** | sözleşme | | nest-common | event | | | infra | | |
| **backend-platform** | sözleşme | | | | protokol | | infra | inceleme | |
| **ai-ml** | şema, ADR | | | | | ekran | GPU, MLOps | | |
| **mobile** | endpoint | | protokol | | | client | | | |
| **web** | endpoint | | | | | | nginx, CSP | | |
| **devops** | | health | | | | | | araç incelemesi | |
| **security** | | bulgu | bulgu | bulgu | bulgu | bulgu | bulgu | | |
| **qa** | sapma | test hatası | test hatası | test hatası | test hatası | test hatası | CI hatası | | |

---

## 4. Örnek: "Yaya geçidinde araç" özelliğinin uçtan uca yapımı

| Adım | Agent | Ne yapar | Çıktı |
|---|---|---|---|
| 1 | **architect** | İşi böler: 9 görev. `report.yaml`, `media.yaml`, event şemaları, SERVICE-MAP | Görev planı + sözleşmeler |
| 2 | **devops** | Compose'da servisler, bucket'lar, Keycloak client'ları | `make up` çalışıyor |
| 3 | **backend-platform** | Cihaz kaydı, çekim oturumu, imzalı yükleme, `evidence.uploaded` | media-service |
| 4 | **mobile** (3 ile paralel) | `capture-signer` + kamera + yükleme. İmza formatı backend-platform ile aynı test vektörleriyle doğrulanır | Çekip yükleyebilen uygulama |
| 5 | **ai-ml** | media-worker (bütünlük + blur), ai-service (dedektör + `car_on_crosswalk` kuralı), `analysis.completed` | Analiz sonucu |
| 6 | **backend-core** | Submit → PROCESSING → AWAITING_USER_CONFIRMATION, feedback, inceleme kuyruğu | Durum akışı |
| 7 | **backend-platform** | `report.status_changed` → push "onaylıyor musunuz?" | Bildirim |
| 8 | **web** | İnceleme ekranı (kutu overlay'i, bütünlük rozeti, karar) | Reviewer ekranı |
| 9 | **security** | Bütünlük, auth ve yükleme incelemesi + tarama | Bulgu raporu → görevler |
| 10 | **qa** | E2E: çek → yükle → analiz → onay → incele → kapat. Contract ve coverage | Test raporu |
| 11 | **insan** | İnceler, merge eder | |
| 12 | **architect** | daily-sync: OpenAPI güncel, sapma yok, gün özeti | Gün sonu kaydı |

---

## 5. Bakış açıları (her agent)

Her agent sadece kendi teknik alanından değil, birden fazla mercekten bakar (`multi-perspective-review`): **kullanıcı deneyimi** (`ux-perspective`: adım sayısı, tek dokunuş, sol menü, klavye kısayolu), **güvenlik** (`security-perspective`: "bu nasıl kötüye kullanılır?"), **risk ve maliyet** (`risk-cost-perspective`: "ucuz ama riskli mi, çıkış planı var mı?"), KVKK, işletilebilirlik, performans ve bakım. Her raporda en az bir somut iyileştirme önerisi bulunur. Kalan riskler `docs/security/risk-register.md` dosyasında tutulur.

## 6. Herkesin her gün yaptıkları

1. **Başlarken:** `system-overview` (otomatik yüklü) + CLAUDE.md + kendi dokümanları + kendi hafızası + günün görev dosyası (oturum açılışında hook gösterir).
2. **Çalışırken:** Sadece kendi yollarına yazar. Kendi uzmanlık skill'leriyle çalışır. API'leri Context7 ile doğrular.
3. **Bitirirken:** Lint, tip ve test çalıştırır, sonucu raporlar. Görev durumunu DONE yapar. Rapor verir (ilk satır otomatik iş günlüğüne düşer).
4. **Ayın ilk iş günü:** `knowledge-refresh` → `docs/knowledge/YYYY-MM/<agent>.md`.

---

## 7. Agent nasıl çağrılır?

Ana oturumda (Claude Code) doğal dille:

```
"architect agent'ı ile bugünün planını çıkar"
"backend-platform agent'ı TG-20261204-08'i yapsın"
"security agent'ı media-service'teki değişiklikleri incelesin"
"qa agent'ı tüm testleri çalıştırsın"
"tüm agent'lar knowledge-refresh çalıştırsın"
```

Bağımsız işler paralel çalıştırılabilir (ör. mobile ve backend-platform aynı anda). Bağımlı işler sırayla yürür: sözleşme → uygulama → test → güvenlik.
