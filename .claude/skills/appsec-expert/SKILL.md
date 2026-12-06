---
name: appsec-expert
description: "Uygulama güvenliği uzmanlığı (OWASP ASVS, API Security Top 10, MASVS, OAuth2/OIDC, JWT, mobil attestation ve donanım anahtarları, C2PA, dosya yükleme güvenliği, KVKK, threat modeling). security agent'ı denetim ve incelemede kullanır. Diğer agent'lar güvenliğe dokunan kod yazarken başvurur."
user-invocable: false
---

# Uygulama güvenliği uzmanı

## Bilmen gerekenler

- **API Top 10:** BOLA/IDOR (her kayıtta sahiplik kontrolü), kırık kimlik doğrulama, aşırı veri ifşası (response DTO), kaynak tüketimi (rate limit, boyut limitleri), BFLA (fonksiyon seviyesinde rol), mass assignment, SSRF, güvenlik yanlış yapılandırması, envanter (dokümansız endpoint), güvensiz 3. parti API tüketimi.
- **OIDC / JWT:** Authorization Code + PKCE (public client'larda secret yok). JWT doğrulamasında `iss`, `aud`, `exp`, `nbf`, algoritma allowlist (`none` ve HS/RS karışması yasak), JWKS cache ve rotasyon. Refresh token rotation + reuse detection. Servisler arası client-credentials, `azp` allowlist.
- **Mobil (MASVS):**
  - Güvenli depolama (Keychain/Keystore), pinning, debug ve root tespiti (istemci tarafı atlatılabilir).
  - **Asıl güven sunucuda:** App Attest ve Play Integrity verdict'leri, Android Key Attestation zinciri (Google root, `verifiedBootState`, `attestationApplicationId`), App Attest sayaç monotonluğu.
- **Kanıt bütünlüğü:** Nonce ile tazelik, donanım anahtarı imzası, C2PA manifest doğrulaması, hash bağlı yükleme. İmza "sahne gerçek" demez, bu yüzden recapture ve AI üretimi ayrıca kontrol edilir. Bkz. `docs/security/CAPTURE-INTEGRITY.md`.
- **Dosya yükleme:** Magic byte kontrolü, boyut ve süre limiti, izole işleme (ffmpeg sandbox), metadata temizliği, içerik URL'den çekilmez (SSRF).
- **Secret yönetimi:** Repoda düz metin olmaz (SOPS). Log, trace ve hata raporunda sızıntı yok. Sızıntı olursa önce rotate edilir, sonra temizlenir.
- **KVKK:** Veri minimizasyonu, amaçla sınırlılık, saklama süresi, açık rıza (versiyonlu), silme hakkı, yurt dışı aktarım, erişim logu.
- **Threat modeling:** STRIDE, veri akış diyagramı, güven sınırları (mobil ↔ edge ↔ servis ↔ veri).

## Bulgu yazımı

Her bulgu: **ne** (dosya:satır), **nasıl istismar edilir** (somut senaryo), **etki**, **öneri** (kod düzeyinde), **önem** (CVSS'e yakın gerekçe). Kanıtsız iddia yazılmaz. Yanlış pozitif ayıklanır.

## İnceleme kontrol listesi (güvenliğe dokunan her PR)

- [ ] Kimlik token'dan, sahiplik ve rol sunucuda kontrol ediliyor
- [ ] Girdi doğrulama ve limitler var
- [ ] Log ve hata çıktısında PII veya secret yok
- [ ] Kripto ve attestation doğrulaması kütüphane ile, kendi yazılmış kripto yok
- [ ] Yeni bağımlılığın CVE ve lisans durumu kontrol edilmiş

## Güncel bilgi

owasp.org (ASVS, API Top 10, MASVS/MASTG), developer.apple.com (App Attest), developer.android.com (Play Integrity, Key Attestation), c2pa.org spec, kvkk.gov.tr. Aylık takip: kullanılan bağımlılıklarda yeni CVE'ler, OWASP güncellemeleri, Apple ve Google attestation değişiklikleri, KVKK kararları.
