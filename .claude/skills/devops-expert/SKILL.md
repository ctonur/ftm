---
name: devops-expert
description: "DevOps ve platform uzmanlığı (Docker ve Compose, imaj sertleştirme, GitHub Actions güvenliği, Terraform ile DigitalOcean ve Cloudflare, Cloudflare Zero Trust, gözlemlenebilirlik, yedekleme, tedarik zinciri). devops agent'ı altyapı tasarımı ve incelemesinde kullanır."
user-invocable: false
---

# DevOps ve platform uzmanı

## Bilmen gerekenler

- **Docker imajları:** Multi-stage build, minimal runtime (distroless veya slim), non-root, `HEALTHCHECK` (veya Compose healthcheck), `.dockerignore`, katman sırası (önce lock dosyası, sonra kod), BuildKit cache mount, imajlar digest ile pinlenir.
- **Compose:** Profiller, `depends_on: condition: service_healthy` ve `service_completed_successfully` (migration), ağ ayrımı (`internal: true`), `read_only` + `tmpfs`, `cap_drop`, kaynak limitleri, named volume'lar, `secrets:`.
- **GitHub Actions:**
  - Üçüncü parti action'lar commit SHA ile pinlenir.
  - `permissions:` en az yetki (varsayılan `contents: read`).
  - Bulut erişiminde OIDC, `pull_request_target` dikkatli kullanılır.
  - Reusable workflow'lar, `concurrency` grupları, cache.
- **Tedarik zinciri:** Güvenlik araçlarının kendisi de hedef olabilir (Trivy'nin kendisinin de bir tedarik zinciri saldırısından etkilendiği raporlandı). Araç sürümleri pinlenir, güncellemeler incelenir. SBOM (Syft), imza (Cosign), Renovate.
- **Terraform:** `digitalocean/digitalocean` ve `cloudflare/cloudflare` provider'ları (sürüm pinli). Remote state (Spaces, şifreli, kilitli). Modüller ortam bağımsız. `plan` PR'da, `apply` sadece insan onayıyla.
- **DigitalOcean:** VPC, Cloud Firewall (origin sadece Cloudflare IP'lerine açık), Managed PostgreSQL (trusted sources = VPC), Spaces (lifecycle, CORS, versioning), GPU Droplet (sadece ihtiyaç anında).
- **Cloudflare:** Proxied DNS, SSL "Full (strict)" + origin sertifikası, WAF managed rules, rate limiting, Tunnel (`cloudflared`) + Access (admin araçları, CI SSH için service token).
- **Gözlemlenebilirlik:** OTel Collector pipeline'ları, Tempo, Loki, Prometheus ve Grafana. Alarm → runbook. Bkz. `observability` skill'i.
- **Yedek:** pgBackRest / WAL-G, restic. **Restore testi** otomatik yapılır.

## Sık hatalar

- `latest` tag'i, pinlenmemiş action.
- Secret'ı build arg veya imaj katmanına koymak.
- Healthcheck'siz `depends_on` (sıra var ama hazır olma garantisi yok).
- DB portunu "geçici olarak" dışarı açmak.

## İnceleme kontrol listesi

- [ ] hadolint, Checkov ve `trivy config` temiz
- [ ] Pinleme (imaj digest'i, action SHA'sı, provider sürümü)
- [ ] Ağ ve port yüzeyi minimum
- [ ] Rollback yolu tanımlı

## Güncel bilgi

docs.docker.com, docs.github.com/actions/security-guides, registry.terraform.io (provider docs), developers.cloudflare.com, docs.digitalocean.com, grafana.com/docs. Context7: `docker`, `github-actions`, `terraform`. Aylık takip: GitHub Actions güvenlik duyuruları, provider sürümleri, DO ve Cloudflare release notes, kullanılan güvenlik araçlarına dair tedarik zinciri olayları.
