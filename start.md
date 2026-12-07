# Oturum başlangıç rehberi (az token)

## Her oturumun başında

1. Temiz başla: `/clear` (devam bilgisi dosyalarda, kayıp olmaz).
2. Şunu yaz: `docs/STATUS.md'yi oku. Faz 6 devam sırasını uygula, sadece 1. adımı yap, kısa rapor ver.`
3. Bir seferde tek iş ver. Bitince `/clear`.

## Kurallar (token tasarrufu)

- Tek ticket, tek agent, sırayla. Paralel agent toplam maliyeti düşürmez.
- Prompt'a "sadece TG-NNNN, başka iş yapma, kısa rapor" yaz.
- Opus agent'lar (architect, ai-ml, security) sadece gerekirse. Diğerleri sonnet.
- DB, docker ve imaj işlerini kendi terminalinde çalıştır, sadece hata çıktısını yapıştır.
- Arada `/cost` ile harcamayı kontrol et.
- Oturum uzadıysa `/compact` yerine `/clear` + bu dosya.

## Faz 6 devam sırası (2026-12-06 itibarıyla)

1. Terminalde `tg-api` imajını yeniden kur (komutu `scripts/compose.sh` ile kendin çalıştır).
2. Sonra: `TG-0042'yi architect'e yaptır.`
3. Entegrasyon testlerini kendin çalıştır: `npm run test:api:integration`, sonucu yapıştır.
4. `docs/tickets/MEMORY.md` kırık linkini düzelt (`ownership-gaps-monolith.md`).
5. Commit'leri ticket bazında böl (Conventional Commits), `git push` sende.

## Bekleyen kararlar

- TG-0036: vatandaşın kendi dosyasında gerekçe istensin mi? Ticket'ı kim uygulasın?
- MapLibre kurulumu, `expo-image-picker` kaldırma
- Tile biçimi: raster mı vektör mü

## Bilmen gerekenler

- Alt agent'lar her görevde sıfır bağlamla başlar, `clear` gerekmez. Büyüyen şey ana oturumdur.
- Durum kaynağı: `docs/STATUS.md`, `docs/tickets/BOARD.md`. Güncel tutmak için gün sonunda: `architect, STATUS.md'yi güncelle`.
