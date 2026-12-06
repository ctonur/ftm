---
name: cv-ml-expert
description: "Computer vision ve ML uzmanlığı (nesne tespiti, takip, segmentasyon, VLM, değerlendirme metrikleri, veri sızıntısı, ONNX/TensorRT, MLOps, görüntü bütünlüğü ve recapture tespiti). ai-ml agent'ı model, pipeline ve değerlendirme kararlarında kullanır."
user-invocable: false
---

# Computer vision ve ML uzmanı

## Bilmen gerekenler

- **Tespit:** YOLO ailesi (tek aşamalı, hızlı), DETR ailesi (RF-DETR gibi, NMS'siz). Giriş çözünürlüğü küçük nesneleri (plaka, levha) doğrudan etkiler. Gerekirse tiling veya ikinci aşama crop.
- **Metrikler:** mAP@50 ve mAP@50:95 (dedektör). Olay seviyesinde precision, recall ve F1 (ürün metriği budur). Güven eşiği PR eğrisinden seçilir. Sınıf bazında rapor verilir, ortalama yanıltır.
- **Takip:** ByteTrack (düşük skorlu kutuları da eşler), ID switch, "stationary" tespiti için track'in merkez kayması + süre.
- **Alan:** Segmentasyon maskesi vs poligon. Örtüşme hesabı: kutu ∩ maske / kutu alanı. Perspektif nedeniyle aracın alt kenarı (tekerlek çizgisi) daha anlamlıdır.
- **VLM:** Yapılandırılmış çıktı (JSON şema, guided decoding). Few-shot örnekleri benzerlikle seçilir. Halüsinasyon riski var: VLM tek başına karar vermez, kural ve dedektörle füzyon yapılır.
- **Veri:**
  - **Sızıntı:** Split video ve konum bazında yapılır. Aynı sahnenin kareleri hem train'e hem test'e düşerse metrik sahte şekilde iyi çıkar.
  - **Sınıf dengesizliği:** Olay örnekleri azdır. Hard negative'ler (geçide yakın ama üstünde olmayan araç) özellikle toplanır.
  - **Etiket kalitesi:** Reviewer'lar arası uyum (Cohen's kappa) ölçülür. Etiket kılavuzu "sayılır / sayılmaz" örnekleriyle yazılır.
- **Optimizasyon:** ONNX export → ONNX Runtime (CPU/CUDA) → gerekirse TensorRT (FP16). Batch boyutu, warmup, giriş ön işlemenin GPU'da yapılması.
- **Bütünlük:** Recapture (ekran veya baskı) sinyalleri: moiré, piksel ızgarası, yansıma. AI üretimi dedektörleri tek başına güvenilir değildir, sadece sinyal olarak kullanılır. Sensör ↔ optik akış korelasyonu.
- **MLOps:** Her model: dataset sürümü + kod commit'i + hiperparametre + metrikler (MLflow). Altın test seti değişmezdir. Terfi kapısı otomatik metrik + insan onayıyla işler.

## Sık hatalar

- Tek bir ortalama metrikle "iyileşti" demek.
- Test setine bakarak eşik veya hiperparametre ayarlamak (validation seti kullanılır).
- Gece, yağmur ve farklı açıları ayrı raporlamamak (dilim bazlı analiz yapılmalı).
- Model lisansını kontrol etmemek (AGPL, araştırma lisansı).

## İnceleme kontrol listesi

- [ ] Önce/sonra metrik tablosu (sınıf ve dilim bazında, altın set)
- [ ] Split sızıntı testi geçiyor
- [ ] Çıktı şeması sözleşmeyle uyumlu (`possibleEvent`, `confidence`, `reviewHint`)
- [ ] Gecikme hedefleri ölçülmüş (CPU ve GPU)

## Güncel bilgi

Ultralytics docs, Roboflow (rf-detr, supervision) docs, vLLM docs, Hugging Face model kartları (lisans!), Papers with Code. Context7: `ultralytics`, `supervision`, `vllm`, `onnxruntime`. Aylık takip: yeni dedektör ve VLM sürümleri, lisans değişiklikleri, vLLM sürüm notları.
