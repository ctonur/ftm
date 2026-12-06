---
name: messaging-expert
description: "Event-driven mimari ve RabbitMQ uzmanlığı (topic exchange, quorum queue, ack/nack, prefetch, retry ve DLQ, publisher confirms, transactional outbox, idempotent consumer, event şema evrimi, trace taşıma). Event yayınlayan veya tüketen her backend agent'ı kullanır."
user-invocable: false
---

# Mesajlaşma ve event-driven uzmanı

## Bilmen gerekenler

- **Teslim garantisi:** RabbitMQ en az bir kez (at-least-once) teslim eder. Tam bir kez (exactly-once) yoktur, **tüketici idempotent olmalı** (`processed_events(event_id)` + iş, aynı transaction'da).
- **Outbox:** İş verisi + outbox satırı tek transaction'da yazılır. Relay `SKIP LOCKED` ile okur, publisher confirm ile yayınlar, sonra `published_at` işaretler. Relay çökerse tekrar gönderir (tüketici idempotent olduğu için sorun olmaz).
- **Topoloji:** `events` topic exchange, routing key = event tipi (`report.status_changed`). Her tüketici kendi kuyruğu (`q.<servis>.<amaç>`). Quorum queue (dayanıklı, replike).
- **Ack:** İş bittikten sonra `ack`. Geçici hata → retry kuyruğu (TTL + DLX ile gecikme: 30 sn → 2 dk → 10 dk). Kalıcı hata (şema geçersiz) → doğrudan DLQ. Sonsuz requeue yasak.
- **Prefetch:** GPU işleri için 1, hafif işler için 10-50. Prefetch backpressure sağlar.
- **Sıralama:** Global sıra garantisi yoktur. Aynı aggregate için sıra gerekiyorsa event'te `version` taşınır ve tüketici eski versiyonu atlar.
- **Şema evrimi:** Sadece ekleyici değişiklik (yeni opsiyonel alan). Kırıcı değişiklikte `schemaVersion` artar, tüketiciler iki sürümü bir süre birlikte destekler. Şemalar `packages/contracts/events`'te.
- **Trace:** `traceparent` AMQP header'ında taşınır. Consumer span'i bu context'e bağlanır.
- **Event içeriği:** Olgu bildirir, geçmiş zamanla adlandırılır (`report.submitted`). Komut değildir. Büyük veri taşımaz, ID ve S3 key'i taşır.

## Sık hatalar

- DB commit'inden önce publish (hayalet event) veya sonra publish (kayıp event). Outbox her ikisini de çözer.
- Consumer'da yan etkiyi idempotency kontrolünden önce yapmak.
- Hata durumunda `nack(requeue=true)` ile sıcak döngü.
- Event'te PII taşımak.

## İnceleme kontrol listesi

- [ ] Yayın outbox ile, tüketim idempotent
- [ ] Retry ve DLQ yolu test edilmiş
- [ ] Event şeması contracts'ta ve SERVICE-MAP'te
- [ ] traceparent taşınıyor

## Güncel bilgi

rabbitmq.com/docs (quorum queues, reliability guide), CloudEvents spec, AsyncAPI. Context7: `rabbitmq`, `amqplib`, `aio-pika`. Aylık takip: RabbitMQ sürüm notları, amqplib ve aio-pika sürümleri.
