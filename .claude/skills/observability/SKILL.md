---
name: observability
description: "Servis enstrümantasyon kontrol listesi (OpenTelemetry trace/span, metrik, JSON log, GlitchTip, RabbitMQ üzerinden trace taşıma, health check). Yeni servis, yeni endpoint, yeni consumer yazarken veya \"neden göremiyoruz / trace kopuyor\" sorunlarında kullan."
when_to_use: "Trace, span, log, metrik, izleme, Grafana, Tempo, Loki, dashboard, alarm, health check."
---

# Enstrümantasyon kontrol listesi

Ayrıntılı mimari: `docs/devops/OBSERVABILITY.md`.

## Her servis için zorunlu

- [ ] OTel SDK **ilk import** olarak başlatılıyor (`nest-common/otel` / `py_common.otel`). `service.name`, `service.version`, `deployment.environment` resource attribute'ları var.
- [ ] `OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector:4317`
- [ ] HTTP, DB, Redis/Valkey ve AMQP otomatik enstrümantasyonu açık.
- [ ] **AMQP traceparent:** Publish'te `traceparent` header'ı yazılıyor, consume'da context'ten span başlatılıyor (ortak kütüphane yapar, özel consumer yazıyorsan kontrol et).
- [ ] İş adımları için manuel span'ler: isim `<domain>.<eylem>` (`report.submit`, `ai.detect`). Attribute'lara ID'ler yazılır, PII yazılmaz.
- [ ] JSON log: `trace_id`, `span_id`, `correlation_id`, `service`, `level`, `event`.
- [ ] Metrikler: RED (otomatik) + iş metrikleri (`reports_submitted_total`, `analysis_duration_seconds` histogramı, `queue_consumer_errors_total`).
- [ ] GlitchTip (Sentry SDK) DSN'i env'den. `beforeSend` ile PII temizlenir.
- [ ] `/health/live` (process ayakta) ve `/health/ready` (DB, MQ ve gerekiyorsa model hazır).

## Yeni endpoint veya consumer eklerken

1. Hata durumunda span `status=ERROR` + exception kaydı (otomatik değilse elle).
2. Uzun süren işler (> 1 sn) için ayrı span.
3. Yeni iş metriği gerekiyorsa `docs/devops/OBSERVABILITY.md` §4'teki ilgili dashboard için devops'a görev aç.
4. Yeni alarm gerekiyorsa (ör. yeni kuyruk için DLQ) devops'a görev aç.

## Lokal doğrulama

```bash
docker compose --profile observability up -d   # grafana/otel-lgtm
# Grafana: http://localhost:3001 → Explore → Tempo → service.name=<svc>
```

Bir isteği tetikle, trace'in traefik → servis → rabbitmq → consumer zincirinde **kopmadan** göründüğünü kontrol et.
