# notification-service

> **Sahip agent:** Backend-Platform · **DB:** `notify_db` · **Port:** 3000 · **Route:** `/api/v1/push-tokens*`, `/api/v1/notifications*`, `/api/v1/notification-preferences`

## Sorumluluk

- Push token kaydı. Cihaz kimliği ve attestation burada değil, media-service'in `device-trust` modülündedir. Push kaydı, orada kayıtlı `deviceId`'ye bağlanır.
- Event'lerden bildirim üretimi, kullanıcı tercihlerinin uygulanması, bildirim geçmişi.
- Push sağlayıcısı soyutlaması: `PushProvider` arayüzü.
  - `ExpoPushProvider` (MVP)
  - `FcmApnsProvider` (ileride doğrudan entegrasyon)
  - `MockProvider` (lokal)
- E-posta (opsiyonel): SMTP üzerinden. Lokalde mailpit kullanılır.

## Teknoloji

| Alan | Seçim |
|---|---|
| Framework | NestJS 11, Prisma 6 |
| Push | `expo-server-sdk` (MVP). Arayüz arkasında |
| Şablon | i18n JSON şablonları (TR ve EN). Bildirim metninde plaka veya konum yer almaz |
| Diğer | `packages/nest-common` |

## İmajlar

| Amaç | İmaj |
|---|---|
| Runtime | `gcr.io/distroless/nodejs22-debian12:nonroot` |
| Yayın | `ghcr.io/<org>/trafik-gozu/notification-service:<git-sha>` |
| Lokal yardımcı | `axllent/mailpit` (profil: `dev`) |

## API (dış, `/api/v1`)

| Method | Path | Rol | Açıklama |
|---|---|---|---|
| POST | `/push-tokens` | CITIZEN+ | `{deviceId, platform, pushToken, appVersion}` (`deviceId`, media-service'te kayıtlı ve kullanıcıya ait olmalı) |
| DELETE | `/push-tokens/{id}` | sahibi | Çıkış yapınca token silinir |
| GET | `/notifications` | sahibi | Bildirim geçmişi (cursor) |
| PATCH | `/notifications/{id}/read` | sahibi | Okundu işaretle |
| GET / PATCH | `/notification-preferences` | sahibi | Kanal (push, e-posta) ve tür bazında aç / kapat |

## Event → bildirim eşlemesi

| Event | Koşul | Mesaj (TR) |
|---|---|---|
| `report.status_changed` | → AWAITING_USER_CONFIRMATION | "Raporunuzda olası bir olay tespit edildi. Kontrol edip onaylar mısınız?" |
| `report.status_changed` | → NO_EVENT_FOUND | "Raporunuzda belirgin bir olay tespit edilemedi." |
| `report.status_changed` | → VERIFIED / REJECTED | "Raporunuzun incelemesi tamamlandı." |
| `report.status_changed` | → FAILED | (Kullanıcıya gönderilmez, sadece admin uyarısı) |

## Event'ler

| Yayınlar | Dinler |
|---|---|
| `notification.sent` (metrik), `audit.recorded` | `report.status_changed`, `user.deletion_requested` |

## Kurallar

- Push gönderimi başarısız olursa üstel geri çekilme ile 3 kez denenir. Geçersiz token (ör. `DeviceNotRegistered`) silinir.
- Sessiz saatler: 23:00-08:00 arası sadece kullanıcı ayarına göre gönderilir.

## Bitti tanımı

- [ ] Provider arayüzü mock ile test edilmiş
- [ ] Tercih kapalıyken bildirim gönderilmediği test edilmiş
- [ ] Geçersiz token temizliği test edilmiş
- [ ] SonarQube gate yeşil
