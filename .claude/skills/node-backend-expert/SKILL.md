---
name: node-backend-expert
description: "NestJS + Prisma backend uzmanlığı (modül tasarımı, DI, guard/interceptor/filter, transaction, Prisma performansı ve migration, güvenli API tasarımı). backend-core ve backend-platform agent'ları servis tasarımı ve incelemesinde kullanır."
user-invocable: false
---

# NestJS + Prisma uzmanı

## Bilmen gerekenler

- **NestJS katmanları:** Middleware → Guard (kimlik/rol) → Interceptor (idempotency, logging, timeout) → Pipe (doğrulama) → Controller → Service → Repository. Exception filter en dışta (problem+json).
- **Modül sınırları:** Domain başına modül. Modüller birbirinin repository'sine değil, service'ine (export edilen) erişir. Döngüsel bağımlılık = tasarım hatası (`forwardRef` yama değildir).
- **Request scope'tan kaçın:** Performansı düşürür. Kullanıcı bağlamı için `AsyncLocalStorage` (nestjs-cls).
- **Prisma:**
  - Transaction: `prisma.$transaction(async (tx) => …)` interaktif. Outbox yazımı aynı `tx` ile yapılır.
  - N+1: `include`/`select` bilinçli kullanılır. Listelerde sadece gereken alanlar seçilir.
  - Cursor pagination: `cursor` + `take` + `orderBy` (benzersiz sıralama anahtarı ile).
  - PostGIS gibi desteklenmeyen tipler: `Unsupported("geography(Point,4326)")` + `$queryRaw` (tagged template, asla string birleştirme).
  - Migration: `prisma migrate deploy` prod'da. Kırıcı değişiklik iki adımda yapılır (expand → contract).
  - Bağlantı havuzu: Container başına limit (`connection_limit`), Postgres `max_connections` toplamını aşma.
- **Graceful shutdown:** `enableShutdownHooks()`. SIGTERM'de yeni iş alma, inflight istekleri ve consumer'ları bitir, broker ve DB bağlantılarını kapat.
- **Güvenlik:** `helmet`, body boyut limiti, CORS allowlist, `ValidationPipe({whitelist, forbidNonWhitelisted, transform})`, rate limit (Valkey). Kullanıcı kimliği sadece JWT'den.

## Sık hatalar

- Controller'da iş mantığı, service'te HTTP kavramları (`Res`, status code).
- Transaction dışında event publish (outbox atlanmış).
- `findFirst` ile sahiplik kontrolünü unutmak (IDOR). Her sorguda `where: { id, ownerId }`.
- Senkron ağır iş (görüntü işleme gibi) event loop'u bloklar → kuyruğa at.

## İnceleme kontrol listesi

- [ ] Her endpoint'te guard + rol + sahiplik kontrolü
- [ ] Yazma + event aynı transaction'da (outbox)
- [ ] Sorgularda index'e uygun `where`/`orderBy` (bkz. `postgres-expert`)
- [ ] Shutdown ve health check doğru

## Güncel bilgi

docs.nestjs.com, prisma.io/docs. Context7: `nestjs`, `prisma`. Aylık takip: NestJS major sürüm, Prisma sürüm notları (driver adapter'lar, query compiler), `@nestjs/*` paketlerinin uyumluluğu.
