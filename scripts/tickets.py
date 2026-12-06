#!/usr/bin/env python3
"""Trafik Gözü ticket aracı (lokal markdown → sonra GitHub Issues).

Her ticket: docs/tickets/TG-NNNN.md (frontmatter + açıklama + kabul kriterleri + log).

Kullanım:
  scripts/tickets.py new --title "..." --owner devops --priority P0 --epic faz-0 \
      [--depends TG-0001,TG-0002] [--by architect] [--desc "..."] [--accept "kriter1;kriter2"]
  scripts/tickets.py list [--owner devops] [--status todo]
  scripts/tickets.py status TG-0005 doing --by devops [--note "..."]
  scripts/tickets.py note TG-0005 --by qa --note "..."
  scripts/tickets.py board                     # docs/tickets/BOARD.md üretir
  scripts/tickets.py sync-github [--apply]     # gh CLI ile GitHub Issues'a aktarır (varsayılan: dry-run)
"""

from __future__ import annotations

import argparse
import datetime as dt
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TDIR = ROOT / "docs" / "tickets"
STATUSES = ["todo", "doing", "review", "blocked", "done"]
PRIORITIES = ["P0", "P1", "P2", "P3"]
AGENTS = [
    "architect",
    "backend-core",
    "backend-platform",
    "ai-ml",
    "mobile",
    "web",
    "devops",
    "security",
    "qa",
    "insan",
]
FIELDS = [
    "id",
    "title",
    "owner",
    "status",
    "priority",
    "epic",
    "depends",
    "created",
    "updated",
    "created_by",
    "github",
]


def today() -> str:
    return dt.date.today().isoformat()


# ---------- frontmatter (bağımlılıksız, basit) ----------
def parse(path: Path) -> tuple[dict, str]:
    text = path.read_text(encoding="utf-8")
    m = re.match(r"^---\n(.*?)\n---\n(.*)$", text, re.DOTALL)
    if not m:
        raise ValueError(f"{path}: frontmatter yok")
    meta: dict = {}
    for line in m.group(1).splitlines():
        if not line.strip() or line.lstrip().startswith("#") or ":" not in line:
            continue
        k, v = line.split(":", 1)
        v = v.split(" #", 1)[0].strip()
        if v.startswith("[") and v.endswith("]"):
            meta[k.strip()] = [
                x.strip().strip("'\"") for x in v[1:-1].split(",") if x.strip()
            ]
        elif v in ("null", "~", ""):
            meta[k.strip()] = None
        else:
            meta[k.strip()] = v.strip("'\"")
    return meta, m.group(2)


def dump(meta: dict, body: str) -> str:
    lines = ["---"]
    for k in FIELDS:
        v = meta.get(k)
        if isinstance(v, list):
            v = "[" + ", ".join(v) + "]"
        elif v is None:
            v = "null"
        elif k == "title":
            v = '"' + str(v).replace('"', "'") + '"'
        lines.append(f"{k}: {v}")
    lines.append("---")
    return "\n".join(lines) + "\n" + body


def all_tickets() -> list[tuple[Path, dict, str]]:
    out = []
    for p in sorted(TDIR.glob("TG-*.md")):
        meta, body = parse(p)
        out.append((p, meta, body))
    return out


def find(tid: str) -> tuple[Path, dict, str]:
    p = TDIR / f"{tid}.md"
    if not p.exists():
        sys.exit(f"Ticket bulunamadı: {tid}")
    meta, body = parse(p)
    return p, meta, body


def append_log(body: str, who: str, msg: str) -> str:
    line = f"- {today()} {who}: {msg}\n"
    if "## Log" in body:
        return body.rstrip("\n") + "\n" + line
    return body.rstrip("\n") + "\n\n## Log\n" + line


# ---------- komutlar ----------
def cmd_new(a: argparse.Namespace) -> None:
    TDIR.mkdir(parents=True, exist_ok=True)
    nums = [int(p.stem.split("-")[1]) for p in TDIR.glob("TG-*.md")]
    tid = f"TG-{(max(nums) + 1) if nums else 1:04d}"
    meta = {
        "id": tid,
        "title": a.title,
        "owner": a.owner,
        "status": "todo",
        "priority": a.priority,
        "epic": a.epic,
        "depends": [d.strip() for d in (a.depends or "").split(",") if d.strip()],
        "created": today(),
        "updated": today(),
        "created_by": a.by,
        "github": None,
    }
    accept = [x.strip() for x in (a.accept or "").split(";") if x.strip()] or [
        "<ölçülebilir kriter>"
    ]
    body = (
        f"\n## Açıklama\n{a.desc or '<ne ve neden>'}\n\n"
        "## Kabul kriterleri\n"
        + "".join(f"- [ ] {x}\n" for x in accept)
        + "\n## İlgili dokümanlar\n- \n\n"
        f"## Log\n- {today()} {a.by}: oluşturuldu\n"
    )
    (TDIR / f"{tid}.md").write_text(dump(meta, body), encoding="utf-8")
    print(tid)


def cmd_list(a: argparse.Namespace) -> None:
    rows = [
        m
        for _, m, _ in all_tickets()
        if (not a.owner or m.get("owner") == a.owner)
        and (not a.status or m.get("status") == a.status)
    ]
    for m in rows:
        dep = ",".join(m.get("depends") or []) or "-"
        print(
            f"{m['id']}  {m['status']:<7} {m['priority']}  {m['owner']:<16} {m['title']}  (bağımlı: {dep})"
        )
    if not rows:
        print("(ticket yok)")


def cmd_status(a: argparse.Namespace) -> None:
    if a.status not in STATUSES:
        sys.exit(f"Durum şunlardan biri olmalı: {STATUSES}")
    p, meta, body = find(a.id)
    if a.by not in ("insan", "architect") and a.by != meta.get("owner"):
        sys.exit(
            f"{a.by}, {a.id} ticket'ının sahibi değil (sahip: {meta.get('owner')}). Sadece not ekleyebilirsin."
        )
    old = meta["status"]
    meta["status"], meta["updated"] = a.status, today()
    body = append_log(
        body, a.by, f"{old} → {a.status}" + (f" | {a.note}" if a.note else "")
    )
    p.write_text(dump(meta, body), encoding="utf-8")
    print(f"{a.id}: {old} → {a.status}")


def cmd_note(a: argparse.Namespace) -> None:
    p, meta, body = find(a.id)
    meta["updated"] = today()
    p.write_text(dump(meta, append_log(body, a.by, a.note)), encoding="utf-8")
    print(f"{a.id}: not eklendi")


def cmd_board(_: argparse.Namespace) -> None:
    ts = [m for _, m, _ in all_tickets()]
    done = {m["id"] for m in ts if m["status"] == "done"}
    out = [
        f"# Ticket panosu\n\n> Otomatik üretilir (`scripts/tickets.py board`). Elle düzenleme. Güncelleme: {today()}\n"
    ]
    out.append(
        "## Agent bazında\n\n| Agent | todo | doing | review | blocked | done |\n|---|---|---|---|---|---|"
    )
    for ag in AGENTS:
        c = {
            s: sum(1 for m in ts if m["owner"] == ag and m["status"] == s)
            for s in STATUSES
        }
        if sum(c.values()):
            out.append(f"| {ag} | " + " | ".join(str(c[s]) for s in STATUSES) + " |")
    for s in STATUSES:
        rows = sorted(
            [m for m in ts if m["status"] == s], key=lambda m: (m["priority"], m["id"])
        )
        out.append(f"\n## {s.upper()} ({len(rows)})\n")
        if not rows:
            out.append("_yok_")
            continue
        out.append(
            "| ID | Öncelik | Sahip | Başlık | Bağımlı | Hazır mı? | GitHub |\n|---|---|---|---|---|---|---|"
        )
        for m in rows:
            deps = m.get("depends") or []
            ready = "evet" if all(d in done for d in deps) else "bekliyor"
            gh = f"#{m['github']}" if m.get("github") else "-"
            out.append(
                f"| [{m['id']}]({m['id']}.md) | {m['priority']} | {m['owner']} | {m['title']} | "
                f"{', '.join(deps) or '-'} | {ready if s != 'done' else '-'} | {gh} |"
            )
    (TDIR / "BOARD.md").write_text("\n".join(out) + "\n", encoding="utf-8")
    print(f"docs/tickets/BOARD.md güncellendi ({len(ts)} ticket)")


def cmd_sync_github(a: argparse.Namespace) -> None:
    """Henüz GitHub numarası olmayan ticket'ları issue olarak açar; done olanları kapatır."""
    for p, meta, body in all_tickets():
        labels = f"agent:{meta['owner']},{meta['priority']},status:{meta['status']}" + (
            f",epic:{meta['epic']}" if meta.get("epic") else ""
        )
        if not meta.get("github"):
            cmd = [
                "gh",
                "issue",
                "create",
                "--title",
                f"[{meta['id']}] {meta['title']}",
                "--body",
                body.strip() + f"\n\n_Kaynak: docs/tickets/{meta['id']}.md_",
                "--label",
                labels,
            ]
            if not a.apply:
                print("DRY-RUN:", " ".join(cmd[:6]), f"--label {labels}")
                continue
            res = subprocess.run(cmd, check=False, capture_output=True, text=True)
            if res.returncode != 0:
                print(f"{meta['id']}: HATA {res.stderr.strip()}")
                continue
            num = res.stdout.strip().rstrip("/").split("/")[-1]
            meta["github"] = num
            p.write_text(
                dump(meta, append_log(body, "sync", f"GitHub issue #{num} açıldı")),
                encoding="utf-8",
            )
            print(f"{meta['id']} → #{num}")
        elif meta["status"] == "done":
            cmd = ["gh", "issue", "close", str(meta["github"])]
            print(("DRY-RUN: " if not a.apply else "") + " ".join(cmd))
            if a.apply:
                subprocess.run(cmd, check=False, capture_output=True, text=True)
    if not a.apply:
        print(
            "\nGerçekten aktarmak için: scripts/tickets.py sync-github --apply  (önce: gh auth login, label'lar repoda olmalı)"
        )


def main() -> None:
    ap = argparse.ArgumentParser(description="Trafik Gözü ticket aracı")
    sp = ap.add_subparsers(dest="cmd", required=True)
    n = sp.add_parser("new")
    n.add_argument("--title", required=True)
    n.add_argument("--owner", required=True, choices=AGENTS)
    n.add_argument("--priority", default="P2", choices=PRIORITIES)
    n.add_argument("--epic")
    n.add_argument("--depends")
    n.add_argument("--by", default="architect")
    n.add_argument("--desc")
    n.add_argument("--accept")
    l = sp.add_parser("list")
    l.add_argument("--owner")
    l.add_argument("--status")
    s = sp.add_parser("status")
    s.add_argument("id")
    s.add_argument("status")
    s.add_argument("--by", required=True)
    s.add_argument("--note")
    o = sp.add_parser("note")
    o.add_argument("id")
    o.add_argument("--by", required=True)
    o.add_argument("--note", required=True)
    sp.add_parser("board")
    g = sp.add_parser("sync-github")
    g.add_argument("--apply", action="store_true")
    a = ap.parse_args()
    {
        "new": cmd_new,
        "list": cmd_list,
        "status": cmd_status,
        "note": cmd_note,
        "board": cmd_board,
        "sync-github": cmd_sync_github,
    }[a.cmd](a)


if __name__ == "__main__":
    main()
