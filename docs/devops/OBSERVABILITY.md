# Gözlemlenebilirlik: "Bir sorun olduğunu nasıl göreceğiz?"

> **Sahip agent:** DevOps · **Kural:** Bu dokümandaki enstrümantasyon olmadan hiçbir servis "bitti" sayılmaz.

Dynatrace gibi ticari bir APM yerine açık kaynak **OpenTelemetry + Grafana LGTM** yığını kullanılır. Bu yığın aynı 3 sinyali verir: **trace / span**, **log** ve **metrik**. Aralarında tek tıkla geçiş yapılabilir.

## 1. Yığın

```
 Servisler (NestJS / FastAPI / worker)  ── OTel SDK: trace + metric + log
 Traefik (access log + tracing)          ─┐
 RabbitMQ, Postgres, Valkey exporter'ları ─┤
 cAdvisor (container), node-exporter (VM) ─┤
 dcgm-exporter (GPU)                      ─┤
                                          ▼
                      OpenTelemetry Collector (tek giriş, PII filtresi)
                 ┌────────────┬──────────────┬──────────────┐
                 ▼            ▼              ▼              ▼
              Tempo         Loki        Prometheus      GlitchTip
           (trace/span)    (log)        (metrik)      (hata + stack trace)
                 └────────────┴──────┬───────┘
                                     ▼
                       Grafana (dashboard, keşif, alarm)
                                     ▼
                 Telegram / Slack / e-posta (Grafana Alerting)
```

| Bileşen | İmaj | Görev |
|---|---|---|
| OTel Collector | `otel/opentelemetry-collector-contrib` | Toplama, örnekleme, PII maskeleme |
| Tempo | `grafana/tempo` | Span'ler, **service graph** (canlı "kim kimi çağırıyor" haritası) |
| Loki | `grafana/loki` | JSON loglar, `trace_id` ile aranabilir |
| Prometheus | `prom/prometheus` | Metrikler, alarm kuralları |
| Grafana | `grafana/grafana` | Tek ekran |
| GlitchTip | `glitchtip/glitchtip` | Exception takibi (Sentry SDK uyumlu): backend, web, mobil |
| Exporter'lar | `gcr.io/cadvisor/cadvisor`, `prom/node-exporter`, `prometheuscommunity/postgres-exporter`, `nvidia/dcgm-exporter` | Altyapı metrikleri. RabbitMQ'nun kendi Prometheus plugin'i var |

**Lokal geliştirme için kısayol:** `grafana/otel-lgtm` tek container'da Collector, Tempo, Loki, Prometheus ve Grafana'yı birlikte verir. `docker compose --profile observability up` ile açılır.

**Dynatrace'e en yakın tek ekran alternatifi:** SigNoz (OTel tabanlı, açık kaynak, self-host). LGTM yetersiz kalırsa değerlendirilir.

## 2. Servislerde enstrümantasyon (`nest-common` ve `py-common` sağlar)

| Sinyal | NestJS | Python |
|---|---|---|
| Trace (otomatik) | `@opentelemetry/sdk-node` + auto-instrumentations: http, express, pg, Prisma, amqplib, ioredis | `opentelemetry-instrumentation-fastapi`, `-httpx`, `-sqlalchemy`, `-aio-pika`, `-redis` |
| Trace (manuel) | İş adımlarında span: `report.submit`, `state.transition` | `ai.detect`, `ai.track`, `ai.rules`, `ai.vlm`, `media.ffmpeg` |
| Metrik | `prom-client` / OTel metrics | `prometheus-client` / OTel metrics |
| Log | `nestjs-pino` (JSON) | `structlog` (JSON) |
| Hata | `@sentry/nestjs` → GlitchTip | `sentry-sdk` → GlitchTip |

### Kuyruk üzerinden trace taşıma (en kritik nokta)

HTTP isteği RabbitMQ'ya girdiğinde trace kopmamalı:

- **Publish:** W3C `traceparent` header'ı mesajın AMQP header'larına yazılır.
- **Consume:** Header'dan context okunur, yeni span bu context'e bağlanır.

Böylece tek bir rapor için tek bir trace oluşur:

```
traefik ─► report-service POST /reports/{id}/submit
             └► outbox.publish analysis.requested
                  └► ai-service consume ─► ai.detect ─► ai.track ─► ai.rules ─► ai.vlm
                       └► publish analysis.completed
                            └► report-service consume ─► state.transition
                                 └► notification-service consume ─► expo.push
```

### Her log satırında olması gerekenler

`timestamp, level, service, version, env, trace_id, span_id, correlation_id, user_role` (kullanıcı ID'si hash'lenmiş), `event`, `msg`.

**Asla loglanmayacaklar:** Token, plaka metni, yüz kırpıntısı, ham GPS, imzalı URL. Collector'da ikinci bir maskeleme filtresi de çalışır.

## 3. Sorun nasıl görülür? (akış)

```
1. ALARM          Grafana Alerting: "ai-service analiz p95 > 60 sn" → Telegram
2. DASHBOARD      "Service Overview": hangi servis kırmızı? hata oranı, gecikme, kuyruk
3. EXEMPLAR       Gecikme grafiğinde yavaş bir noktaya tıkla → o isteğin trace'i
4. TRACE (Tempo)  Span şelalesi: süre ai.vlm'de mi, ffmpeg'de mi, DB'de mi?
5. LOG (Loki)     Trace'ten "Logs for this span" → o isteğin tüm servislerdeki logları
6. HATA           GlitchTip: stack trace, kaç kullanıcıyı etkiliyor, hangi sürümle başladı
```

## 4. Dashboard'lar (`infra/observability/dashboards/*.json`, Git'te tutulur)

| Dashboard | İçerik |
|---|---|
| Service Overview | Servis başına RED metrikleri: istek hızı, hata oranı, p50 / p95 / p99 gecikme |
| Service Graph | Tempo'dan canlı bağımlılık haritası ve kenar başına hata ve gecikme |
| Queues | RabbitMQ: kuyruk derinliği, tüketim hızı, **DLQ sayısı**, unacked mesajlar |
| AI Pipeline | Adım başına süre (detect, track, rules, vlm), model sürümü, GPU kullanımı ve belleği |
| Business | Günlük rapor, onay oranı, NO_EVENT_FOUND oranı, ortalama inceleme süresi |
| Infra | VM CPU, RAM, disk, container restart'ları, Postgres bağlantıları ve yavaş sorgular |
| Edge | Traefik ve Cloudflare: 4xx/5xx, WAF blokları, rate limit vuruşları |

## 5. Alarmlar (başlangıç seti)

| Alarm | Koşul | Önem |
|---|---|---|
| Servis down | Health check 2 dk boyunca başarısız | Kritik |
| 5xx oranı | > %1 (5 dk) | Kritik |
| DLQ | > 0 mesaj | Yüksek |
| Analiz gecikmesi | p95 > 60 sn (10 dk) | Yüksek |
| Kuyruk birikmesi | `q.ai.analysis` > 100 ve artıyor | Yüksek |
| Disk | > %80 | Yüksek |
| Yedek | Son başarılı yedek > 26 saat önce | Yüksek |
| Sertifika | Bitişe < 14 gün | Orta |
| Container restart döngüsü | 15 dk'da 3'ten fazla restart | Orta |

Her alarmın `docs/runbooks/<alarm>.md` dosyasında "ne yapılır" adımları bulunur.

## 6. SLO (MVP)

| SLO | Hedef |
|---|---|
| API erişilebilirliği | %99,5 (aylık) |
| Yükleme → AI sonucu | %95'i 60 sn içinde |
| API gecikmesi | p95 < 300 ms (yükleme hariç) |
