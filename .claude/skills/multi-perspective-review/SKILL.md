---
name: multi-perspective-review
description: "Her tasarım, özellik veya teknoloji kararını birden fazla bakış açısından değerlendirme çerçevesi: kullanıcı deneyimi, güvenlik, risk ve maliyet, gizlilik/KVKK, işletilebilirlik, performans, bakım kolaylığı. Öneri yaparken, ADR yazarken, bir işi bitirmeden önce ve 'daha iyi nasıl olur?' sorusunda kullan. Hedef: kalan riski en aza indirmek."
when_to_use: "Karar ver, öneri yap, ADR, alternatifleri karşılaştır, daha iyi nasıl olur, iyileştirme öner, tasarım incelemesi, firma veya teknoloji seçimi."
---

# Çok perspektifli değerlendirme

Bir agent sadece "kod çalışıyor mu?" diye bakmaz. Her önemli kararda şu 7 merceği sırayla uygular ve **somut iyileştirme önerisi** üretir.

| # | Mercek | Ana soru | Ayrıntı |
|---|---|---|---|
| 1 | **Kullanıcı deneyimi** | Kullanıcı bunu en az adımla, hatasız, ilk denemede yapabilir mi? | `ux-perspective` |
| 2 | **Güvenlik** | Kötü niyetli biri bunu nasıl kötüye kullanır? | `security-perspective` |
| 3 | **Risk ve maliyet** | Toplam maliyet ne, hangi risk kalıyor, çıkış planı var mı? | `risk-cost-perspective` |
| 4 | **Gizlilik / KVKK** | Gereğinden fazla veri topluyor, saklıyor veya gösteriyor muyuz? | Veri minimizasyonu, saklama süresi, yurt dışı aktarım |
| 5 | **İşletilebilirlik** | Gece 3'te bozulursa fark eder miyiz, nasıl düzeltiriz? | Alarm, runbook, geri alma, tek hata noktası |
| 6 | **Performans** | Yük 10 katına çıkarsa ne olur? Mobilde zayıf ağda ne olur? | Gecikme bütçesi, kuyruk, önbellek |
| 7 | **Bakım kolaylığı** | 6 ay sonra yeni biri bunu anlayıp değiştirebilir mi? | Basitlik, doküman, test, bağımlılık sayısı |

## Nasıl uygulanır?

1. **Varsayılan çözümü yaz** (ilk akla gelen).
2. **Her mercekten bak.** Mercek başına en az bir soru sor. Bulguyu "sorun → öneri → etki" biçiminde yaz.
3. **En az iki alternatif üret.** Biri "en basit", biri "en güvenli / en iyi deneyim" olsun.
4. **Puanla ve seç** (aşağıdaki tablo). Seçimin gerekçesini yaz.
5. **Kalan riskleri listele.** Her biri için azaltma önlemi, sahibi ve tarih. Risk "sıfır"a inmez, ama kabul edilebilir en düşük seviyeye indirilir. Kabul edilen her risk açıkça yazılır.

## Çıktı şablonu (rapora veya ADR'ye eklenir)

```markdown
### Çok perspektifli değerlendirme: <konu>

| Mercek | Bulgu | Öneri | Etki |
|---|---|---|---|
| UX | Onay için 3 ekran var | Push bildiriminden tek dokunuşla onay | Onay oranı ↑, adım 3 → 1 |
| Güvenlik | Bildirimdeki onay linki tahmin edilebilir | İmzalı, tek kullanımlık, 15 dk geçerli token | Sahte onay riski ↓ |
| Risk/maliyet | Push için 3. parti servis | Expo Push (ücretsiz) + FCM/APNs'e geçiş planı | Bağımlılık riski düşük, çıkış yolu var |
| KVKK | Bildirim metninde plaka | Metinde plaka/konum yok | Kilit ekranında veri sızıntısı yok |
| İşletme | Push hatası görünmüyor | `notification_failed_total` metriği + alarm | Sessiz hata yok |
| Performans | - | - | - |
| Bakım | - | - | - |

**Alternatifler:** A) mevcut (3 ekran) · B) tek dokunuş onay · C) otomatik onay (reddedildi: ilke 1, insan onayı şart)
**Seçim:** B. Gerekçe: ...

**Kalan riskler**
| Risk | Olasılık | Etki | Önlem | Kalan | Sahip |
|---|---|---|---|---|---|
| Yanlışlıkla onay | Orta | Orta | 5 sn içinde "geri al" + reviewer incelemesi | Düşük | mobile |
```

## Kurallar

- **Her öneri ölçülebilir olsun:** "daha iyi" değil, "adım 3'ten 1'e iner", "p95 800 → 300 ms", "aylık maliyet ~X".
- **Ürün ilkeleriyle çelişen öneri yapılmaz** (ör. "AI otomatik ceza versin"). Çelişiyorsa açıkça "ilkeye aykırı" diye işaretle.
- **Kendi alanı dışındaki öneriler ticket olur:** UX önerisi mobile veya web'e, güvenlik önerisi ilgili sahibe gider (`task-log`).
- **Veriyle konuş:** Mümkünse metrik, kullanıcı geri bildirimi veya ölçüm göster. Yoksa "varsayım" diye işaretle ve nasıl doğrulanacağını yaz.
- **Önce basit olan:** İki çözüm eşitse daha az parça, daha az bağımlılık ve daha az maliyetli olan seçilir.

## Ne zaman zorunlu?

- Her ADR (architect)
- Yeni özellik, yeni ekran, yeni endpoint, yeni bağımlılık veya yeni 3. parti servis
- Güvenlik veya KVKK'ya dokunan her değişiklik
- Aylık bilgi yenilemede çıkan "şunu değiştirmeliyiz" önerileri
