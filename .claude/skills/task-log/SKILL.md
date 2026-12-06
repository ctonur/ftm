---
name: task-log
description: "Ticket ve görev yönetimi. Her iş, sahibi olan agent'a atanmış ayrı bir ticket'tır (docs/tickets/TG-NNNN.md, sonra GitHub Issues). Ticket açma, başka agent'a iş verme, durum güncelleme (todo/doing/review/blocked/done), not ekleme ve günlük iş günlüğü için her agent kullanır."
when_to_use: "Görev aç, ticket aç, iş ver, devret, başka agent'a iş, ticket durumu, bitti, bloke oldum, bugün ne yapıldı, pano."
---

# Ticket'lar ve günlük iş günlüğü

**Tek doğru kaynak ticket'lardır:** `docs/tickets/TG-NNNN.md`. Repo açılınca aynı ticket'lar GitHub Issues'a aktarılır (`agent:<ad>` label'ı ile), dosyadaki `github:` alanına issue numarası yazılır.

Günlük dosya (`docs/tasks/YYYY-MM-DD.md`) sadece **günlük**tür: o gün hangi ticket'larla uğraşıldığı ve otomatik iş kaydı.

## Komutlar (`scripts/tickets.py`)

```bash
# Ticket aç (başka agent'a iş vermek de budur)
scripts/tickets.py new --title "feedback endpoint'ine correctedCategory ekle" \
  --owner architect --priority P1 --epic faz-2 --depends TG-0007 --by backend-core \
  --desc "Neden gerekli, bağlam" --accept "report.yaml güncellendi;Spectral temiz;docs/api/report.md üretildi"

scripts/tickets.py list --owner backend-core --status todo   # bana atananlar
scripts/tickets.py status TG-0012 doing --by mobile           # işe başladım
scripts/tickets.py status TG-0012 review --by mobile --note "PR hazır, qa ve security incelesin"
scripts/tickets.py status TG-0012 blocked --by mobile --note "TG-0007 bekleniyor"
scripts/tickets.py status TG-0012 done --by mobile --note "sonuç: imzalı JPEG doğrulandı"
scripts/tickets.py note TG-0012 --by security --note "C2PA doğrulamasında 1 Medium bulgu, TG-0020 açıldı"
scripts/tickets.py board                                       # docs/tickets/BOARD.md
```

## Durumlar

`todo` → `doing` → `review` (qa / security / insan inceliyor) → `done`. Herhangi bir anda `blocked` olabilir (notta neden ve hangi ticket'ı beklediği yazılır).

## Kurallar

1. **Bir ticket = bir sahip agent = bir teslim edilebilir iş.** Büyük işi birden fazla ticket'a böl ve aralarına `--depends` ekle.
2. **Durumu sadece sahibi değiştirir** (architect ve insan istisna). Başkasının ticket'ına sadece `note` eklenir. Script bunu zorlar.
3. **Kabul kriteri ölçülebilir olmalı.** "Çalışıyor" yetmez. Doğru örnek: "`POST /reports/{id}/submit` 202 döner, entegrasyon testi geçer, docs/api/report.md güncel".
4. **İşe başlamadan:** Bağımlı olduğu ticket'lar `done` değilse başlama. `BOARD.md`'deki "Hazır mı?" sütununa bak.
5. **İş bitince:** Durumu `review` yap. qa ve security'nin işi varsa onlara ticket aç. İnsan onaylayınca `done` olur.
6. **Sahibi olmadığın bir yolda değişiklik gerekiyorsa** o yolun sahibine ticket aç (`.claude/ownership.json`).
7. **Raporunda ticket ID'sini kullan.** İlk satır örneği: `TG-0012 review: iOS imza PoC tamam, Android devam`. Bu satır otomatik iş günlüğüne düşer.

## Günlük dosya iskeleti (`docs/tasks/YYYY-MM-DD.md`, yoksa oluştur)

```markdown
# Günlük: YYYY-MM-DD

## Bugünün odağı
- TG-0005 (devops), TG-0007 (architect), ...

## Engeller

## Otomatik iş günlüğü
<!-- SubagentStop hook'u yazar, elle düzenleme -->
```
