# ai-service

> **Sahip agent:** AI/ML · **DB:** yok (stateless, model dosyaları S3 veya MLflow'dan yüklenir) · **Port:** 8000 · **Erişim:** Sadece iç ağ. Traefik'ten dışarı açılmaz.

## Sorumluluk

Görüntü ve video anlama işlerinin tamamı:

1. **Analiz** (kuyruktan, `q.ai.analysis`): tespit → takip → alan → kural → (ops.) VLM → füzyon
2. **Blur:** Yüz ve plaka tespiti → bulanık türev (media-worker çağırır)
3. **Transkripsiyon:** Admin sesli anlatımı → metin → yapılandırılmış etiket
4. **Embedding:** Görsel → vektör (few-shot benzerlik araması)
5. **OCR:** Plaka metni (sadece kanıt amaçlı, araç sahibi sorgulanmaz)

**Kesin kural:** Çıktı asla "ihlal var, ceza kes" demez. Her zaman `possible_event` + `confidence` + `evidence` + `review_hint` döner.

## Pipeline

```
kareler (media-worker'ın çıkardığı, 2 fps, en net N kare)
  │
  ├─ 1. Detector.detect()     sınıflar: docs/EVENT-TAXONOMY.md (vehicle, wheel, person, crosswalk,
  │                           disabled_sign/marking, sidewalk, curb, solid/dashed_line, hatched_area, plate)
  ├─ 2. Tracker.update()      ByteTrack: track_id, stationary_seconds
  ├─ 3. ZoneProvider          segmentasyon maskesi veya elle çizilmiş poligon
  ├─ 4. RuleEngine.eval()     kategori YAML'ı (dataset-service'ten, cache'li)
  ├─ 5. (ops.) VlmJudge       vLLM (OpenAI uyumlu) + few-shot örnekleri + JSON şema
  └─ 6. Fusion               kural ✔ + VLM ✔ → yüksek güven
                              çelişki → review_hint = "conflict"
                              VLM kapalı → sadece kural + dedektör skoru
```

### Kural YAML örneği

```yaml
code: car_on_crosswalk
version: 3
requires: [vehicle, crosswalk]
conditions:
  - overlap: { a: vehicle.bbox, b: crosswalk.mask, min: 0.30 }
video_conditions:
  - stationary_seconds: { track: vehicle, min: 3 }
confidence:
  base: detector_min_score
  boost_if_vlm_agrees: 0.15
```

## Olay tipleri ve kare seçimi

Olay tanımları, kurallar, sınıflar ve VLM çıktı şeması: [EVENT-TAXONOMY.md](../EVENT-TAXONOMY.md). Faz 1: `CROSSWALK_OBSTRUCTION`, `DISABLED_PARKING`. Faz 2: `SIDEWALK_PARKING`. Faz 3: `LANE_QUEUE_CUTTING` (video zorunlu, zamansal). VLM'e ham video değil, bölge kesişimi olan **kritik 4-6 kare** + dedektör özeti verilir (`vlm-training-recipe` skill'i).

## Arayüzler (adaptör deseni)

| Arayüz | MVP implementasyonu | Alternatif |
|---|---|---|
| `Detector` | `RfDetrDetector` (ONNX Runtime, Apache-2.0) | `YoloDetector` (sadece ticari lisans alınırsa; repo private, AGPL kullanılmaz) |
| `Tracker` | `ByteTrackTracker` (`supervision`) | BoT-SORT |
| `ZoneProvider` | `SegmentationZones` / `PolygonZones` | SAM 2 |
| `VlmJudge` | `VllmJudge` (iç vLLM) | `ExternalApiJudge` (**varsayılan kapalı**, ayar + KVKK onayı gerekir) |
| `OcrEngine` | `PaddleOcrEngine` | `EasyOcrEngine` (yedek) |
| `Anonymizer` | YuNet (yüz) + plaka dedektörü + Gauss blur | |
| `Transcriber` | `faster-whisper` (large-v3, TR) | |
| `Embedder` | SigLIP 2 | CLIP |

## Teknoloji

| Alan | Seçim |
|---|---|
| Runtime | Python 3.12, uv |
| API | FastAPI, Pydantic v2 |
| Inference | **ONNX Runtime** (CPU / CUDA), OpenCV, NumPy |
| Modeller | RF-DETR / RF-DETR-Seg (Apache-2.0; Ultralytics AGPL olduğu için kullanılmaz), `supervision` (ByteTrack), PaddleOCR, faster-whisper, SigLIP 2 (`transformers` veya ONNX export) |
| VLM | Qwen-VL ailesi, ayrı `vllm` container'ında servis edilir (profil: `gpu`). OpenAI uyumlu API, guided JSON çıktı |
| Kuyruk | `aio-pika`, prefetch=1 (GPU başına 1 analiz) |
| Model yükleme | Açılışta ve `model.promoted` event'inde MLflow / S3'ten indirilir, SHA-256 doğrulanır |
| Test | pytest + **altın örnek seti** (regresyon: her PR'da küçük set, nightly'de tam set) |

## İmajlar

| Varyant | Taban imaj | Yayın |
|---|---|---|
| CPU (lokal, staging) | `python:3.12-slim-bookworm` + `onnxruntime` + `libgl1` | `ghcr.io/<org>/trafik-gozu/ai-service:<sha>-cpu` |
| GPU (prod GPU VM) | `nvidia/cuda:12-cudnn-runtime-ubuntu24.04` + `onnxruntime-gpu` | `ghcr.io/<org>/trafik-gozu/ai-service:<sha>-gpu` |
| VLM sunucusu | `vllm/vllm-openai` (hazır imaj) | - |

Model ağırlıkları imaja **gömülmez**. Volume veya S3'ten yüklenir, böylece imaj küçük kalır ve model terfisi deploy gerektirmez.

## API (iç, sadece servislerden, servis JWT'si ile)

| Method | Path | Çağıran | Açıklama |
|---|---|---|---|
| GET | `/health/live`, `/health/ready` | Compose | `ready` = modeller yüklü |
| POST | `/v1/analyze` | (debug / senkron test) | Kuyrukla aynı işi senkron yapar. Prod'da asıl yol kuyruktur |
| POST | `/v1/blur` | media-worker | `{s3Key}` → `{blurredS3Key, faces, plates}` |
| POST | `/v1/integrity` | media-worker | Kanıt bütünlüğü (L7): `{s3Key, kind, sensorDigest?, deviceModel, capturedAt, gps}` → `{recaptureScore, aiGeneratedScore, sensorConsistency, duplicateOf?, flags[]}`. Ayrıntılar: [security/CAPTURE-INTEGRITY.md §2.4](../security/CAPTURE-INTEGRITY.md) |
| POST | `/v1/transcribe` | (kuyruk: `example.created`) | Ses → metin + yapılandırılmış etiket |
| POST | `/v1/embed` | dataset-service | Görsel → `vector(768)` |
| GET | `/v1/models` | admin-web (review-service üzerinden) | Yüklü modeller, sürümler, SHA'lar |

### Analiz sonucu (`analysis.completed.data`)

```json
{
  "reportId": "uuid",
  "models": { "detector": "yolo-tg@7", "vlm": "qwen-vl@2", "rules": "car_on_crosswalk@3" },
  "objects": [{ "label": "vehicle", "bbox": [x1, y1, x2, y2], "score": 0.93, "trackId": 4, "frame": 12 }],
  "ruleResult": { "category": "car_on_crosswalk", "matched": true, "overlap": 0.46, "stationarySeconds": 7.5 },
  "vlm": { "present": true, "explanationTr": "Beyaz bir otomobil yaya geçidinin üzerinde duruyor.", "confidence": 0.84 },
  "possibleEvent": "car_on_crosswalk",
  "confidence": 0.87,
  "reviewHint": "none | conflict | low_confidence | poor_quality",
  "evidenceFrames": [12, 14],
  "error": null
}
```

## Event'ler

| Yayınlar | Dinler |
|---|---|
| `analysis.completed`, `analysis.failed`, `example.enriched` | `analysis.requested`, `example.created`, `category.published`, `model.promoted` |

## Performans hedefleri (MVP)

| İş | CPU | GPU |
|---|---|---|
| Resim analizi (VLM yok) | < 3 sn | < 0,5 sn |
| 30 sn video (60 kare, VLM yok) | < 40 sn | < 6 sn |
| VLM ek süresi | - | 2-5 sn |

## Bitti tanımı

- [ ] Her adaptör için arayüz testi
- [ ] Altın sette precision ve recall raporu CI artefaktı olarak üretiliyor
- [ ] Harici API ayarı kapalıyken dışarı istek atılmadığı (egress) test edilmiş
- [ ] Log'larda plaka metni veya görüntü yok
- [ ] Model lisans listesi `docs/adr/` altında kayıtlı
