# Ticket'lar

Her iş, sahibi olan agent'a (veya insana) atanmış ayrı bir ticket'tır. **Pano:** [BOARD.md](BOARD.md) (otomatik üretilir).

## Neden önce markdown, sonra GitHub?

- **Şimdi (repo yok):** `docs/tickets/TG-NNNN.md`. Agent'lar okuyup yazabiliyor, Git ile versiyonlanıyor, bağımlılık yok.
- **Repo açılınca:** `scripts/tickets.py sync-github --apply` ile her ticket GitHub Issue olur. Label'lar: `agent:<ad>`, `P0-P3`, `status:<durum>`, `epic:<faz>`. Dosyadaki `github:` alanına issue numarası yazılır. GitHub Projects panosu bu label'larla kurulur.
- **Jira istenirse:** Aynı frontmatter alanları Jira'ya eşlenir (`owner` → Assignee/Component, `priority`, `epic` → Epic Link, `depends` → "is blocked by"). Jira'nın CSV importu veya API'si ile aktarılır.

## Ticket dosyası

```markdown
---
id: TG-0012
title: "Kanıt imzası PoC"
owner: mobile            # architect | backend-core | backend-platform | ai-ml | mobile | web | devops | security | qa | insan
status: todo             # todo | doing | review | blocked | done
priority: P1             # P0 (acil) .. P3
epic: faz-1
depends: [TG-0007]
created: 2026-12-05
updated: 2026-12-05
created_by: architect
github: null             # sync sonrası issue numarası
---

## Açıklama
## Kabul kriterleri
- [ ] ölçülebilir kriter
## İlgili dokümanlar
## Log
- 2026-12-05 architect: oluşturuldu
```

## Komutlar

| Komut | Ne yapar |
|---|---|
| `scripts/tickets.py new --title ... --owner ... --priority P1 --epic faz-1 --depends TG-0007 --by architect --accept "k1;k2"` | Yeni ticket |
| `scripts/tickets.py list [--owner X] [--status Y]` | Listele |
| `scripts/tickets.py status TG-0012 doing --by mobile [--note ...]` | Durum değiştir (sadece sahibi, architect veya insan) |
| `scripts/tickets.py note TG-0012 --by qa --note ...` | Not ekle (herkes) |
| `scripts/tickets.py board` | BOARD.md üret |
| `scripts/tickets.py sync-github [--apply]` | GitHub Issues'a aktar (varsayılan dry-run, `--apply` insan onayı ister) |

## Akış

```
architect: new (plan)  →  sahip: status doing  →  sahip: status review
  →  qa / security: note (+ bulgu varsa yeni ticket)  →  insan veya architect: status done
```
