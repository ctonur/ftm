---
name: nvidia-edge-expert
description: "NVIDIA GPU ve edge yığını uzmanlığı: CUDA, TensorRT (FP16/INT8 kalibrasyon), ONNX Runtime CUDA/TensorRT EP, DeepStream (GStreamer tabanlı video analitiği), Triton Inference Server, NVDEC/NVENC donanım kod çözme, Jetson ailesi (JetPack, DLA), profil çıkarma (Nsight Systems) ve GPU boyutlandırma. Modeli hızlandırma, GPU maliyetini düşürme ve edge/kamera kutusu dağıtımında kullan."
user-invocable: false
---

# NVIDIA GPU ve edge uzmanı

## Bizdeki yeri

- **Bulut GPU** (DigitalOcean GPU Droplet): ai-service ve vLLM. Hedef: en az GPU ile en çok analiz.
- **İleride edge** (belediye kamerası veya saha kutusu): Jetson sınıfı cihazda gerçek zamanlı tespit, sunucuya sadece olay gönderimi (gizlilik + bant genişliği).
- **Mobil** cihaz üstü model NVIDIA değil (CoreML / LiteRT), ama aynı optimizasyon ilkeleri geçerli.

## Optimizasyon yolu

```
PyTorch model → ONNX export (dinamik batch, opset sabit) → doğrulama (çıktı farkı < eşik)
  → ONNX Runtime CUDA EP (kolay, iyi başlangıç)
  → TensorRT engine (FP16 → ölçüm → gerekirse INT8 + temsil edici kalibrasyon seti)
  → Triton (çoklu model, dinamik batching, model sürümleme) veya doğrudan ai-service içinde
```

| Konu | İlke |
|---|---|
| **Hassasiyet** | Önce FP16 denenir, doğruluk kaybı altın sette ölçülür. INT8 sadece kalibrasyon seti gerçek dağılımı (gece, yağmur, telefon açıları) temsil ediyorsa kullanılır |
| **Ön ve son işleme** | Genelde darboğaz burasıdır. Decode, resize ve normalize GPU'da yapılır (NVDEC, CUDA kernel'leri veya DALI). CPU ↔ GPU kopyası en aza indirilir |
| **Batching** | Kuyruktan gelen kareler batch'lenir. Gecikme bütçesi içinde dinamik batch boyutu seçilir |
| **Bellek** | VLM ve dedektör aynı GPU'daysa bellek bölünür (vLLM `gpu_memory_utilization`). Model boyutlandırma için `hf-mem` skill'i |
| **DeepStream** | Çok kanallı canlı akış (RTSP kameralar) için. Bizim yükleme tabanlı akışta gerekmez. Canlı akış fazında değerlendirilir |
| **Jetson** | JetPack sürümü TensorRT ve CUDA sürümünü belirler. Engine cihaz üzerinde derlenir (taşınabilir değildir). DLA çekirdekleri ile güç ve verim dengelenir |
| **Profil** | Nsight Systems ile zaman çizelgesi, `nvidia-smi dmon` ve DCGM exporter ile kullanım (Grafana) |

## GPU boyutlandırma ve maliyet

- Ölçülecekler: kare başına gecikme (p50 / p95), GPU kullanımı, saatlik analiz kapasitesi.
- Maliyet hesabı: `analiz başına maliyet = GPU saat ücreti / saatlik analiz kapasitesi`. **Hedef bu sayıyı düşürmek.**
- Kuyruk uzunluğuna göre ölçekleme (KEDA veya script). Boşta kalan GPU kapatılır. Eğitim Spot GPU'da yapılır.

## Sık hatalar

- TensorRT engine'ini farklı GPU veya sürümde çalıştırmaya çalışmak.
- INT8'i temsili olmayan kalibrasyon setiyle yapmak.
- Darboğaz CPU'daki decode iken modeli optimize etmek.
- Isınma (warmup) yapmadan ölçmek.

## İnceleme kontrol listesi

- [ ] Optimizasyon öncesi ve sonrası doğruluk (altın set) + gecikme + verim tablosu var mı?
- [ ] Profil darboğazı gösterdi mi (tahmin değil ölçüm)?
- [ ] Engine ve sürüm uyumluluğu imajda sabitlendi mi?
- [ ] Analiz başına maliyet hesaplandı mı?

## Güncel bilgi

docs.nvidia.com (TensorRT, DeepStream, Triton, JetPack, CUDA), onnxruntime.ai (CUDA/TensorRT EP). Aylık takip: TensorRT ve JetPack sürüm notları, yeni Jetson donanımı, CUDA uyumluluk matrisi.
