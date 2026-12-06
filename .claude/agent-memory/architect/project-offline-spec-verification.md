---
name: project-offline-spec-verification
description: Dış spesifikasyonlar (C2PA, EXIF/XMP, OpenAPI Overlay) repoda yok; çevrimdışı yazılan eşlemeler NOT VERIFIED işaretlenir
metadata:
  type: project
---

Repoda EXIF (CIPA DC-008), XMP, C2PA ve OpenAPI Overlay spesifikasyon metni yok; web kapalı (kural 0). TG-0028'de gps-and-time.md §7 tablosu ve docs/api/drafts/*.overlay.json bu yüzden "çevrimdışı doğrulanamadı" notuyla yazıldı.

**Why:** Kural 8 (API'yi hafızadan uydurma) + kural 0. Yerel doğrulanabilen kaynaklar: node_modules tip tanımları (ör. expo-location izin tipleri), mevcut kod (mp4-duration.ts mvhd okuma).

**How to apply:** Spesifikasyona dayanan tablo yazarken önce node_modules ve repoda ara; bulunamazsa doğrulama durumunu dokümana ve rapora NOT VERIFIED olarak yaz, insandan spesifikasyon dosyası iste. C2PA manifest işi başlamadan §7 tekrar kontrol edilmeli. İlgili: [[project-phase-numbering]]
