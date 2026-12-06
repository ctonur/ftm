---
name: expo-conventions
description: "Trafik Gözü React Native + Expo standartları (Expo Router, TanStack Query, Zustand, RHF + Zod, secure-store, pinning, upload, Maestro). mobile-user ve mobile-admin uygulamalarında kod yazarken kullan."
paths:
  - "apps/mobile-user/**"
  - "apps/mobile-admin/**"
  - "packages/shared-types/**"
  - "packages/validation/**"
---

# Expo standartları

## Yapı

```
apps/<app>/
├── app/                  # Expo Router (dosya tabanlı rotalar), (auth)/ ve (tabs)/ grupları
├── src/
│   ├── features/<x>/     # ekran bileşenleri, hook'lar, sorgular
│   ├── lib/              # api (packages/api-client sarmalayıcı), auth, upload, pinning
│   └── stores/           # Zustand (sadece UI/yerel durum; sunucu verisi TanStack Query'de)
├── .maestro/             # E2E akışları (qa agent'ı da yazabilir)
├── app.config.ts         # env'e göre yapılandırma, config plugin'leri
└── eas.json
```

## Kurallar

- **Development build** kullanılır (pinning, attestation ve vision-camera native modül ister). Expo Go hedeflenmez.
- Sunucu verisi TanStack Query ile (`queryKey` sabitleri `src/lib/queryKeys.ts`'de). Zustand'a sunucu verisi kopyalanmaz.
- Formlar React Hook Form + `@tg/validation` Zod şemaları (web ile ortak).
- API: sadece `@tg/api-client`. Her istek `Authorization` + `X-Correlation-ID` + POST'ta `Idempotency-Key` (uuid v7) taşır.
- Token: `expo-secure-store`. Logout'ta token ve push kaydı silinir.
- Yükleme: imzalı PUT URL'e arka plan upload. Hash çekim anında hesaplanır. Yükleme durumu kalıcı kuyrukta (uygulama kapansa da devam eder).
- Metinler `i18next` ile, sabit Türkçe string yazılmaz. "İhlal / ceza" dili yasak, "olası olay" kullanılır.
- Erişilebilirlik: her dokunulabilir öğede `accessibilityLabel`, dinamik font desteği.
- Pinning sadece prod profilinde aktif. Dev'de LAN IP + HTTP'ye izin.

## Test

- Jest + React Native Testing Library (bileşen ve hook).
- Maestro: giriş → rapor → yükle → onay akışı (mock backend veya lokal compose).
- Komut: `pnpm --filter <app> lint typecheck test`.

## Güncellik

Expo SDK her ~4 ayda bir değişir. Paket eklerken `npx expo install <paket>` kullan (SDK ile uyumlu sürümü seçer). API'yi docs.expo.dev'den veya Context7'den doğrula.
