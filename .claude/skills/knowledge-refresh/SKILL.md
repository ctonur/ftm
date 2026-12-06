---
name: knowledge-refresh
description: "Aylık bilgi yenileme. Agent kendi uzmanlık alanındaki yenilikleri (yeni sürümler, kırıcı değişiklikler, deprecation'lar, CVE'ler, lisans değişiklikleri, yeni en iyi pratikler) araştırır, koddaki etkisini tarar, hafızasını günceller, uzmanlık skill'i için güncelleme önerir ve aylık rapor yazar. Her ayın ilk iş günü her agent çalıştırır."
when_to_use: "Aylık bilgi yenileme, knowledge refresh, alanımda ne değişti, sürüm takibi, deprecation taraması, uzmanlığımı güncelle."
---

# Aylık bilgi yenileme (her agent, her ayın ilk iş günü)

Amaç: Her agent kendi alanının **güncel uzmanı ve mimarı** olarak kalır. Model eğitilmez. Bilgi skill'lere, hafızaya ve dokümanlara işlenerek kalıcı hale gelir.

> **Çevrimdışı mod:** Web erişimi kapalıdır. Araştırma adımı için insandan onay ve gerekirse kaynak (release notes dosyası vb.) istenir. Onay yoksa sadece yerel tarama yapılır: `npm outdated`, `npm audit` (yerel veritabanıyla), kurulu sürümler, koddaki deprecated kullanımlar.

## Adımlar

1. **Kapsamı çıkar:** Kendi uzmanlık skill'lerinin "Aylık takip" maddeleri + sahip olduğun yollardaki bağımlılıklar (`package.json`, `pyproject.toml`, Dockerfile taban imajları, Terraform provider'ları).
2. **Araştır** (resmi kaynaklar önce: release notes, changelog, güvenlik duyuruları; Context7 ve WebSearch):
   - Yeni major/minor sürümler, kırıcı değişiklikler, deprecation'lar
   - Bağımlılıklarımızda yeni CVE'ler
   - Lisans değişiklikleri (özellikle modeller ve altyapı bileşenleri)
   - Alanında yaygınlaşan yeni pratikler (kaynakla)
   - Proje dışı varsayımı bozan olaylar (ör. bir projenin bakım moduna girmesi, MinIO örneğindeki gibi)
3. **Koddaki etkiyi tara:** Deprecated API kullanımı (`grep`), eski sürüm pinleri, artık önerilmeyen desenler.
4. **Hafızanı güncelle:** `.claude/agent-memory/<agent>/MEMORY.md`. Eskimiş bilgiyi sil, yeni öğrenileni ekle (kısa, tarihli, kaynaklı). Kodda veya dokümanda zaten olanı yazma.
5. **Skill güncelleme önerisi:** Uzmanlık skill'i (ör. `typescript-expert`) eskimişse, **diff olarak** raporuna yaz. Skill dosyaları korunur (hook engeller), değişikliği insan uygular.
6. **Görev aç:** Yükseltme, migration veya CVE düzeltmesi gereken her iş için `task-log` ile görev (öncelik + kabul kriteri).
7. **Mimari etki:** Bir değişiklik mimariyi etkiliyorsa (ör. bileşen değişimi), architect için ADR önerisi görevi aç.

## Rapor: `docs/knowledge/YYYY-MM/<agent>.md`

```markdown
# <agent>: YYYY-MM bilgi yenileme
Özet: <tek satır>

## Alanımda değişenler
| Konu | Ne değişti | Kaynak | Bize etkisi | Aksiyon |
|---|---|---|---|---|

## Koddaki etkiler (deprecated kullanım, eski pin)
## CVE ve lisans
## Hafızada güncellenenler
## Skill güncelleme önerisi (diff)
## Açılan görevler
```

## Kurallar

- Her iddia için kaynak linki. Kaynağı olmayan "yenilik" yazılmaz.
- Sürüm numarasını hafızadan değil, kaynaktan al.
- "Hiçbir şey değişmedi" de geçerli bir sonuçtur. Uydurma bulgu yazma.
- Her agent sadece kendi raporunu (`docs/knowledge/YYYY-MM/<agent>.md`) ve kendi hafızasını yazabilir (sahiplik hook'u bunu zorlar). Architect, ayın raporlarını `docs/knowledge/YYYY-MM/README.md`'de özetler.
