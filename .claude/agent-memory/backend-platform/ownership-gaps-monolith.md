---
name: ownership-gaps-monolith
description: ftm monolitinde backend-platform ticket'larının kod yolu çoğu zaman backend-core'un reports/ modülüne düşüyor; çevrimdışı EXIF doğrulama yöntemi
metadata:
  type: project
---

- 2026-12-06: Kanıt indirme/finalize kodu (`modules/reports/evidence-upload.service.ts`, `evidence.controller.ts`) backend-core yoludur (ownership.json); `modules/evidence/**` ve `common/**` bizim. Bizim ticket'ımız (TG-0035 gibi) reports/ içine yazmayı gerektiriyorsa kodlama, sahiplik kararı için architect'e ticket aç (TG-0036 örneği). `docs/api/drafts/` architect yolu.
- 2026-12-06: Çevrimdışı EXIF tag doğrulaması: `sharp(...).withExif({IFD2:{DateTimeOriginal,...}})` etiketleri ADIYLA yazar; bizim okuyucu geri okuyabiliyorsa tag numaraları doğrulanmış olur (file-time.spec.ts).
- 2026-12-06: Entegrasyon testleri `npm run test:api:integration` (root, scripts/test-api-integration.sh) ister ve `.env` kaynaklar; agent `.env` okuyamaz, DB paylaşımlı ve backend-core migration'ı yazarken kararsız olabilir. NOT VERIFIED olarak raporla.
