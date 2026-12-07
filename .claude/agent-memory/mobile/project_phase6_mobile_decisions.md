---
name: phase6-mobile-decisions
description: Faz 6 mobil (TG-0030/0034) için kalıcı kararlar ve bilinen eksikler: harita, X-Client-Time, api-client boşluğu
metadata:
  type: project
---

Mobil uygulama yolu `apps/mobile` (docs'taki `mobile-user` değil). Testler `apps/mobile/__tests__`.

- Harita: `MapProvider` + paket gerektirmeyen raster `TileMap`. MapLibre kurulu değil (paket kurulumu insan onayı). Tile URL sadece yerel/özel host veya API ile aynı host olabilir (`features/location/mapProvider.ts`), aksi halde harita kapalı. **Why:** kural 0 (tile istekleri konum sızdırır). **How to apply:** yeni harita kodunda dış host'a asla istek; MapLibre gelirse aynı `MapProvider` kontrolünü koru.
- X-Client-Time `lib/clientTime.ts` fetchImpl sarmalayıcısıyla ekleniyor (api-client web'in). Kalıcısı TG-0039; bitince sarmalayıcı ve `ReportLocationInput` genişletmesi silinir.
- API bilinmeyen alanı 400 ile reddeder (`forbidNonWhitelisted`): mobil, TG-0029 API'sinden önce yayına çıkmamalı.
- Konum payload'ı `buildLocationInput` izin listesiyle kurulur; rakım/yön/hız asla okunmaz/gönderilmez.
- Test yazarken: `expo-location` mock'u `jest.setup.ts`'te; izin ayrıntısı (ios/android.accuracy) test başına `mockResolvedValueOnce` ile verilir. `mapProvider` UI testlerinde `jest.mock` ile açılıp kapatılır.
