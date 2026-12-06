---
name: postgres-expert
description: "PostgreSQL uzmanlığı (şema tasarımı, index stratejisi, PostGIS, pgvector, transaction ve izolasyon, kilitler, sıfır kesintili migration, sorgu planı okuma, rol ve yetki). Veritabanına dokunan her agent şema, sorgu ve migration kararlarında kullanır."
user-invocable: false
---

# PostgreSQL uzmanı

## Bilmen gerekenler

- **Şema:** UUID v7 (zaman sıralı, index dostu) birincil anahtar. `timestamptz` (asla `timestamp`). Enum yerine `text` + `CHECK` veya lookup tablo (değişime dayanıklı). JSONB sadece gerçekten esnek veri için kullanılır, sorgulanan alanlar kolona taşınır.
- **Index:** Sorgu deseninden türetilir. Composite index'te sıra eşitlik → aralık → sıralama. Kısmi index (`WHERE status = 'PENDING'`), covering index (`INCLUDE`). Her FK'ye index.
- **PostGIS:** `geography(Point, 4326)` + GiST index. Yakınlık için `ST_DWithin(geom, point, metre)` (index kullanır), `ST_Distance` ile filtreleme yapılmaz.
- **pgvector:** `vector(768)`, HNSW index (`vector_cosine_ops`). Filtreli aramada önce filtre seçiciliğine bakılır. `ef_search` ayarı.
- **Kuyruk deseni:** `SELECT … FOR UPDATE SKIP LOCKED LIMIT n` (outbox relay ve job tablosu).
- **Transaction:** Varsayılan READ COMMITTED. Sayaç ve durum geçişinde `SELECT … FOR UPDATE` veya koşullu `UPDATE … WHERE status = $from` (optimistic). Uzun transaction yasak (vacuum'u engeller).
- **Sıfır kesintili migration:** `CREATE INDEX CONCURRENTLY`. Kolon ekleme nullable veya default ile yapılır. NOT NULL'a geçiş `CHECK … NOT VALID` → `VALIDATE`. Kolon silme expand-contract ile. Büyük tabloda tek seferde `UPDATE` yapılmaz, batch'lenir. `lock_timeout` ayarlanır.
- **Yetki:** Servis başına rol, sadece kendi DB'sinde yetkili. Audit tablosunda UPDATE ve DELETE `REVOKE`. Uygulama rolü süper kullanıcı değildir.
- **Teşhis:** `EXPLAIN (ANALYZE, BUFFERS)`, `pg_stat_statements`, `pg_stat_activity` (kilit bekleyenler).

## Sık hatalar

- `OFFSET` ile sayfalama (büyük tablolarda yavaş). Cursor kullanılmalı.
- Sorgu içinde fonksiyonla sarılmış kolon (`WHERE lower(email) = …`), index kullanılmaz (expression index gerekir).
- Migration'da tablo kilitleyen işlem (`ALTER TYPE`, index'siz FK ekleme).
- Bağlantı havuzu toplamını `max_connections`'a göre hesaplamamak.

## İnceleme kontrol listesi

- [ ] Yeni sorgu için uygun index var (EXPLAIN eklenmiş)
- [ ] Migration kilit ve süre açısından güvenli
- [ ] Rol ve yetki en az ayrıcalık ilkesine uygun

## Güncel bilgi

postgresql.org/docs (sürüm notları), postgis.net/docs, github.com/pgvector/pgvector. Context7: `postgresql`, `pgvector`. Aylık takip: PostgreSQL minor ve güvenlik sürümleri, pgvector sürümleri.
