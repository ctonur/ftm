---
name: risk-cost-perspective
description: "Risk ve maliyet bakış açısı: teknoloji, firma veya bulut servisi seçerken toplam sahip olma maliyeti, satıcı bağımlılığı, KVKK ve veri konumu, güvenlik geçmişi, SLA, çıkış planı; risk kaydı (olasılık × etki) ve kalan riski en aza indirme. 'Bu firma ucuz ama riskli mi?' gibi kararlarda kullan."
when_to_use: "Firma seç, servis seç, maliyet, ucuz mu, risk, vendor, SaaS mı self-host mu, bulut sağlayıcı, lisans, çıkış planı, risk kaydı."
---

# Risk ve maliyet bakış açısı

Amaç en ucuz değil, **kabul edilebilir risk seviyesinde en düşük toplam maliyet**. Risk hiçbir zaman tam sıfır olmaz. Hedef, kalan riski bilinçli olarak en düşük seviyeye indirmek ve kabul edileni açıkça yazmak.

## Seçim yaparken bakılacaklar

| Boyut | Sorular |
|---|---|
| **Toplam maliyet** | Lisans + altyapı + **insan zamanı** (kurulum, bakım, güncelleme, nöbet). 12 ve 36 aylık tahmin. Kullanım artınca maliyet nasıl ölçekleniyor (doğrusal mı, sıçramalı mı)? |
| **Bağımlılık (lock-in)** | Açık standart mı (S3, OIDC, OpenTelemetry, SQL)? Verimizi dışa aktarabilir miyiz? Geçiş kaç hafta sürer? |
| **KVKK ve veri konumu** | Veri hangi ülkede? Yurt dışı aktarım mı? Alt işleyenler kimler? DPA imzalanıyor mu? |
| **Güvenlik** | Sertifikalar (ISO 27001, SOC 2), son 2 yıldaki ihlal ve olaylar, tedarik zinciri geçmişi, MFA ve SSO desteği |
| **Süreklilik** | Firma veya proje sağlığı: bakım aktif mi, finansman, topluluk. Açık kaynakta lisans değişikliği riski (MinIO'nun arşivlenmesi, YOLO'nun AGPL lisansı gibi örnekler) |
| **SLA ve destek** | Erişilebilirlik taahhüdü, destek seviyesi, olay iletişimi |
| **Çıkış planı** | Bu servis yarın kapanırsa veya fiyatı 3 katına çıkarsa ne yaparız? Plan yazılı mı, test edildi mi? |

## Karar matrisi

Ağırlıkları karar başına architect belirler. Toplam 100'dür.

```markdown
| Kriter (ağırlık) | Seçenek A: Self-host | Seçenek B: SaaS X | Seçenek C: SaaS Y |
|---|---|---|---|
| Maliyet 36 ay (25) | 3/5 | 4/5 | 5/5 |
| KVKK / veri konumu (20) | 5/5 | 2/5 (ABD) | 4/5 (AB) |
| Güvenlik (20) | 3/5 (bizim sorumluluk) | 5/5 | 3/5 (2025'te ihlal) |
| Bağımlılık / çıkış (15) | 5/5 | 3/5 | 2/5 (özel API) |
| İşletme yükü (10) | 2/5 | 5/5 | 5/5 |
| Süreklilik (10) | 4/5 | 5/5 | 3/5 |
| **Ağırlıklı toplam** | ... | ... | ... |
```

**Bir kriter "kırmızı çizgi" olabilir.** Örneğin KVKK uyumsuzsa toplam puan ne olursa olsun elenir.

## Risk kaydı (`docs/security/risk-register.md`)

| ID | Risk | Olasılık (1-5) | Etki (1-5) | Skor | Önlem | Kalan skor | Sahip | Gözden geçirme |
|---|---|---|---|---|---|---|---|---|

- **Skor = olasılık × etki.**
- **15 ve üstü:** Önlem alınmadan ilerlenmez.
- **8-14:** Önlem planı ve tarih zorunlu.
- **7 ve altı:** İzlenir.
- Her önlemden sonra kalan skor yeniden hesaplanır. **Hedef: her riski 7'nin altına indirmek.** İndirilemiyorsa insan onayıyla "kabul edilmiş risk" olarak yazılır, gerekçe ve bitiş tarihiyle.

## Riski azaltma sırası

1. **Ortadan kaldır:** O özelliği veya veriyi hiç kullanma (ör. plaka metnini saklama).
2. **Azalt:** Teknik önlem (şifreleme, en az yetki, rate limit, attestation).
3. **Böl:** Tek hata noktasını kaldır (yedek sağlayıcı, çoklu bölge, çıkış planı).
4. **Aktar:** Sözleşme, SLA, sigorta.
5. **Kabul et:** Bilinçli, yazılı, süreli ve insan onaylı.

## Projemiz için bilinen örnekler

| Karar | Ucuz ama riskli seçenek | Önerilen | Neden |
|---|---|---|---|
| Nesne tespiti modeli | YOLO, repo private iken (AGPL) | Repo public ise YOLO, değilse RF-DETR | Lisans ihlali riski |
| Object storage | MinIO topluluk sürümü | SeaweedFS (lokal) + DO Spaces (prod) | Proje arşivlendi, güvenlik yaması yok |
| VLM | Harici API (ucuz başlangıç) | Kendi GPU'muzda Qwen, harici API varsayılan kapalı | KVKK yurt dışı aktarım |
| Eğitim | Hugging Face Jobs | Kendi GPU droplet'imiz | Kişisel veri Hub'a gitmez |
| Güvenlik araçları | Sürümü pinlenmemiş Trivy/action | Sürüm ve SHA pinli | Tedarik zinciri saldırısı geçmişi |

## Kontrol listesi

- [ ] En az 2 alternatif karşılaştırıldı (biri self-host veya açık kaynak)
- [ ] 36 aylık toplam maliyet tahmini var (insan zamanı dahil)
- [ ] KVKK ve veri konumu kontrol edildi
- [ ] Çıkış planı yazıldı
- [ ] Yeni riskler risk kaydına eklendi, kalan skor 7'nin altında ya da insan onaylı
