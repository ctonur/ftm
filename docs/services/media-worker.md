# media-worker

> **Sahip agent:** AI/ML · **DB:** yok · **Port:** yok (sadece kuyruk tüketicisi, health için 8081) · **Ölçekleme:** `docker compose up --scale media-worker=N`

## Sorumluluk

`evidence.uploaded` event'i geldiğinde sırasıyla:

1. **İkinci doğrulama:** `ffprobe` ile gerçek format, süre ve çözünürlük kontrolü. Bozuk veya zararlı dosya → `rejected`.
2. **Metadata:** EXIF ve QuickTime metadata'sı okunur, konum ve zaman ayrı alana yazılır. **Türev dosyalardan metadata silinir.**
3. **Kareler:** Video 2 fps örneklenir. Laplacian varyansı ile netlik skoru hesaplanır, en net N kare (varsayılan 60) seçilir.
4. **Thumbnail:** 480 px JPEG.
5. **Bütünlük kontrolü:** ai-service `/v1/integrity` çağrılır (yeniden çekim, AI üretimi, sensör ↔ optik akış tutarlılığı, kopya). Sonuç ve bütünlük seviyesi `evidence.processed` içinde gider. Seviye C ise analiz yine yapılır, ama rapor doğrudan inceleme kuyruğuna yönlenir.
6. **Blur:** Her kare ve resim için ai-service `/v1/blur` çağrılır → bulanık türevler. Video için bulanık önizleme (düşük çözünürlük MP4) üretilir.
7. Türevler S3'e yazılır, `media-service /internal/evidence/{eid}/derivatives` çağrılır, `evidence.processed` yayınlanır.

## Teknoloji

| Alan | Seçim |
|---|---|
| Runtime | Python 3.12, uv |
| Medya | **ffmpeg / ffprobe** (sistem paketi), `ffmpeg-python` wrapper |
| Görüntü | OpenCV (`opencv-python-headless`), Pillow |
| Kuyruk | `aio-pika` (`py-common`), prefetch=2 |
| S3 | `boto3` |
| HTTP | `httpx` (ai-service çağrıları, servis JWT'si ile) |

## İmajlar

| Amaç | İmaj |
|---|---|
| Runtime | `python:3.12-slim-bookworm` + `apt-get install ffmpeg`, non-root |
| Yayın | `ghcr.io/<org>/trafik-gozu/media-worker:<git-sha>` |

## Güvenlik (izolasyon)

Zararlı medya dosyaları ffmpeg açıklarını tetikleyebilir. Bu yüzden worker şu kısıtlarla çalışır:

- Compose ayarları: `read_only: true`, `tmpfs: /tmp`, `cap_drop: [ALL]`, `security_opt: [no-new-privileges:true]`, CPU ve bellek limiti.
- Ağ erişimi sadece `rabbitmq`, `seaweedfs`, `ai-service` ve `media-service` ile sınırlı (ayrı `media-net` ağı).
- Dosya başına timeout 120 sn. Aşılırsa iş başarısız sayılır ve retry'a girer.

## Event'ler

| Dinler | Yayınlar |
|---|---|
| `evidence.uploaded` | `evidence.processed` `{evidenceId, derivatives:{thumb, blurred, frames[]}, meta:{durationS, width, height, capturedAt?, gps?}}` |

## Bitti tanımı

- [ ] Bozuk, sıfır byte, yanlış uzantılı ve 61 sn video için testler
- [ ] Türevlerde EXIF ve GPS kalmadığı test edilmiş
- [ ] Container `read_only` modda çalışıyor
