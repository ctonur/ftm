---
name: api-docs
description: "Dokümantasyon standardı. Yazılan her kodun markdown API açıklaması olmalı: servis dokümanı ve README, paket README'si (public API tablosu), uygulama README'si, kod içi TSDoc/docstring ve sözleşmeden otomatik üretilen API referansı. Kod yazan her agent kullanır; doc_guard hook'u zorlar."
when_to_use: "Doküman yaz, README, API açıklaması, endpoint dokümanı, nasıl çalışır, TSDoc, docstring, docs/api üret."
---

# Her kodun markdown API açıklaması olur

**Kural:** Kod değiştiren agent, aynı işte ilgili markdown dokümanını da günceller. `doc_guard` hook'u, doküman güncellenmemişse agent'ı bitirmeden geri gönderir. Gerçekten gerekmiyorsa (davranış ve API aynı kalan iç refactor) raporuna `DOC-NOT-NEEDED: <gerekçe>` yazılır.

## Ne nerede belgelenir?

| Kod | Zorunlu doküman | Ne içerir |
|---|---|---|
| `services/<svc>/` | `docs/services/<svc>.md` **veya** `services/<svc>/README.md` | Aşağıdaki servis şablonu |
| `packages/<pkg>/` (nest-common, py-common, validation, shared-types, api-client) | `packages/<pkg>/README.md` | Paket şablonu: her public export için imza, parametreler, dönüş, hatalar, örnek |
| `apps/<app>/` | `docs/apps/<app>.md` **veya** `apps/<app>/README.md` | Ekranlar, çağrılan API'ler, env, build, test |
| `packages/contracts/openapi/*.yaml` | `docs/api/<svc>.md` (**otomatik**, `scripts/openapi-to-md.py`) | Endpoint referansı. Elle yazılmaz, sözleşme değişince yeniden üretilir |
| Kod içi | TSDoc (`/** … */`) / Google-style docstring | Her **export edilen** fonksiyon, sınıf ve tip: ne yapar, parametreler, dönüş, fırlattığı hatalar, örnek |

## Servis dokümanı şablonu (`docs/services/<svc>.md`)

Var olan bölümler korunur, değişen kısım güncellenir:

1. **Sorumluluk / yapmadıkları**
2. **API tablosu** (method, path, rol, açıklama): sözleşmeyle aynı
3. **Her önemli endpoint için "nasıl çalışır"** (5-8 adım):
   ```markdown
   ### POST /reports/{id}/feedback — nasıl çalışır
   1. JWT'den kullanıcı, rapor sahipliği (değilse 404).
   2. Ön koşul: durum AWAITING_USER_CONFIRMATION (değilse 409 problem+json).
   3. Transaction: user_feedback + durum → UNDER_REVIEW + status_history + outbox(feedback.received).
   4. Yanıt 200 + güncel rapor.
   Hatalar: 401, 403, 404, 409, 422. Çağırdığı: yok. Yayınladığı: feedback.received.
   ```
4. **Event'ler** (yayınlar / dinler, payload alanları)
5. **Veri** (tablolar, önemli kolonlar, index'ler)
6. **Ortam değişkenleri** (ad, zorunlu mu, örnek, açıklama)
7. **Hata kodları** (problem+json `type` değerleri)

## Servis README şablonu (`services/<svc>/README.md`, geliştirici için)

```markdown
# <svc>
Ne yapar (tek paragraf) → ayrıntı: docs/services/<svc>.md · API referansı: docs/api/<svc>.md
## Çalıştırma      (make up / pnpm dev / uv run ...)
## Test            (unit, integration, e2e komutları)
## Yapı            (klasörler ve sorumlulukları)
## Ortam değişkenleri (tablo, .env.example ile aynı)
## Sık sorunlar
```

## Paket README şablonu (`packages/<pkg>/README.md`)

```markdown
# @tg/<pkg>  (sürüm, changelog bağlantısı)
Ne için. Kim kullanır.
## Kurulum / import
## Public API
| Export | İmza | Açıklama | Hatalar |
|---|---|---|---|
| `OutboxService.add` | `(tx: Tx, event: DomainEvent) => Promise<void>` | Event'i aynı transaction'da outbox'a yazar | `OutboxSchemaError` |
### Örnekler (her ana export için kısa kod)
## Kırıcı değişiklik politikası
```

## Kod içi örnek

```ts
/**
 * Raporu bir durumdan diğerine geçirir. İzinsiz geçişte hata fırlatır.
 * @param report  Güncel rapor (sürüm kontrolü için `version` alanı dahil)
 * @param to      Hedef durum
 * @param actor   Geçişi yapan kullanıcı veya servis
 * @returns Yeni durum ve status_history kaydı
 * @throws InvalidTransitionError  Geçiş tabloda yoksa
 * @example machine.transition(r, 'UNDER_REVIEW', { type: 'user', id })
 */
```

```python
def evaluate(rule: Rule, frame: FrameResult) -> RuleResult:
    """Kategori kuralını bir karenin tespitlerine uygular.

    Args:
        rule: Yayınlanmış kategori kuralı (YAML'dan).
        frame: Dedektör ve takip çıktısı.
    Returns:
        Eşleşme, örtüşme oranı ve süre bilgisi.
    Raises:
        RuleSchemaError: Kural beklenen alanları içermiyorsa.
    """
```

## Kontrol listesi (bitirmeden)

- [ ] Endpoint, event, export, env veya çalıştırma şekli değiştiyse ilgili md güncel
- [ ] Sözleşme değiştiyse `scripts/openapi-to-md.py` çalıştırıldı (architect)
- [ ] Yeni export'larda TSDoc / docstring var
- [ ] Örnekler gerçekten çalışır (kopyala-yapıştır ile)
- [ ] Dokümanda secret veya gerçek kişisel veri yok
