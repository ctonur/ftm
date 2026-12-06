---
name: nest-conventions
description: "Trafik Gözü NestJS servis standartları. Modül yapısı, auth, outbox, RabbitMQ, Prisma, hata formatı, test ve Dockerfile kuralları. report, media, review ve notification servislerinde kod yazarken kullan."
paths:
  - "services/*-service/src/**/*.ts"
  - "packages/nest-common/**/*.ts"
---

# NestJS servis standartları

## Klasör yapısı

```
services/<svc>/
├── src/
│   ├── main.ts                 # bootstrap: otel (ilk satır), pino, helmet, validation pipe, problem filter
│   ├── app.module.ts
│   ├── config/                 # @nestjs/config + Zod ile env doğrulama (eksik env → açılışta hata)
│   ├── modules/<domain>/       # controller, service, dto/, entities/, <domain>.module.ts
│   ├── events/                 # publishers (outbox'a yazar), consumers (idempotent)
│   ├── internal/               # /internal/* controller'ları (ServiceAuthGuard)
│   └── health/                 # /health/live, /health/ready (@nestjs/terminus)
├── prisma/schema.prisma + migrations/
├── test/                       # e2e + integration (Testcontainers)
├── Dockerfile
└── sonar-project.properties
```

## Zorunlu ortak parçalar (`@tg/nest-common`)

| İhtiyaç | Kullan |
|---|---|
| Kullanıcı auth | `JwtAuthGuard` + `@Roles('REVIEWER')` + `@CurrentUser()` (sadece token'dan) |
| Servis auth | `ServiceAuthGuard` (client-credentials JWT, `azp` allowlist) |
| Event yayını | `OutboxService.add(tx, event)` → aynı Prisma transaction'ı içinde |
| Event tüketimi | `@EventHandler('analysis.completed')` → `processed_events` ile idempotent |
| Hata | `ProblemException` / global `ProblemDetailsFilter` (RFC 9457) |
| Idempotency | `@Idempotent()` interceptor (Valkey, 24 saat) |
| Log | `PinoLogger`. PII alanları otomatik redaction'a tabi (`plate`, `token`, `lat`, `lng`, `url`) |
| Trace | OTel otomatik + iş adımında `@Span('report.submit')` |

## Kurallar

- TypeScript `strict: true`, `any` yasak (gerekirse `unknown` + daraltma).
- DTO'lar `class-validator` ile, `whitelist: true, forbidNonWhitelisted: true`.
- Controller ince, iş mantığı service'te. Prisma sadece repository/service katmanında.
- Sahiplik ihlalinde `404` döndür (varlığı ifşa etme), rol ihlalinde `403`.
- Zaman: Her yerde UTC, ISO-8601. Para veya konum için float karşılaştırması yapma.
- Swagger dekoratörlerindeki `operationId` sözleşmeyle aynı olmalı.
- Migration'lar geri alınabilir. Kolon silme iki aşamada yapılır (önce kullanımı bırak, sonra sil).

## Test

- Unit: Jest, servis ve state machine (DB mock'suz, saf mantık).
- Integration: Testcontainers (Postgres + RabbitMQ). Outbox → publish → consumer zinciri gerçek broker ile test edilir.
- E2E: Supertest + gerçek JWT (test realm'inden).
- Komut: `pnpm --filter <svc> test` / `test:int` / `test:e2e`, coverage `coverage/lcov.info` (SonarQube okur).

## Dockerfile deseni

```dockerfile
FROM node:22-bookworm-slim AS build
WORKDIR /app
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile --filter <svc>... && pnpm --filter <svc> build && pnpm --filter <svc> deploy --prod /out

FROM gcr.io/distroless/nodejs22-debian12:nonroot
WORKDIR /app
COPY --from=build /out .
USER nonroot
EXPOSE 3000
CMD ["dist/main.js"]
```

Dockerfile'ların sahibi devops agent'ıdır. Servis agent'ı ihtiyacı görev olarak açar.
