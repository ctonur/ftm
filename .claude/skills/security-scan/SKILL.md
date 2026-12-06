---
name: security-scan
description: "Zafiyet ve güvenlik taraması (gitleaks, Trivy fs/image/config, Semgrep, Checkov, hadolint) ve sonuçların docs/security/reports altına raporlanması. Güvenlik denetimi, CVE kontrolü, secret taraması, imaj taraması için kullan."
when_to_use: "Güvenlik taraması, vulnerability, CVE, trivy, secret sızıntısı, imaj tara, güvenlik raporu."
---

# Güvenlik taraması

## Komutlar (araç kurulu değilse raporda "kurulu değil" yaz, uydurma sonuç yazma)

```bash
# 1. Secret'lar (tüm git geçmişi)
gitleaks detect --source . --redact --report-format json --report-path build/security/gitleaks.json

# 2. Bağımlılık CVE + yanlış yapılandırma + lisans (dosya sistemi)
trivy fs --scanners vuln,secret,misconfig,license --severity HIGH,CRITICAL \
  --format json --output build/security/trivy-fs.json .

# 3. Container imajları (build edilmiş olanlar)
for img in $(docker compose -f infra/compose/docker-compose.yml config --images | grep trafik-gozu); do
  trivy image --severity HIGH,CRITICAL --ignore-unfixed --format json \
    --output "build/security/trivy-image-$(basename ${img%%:*}).json" "$img"
done

# 4. SAST
semgrep scan --config p/owasp-top-ten --config p/typescript --config p/python \
  --config p/dockerfile --json --output build/security/semgrep.json

# 5. IaC ve Compose
checkov -d infra --quiet --output json > build/security/checkov.json
trivy config infra

# 6. Dockerfile lint
find . -name 'Dockerfile*' -not -path '*/node_modules/*' -exec hadolint {} +
```

## Değerlendirme

1. Her bulgu için: gerçek mi (erişilebilir kod yolu, prod'da var mı) yoksa yanlış pozitif mi?
2. Önem: Tarayıcının verdiği değer + bağlam (internete açık mı, kimlik doğrulama arkasında mı?).
3. Düzeltilmiş sürüm varsa öner (`paket@sürüm`).
4. `docs/security/exceptions.md`'deki süresi geçmemiş istisnaları raporda "kabul edilmiş risk" olarak işaretle.

## Rapor: `docs/security/reports/YYYY-MM-DD.md`

```markdown
# Güvenlik taraması: YYYY-MM-DD
Özet: <C> Critical, <H> High, <M> Medium | secret: <var/yok> | taranan: <commit sha>

| ID | Önem | Araç | Konum | Bulgu | Öneri | Sahip | Görev |
|---|---|---|---|---|---|---|---|

## Yanlış pozitifler
## Kabul edilmiş riskler (exceptions.md)
## Kurulu olmayan / çalıştırılamayan araçlar
```

Critical ve High bulgular için sahibine `task-log` ile P0 veya P1 görev aç. Secret bulunursa: rotate edilmesi gerektiğini insana hemen bildir (rapor beklemeden).
