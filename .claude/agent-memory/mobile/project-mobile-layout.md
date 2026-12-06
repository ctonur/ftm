---
name: project-mobile-layout
description: ftm reposunda mobil kod gerçekte apps/mobile altında; doğrulama komutları ve galeri kapatma (TG-0025) sonrası durum
metadata:
  type: project
---

- 2026-12-06: Kod `apps/mobile` (tek Expo uygulaması, paket adı @trafik-gozu/mobile), doküman `docs/apps/mobile-user.md` + `apps/mobile/README.md`. Sahiplik `apps/mobile/**`.
- Doğrulama: `cd apps/mobile && npm run typecheck && npm run lint && npm test` (jest, ~15 sn). Sessiz `expo lint` çıktısı = temiz (exit 0 kontrol et).
- TG-0025: galeri yolu tamamen silindi (flag yok). `source` tipi sadece `'camera'`. `draftStore.hydrate()` eski `source !== 'camera'` kanıtları (submission yoksa) siler. Client EXIF okumaz, `originalFilename` göndermez.
- **Why:** ADR-013 + Faz 6 karar 2. **How to apply:** Galeri/picker geri getirme; EXIF zamanı sadece sunucuda (TG-0031).
- `expo-image-picker` hâlâ package.json'da (kullanılmıyor); kaldırmak paket/lock işlemi = insan onayı.
