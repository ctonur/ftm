# Referans projeler ve dokümanlar

> Benzer açık kaynak projelerden ne öğrendik, neyi alabiliriz, neyi alamayız.
> **Kural:** Başka bir projenin kodu ancak lisansı izin veriyorsa ve security incelemesinden geçerse kullanılır. Fikir ve desenler serbesttir, kod değildir.

## 1. rosyiddd666999/smart-traffic-violation-alpr

- **Lisans:** MIT (kod kullanılabilir, atıf gerekir). İncelenen commit: `d13f0f5` (2026-10-31).
- **Ne yapıyor:** Kayıtlı trafik videosu → YOLO11 + ByteTrack → çokgen bölge ihlali → çok kareli plaka okuma → insan incelemesine uygun kanıt görseli. FastAPI + SQLite + Cloudflare Tunnel. 4 GB GPU'da çalışıyor.
- **Bize çok yakın ve işe yarar desenler:**

| Desen | Bizde nereye | Not |
|---|---|---|
| Bölge testinde **alt-orta temas noktası** (`BOTTOM_CENTER`), kutu merkezi değil | ai-service kural motoru | Bizim tasarımla aynı. `perception-3d-expert` skill'inde de var |
| **Çok kareli ALPR:** araç başına en iyi 6 kesit (alan + Laplacian netlik), karakter bazında güvenle ağırlıklı oylama | ai-service OCR (plaka sadece kanıt amaçlı) | Tek kare OCR'dan belirgin şekilde daha güvenilir |
| **Dürüst köken (provenance):** `real` / `simulated` / `unreadable`. Okunmayan plaka asla uydurulmaz | Analiz sonucu şeması + kanıt görseli | Ürün ilke 1 ile birebir uyumlu. Plaka alanı için `plateSource` eklenmeli |
| Uyarlanabilir çıkarım çözünürlüğü (640 → 960 → 1280, 4K için) | ai-service ön işleme | Telefon videoları farklı çözünürlükte |
| Sabit düzenli kanıt görseli (araç kesiti + plaka küçük resmi + güven + kare + zaman) | admin-web inceleme ekranı, kanıt dışa aktarma | |
| `fast-alpr` (ONNX plaka tespiti + OCR, CPU'da çalışıyor) | ai-service `OcrEngine` adaptörü adayı | **Kendi ve model lisansları ayrıca kontrol edilecek** (TG-0017) |
| Geometri, plaka normalizasyonu ve oylama için birim testleri | ai-service testleri | |

- **Almayacaklarımız:** SQLite, in-process kuyruk ve tek worker (bizim ölçek ve mikroservis mimarisi farklı), basic auth (bizde OIDC).

## 2. kemalkilicaslan/Safety-Lane-Violation-Detection-System

- **Lisans:** CC BY-NC-ND 4.0. **Ticari kullanım ve türev eser yasak.** Kodu alınamaz, sadece yaklaşımdan ilham alınabilir.
- **Ne yapıyor:** Emniyet şeridi ihlali. YOLOv12 + takip + ROI filtresi + yörünge vektörlerinin çapraz çarpımıyla **çizgi geçişi ve yönü**, canlı istatistik paneli.
- **Fikir olarak:** Yeni bir olay tipi adayı ("emniyet şeridi ihlali"). Çizgi geçişi ve yön tespiti, kural motorunda `line_crossing` koşulu olarak bizim kodumuzla yazılır (`video-temporal-expert`).

## 3. Dell Technologies: Video Analytics Reference Architecture with ISS

- **Durum:** Sayfa bu ortamdan okunamadı (erişim engellendi), içerik doğrulanmadı.
- **Beklenen değeri:** Kamera başına sunucu, GPU ve depolama boyutlandırması gibi donanım rehberi. Ticari bir VMS ürünü (ISS) için hazırlanmış bir referans mimari olduğundan, doğrudan yığınımıza uymaz. Canlı kamera ve edge fazında (Faz 3) **kapasite planlaması** için okunmalı.
- **Aksiyon:** devops, Faz 3 başında PDF'i okuyup `docs/devops/` altına boyutlandırma notu çıkaracak.

## 4. Kullanılan skill kaynakları

Skill'lerin kaynağı ve inceleme kayıtları için bkz. [docs/devops/AI-TOOLING.md](../devops/AI-TOOLING.md).
