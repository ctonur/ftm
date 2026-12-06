# mobile-user: Vatandaş Uygulaması

> **Sahip agent:** Mobile · **Yol:** `apps/mobile-user` · **Platform:** iOS + Android · **Dağıtım:** App Store, Google Play
> Container değildir. Telefonda çalışır ve `https://api.<domain>/api/v1` adresine bağlanır.

## Ana akış

```
Giriş (Keycloak, PKCE) → KVKK rıza ekranı → Ana sayfa (raporlarım)
  → "Yeni bildirim" → çekim oturumu (sunucu nonce'u) → Kamera (foto / video ≤ 60 sn). GALERİ YOK
  → native modül: SHA-256 + C2PA manifesti (zaman, GPS, sensör özeti, nonce) → donanım anahtarıyla imza
  → Konum (otomatik, gerekirse elle düzeltme) → kategori tahmini (opsiyonel) + not
  → Gönder → yükleme ilerlemesi (arka planda devam eder)
  → Push: "Olası olay tespit edildi" → Sonuç ekranı (bulanık kare + kutular + AI açıklaması)
  → [Onaylıyorum] [Hayır, yanlış] [Farklı bir durum] → zaman çizelgesi
```

## Teknoloji

| Alan | Seçim |
|---|---|
| Framework | **React Native + Expo** (managed + **development build**: native modüller gerektiği için Expo Go yetmez), TypeScript strict |
| Navigasyon | Expo Router (dosya tabanlı) |
| Sunucu state | TanStack Query (cache, retry, offline kuyruk) |
| Yerel state | Zustand |
| Form ve doğrulama | React Hook Form + Zod (`packages/validation`) |
| API client | `packages/api-client` (OpenAPI'den üretilir, `openapi-typescript` + `openapi-fetch`) |
| Auth | `expo-auth-session` (OIDC Authorization Code + PKCE), token'lar `expo-secure-store`'da (Keychain / Keystore) |
| Kamera | `react-native-vision-camera` (video kalitesi, ileride on-device frame processor). Basit alternatif: `expo-camera` |
| Konum | `expo-location` (doğruluk değeri de gönderilir) |
| Yükleme | `expo-file-system` arka plan upload (imzalı PUT URL'e doğrudan) |
| Hash | Native SHA-256 (büyük video için stream okumalı modül), çekim anında hesaplanır |
| Harita | MapLibre (`@maplibre/maplibre-react-native`) + OpenStreetMap tabanlı tile (tescilli API bağımlılığı yok) |
| Push | `expo-notifications` |
| Güvenlik | Certificate pinning: `react-native-ssl-public-key-pinning` (prod, 2 pin). **freeRASP** (root, jailbreak, Frida, debugger, emülatör, yeniden paketleme) |
| **Kanıt imzası** | Kendi native modülümüz `capture-signer` (Swift + Kotlin, Expo config plugin): App Attest / Play Integrity + Key Attestation, Secure Enclave / StrongBox anahtarı, `c2pa-swift` / `c2pa-android` ile C2PA manifesti. **İmza ve anahtar işlemleri JS'te değil, native kodda yapılır.** Ayrıntılar: [security/CAPTURE-INTEGRITY.md](../security/CAPTURE-INTEGRITY.md) |
| Sensör | `expo-sensors` (jiroskop ve ivmeölçer, video süresince 10 Hz özet) |
| i18n | `i18next` (TR, EN) |
| Hata izleme | Sentry SDK (DSN self-hosted GlitchTip'e yönlendirilir) |
| Test | Jest + React Native Testing Library, E2E: **Maestro** |
| Kalite | ESLint, Prettier, `tsc --noEmit`, SonarQube (TS) |

## Kullandığı API'ler

| Servis | Endpoint'ler |
|---|---|
| report | `GET/DELETE /users/me`, `POST /consents`, `POST/GET/PATCH /reports`, `PUT /reports/{id}/location`, `POST /reports/{id}/submit`, `GET /reports/{id}/timeline`, `POST /reports/{id}/feedback` |
| media | `POST /reports/{id}/evidence/uploads`, `POST .../complete`, `GET /reports/{id}/evidence`, `GET /evidence/{eid}/download-url` |
| dataset | `GET /violation-categories` |
| media (cihaz) | `GET /devices/challenge`, `POST /devices/register`, `POST /capture-sessions` |
| notification | `POST/DELETE /push-tokens`, `GET /notifications`, `PATCH /notifications/{id}/read`, `GET/PATCH /notification-preferences` |

## Ekranlar

| Ekran | Not |
|---|---|
| Onboarding + KVKK rıza | Versiyonlu. Yeni versiyon çıkınca tekrar sorulur |
| Raporlarım | Durum rozeti, çekerek yenileme |
| Yakala | Kamera, süre sayacı. Galeri butonu yok (TG-0025: kod yolu kaldırıldı, `expo-image-picker` plugin'i `app.json`'dan çıkarıldı, fotoğraf kütüphanesi izni istenmez; eski sürümde galeriden eklenmiş taslak kanıtları ilk açılışta cihazdan silinir). Cihaz `untrusted` ise "Bu cihazdan kanıt gönderilemez" ekranı |
| Rapor detayı | Kanıtlar (bulanık), harita, zaman çizelgesi |
| AI sonucu ve onay | "Olası olay" dili kullanılır, güven çubuğu, 3 buton |
| Bildirimler, Ayarlar | Bildirim tercihleri, hesap silme |

## Ortam yapılandırması

`app.config.ts` + `EXPO_PUBLIC_API_URL`, `EXPO_PUBLIC_OIDC_ISSUER`, `EXPO_PUBLIC_OIDC_CLIENT_ID` (public client, secret yok).

- **Lokal:** API adresi bilgisayarın LAN IP'si olur (`http://192.168.x.x`). Android emülatörde `10.0.2.2`, iOS simülatörde `localhost` kullanılır.
- **Prod:** Pinning aktif, HTTP yasak.

## Build ve dağıtım

| Aşama | Yöntem |
|---|---|
| MVP | **EAS Build** + EAS Submit (ADR: bulut bağımlılığı var, sonra yerel build'e geçilebilir) |
| Bağımsız | `expo prebuild` + GitHub Actions: macOS runner (Xcode / Fastlane) ve Linux runner (Gradle) |
| Test dağıtımı | TestFlight, Google Play internal testing |
| Güvenlik taraması | MobSF (APK / IPA statik analiz), CI'da |

## Mağaza gereksinimleri

Kamera, mikrofon ve konum izin metinleri (TR), gizlilik politikası URL'i, App Store "privacy nutrition label", Play "Data safety" formu, hesap silme yolu (Apple ve Google zorunlu kılıyor).

## Bitti tanımı

- [ ] Maestro E2E: giriş → rapor oluştur → yükle → onayla (mock backend ile)
- [ ] Yükleme kesintisinde (uçak modu) devam ettiği test edilmiş
- [ ] Pinning prod build'de aktif, dev build'de kapalı
- [ ] Erişilebilirlik: buton etiketleri, dinamik font
