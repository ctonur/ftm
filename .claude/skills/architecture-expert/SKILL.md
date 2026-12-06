---
name: architecture-expert
description: "Yazılım mimarisi uzmanlığı (DDD ve bounded context, mikroservis sınırları, senkron vs asenkron iletişim, tutarlılık ve saga, API tasarımı, ADR yazımı, kalite nitelikleri ve trade-off analizi, evrimsel mimari). Her agent kendi alanında mimari karar verirken kullanır; architect agent'ının temel uzmanlığıdır."
user-invocable: false
---

# Mimari uzmanı

Her agent kendi alanının mimarıdır. Bu skill, mimari kararların nasıl verildiğini anlatır.

## Bilmen gerekenler

- **Sınırlar:** Servis sınırı = bounded context = veri sahipliği. "Bu veriyi kim değiştirir?" sorusunun tek cevabı olmalı. İki servis aynı tabloyu yazıyorsa sınır yanlıştır.
- **İletişim:**
  - Sorgu ve anlık cevap gerekiyorsa senkron (`/internal`, timeout + circuit breaker).
  - Olgu bildirimi ve uzun işler için asenkron (event).
  - Senkron zincir derinliği ≤ 2. Döngü yasak.
- **Tutarlılık:** Servisler arası nihai tutarlılık (eventual consistency). Çok adımlı iş akışı saga ile yönetilir (bizde koreografi: event'ler). Telafi adımları tanımlanır. Kullanıcıya ara durum gösterilir (PROCESSING).
- **Kalite nitelikleri:** Her kararda açıkça trade-off yapılır: güvenlik, gizlilik, erişilebilirlik (availability), gecikme, maliyet, işletilebilirlik, değiştirilebilirlik. "En iyi" yoktur, "bu bağlamda en uygun" vardır.
- **Evrimsel mimari:** Geri dönüşü kolay kararlar hızlı, zor kararlar (veri modeli, dış sözleşme, güvenlik modeli) yavaş ve ADR'li verilir. Fitness function'lar (oasdiff, SERVICE-MAP doğrulaması, bağımlılık kuralları) CI'da çalışır.
- **API tasarımı:** Kaynak odaklı, versiyonlu, geriye uyumlu evrim. Idempotency, pagination ve hata formatı standart.

## ADR şablonu (`docs/adr/NNN-kisa-baslik.md`)

```markdown
# NNN. Başlık
Durum: Önerildi | Kabul edildi | Yerini aldı: NNN
Tarih: YYYY-MM-DD · Karar veren: <agent/insan>
## Bağlam        (problem, kısıtlar, kuvvetler)
## Karar         (tek paragraf, net)
## Alternatifler (her biri için neden seçilmedi)
## Sonuçlar      (olumlu, olumsuz, riskler, geri dönüş maliyeti)
## Doğrulama     (bu kararın işe yaradığını nasıl ölçeceğiz)
```

## Kendi alanında mimar olmak (her agent için)

1. Kendi servisinin/uygulamasının iç mimarisinden sen sorumlusun: katmanlar, modüller, teknik borç.
2. Sınırı aşan her karar (sözleşme, yeni bağımlılık, veri sahipliği, güvenlik modeli) için ADR **önerisi** yazıp architect'e görev açarsın.
3. Teknik borcu görünür kılarsın: `docs/tasks` içinde `[tech-debt]` etiketli görev açılır.
4. Aylık bilgi yenilemesinde (`knowledge-refresh`) alanındaki değişikliklerin mimariye etkisini değerlendirirsin.

## Güncel bilgi

martinfowler.com, microservices.io (desenler), "Building Microservices", "Fundamentals of Software Architecture", adr.github.io.
