#!/usr/bin/env python3
"""SubagentStop: her agent işini bitirdiğinde günün görev dosyasına otomatik kayıt düşer.

Dosya: docs/tasks/YYYY-MM-DD.md, "Otomatik iş günlüğü" bölümü.
Planlı görevleri (TODO/DOING/DONE) agent'lar `task-log` skill'i ile ayrıca yönetir.
"""
import datetime as dt
import json
import os
import sys

HEADER = """# Görevler: {date}

## Planlı görevler
<!-- task-log skill'i ile yönetilir. Biçim: - [ ] TG-<no> [agent] başlık (öncelik) -->

## Engeller / başka agent'a devredilenler

## Otomatik iş günlüğü
<!-- SubagentStop hook'u yazar, elle düzenleme -->
"""


def main() -> int:
    try:
        data = json.load(sys.stdin)
    except Exception:
        return 0
    agent = data.get("agent_type") or ""
    agents_dir = os.path.join(os.environ.get("CLAUDE_PROJECT_DIR") or data.get("cwd") or os.getcwd(), ".claude", "agents")
    PROJECT_AGENTS = {f[:-3] for f in os.listdir(agents_dir) if f.endswith(".md")} if os.path.isdir(agents_dir) else set()
    if agent not in PROJECT_AGENTS:
        return 0  # ana oturum, öneri üreticisi veya yerleşik agent: iş kaydı değil
    msg = (data.get("last_assistant_message") or "").strip().replace("\r", "")
    first_line = next((ln.strip("#* -") for ln in msg.splitlines() if ln.strip()), "(özet yok)")
    summary = first_line[:240]

    root = os.environ.get("CLAUDE_PROJECT_DIR") or data.get("cwd") or os.getcwd()
    today = dt.date.today().isoformat()
    path = os.path.join(root, "docs", "tasks", f"{today}.md")
    os.makedirs(os.path.dirname(path), exist_ok=True)
    if not os.path.exists(path):
        with open(path, "w", encoding="utf-8") as f:
            f.write(HEADER.format(date=today))
    now = dt.datetime.now().strftime("%H:%M")
    with open(path, "a", encoding="utf-8") as f:
        f.write(f"- {now} `{agent}`: {summary}\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
