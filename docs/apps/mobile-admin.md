# mobile-admin: Sahada Öğretme Uygulaması

> **Sahip agent:** Mobile · **Yol:** `apps/mobile-admin` · **Faz:** 6 (o zamana kadar öğretme işi admin-web'den yapılır)
> **Dağıtım:** Mağazaya çıkmaz. TestFlight / Play internal testing. Ölçek büyürse Apple Business Manager (custom app) / managed Google Play.

## Neden ayrı uygulama?

- Admin kodu vatandaşın telefonuna hiç inmez (tersine mühendislik riski).
- Ayrı OIDC client'ı ve ayrı pinning / attestation politikası uygulanabilir.
- Gerçek yetki kontrolü **her zaman sunucuda** yapılır. Uygulamanın ayrı olması tek başına güvenlik önlemi değildir.

## Ana akış

```
Giriş (ANNOTATOR / ADMIN rolü yoksa erişim reddedilir, MFA zorunlu)
  → "Yeni örnek" → foto / video çek
  → Sesli anlat (basılı tut, kaydet): "Beyaz araç yaya geçidinin üzerinde, sol ön teker çizgide, ihlal."
  → (opsiyonel) kategori seç, "olay var / yok" işaretle
  → Gönder → birkaç saniye sonra: transkript + çıkarılan etiket
  → Düzelt → Onayla (few-shot hafızasına girer)
Ek: İnceleme kuyruğunun hafif bir görünümü (sahada hızlı karar için)
```

## Teknoloji

mobile-user ile aynı yığın, ortak `packages/*` kullanılır. Farklar:

| Alan | Seçim |
|---|---|
| Ses kaydı | `expo-audio` (m4a, 44.1 kHz mono) |
| Görüntü üzerine işaretleme (opsiyonel) | `react-native-skia`: basit kutu ve poligon çizimi (ayrıntılı etiketleme CVAT'ta yapılır) |
| Offline | Sahada bağlantı zayıf olabilir: örnekler yerel kuyrukta tutulur (`expo-sqlite`) ve bağlantı gelince yüklenir |
| Auth | Ayrı Keycloak client'ı `mobile-admin`, MFA (OTP) zorunlu, refresh token ömrü kısa |
| Güvenlik | Ekran görüntüsü engeli (`expo-screen-capture`), uygulama arka plana geçince içerik gizlenir |

## Kullandığı API'ler

| Servis | Endpoint'ler |
|---|---|
| media | `POST /admin/teaching/uploads`, `POST /admin/teaching/uploads/{eid}/complete` |
| dataset | `GET /violation-categories`, `POST /admin/examples`, `GET/PATCH /admin/examples/{id}` |
| review | `GET /admin/review-queue`, `POST /admin/review-queue/{id}/claim`, `POST /admin/reports/{id}/review` |
## Bitti tanımı

- [ ] CITIZEN rolüyle girişin reddedildiği test edilmiş
- [ ] Offline kuyruğun bağlantı gelince boşaldığı test edilmiş
- [ ] Sesli anlatım → onaylı örnek akışının uçtan uca Maestro testi
