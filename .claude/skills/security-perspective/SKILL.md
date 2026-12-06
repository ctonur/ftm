---
name: security-perspective
description: "Saldırgan gibi düşünme bakış açısı: her yeni özellik, endpoint, ekran veya entegrasyonda 'bu nasıl kötüye kullanılır?' sorusu, kötüye kullanım senaryoları, güvenli varsayılanlar ve 'şunu yaparsak daha güvenli olur' önerileri. Sadece security agent'ı değil, her agent tasarım ve kod yazarken kullanır."
when_to_use: "Yeni özellik, yeni endpoint, kötüye kullanım, abuse, saldırı senaryosu, güvenli mi, nasıl hacklenir, sahte kanıt, spam."
---

# Güvenlik bakış açısı (her agent için)

Güvenlik sadece security agent'ının işi değildir. Her agent, yazdığı şeye **saldırgan gözüyle** bakar. Ayrıntılı bilgi için `appsec-expert` skill'ine bak.

## Her özellik için 6 soru

1. **Kim çağırabilir?** Kimlik doğrulama var mı? Rol ve **sahiplik** sunucuda kontrol ediliyor mu?
2. **Ne kadar çağırabilir?** Rate limit, boyut limiti, maliyet limiti var mı? (Örnek saldırı: 1000 sahte video yükleyip GPU'yu meşgul etmek.)
3. **Girdi kötü niyetli olursa?** Bozuk dosya, dev JSON, SQL veya komut enjeksiyonu, path traversal, tekrar oynatılan istek.
4. **Çıktı neyi ifşa ediyor?** Hata mesajında iç bilgi, başkasının verisi, kayıt olup olmadığı (enumeration), log'da PII.
5. **Sistem kandırılabilir mi?** Sahte kanıt, ekrandan yeniden çekim, sahte konum, aynı kişinin çok hesabı, toplu sahte ihbar, reviewer'ı yanıltma.
6. **Bir parça ele geçirilirse etkisi ne olur?** Bir servis token'ı sızarsa ne yapılabilir? Etkiyi en az yetki ve ağ ayrımıyla sınırla.

## Kötüye kullanım senaryosu yazımı

Her kullanıcı hikayesinin yanına en az bir **kötüye kullanım hikayesi** yazılır:

```markdown
Kullanıcı hikayesi:   Vatandaş olarak yaya geçidindeki aracı bildirmek istiyorum.
Kötüye kullanım:     Kötü niyetli biri komşusunun aracını sürekli sahte ihbarla taciz etmek istiyor.
Önlemler:            Cihaz attestation + itibar skoru + aynı plaka/konum için sıklık sınırı
                     + reviewer'da "aynı hedefe tekrarlayan ihbar" uyarısı + yaptırım akışı.
```

## Güvenli varsayılanlar

- Varsayılan **kapalı**: yeni endpoint yetkisiz erişime kapalı, yeni bucket private, yeni port dışarı kapalı, harici AI kapalı.
- Varsayılan **en az veri**: Response DTO'su sadece gerekli alanları içerir. Log'da kimlik hash'li.
- Varsayılan **kısa ömür**: Token, imzalı URL ve nonce süreleri dakikalarla sınırlı.
- **Kendi kriptonu yazma:** Kanıtlanmış kütüphane kullan.

## "Şunu yaparsak daha güvenli olur" önerisi

Her iş raporunda, kendi alanında fark ettiğin en az bir güvenlik iyileştirmesini öner. Biçim:

```markdown
Öneri: <ne> · Neden: <hangi saldırıyı engeller> · Maliyet: <küçük/orta/büyük> · Risk azalması: <skor X → Y>
```

Uygulaması senin alanındaysa ticket aç. Değilse sahibine ticket aç ve security'yi nota ekle.
