---
name: vlm-training-recipe
description: "Trafik Gözü eğitim tarifi: kritik kare seçimi, reviewer sebep etiketlerinden eğitim verisi üretimi, veri dengesi, hard-negative ağırlıklandırma, eğitim tetikleme eşiği, YOLO-Seg ve VLM QLoRA eğitimi, altın set kapısı ve insan onaylı terfi. ai-ml agent'ı dataset hazırlama ve model eğitimi işlerinde kullanır."
when_to_use: "Eğitim verisi hazırla, dataset export, LoRA eğit, YOLO eğit, model yeniden eğit, hard negative, kare seçimi, eğitim ne zaman."
---

# Eğitim tarifi

Olay tanımları: `docs/EVENT-TAXONOMY.md`. Genel ilkeler: `mlops-expert`, `vlm-foundation-expert`, `cv-ml-expert`.

## 1. Kare seçimi (analizde ve eğitimde aynı)

1. ffmpeg ile 10 sn video → **1.5 fps** (12-15 kare). Ham 30 fps VLM'e verilmez.
2. Dedektör + segmentasyon + ByteTrack her karede çalışır.
3. **Kritik 4-6 kare** seçilir: araç veya tekerlek ile ilgili bölgenin (geçit, kaldırım, çizgi, engelli alanı) **kesiştiği** kareler. Kesişim yoksa en net kareler (Laplacian) seçilir.
4. VLM'e şunlar verilir: seçilen kareler (**blur'lu türev**) + dedektör ve takip özeti (sınıf, kutu, track_id, kural sonucu).

## 2. Eğitim verisi üretimi (`export_dataset`)

Kaynak sadece **insan kararı olan** kayıtlardır:
- Reviewer kararı (VERIFIED veya REJECTED + sebep etiketi)
- Onaylı admin öğretme örnekleri

Kullanıcı onayı tek başına yetmez (zayıf etiket).

| Çıktı | Format | Ne için |
|---|---|---|
| `yolo-seg/` | Ultralytics YOLO-Seg formatı (CVAT'tan) | Çizgi, bölge ve araç modeli |
| `vlm.jsonl` | Qwen-VL / ShareGPT çok modlu sohbet formatı: kareler + sabit talimat + **sebep etiketinden üretilmiş** standart JSON cevap | VLM QLoRA |
| `manifest.json` | Kayıt ID'leri, split, ağırlık, veri sürümü (DVC) | Tekrarlanabilirlik |

**Sebep etiketi → cevap:** Taksonomideki eşleme tablosu kullanılır. Serbest metin eğitime girmez (tutarlılık için).

## 3. Veri dengesi ve ağırlık

- Kategori başına **pozitif (DETECTED) ≈ negatif (NOT_DETECTED)**. `UNCERTAIN` örnekler de eklenir (~%10-20). Model "bilmiyorum" demeyi öğrenmeli.
- **Hard-negative mining:** AI tahmini ≠ insan kararı olan kayıtlar eğitimde **2 kat ağırlık** alır (örnekleme ağırlığı veya tekrar).
- Dilim dengesi: gece, yağmur, farklı telefon ve açılar raporlanır. Eksik dilim için veri toplama ticket'ı açılır.
- **Split video ve konum bazında** yapılır (sızıntı testi zorunlu). Altın set (≥ 200 video, kategori başına dengeli) eğitime asla girmez.

## 4. Ne zaman eğitilir?

- Son eğitimden bu yana **500-1.000 yeni insan kararlı kayıt** birikince, **veya**
- Reviewer uyuşmazlık oranı eşiği aşınca, **veya**
- Yeni kategori veya sınıf eklenince.

dataset-service tetikleme önerisi üretir. **Eğitimi insan başlatır** (GPU maliyeti).

## 5. Eğitim

| Adım | Araç | Not |
|---|---|---|
| Segmentasyon (çizgi, bölge, araç, tekerlek) | **RF-DETR-Seg** (Apache-2.0). Repo private olduğu için Ultralytics YOLO-Seg (AGPL) kullanılmaz | Sınıflar taksonomideki listeden |
| VLM QLoRA | TRL veya LlamaFactory / Unsloth. Taban: Qwen-VL ailesi (lisans model kartından) | Başlangıç: 4-bit, `lora_rank=16`, görsel encoder dondurulmuş. Hiperparametreler validation setinde ayarlanır |
| Donanım | Kiralık GPU (L40S sınıfı), **iş bitince kapatılır.** Veri Volume veya Spaces'ta durur | Eğitim süresi ve maliyeti `hf-mem` + ölçümle tahmin edilir |
| Takip | MLflow run: kod SHA, DVC veri sürümü, config, seed, imaj digest | |

**Kişisel veri Hugging Face Hub'a, HF Jobs'a veya harici serverless GPU'ya gitmez.**

## 6. Değerlendirme ve terfi

1. Altın sette kategori bazında precision, recall ve F1. JSON şema geçerlilik oranı, halüsinasyon oranı, gecikme. Dilim bazında rapor.
2. **Yeni sürüm mevcut sürümden iyi değilse terfi edilmez** (tolerans `mlops-expert`'te).
3. Shadow çalıştırma → karşılaştırma raporu → **insan onayı** → `production` alias. Otomatik canlıya alma yoktur.
4. Ağırlıklar (`.pt` + LoRA adapter) S3 ve MLflow'a yüklenir. vLLM yeni adapter'ı onaydan sonra yükler (`model.promoted` event'i).

## Kontrol listesi

- [ ] Eğitim verisi sadece insan kararlı kayıtlardan
- [ ] Denge (pozitif, negatif, belirsiz) ve hard-negative ağırlığı uygulandı
- [ ] Split sızıntısız, altın set hariç
- [ ] Önce ve sonra tablosu (kategori + dilim)
- [ ] GPU kapatıldı, maliyet raporlandı
- [ ] Terfi için insan onayı alındı
