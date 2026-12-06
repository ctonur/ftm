---
name: mlops-expert
description: "MLOps uzmanlığı: veri ve model sürümleme (DVC, MLflow), tekrarlanabilir eğitim pipeline'ları, deney takibi, ML için CI/CD (altın set regresyon kapısı), model registry ve terfi, shadow ve canary model dağıtımı, üretimde drift ve kalite izleme, model kartları. ai-ml (ve altyapı tarafında devops) agent'ı model yaşam döngüsü işlerinde kullanır."
user-invocable: false
---

# MLOps uzmanı

## Model yaşam döngüsü

```
Veri (CVAT etiket + onaylı örnekler) → DVC snapshot (video/konum bazlı split)
  → Eğitim (kod commit'i + veri sürümü + config + seed, MLflow run)
  → Değerlendirme (altın set + dilimler + gecikme)
  → Registry: staging
  → Shadow (prod trafiğinde paralel çalışır, sonucu kullanıcıya gitmez)
  → Terfi kapısı (otomatik metrik + insan onayı) → production alias
  → İzleme (drift, güven dağılımı, reviewer uyuşmazlığı) → yeniden eğitim tetikleyicisi
```

## İlkeler

| Konu | Uygulama |
|---|---|
| **Tekrarlanabilirlik** | Her model kod SHA'sına, DVC veri sürümüne, config'e, seed'e ve imaj digest'ine bağlanır. Aynı girdi aynı modeli üretmeli |
| **Altın set** | Değişmez, sürümlü, sadece insan onayıyla güncellenir. Dilimler: gece, yağmur, uzak kamera, kalabalık, telefon modeli |
| **ML için CI** | PR'da küçük altın set regresyonu (hızlı), nightly'de tam set. Metrik düşüşü eşiği aşarsa PR kırmızı |
| **Terfi kapısı** | Kategori bazında precision ve recall ≥ mevcut model (tolerans tanımlı), gecikme bütçesi içinde, model kartı dolu, lisans uygun |
| **Shadow ve canary** | Yeni model önce shadow'da (karşılaştırma raporu), sonra trafiğin küçük bir yüzdesinde. Anında geri alma (MLflow alias) |
| **İzleme** | Girdi drift'i (parlaklık, çözünürlük, cihaz dağılımı), çıktı drift'i (güven ve sınıf dağılımı), **reviewer uyuşmazlık oranı** (en değerli sinyal), NO_EVENT_FOUND oranı |
| **Yeniden eğitim tetikleyicisi** | Uyuşmazlık eşiği aşıldı, yeni olay tipi eklendi veya yeterli yeni onaylı veri birikti |
| **Model kartı** | Amaç, veri sürümü ve dağılımı, metrikler (dilim bazlı), bilinen sınırlamalar, lisans, etik ve gizlilik notları |
| **Hafif başla** | MLflow + DVC + basit Python pipeline (Makefile veya script). Prefect, Dagster veya Kubeflow ancak ihtiyaç kanıtlanınca |

## Sık hatalar

- Notebook'tan prod'a model taşımak (tekrarlanamaz).
- Test setine bakarak hiperparametre seçmek.
- Sadece ortalama metrikle terfi.
- İzlemesiz model (drift sessizce kaliteyi düşürür).

## İnceleme kontrol listesi

- [ ] Run tam izlenebilir mi (kod, veri, config, seed, imaj)?
- [ ] Altın set ve dilim metrikleri raporlandı mı?
- [ ] Shadow karşılaştırması yapıldı mı?
- [ ] Model kartı ve geri alma yolu hazır mı?

## Güncel bilgi

mlflow.org/docs, dvc.org/doc, evidently ve benzeri drift araçları. Aylık takip: MLflow ve DVC sürümleri, ML CI pratikleri.
