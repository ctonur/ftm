#!/usr/bin/env python3
"""SessionStart: oturuma tarih, açık ticket'lar ve eksik aylık bilgi raporlarını bağlam olarak ekler."""

from __future__ import annotations

import datetime as dt
import os
import re
import sys


def open_tickets(root: str) -> list[str]:
    tdir = os.path.join(root, "docs", "tickets")
    if not os.path.isdir(tdir):
        return []
    rows = []
    for name in sorted(os.listdir(tdir)):
        if not re.match(r"TG-\d+\.md$", name):
            continue
        with open(os.path.join(tdir, name), encoding="utf-8") as f:
            head = f.read(1500)
        meta = dict(
            re.findall(r"^(id|title|owner|status|priority): \"?(.*?)\"?$", head, re.MULTILINE)
        )
        if meta.get("status") in ("todo", "doing", "review", "blocked"):
            rows.append(
                f"- {meta.get('id')} [{meta.get('status')}] {meta.get('priority')} "
                f"{meta.get('owner')}: {meta.get('title')}"
            )
    return rows


def main() -> int:
    root = os.environ.get("CLAUDE_PROJECT_DIR") or os.getcwd()
    today = dt.date.today()
    lines = [
        f"Proje özeti: docs/STATUS.md (önce bunu oku). Bugün: {today.isoformat()}. Günlük iş kaydı: docs/tasks/{today.isoformat()}.md · Pano: docs/tickets/BOARD.md"
    ]

    tickets = open_tickets(root)
    if tickets:
        lines.append(f"Açık ticket'lar ({len(tickets)}):")
        lines.extend(tickets[:25])

    month = today.strftime("%Y-%m")
    kdir = os.path.join(root, "docs", "knowledge", month)
    agents_dir = os.path.join(root, ".claude", "agents")
    if os.path.isdir(agents_dir):
        agents = sorted(f[:-3] for f in os.listdir(agents_dir) if f.endswith(".md"))
        missing = [
            a for a in agents if not os.path.exists(os.path.join(kdir, f"{a}.md"))
        ]
        if missing:
            lines.append(
                f"Aylık bilgi yenileme ({month}) eksik: {', '.join(missing)}. "
                "İlgili agent'lara 'knowledge-refresh çalıştır' görevi ver."
            )
    lines.append(
        "Kurallar: CLAUDE.md · Ekip: docs/AGENTS.md · Mimari: docs/ARCHITECTURE.md · Servis haritası: docs/SERVICE-MAP.md"
    )
    print("\n".join(lines))
    return 0


if __name__ == "__main__":
    sys.exit(main())
