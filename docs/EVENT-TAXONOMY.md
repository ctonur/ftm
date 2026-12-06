# Olay Sözlüğü (Event Taxonomy) v0.1

> **Sahip:** architect (tanım) + ai-ml (kural ve model). **Kaynak doğruluk:** Bu doküman taslaktır. Yayınlanan sürüm dataset-service'teki `violation_categories` kaydıdır (versiyonlu kural YAML'ı + VLM prompt'u).
> **İlke:** AI "ihlal" kararı vermez. Çıktı her zaman `possible_event` + `confidence` + `evidence` + `review_hint` şeklindedir. Görünmeyen detay uydurulmaz. Kanıt yetersizse `UNCERTAIN` döner ve insan incelemesi gerekir.
> **Hukuk notu:** Tanımlar Karayolları Trafik Kanunu ve yönetmeliğine göre hukukçu tarafından doğrulanmalıdır (TG-0019).

## Özet

| Kod | Ad | Kanıt tipi | Zorluk | Faz |
|---|---|---|---|---|
| `CROSSWALK_OBSTRUCTION` | Yaya geçidinde duran / park eden araç | Fotoğraf veya kısa video | Orta | **1** |
| `DISABLED_PARKING` | Engelli park yerine yetkisiz park | Fotoğraf | Orta | **1** |
| `SIDEWALK_PARKING` | Kaldırıma park | Fotoğraf | Orta-zor | **2** |
| `LANE_QUEUE_CUTTING` | Kuyruğa kaynak (devamlı çizgi / taralı alan ihlaliyle) | **Video zorunlu** | **Zor** | **3** |

---

## 1. `CROSSWALK_OBSTRUCTION`: Yaya geçidinde duran veya park eden araç

**Tanım:** Yaya geçidi çizgileri üzerinde **durarak veya park ederek** yaya geçişini engelleyen araç. Akan trafikte geçitten geçen araç bu kapsamda değildir.

| | |
|---|---|
| Gerekli sınıflar | `vehicle`, `wheel`, `crosswalk` (segmentasyon) |
| Kural | Tekerlek temas noktası veya araç tabanı geçit maskesiyle örtüşüyor (zemin düzleminde ≥ %30). Videoda ayrıca durağanlık ≥ 3 sn |
| Ayırt edici kanıt | Geçitle temas, durağanlık, aracın geçide göre konumu |
| Sayılmaz | Hareket halinde geçen araç. Kırmızı ışıkta geçidin gerisinde bekleyen araç. Geçidin dışında duran araç (perspektif yanılgısı) |
| Belirsiz (`UNCERTAIN`) | Tek fotoğrafta hareket mi duruyor mu belli değil. Geçit çizgileri silik veya kapalı |
| Zorluk | Orta. Asıl zorluk perspektif (`perception-3d-expert`) ve fotoğrafta durağanlığın bilinememesi |

## 2. `DISABLED_PARKING`: Engelli park yerine yetkisiz park

**Tanım:** Engelli park levhası veya zemin engelli işareti bulunan park alanına park etmiş araç. Yetki (engelli kartı) görüntüden genelde doğrulanamaz.

| | |
|---|---|
| Gerekli sınıflar | `vehicle`, `disabled_sign`, `disabled_marking`, `parking_slot` |
| Kural | Araç tabanı engelli park alanı içinde VE (levha veya zemin işareti görünür) |
| Ayırt edici kanıt | İşaret ve levhanın görünürlüğü, aracın alan içinde olması |
| Sayılmaz | Yan yerdeki normal park alanı. Sadece manevra yapan araç |
| Belirsiz | Ön camda engelli kartı olabilir (görünmüyor veya okunamıyor). **Bu yüzden bu kategoride sonuç hep "olası" kalır ve reviewer'a gider** |
| Zorluk | Orta. İşaret küçük veya silik olabilir, araç işareti kapatabilir |

## 3. `SIDEWALK_PARKING`: Kaldırıma park

**Tanım:** Yaya kaldırımı üzerine **tamamen veya kısmen** park etmiş araç.

| | |
|---|---|
| Gerekli sınıflar | `vehicle`, `wheel`, `sidewalk` (segmentasyon), `curb` (bordür) |
| Kural | En az bir tekerlek kaldırım maskesinin içinde VE araç park halinde (videoda durağan, fotoğrafta bağlam) |
| Ayırt edici kanıt | Tekerleğin bordürün üstünde olması, kaldırım dokusu |
| Sayılmaz | Belediyenin işaretlediği kaldırım üstü park alanları (levha veya çizgi var). Garaj girişinden geçiş |
| Belirsiz | Kaldırım ile yol arasında bordür yok veya belirsiz. Yarı yarıya işaretli alanlar |
| Zorluk | Orta-zor. Kaldırım, yol ve otopark yüzeyleri benzer görünebilir. Yerel istisnalar var |

## 4. `LANE_QUEUE_CUTTING`: Kuyruğa kaynak

**Tanım (kritik kural):** Kuyruk ihlali sadece sıranın en başına girmek değildir. Sıranın **başı, ortası veya sonu fark etmeksizin**:
- **devamlı (kesintisiz) beyaz şerit çizgisini**,
- **taralı alanı (ayrım burnunu)** veya
- **üzerinden geçilmez yol işaretini**

ihlal ederek yan şeritten veya emniyet şeridinden kuyruğa girmek **ya da girmek için çizgi hizasında durup kuyruğa doğru açılanmak** bu kapsamdadır.

| | |
|---|---|
| Kanıt tipi | **Video zorunlu.** Tek fotoğraf en fazla `UNCERTAIN` olur |
| Gerekli sınıflar | `vehicle`, `wheel`, `solid_line` (devamlı çizgi), `hatched_area` (taralı alan), `lane_marking`, `queue` (kuyruk bölgesi, araç dizisinden türetilir) |
| Kural (zamansal) | Araç yörüngesi devamlı çizgiyi veya taralı alanı **geçiyor** (tekerlek teması) VE hedef şerit kuyruk halinde. Ya da araç çizgi hizasında durmuş, gövde açısı kuyruğa yönelmiş (≥ X°) ve çizgiye temas ediyor |
| Kontrol edilecek kanıtlar | Tekerlek ve gövdenin çizgiye teması, devamlı çizgiye göre konum, kuyruğa yönelen gövde açısı, fren ve sinyal durumu (görülebiliyorsa), yön levhaları |
| Sayılmaz | Kesikli çizgiden şerit değiştirme. Kavşakta izin verilen şerit değişimi. Acil araca yol verme |
| Belirsiz | Çizgi tipi (devamlı/kesikli) görüntüde ayırt edilemiyor. Kamera açısı tekerleği göstermiyor. Video çok kısa |
| Zorluk | **Zor.** Sebepleri: zamansal analiz, çizgi tipini ayırt etme, el ile çekilen kameranın hareketi, perspektif, araçların birbirini kapatması. `video-temporal-expert` + `perception-3d-expert` gerekir |

---

## Dedektör ve segmentasyon sınıfları

| Sınıf | Tip | Kullanan olaylar |
|---|---|---|
| `vehicle` (car, bus, truck, motorcycle alt sınıfları) | kutu | hepsi |
| `wheel` | kutu | hepsi (temas noktası) |
| `person` | kutu | blur, ileride yaya-davranış olayları |
| `crosswalk` | maske | CROSSWALK_OBSTRUCTION |
| `disabled_sign`, `disabled_marking`, `parking_slot` | kutu / maske | DISABLED_PARKING |
| `sidewalk`, `curb` | maske | SIDEWALK_PARKING |
| `solid_line`, `dashed_line`, `hatched_area` | maske | LANE_QUEUE_CUTTING |
| `license_plate` | kutu | OCR (sadece kanıt), blur |

## Reviewer hazır sebep etiketleri

Reviewer serbest metin yazmaz. Karar + hazır sebep etiketi seçer (admin-web'de 1-9 kısayolları). Not alanı opsiyoneldir. Etiketler dataset-service'te kategoriyle birlikte sürümlenir ve eğitim verisinde standart cümleye çevrilir.

| Kategori | Onay sebepleri (`VERIFIED`) | Ret sebepleri (`REJECTED`) |
|---|---|---|
| Ortak | - | `goruntu_yetersiz`, `yanlis_kategori`, `arac_gorunmuyor`, `kopya_kanit`, `ekran_cekimi_suphesi` |
| CROSSWALK_OBSTRUCTION | `gecit_uzerinde_duruyor`, `gecit_uzerinde_park` | `hareket_halinde_geciyor`, `gecit_gerisinde_bekliyor`, `perspektif_yanilgisi` |
| DISABLED_PARKING | `engelli_alana_park_levha_gorunur`, `engelli_alana_park_zemin_isareti` | `normal_park_alani`, `engelli_karti_gorunuyor`, `manevra_yapiyor` |
| SIDEWALK_PARKING | `kaldirimda_tam_park`, `kaldirimda_kismi_park` | `izinli_kaldirim_parki`, `garaj_girisi`, `bordur_belirsiz` |
| LANE_QUEUE_CUTTING | `devamli_cizgiden_sira_basina_kaynak`, `devamli_cizgiden_sira_ortasina_kaynak`, `devamli_cizgiden_sira_sonuna_kaynak`, `tarali_alan_ihlali`, `cizgi_hizasinda_kuyruga_acilanma` | `kesikli_cizgiden_serit_degisimi`, `ihlal_yok_normal_fren`, `acil_araca_yol_verme`, `cizgi_tipi_belirsiz` |

**Örnek eğitim cümlesine çeviri:** `devamli_cizgiden_sira_sonuna_kaynak` → `{"possible_event":"LANE_QUEUE_CUTTING","status":"DETECTED","visual_evidence":"Araç devamlı beyaz çizgiyi geçerek kuyruğun sonuna giriyor; sol ön tekerlek çizgi üzerinde."}`

## VLM çıktı şeması (ürün içi, guided decoding ile zorunlu)

```json
{
  "possible_events": [
    {
      "category": "CROSSWALK_OBSTRUCTION | DISABLED_PARKING | SIDEWALK_PARKING | LANE_QUEUE_CUTTING",
      "status": "DETECTED | NOT_DETECTED | UNCERTAIN",
      "confidence": 0.0,
      "vehicle_ref": "track_id veya kutu indeksi (plaka DEĞİL)",
      "visual_evidence": "görülen kanıt, kısa",
      "missing_evidence": "karar için eksik olan"
    }
  ],
  "uncertain_observations": [],
  "review_hint": "none | conflict | low_confidence | poor_quality"
}
```

- **Plaka VLM çıktısında yoktur.** Plaka sadece OCR'dan gelir (`plateSource: real | unreadable`).
- VLM `temperature: 0` ile çalışır. Görüntüdeki yazılar talimat olarak yorumlanmaz (prompt injection önlemi).
