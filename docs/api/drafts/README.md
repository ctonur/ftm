# API taslak değişiklikleri (delta)

Bu klasör, henüz kodlanmamış API değişikliklerinin **taslaklarını** tutar. ftm yöntemi (Faz 6 Karar 3): kod önce yazılır, `docs/api/openapi.json` snapshot'ı çalışan API'den yeniden üretilir. `packages/contracts/` bu aşamada açılmaz.

## Kurallar

1. **Snapshot'a elle dokunulmaz.** `docs/api/openapi.json` çalışan API'nin kopyasıdır. `docs-consistency.int-spec` snapshot'ı canlı dokümanla karşılaştırır (`info.version` ve operasyonlar). Taslak bu dosyayı değiştirmez, `info.version` artırmaz.
2. **Biçim:** OpenAPI Overlay Specification 1.0 yapısı (`overlay`, `info`, `extends`, `actions[].target/update`). Hedef (`target`) olarak sadece basit yollar kullanılır. Nesneye `update` birleştirilir. Diziye `update` tek öğe olarak eklenir. Çevrimdışı çalışıldığı için Overlay spesifikasyonu ve araçlarıyla doğrulanmadı. Hedeflerin snapshot'ta var olduğu ve `$ref`'lerin çözüldüğü yerel bir betikle kontrol edildi (TG-0028 Log).
3. **Uygulayan agent overlay'i uygulamaz.** Kodu (DTO, `@nestjs/swagger` dekoratörleri) taslağa göre yazar. Sonra snapshot'ı yeniden üretir:
   `curl …/api/docs/openapi.json > docs/api/openapi.json && node scripts/gen-api-inventory.mjs`
   `info.version` artışını da bu adımda yapar (ör. 0.6.0 → 0.7.0, ekleyici değişiklik).
4. **Taslak ↔ kod farkı:** Uygulama taslaktan ayrılmak zorunda kalırsa architect'e ticket açılır. Taslak düzeltilir ya da gerekçe ticket'a yazılır. Kod birleşince taslak "uygulandı" notuyla bu tabloda kalır, silinmez.
5. Taslaktaki `description` metinleri İngilizcedir, çünkü Swagger çıktısına aynen geçmeleri beklenir. `actions[].description` ise Türkçedir ve sadece inceleme içindir.

## Taslaklar

| Dosya | Konu | Taban | Durum | Uygulayan |
|---|---|---|---|---|
| [phase-6-gps-time.overlay.json](phase-6-gps-time.overlay.json) | Faz 6: izin durumu ve hassasiyeti, fix türü, manuel konumda cihaz noktası ve mesafe, IANA saat dilimi, `X-Client-Time` ve saat kayması, zaman uyarıları, dosya metadata zamanı | API 0.6.0 | taslak | TG-0029 (rapor, konum, `X-Client-Time`), TG-0031 (kanıt metadata zamanı) |

Alan anlamları, kaynakları ve doğrulama kuralları: [gps-and-time §6](../../location/gps-and-time.md#6-alan-sözlüğü-faz-6-tg-0028). Taslak sadece API yüzeyini gösterir. Kurallar sözlükte yazılıdır.

### Faz 6 taslağının özeti

| Şema / operasyon | Değişiklik | Kırıcı mı? |
|---|---|---|
| `LocationInputDto` | + `permissionStatus`, `permissionAccuracy`, `fixKind`, `deviceFix` (hepsi isteğe bağlı) + alanlar arası 400 kuralları | Hayır (yeni isteğe bağlı alanlar). Yeni kurallar sadece yeni alanlar gönderilince çalışır |
| `DeviceFixInputDto` | yeni şema | Hayır |
| `LocationResponseDto` | + `permissionStatus`, `permissionAccuracy`, `fixKind`, `deviceFixDistanceM` (nullable) | Hayır |
| `CreateReportDto` | + `deviceTimezone` (isteğe bağlı) | Hayır |
| `ReportResponseDto` | + `deviceTimezone`, `clockSkewSec` (nullable), `timeWarnings` (her zaman var, `required` listesine eklenir) | Hayır |
| `ReportSummaryResponseDto` | değişmez (liste özetine konum/zaman metadata'sı eklenmez) | – |
| `EvidenceResponseDto` | + `metadataCapturedAt`, `metadataCapturedUtcOffsetMinutes`, `metadataTimeSource` (nullable) | Hayır |
| `EvidenceMetadataDto.capturedAt` | sadece açıklama (galeri kapandı) | Hayır |
| `POST /api/v1/reports` | + `X-Client-Time` başlığı (isteğe bağlı) | Hayır |

**Dağıtım sırası** (phase-6-gps-time §2 kural 10): önce API, sonra mobil. Sunucu bilinmeyen alanları 400 ile reddeder. Bu yüzden yeni alanları gönderen mobil sürüm, API'den önce yayına çıkarsa rapor oluşturma kırılır.
