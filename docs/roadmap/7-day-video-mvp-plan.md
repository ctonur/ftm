# Trafik Gözü — 7 günlük video MVP yapılacaklar planı

> Amaç: Bir haftada, mevcut çalışan uygulamayı gereksiz yere yeniden yazmadan, **uygulama içinden video çekme → videoyu gözden geçirme → kullanıcının açık onayıyla upload** akışını doğrulamak.
>
> Bu bir hedef planıdır; GitHub’daki mevcut `main` kodu temel alınmıştır. Günlük işler test sonucuna ve insan onayına göre ilerler. Bir gün bitmedi diye sonraki güne otomatik geçilmez.

## Ürün kararları (bu planın kapsamı)

- Kanıt olarak **yalnızca video** kabul edilir; fotoğraf ve galeri seçimi bu akışta yoktur.
- Video yalnızca uygulama içi kamera akışıyla kaydedilir.
- Her çekim için UUID oluşturulur ve yerel taslakta kalıcı tutulur.
- Çekim tamamlanınca video dosyasının SHA-256 özeti alınır. Cihaz anahtarıyla imza, platformlarda uygulanabilirliği doğrulandıktan sonra eklenir.
- Önizleme ekranında kullanıcıya “Yükleyeyim mi?” diye sorulur. Açık onaydan önce video upload edilmez ve upload için imzalı URL istenmez.
- Kullanıcı reddederse video taslakta kalır ya da kullanıcı seçerse silinir; sessizce upload edilmez.
- Sunucu dosya türünü, boyutunu, süresini ve SHA-256 özetini yeniden doğrular. İmza varsa imzayı da doğrular.
- UUID bir tanımlayıcıdır; hash değişikliği saptamaya yarar. Bunlar tek başına videonun gerçek çekim anını, cihazı veya olayın doğruluğunu kanıtlamaz. AI yalnızca öneri üretir; nihai kararı insan verir.
- AI’nin sunucuda çalışması isteniyorsa analiz için ayrıca açık rıza/onay ve yerel/on-prem işlem gereksinimi tanımlanır. Bu haftanın hedefi AI modelini üretime almak değildir.

## Çalışma ve token tasarrufu kuralları

1. Tek ana oturum/Lead işi yönetir. Küçük değişiklikleri kendisi yapar; sırf rol var diye alt-agent çağırmaz.
2. Özellik sahibi **tek uçtan uca `capture-flow` agent’ı** olur: mobil kamera/onay + mevcut API upload sözleşmesi ve entegrasyon. Agent tanımı ve dosya sahipliği, kod görevinden önce güncel monorepo yollarına göre düzeltilir.
3. QA yalnızca planlanan doğrulama günlerinde; security reviewer yalnızca imza/upload güvenlik kapısında çalışır. `devops` veya `AI/ML` yalnızca kapsamları gerçekten değişirse çağrılır.
4. Her oturumda tüm konuşma geçmişi, bütün mimari dosyalar veya tüm ticket’lar yeniden okutulmaz. Lead görev başında yalnızca bu planın **“Durum ve devam notu”**, ilgili ticket ve değişen dosyaların `git diff`’ini okur. Yeni oturumda kısa handoff notu kullanılır; geçmişi tekrar anlatmak yerine dosyaya bağlanılır.
5. Agent’a tek görev, ilgili yollar, kabul ölçütleri ve kısa rapor sınırı verilir. Test çıktıları özetlenir; tam çıktı yalnızca hata teşhisi için eklenir.
6. Her gün sonunda insan diff’i inceler ve commit/push kararını verir. Agent kendi başına push/merge/deploy yapmaz.
7. Paralel görev yok: mobil ve API aynı protokol üzerinde birlikte değişeceğinden aynı agent uçtan uca ilerler; QA ve güvenlik incelemesi bağımsız kontrol noktalarıdır.

## Başlangıç durumu

Repo belgeleri mevcut ürünün Expo mobil uygulaması, NestJS modüler monolit API’si, Keycloak, PostgreSQL/PostGIS ve MinIO kullandığını söylüyor. API/MinIO imzalı URL upload akışı var; mobil akışta video yanında fotoğraf desteği de bulunuyor. Admin web ve AI servisi mevcut durumda placeholder/built-not-implemented olarak belgelenmiş. Faz 6 GPS/zaman işi ve önceki ticket’lar ayrıca doğrulanmalı; eski hedef mimari ticket’ları bu planın yeni ürün kararlarının önüne geçmemelidir.

Başlangıçta doğrulanacak kaynaklar: `docs/STATUS.md`, `docs/tickets/BOARD.md`, `README.md`, `apps/mobile/README.md`, `services/api/README.md`, `docs/api/README.md`, `docs/architecture/current-architecture.md`, ilgili `TG-00xx` ticket’ları. Yalnızca gereken bölümleri oku; bu listeyi her görevde baştan sona okutma.

## Günlük plan

| Gün | Sorumlu | Yapılacak iş | Bitti ölçütü |
|---|---|---|---|
| **1 — Gerçek durumu sabitle** | Lead, alt-agent yok | Temiz/dirty çalışma ağacını, branch ve son commit’i kontrol et. README/STATUS/ticket panosunu karşılaştır; Faz 6’dan gerçekten açık olanları kod ve testle doğrula. Video-only + açık onay kararını ürün gereksinimi olarak bu dosyada sabitle. Var olan işler ve bu plan arasındaki çelişkileri listele. | Başlangıç test durumu ve en fazla 5 açık karar yazılı; uygulanmayacak eski ticket’lar `superseded/changed` olarak işaretlenmek üzere belirlenmiş; henüz ürün kodu değişmemiş. |
| **2 — Mevcut akışta video-only** | `capture-flow` | Mobil kategori/kanıt doğrulama ve API’nin medya kabul kurallarını incele. Fotoğraf ekleme ve galeri yolunu kapat; yalnızca video kabul et. Eski kayıtların/API uyumluluğunun etkisini kontrol et. | Mobilde galeri/fotoğraf yolu yok; API fotoğraf kanıtını reddediyor; video testleri geçiyor; de��işiklik dokümante. |
| **3 — UUID ve yerel taslak** | `capture-flow` | Çekim başlamadan veya taslak oluşturulurken UUID üret; video ve metadata ile yerel taslağa kaydet. Uygulama yeniden açıldığında UUID/video ilişkisini koru. | Tek çekim tek UUID; restart sonrası UUID değişmiyor; çakışma/çift submit testi var; upload henüz otomatik başlamıyor. |
| **4 — Önizleme ve kullanıcı onayı** | `capture-flow` | Çekim bitince video önizleme/özet ekranı sun. Evet/Hayır akışını kur. Hayır’da saklama/silme seçeneğini uygula. Onaydan önce upload authorization endpoint’i çağrılmadığını doğrula. | Ağ mock’u ile “Hayır” ve onay verilmemiş durumda sıfır upload/authorization isteği; “Evet” ile ancak o zaman upload başlıyor; UI Türkçe ve anlaşılır. |
| **5 — Hash, imza kararı ve API doğrulaması** | `capture-flow`; sonra security reviewer | Dosya boyutu/süresi ve SHA-256 hesaplama/doğrulamasını uçtan uca tamamla. Cihaz anahtarı imzasının iOS/Android’de mevcut Expo/native altyapıyla gerçekçi olup olmadığını doğrula. İmza uygulanabiliyorsa kanonik imza girdisi ve test vektörleriyle uygula; uygulanamıyorsa imzayı MVP’den ayrı, açık blokaj olarak bırak—sahte güvenlik üretme. | Sunucu upload edilen dosyanın hash’ini yeniden hesaplayıp karşılaşt��rıyor; bozuk dosya kabul edilmiyor. Security incelemesi UUID/hash/imzanın sınırlarını ve anahtar saklama risklerini raporluyor. |
| **6 — Entegrasyon ve regresyon** | `capture-flow`, QA | API + mobil için yalnızca ilgili unit/integration testlerini çalıştır; Compose gerekiyorsa lokal ortamda doğrula. Akışın olumlu/olumsuz uçtan uca senaryolarını test et. | Onay yok→upload yok; onay var→video upload ve doğrulama; kesinti/tekrar→duplicate güvenli; fotoğraf/yanlış tür→red; temel mevcut testlerde regresyon yok. Gerçek cihazda denenmediyse bunu açıkça belirt. |
| **7 — Kapanış ve sonraki kararlar** | Lead; gerekli olursa security reviewer | Diff’i gözden geçir, README/mobil/API/güvenlik dokümanlarını ve `docs/STATUS.md`/ticket panosunu güncelle. Test raporunu kısa yaz. Sonraki fazı yalnızca kullanıcı onayıyla planla. | Tüm değişiklikler gözden geçirilebilir diff ve test kanıtına sahip; açık blokajlar ve gerçek cihaz/native imza durumu belirtilmiş; insan commit/push kararını verebilir. |

## Her gün için agent görevi şablonu

```text
Sadece [gün ve görev] üzerinde çalış. Önce bu dosyanın “Durum ve devam notu” bölümünü,
ilgili ticket’ı ve sadece hedef dosyaların gerekli bölümlerini oku; konuşma geçmişini veya
repo genelindeki tüm dokümanları tekrar tarama. Başka göreve geçme, yeni agent çağırma,
branch push/merge yapma. Değişen dosyalara yönelik testleri çalıştır ve çıktıyı özetle.
Rapor en fazla 8 satır: değişen yollar, test komutu/sonucu, kalan risk veya blokaj.

Kabul ölçütleri: [bu günün tablosundaki ölçütler]
```

## Durum ve devam notu (her oturum sonunda Lead günceller)

- Son tamamlanan gün:
- Aktif görev / sahibi:
- Değişen dosyalar ve commit:
- Çalıştırılan testler ve sonuç:
- Açık blokaj / kullanıcı kararı:
- Sonraki tek adım:

Yeni oturumda yalnızca bu bölümü ve aktif günün ilgili dosya/diff’ini oku. Eski konuşma geçmişi proje durumu kaynağı değildir.

## Kapsam dışı / ayrı onay gerektirir

- Üretim ortamına deploy, push/merge ve geri dönüşü zor veritabanı/volume işlemleri.
- Admin panelinin tamamlanması, push notification, yeni mikroservislere bölme.
- Bu hafta AI modelini seçmek/eğitmek/üretime koymak.
- Hash veya istemci imzasını “videonun gerçekliğinin kesin kanıtı” diye sunmak.
- Video için onaysız upload, otomatik üçüncü taraf servis çağrısı veya bulut AI kullanımı.
- Mobil native imza PoC’si çalışmadan donanım anahtarı desteğini tamamlandı ilan etmek.
