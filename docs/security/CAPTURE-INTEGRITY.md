# Kanıt Bütünlüğü ve Kötüye Kullanım Önleme

> **Sahip:** architect (tasarım) + security (denetim). Uygulayanlar: mobile, backend-platform (media-service), ai-ml (ai-service).
> **Amaç:** Kanıt **sadece gerçek uygulamanın, gerçek cihazda, gerçek kamerayla, şimdi** çektiği medya olmalı. Arkadan yükleme, debug edilmiş veya değiştirilmiş uygulama, yapay zekâ ile üretilmiş veya düzenlenmiş görsel ve ekrandan yeniden çekim **reddedilmeli ya da düşük güvenle işaretlenmeli**.

---

## 0. Dürüst sınır: Neyi garanti edemeyiz?

| Saldırı | Tam engellenebilir mi? | Bizim cevabımız |
|---|---|---|
| API'ye doğrudan (curl, Postman) yükleme | **Evet** | Donanım anahtarıyla imza + attestation yoksa yükleme bileti verilmez |
| Uygulamayı decompile edip sahte istemci yazmak | **Evet (pratikte)** | Anahtar Secure Enclave / StrongBox'ta, dışarı çıkarılamaz. Attestation'ı Apple ve Google doğrular |
| Debugger / Frida ile çalışan uygulamayı manipüle etmek | Kısmen | Play Integrity (strong) + App Attest + RASP + sunucu tarafı risk skoru |
| Root'lu cihazda sanal kamera ile sahte görüntü enjekte etmek | Kısmen | Strong integrity root'lu cihazı genellikle düşürür. Sensör ve görüntü tutarlılığı + AI kontrolü |
| **Gerçek uygulamayla bir ekranı veya basılı fotoğrafı filmlemek** | **Hayır** (kriptografik olarak geçerli bir "sahte") | Yeniden çekim (recapture) tespiti, sensör ve optik akış tutarlılığı, insan incelemesi |
| GPS sahteciliği | Kısmen | Mock location bayrağı, attestation, makullük kontrolleri |

**Sonuç:** Kriptografi "bu dosya uygulamamızdan değiştirilmeden geldi" der. "Bu sahne gerçek" demez. İkincisi için AI kontrolleri ve insan incelemesi gerekir. Bu yüzden her kanıta bir **bütünlük seviyesi** verilir ve hiçbir kanıt tek başına sonuç doğurmaz (Ürün İlkesi 1).

---

## 1. Katmanlar

```
 ┌─ L1 Cihaz ve uygulama kimliği ─── App Attest (iOS) / Play Integrity + Key Attestation (Android)
 ├─ L2 Donanım anahtarı ─────────── Secure Enclave / StrongBox, dışarı çıkarılamaz, cihaz başına
 ├─ L3 Sunucu nonce'lu çekim oturumu ─ "şimdi çekildi" kanıtı (tekrar oynatma yok)
 ├─ L4 Çekim imzası (C2PA) ─────── hash + zaman + konum + sensör özeti + nonce → imzalı manifest
 ├─ L5 Bağlı yükleme ───────────── tek kullanımlık, hash'e bağlı imzalı URL. Başka içerik kabul edilmez
 ├─ L6 Sunucu doğrulaması ──────── imza, sertifika zinciri, nonce, sayaç, zaman penceresi
 ├─ L7 AI bütünlük kontrolleri ─── AI üretimi / düzenleme, ekrandan yeniden çekim, sensör-görüntü tutarlılığı, kopya
 ├─ L8 Uygulama sertleştirme ──── RASP (root, jailbreak, Frida, debugger, emülatör), obfuscation, pinning
 └─ L9 Hesap ve davranış ──────── itibar skoru, hız limiti, cihaz-hesap bağı, anomali alarmları
```

---

## 2. Akış

### 2.1 Cihaz kaydı (uygulama ilk açıldığında, bir kez)

```
App                                            media-service (device-trust modülü)
 │ 1. GET /v1/devices/challenge  ─────────────► 32 byte rastgele challenge (5 dk, tek kullanım)
 │ 2. Donanımda anahtar çifti üret (P-256)
 │    iOS: App Attest generateKey + attestKey(challenge)
 │    Android: Keystore (StrongBox varsa) + setAttestationChallenge(challenge)
 │            + Play Integrity token (nonce = challenge hash)
 │ 3. POST /v1/devices/register ──────────────► - Apple attestation zinciri → Apple App Attest root CA
 │    {platform, attestation, keyId/pubKey,       - Android key attestation zinciri → Google root,
 │     integrityToken}                              StrongBox/TEE, verifiedBootState=VERIFIED,
 │                                                  attestationApplicationId = bizim paket + imza
 │                                                - Play Integrity: MEETS_STRONG_INTEGRITY (en az
 │                                                  DEVICE_INTEGRITY), appRecognitionVerdict=PLAY_RECOGNIZED
 │ ◄──────────────── deviceId + trustLevel ─────- capture_devices'a public key + trust_level yazılır
```

**Cihaz güven seviyesi:** `strong` (donanım + strong integrity), `basic` (device integrity var, strong yok), `untrusted` (attestation başarısız → **çekim yapamaz**).

### 2.2 Çekim

```
App                                                     media-service
 │ 1. Kamera ekranı açılır → POST /v1/capture-sessions ─► nonce (tek kullanım, 10 dk), sessionId
 │    (App Attest assertion / Play Integrity token ile)     cihaz ve kullanıcı bağlanır
 │ 2. Çekim (sadece uygulama içi kamera, galeri YOK)
 │    Çekim sırasında: zaman damgaları, GPS (+accuracy, isMock), jiroskop ve ivmeölçer
 │    özeti (video için 10 Hz örneklenmiş), kamera parametreleri (lens, ISO, exposure)
 │ 3. Native modül (JS değil):
 │    sha256(medya) → C2PA manifesti oluştur:
 │      assertions: {capturedAt, gps, sensorDigest, nonce, sessionId, appVersion, deviceId}
 │    manifesti donanım anahtarıyla imzala → medyaya göm (JPEG/MP4 içinde C2PA)
 │ 4. POST /v1/reports/{id}/evidence/uploads ────────────► Doğrula: oturum + nonce + cihaz + imza
 │    {sessionId, sha256, size, manifestSignature,          Geçerse: tek kullanımlık presigned PUT,
 │     assertion}                                           x-amz-checksum-sha256 imzanın içinde
 │ 5. PUT dosya ─────────────────────────────────────────► S3 (hash farklıysa S3 reddeder)
 │ 6. POST .../complete ─────────────────────────────────► C2PA manifesti dosyadan okunur ve tam
 │                                                         doğrulanır (L6), sonra evidence.uploaded
```

### 2.3 Sunucu doğrulama kontrol listesi (L6, media-service)

| # | Kontrol | Başarısızsa |
|---|---|---|
| 1 | Cihaz kayıtlı, `trust_level != untrusted`, kullanıcıya bağlı | Reddet (403) |
| 2 | Nonce bu oturuma ait, kullanılmamış, süresi geçmemiş | Reddet |
| 3 | App Attest assertion sayacı monoton artıyor (iOS) | Reddet + cihaz şüpheli |
| 4 | Play Integrity token taze (< 5 dk), verdict'ler yeterli | Reddet veya `basic` |
| 5 | C2PA imzası geçerli, imzalayan anahtar = kayıtlı cihaz anahtarı | Reddet |
| 6 | Manifest'teki hash = dosyanın gerçek SHA-256'sı | Reddet |
| 7 | `capturedAt` ile nonce zamanı arasında ≤ 10 dk, yükleme ≤ 24 saat | Reddet / düşük güven |
| 8 | GPS `isMock=false`, accuracy makul, cihaz zaman dilimi ve IP ülkesi tutarlı | Düşük güven |
| 9 | Manifest'te düzenleme (edit) assertion'ı yok | Düşük güven |
| 10 | Aynı hash veya aynı perceptual hash daha önce yüklenmiş | Reddet (kopya) |

### 2.4 AI bütünlük kontrolleri (L7, ai-service `/v1/integrity`, media-worker çağırır)

| Kontrol | Yöntem | Not |
|---|---|---|
| **Ekrandan / baskıdan yeniden çekim** | Moiré, piksel ızgarası, ekran yenileme bantları, çerçeve kenarı tespiti için sınıflandırıcı (kendi verimizle fine-tune) | En gerçekçi saldırı budur. Eğitim verisine özellikle ekran çekimleri eklenir |
| **AI üretimi veya düzenleme** | Açık kaynak AI-generated görüntü dedektörü + ELA / gürültü (PRNU benzeri) tutarlılığı | **Tek başına güvenilir değil.** Sadece sinyal olarak kullanılır, karar vermez |
| **Sensör ↔ görüntü tutarlılığı** (video) | Optik akıştan çıkan kamera hareketi ile jiroskop özetinin korelasyonu | Sanal kamera enjeksiyonu ve sabit ekran filmlemesi korelasyonu bozar |
| **Fiziksel makullük** | Gündüz/gece ↔ yerel saat ve güneş açısı (konumdan), hava durumu (opsiyonel) | Zayıf sinyal |
| **Kopya / yeniden kullanım** | pHash + embedding benzerliği (pgvector), tüm geçmiş kanıtlarla | Aynı görüntüyü farklı hesaplardan yükleme |
| **Codec ve metadata parmak izi** | Encoder imzası ve çözünürlük ↔ beyan edilen cihaz modeli | Başka cihazda üretilip aktarılan dosya |

Çıktı: `{recaptureScore, aiGeneratedScore, sensorConsistency, duplicateOf?, flags[]}`

### 2.5 Bütünlük seviyesi (her kanıt için)

| Seviye | Koşul | Sonuç |
|---|---|---|
| **A** | Cihaz `strong` + L6'nın tamamı geçti + L7'de bayrak yok | Normal akış |
| **B** | Cihaz `basic` veya L7'de zayıf bayrak (ör. düşük sensör tutarlılığı) | Normal akış + inceleme önceliği artar |
| **C** | L7'de güçlü bayrak (recapture veya AI skoru yüksek, kopya) | Kullanıcıya AI sonucu gösterilmez, doğrudan inceleme kuyruğuna gider |
| **Reddedildi** | L6'dan herhangi biri reddetti | Yüklenmez, `integrity.rejected` metriği + güvenlik alarmı |

Reviewer her kanıtta seviyeyi ve bayrakları görür (admin-web).

---

## 3. Uygulama sertleştirme (L8)

| Önlem | Araç / yöntem |
|---|---|
| RASP: root/jailbreak, Frida/hook, debugger, emülatör, yeniden paketleme | **freeRASP** (Talsec, React Native plugin). Tespitler sunucuya da raporlanır |
| İmza ve anahtar işlemleri **native kodda** (Swift/Kotlin modülü), JS'te değil | Expo config plugin + native module |
| Obfuscation | Android R8 (native kısım), Hermes bytecode (JS), iOS strip + release build |
| Certificate pinning | `react-native-ssl-public-key-pinning` (2 pin) |
| Ekran görüntüsü / kayıt engeli | Kanıt ve AI sonuç ekranlarında (`expo-screen-capture`) |
| Debug build'ler prod API'ye bağlanamaz | Debug build'in attestation'ı geçmez (App Attest development ortamı ve Play'de tanınmayan imza) + sunucu `appVersion` ve build tipini kontrol eder |

**Kural:** İstemci tarafındaki tespitler (RASP) **atlatılabilir**: freeRASP için yayınlanmış bypass script'leri var. Bu yüzden asıl karar her zaman **sunucuda**, Apple ve Google'ın imzaladığı attestation verdict'lerine ve donanım anahtarı imzasına dayanır. RASP sadece ek sinyaldir.

---

## 4. Hesap ve davranış (L9)

- **Kayıt:** Telefon OTP zorunlu, kullanılıp atılan e-posta engeli.
- **Cihaz ↔ hesap:** Bir cihazda en fazla 2 hesap. Bir hesap en fazla 3 cihaz kullanabilir.
- **Hız limiti:** Kullanıcı başına günde 20 rapor, saatte 5. Cihaz başına da aynı limitler (Valkey token bucket).
- **İtibar skoru:** VERIFIED raporlar artırır, REJECTED ve C seviyesi kanıtlar azaltır. Düşük itibar → kısıtlı limit + öncelikli inceleme.
- **Anomali alarmları:** Attestation hatası artışı, aynı IP'den çok hesap, kopya kanıt artışı, olağandışı coğrafi sıçrama.
- **Yaptırım:** Uyarı → geçici kısıt → kalıcı ban (cihaz anahtarı ve hesap birlikte).

---

## 5. Sunucunun kendisine yönelik saldırılar

Kötü niyetli kişiler sistemin açıklarını arayacak. Bunun için:

| Alan | Önlem |
|---|---|
| OWASP API Top 10 | BOLA/IDOR (sahiplik kontrolü, başkasının kaydı için 404), mass assignment (whitelist DTO), rate limit, SSRF (sunucu kullanıcı URL'si çekmez) |
| Zararlı dosya | Magic byte + ffprobe kontrolü, izole media-worker (read-only, ağ kısıtlı, timeout) |
| Edge | Cloudflare WAF + bot yönetimi + rate limiting, origin sadece Cloudflare IP'lerine açık |
| Admin yüzeyi | Cloudflare Access (SSO + MFA), internete kapalı |
| Tedarik zinciri | Pinlenmiş imajlar ve action'lar, Trivy, Cosign, SBOM |
| Test | Her sürümden önce security agent taraması + yılda 1 bağımsız pentest + yayından sonra **bug bounty / sorumlu ifşa** (`/.well-known/security.txt`) |
| İzleme | Güvenlik olayları (attestation hatası, 401/403 artışı, WAF blokları) ayrı dashboard + alarm |

---

## 6. Etkilenen bileşenler

| Bileşen | Değişiklik |
|---|---|
| mobile-user | Galeri kaldırıldı. Native `capture-signer` modülü (C2PA + donanım anahtarı), freeRASP, sensör kaydı |
| media-service | `device-trust` modülü: cihaz kaydı, attestation doğrulama, çekim oturumu ve nonce, C2PA doğrulama, kopya kontrolü |
| ai-service | `/v1/integrity` (recapture, AI üretimi, sensör tutarlılığı, kopya) |
| media-worker | Analizden önce `/v1/integrity` çağrısı, sonuç `evidence.processed` içinde gider |
| report / review | Bütünlük seviyesi akışa ve önceliğe girer |
| admin-web | Kanıt kartında seviye rozeti ve bayraklar |

## 7. Kütüphaneler

| Amaç | Seçim |
|---|---|
| C2PA (mobil) | `c2pa-swift` (iOS), `c2pa-android` (Android). İkisi de `c2pa-rs` sarmalayıcısı, donanım anahtarı desteği var |
| C2PA (sunucu) | `c2pa-node` veya `c2pa-python` / `c2patool` |
| App Attest doğrulama | Apple'ın attestation formatına göre doğrulama (sertifika zinciri + receipt), Node.js kütüphanesi veya kendi implementasyonumuz (security agent incelemeli) |
| Play Integrity | Google Play Integrity API (sunucu tarafı decode / verify), Android Key Attestation zinciri doğrulaması |
| RASP | freeRASP (React Native) |

> Not: C2PA mobil SDK'ları erken sürümde (0.x). Faz 1'de PoC ile doğrulanmalı. Olmazsa aynı imza modeli kendi manifest formatımızla (COSE_Sign1) uygulanır, C2PA'ya sonra geçilir.
