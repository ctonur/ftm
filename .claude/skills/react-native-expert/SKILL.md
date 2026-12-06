---
name: react-native-expert
description: "React Native + Expo uzmanlığı (New Architecture, development build, config plugin ve native modül yazımı, kamera/video, arka plan işleri, performans, mobil güvenlik, mağaza süreçleri). mobile agent'ı tasarım ve incelemede kullanır."
user-invocable: false
---

# React Native + Expo uzmanı

## Bilmen gerekenler

- **New Architecture** (Fabric, TurboModules, JSI) varsayılan. Native modüller Expo Modules API ile (Swift / Kotlin) yazılır, config plugin ile prebuild'e entegre edilir.
- **Development build vs Expo Go:** Native modül (pinning, attestation, vision-camera, freeRASP, capture-signer) → development build şart.
- **Kamera:** `react-native-vision-camera` (format seçimi, video codec, frame processor ileride on-device ML için). Çekim sonrası dosya `expo-file-system`'de, hash native tarafta stream olarak hesaplanır (büyük video JS belleğine alınmaz).
- **Arka plan:** iOS kısıtlıdır. Upload için `URLSession` background (expo-file-system background upload). Uygulama öldürülürse yeniden başlatmada kuyruk devam eder.
- **Performans:** FlashList (uzun liste), `React.memo` ve sabit callback'ler, büyük görsel için `expo-image` (cache), JS thread'inde ağır iş yapma, Hermes profiler.
- **Güvenlik:** `expo-secure-store` (Keychain/Keystore), pinning (2 pin + rotasyon planı), App Attest / Play Integrity ve donanım anahtarı (native), freeRASP. JS bundle okunabilir kabul edilir, sır JS'te tutulmaz.
- **Navigasyon:** Expo Router. Deep link'ler doğrulanır (universal links / app links).
- **Mağaza:** İzin metinleri, gizlilik etiketleri, hesap silme zorunluluğu, kamera ve konum gerekçeleri. Expo SDK yükseltmesi her ~4 ayda bir yapılır (`npx expo install --fix`).

## Sık hatalar

- Sunucu verisini Zustand'a kopyalamak (TanStack Query'de tutulmalı).
- Büyük dosyayı base64'e çevirmek (bellek patlar).
- Android ve iOS izin akışlarındaki farkları test etmemek.
- Prod build'i hiç fiziksel cihazda test etmemek (pinning ve attestation emülatörde farklı davranır).

## İnceleme kontrol listesi

- [ ] Native kod değiştiyse iki platformda da build alınmış
- [ ] Bellek: büyük medya JS'e alınmıyor
- [ ] Offline ve kesinti senaryosu test edilmiş
- [ ] Erişilebilirlik etiketleri ve dinamik font

## Güncel bilgi

docs.expo.dev (SDK changelog), reactnative.dev/blog, react-native-vision-camera docs. Context7: `expo`, `react-native`, `react-native-vision-camera`. Aylık takip: Expo SDK sürümü, RN sürümü, Apple ve Google mağaza politika değişiklikleri.
