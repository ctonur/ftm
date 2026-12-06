---
name: perception-3d-expert
description: "3D algı ve kamera geometrisi uzmanlığı: monoküler derinlik tahmini, kamera kalibrasyonu, homografi ile zemin düzlemine (kuşbakışı) dönüşüm, perspektif düzeltme, mesafe ve hız tahmini, örtüşmeyi doğru hesaplama, oklüzyon. 'Araç gerçekten yaya geçidinin üstünde mi?' gibi geometrik kararlarda kullan."
user-invocable: false
---

# 3D algı ve kamera geometrisi uzmanı

## Neden önemli?

2D görüntüde kutu ile yaya geçidi maskesinin örtüşmesi **perspektif yüzünden yanıltıcıdır.** Arkadaki bir araç, kamera açısı nedeniyle geçidin "üstünde" görünebilir. Doğru karar zemin düzleminde verilir.

## Teknikler

| Teknik | Ne sağlar | Not |
|---|---|---|
| **Temas noktası** | Kutunun alt-orta noktası (tekerlek zemini) bölge testinde kullanılır | En basit ve en etkili düzeltme |
| **Homografi (zemin düzlemi)** | Görüntüdeki zemin noktalarını kuşbakışı düzleme taşır. Yaya geçidi şeritleri gibi bilinen geometri dört nokta verir | Örtüşme ve mesafe kuşbakışında hesaplanır. Sabit kamerada bir kez, telefonda kare başına kestirilir |
| **Kaybolan nokta / ufuk** | Şerit ve geçit çizgilerinden kamera eğimi | Homografi kestirimine yardım eder |
| **Monoküler derinlik** (Depth Anything ailesi vb.) | Göreli derinlik haritası | Oklüzyon sırası (hangi araç önde) ve makullük kontrolü. Mutlak ölçek için referans gerekir. **Lisans boyuta göre değişebilir, kontrol et** |
| **Bilinen boyut ölçeği** | Yaya geçidi şerit genişliği, plaka boyutu veya araç sınıfı ortalama boyutu ile metrik ölçek | Hız ve mesafe tahmini için |
| **Kamera iç parametreleri** | Telefon modeline göre odak uzaklığı (EXIF veya bilinen değerler), lens bozulması düzeltmesi | Geniş açı lenslerde bozulma düzeltilmeden geometri yanlış çıkar |
| **Sensör füzyonu** | Jiroskop ve ivmeölçer ile kamera yönelimi | Kamera hareketi telafisi ve ufuk kestirimi |

## Bizim için uygulama

1. **Faz 1:** Alt-orta temas noktası + 2D maske (hızlı, çoğu durumda yeterli).
2. **Faz 2:** Yaya geçidi şeritlerinden homografi → kuşbakışında örtüşme oranı → kural motorunda `ground_overlap`.
3. **Faz 3:** Derinlik ile oklüzyon ve makullük kontrolü (öndeki araç geçidi kapatıyor mu?). Bütünlük kontrolünde "düz ekran" tespiti için derinlik tutarlılığı (ekrandan yeniden çekimde derinlik düzdür).

## Sık hatalar

- Kutu merkeziyle bölge testi.
- Lens bozulmasını yok saymak.
- Göreli derinliği metrik sanmak.
- Telefon videosunda homografiyi sabit varsaymak.

## İnceleme kontrol listesi

- [ ] Bölge testi temas noktası veya zemin düzleminde mi?
- [ ] Perspektif kaynaklı yanlış pozitifler ölçüldü mü (uzak araç vakaları)?
- [ ] Derinlik modeli lisansı uygun mu?

## Güncel bilgi

OpenCV (calib3d, findHomography, undistort), Hugging Face derinlik modelleri, Roboflow supervision (ViewTransformer). Aylık takip: monoküler derinlik ve 3D foundation modelleri.
