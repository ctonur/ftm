#!/usr/bin/env python3
"""SubagentStop: kod değiştiren agent, dokümanını da güncellemeden bitiremez.

Kural (docs/AGENTS.md, api-docs skill'i):
  services/<svc>/...  değiştiyse → docs/services/<svc>.md VEYA services/<svc>/README.md güncellenmeli
  packages/<pkg>/...  değiştiyse → packages/<pkg>/README.md güncellenmeli
  apps/<app>/...      değiştiyse → docs/apps/<app>.md VEYA apps/<app>/README.md güncellenmeli
Test dosyaları, migration'lar, lock dosyaları ve üretilen kod sayılmaz.
Kaçış: Son mesajda "DOC-NOT-NEEDED: <gerekçe>" (ör. sadece iç refactor, API değişmedi).
Engelleme: exit 2 (agent durdurulmaz, dokümanı güncellemesi istenir). Döngüyü önlemek için ikinci kez engellemez.
"""

from __future__ import annotations

import json
import os
import re
import sys

SKIP = re.compile(
    r"(/test/|/tests/|/e2e/|/\.maestro/|\.spec\.ts$|\.test\.tsx?$|/test_[^/]+\.py$|_test\.py$|"
    r"/migrations/|/generated/|lock\.(json|yaml)$|uv\.lock$|pnpm-lock\.yaml$|\.md$|/README|/docs/)"
)


def required_docs(path: str) -> tuple[str, list[str]] | None:
    parts = path.split("/")
    if len(parts) < 3 or SKIP.search("/" + path):
        return None
    kind, name = parts[0], parts[1]
    if kind == "services":
        return f"services/{name}", [
            f"docs/services/{name}.md",
            f"services/{name}/README.md",
        ]
    if kind == "packages":
        if name == "contracts":
            return None  # sözleşmenin dokümanı docs/api/ altında otomatik üretilir
        return f"packages/{name}", [f"packages/{name}/README.md"]
    if kind == "apps":
        return f"apps/{name}", [f"docs/apps/{name}.md", f"apps/{name}/README.md"]
    return None


def main() -> int:
    try:
        data = json.load(sys.stdin)
    except (json.JSONDecodeError, ValueError):
        return 0
    if data.get("stop_hook_active"):
        return 0
    agent_id = data.get("agent_id")
    root = os.environ.get("CLAUDE_PROJECT_DIR") or data.get("cwd") or os.getcwd()
    log = os.path.join(root, ".claude", "state", "edits.jsonl")
    if not agent_id or not os.path.exists(log):
        return 0

    mine, others = [], []
    with open(log, encoding="utf-8") as f:
        for line in f:
            try:
                rec = json.loads(line)
            except json.JSONDecodeError:
                rec = {}
            (mine if rec.get("agent_id") == agent_id else others).append(line)
    paths = {json.loads(l)["path"] for l in mine}

    missing = []
    seen_units = set()
    for p in sorted(paths):
        req = required_docs(p)
        if not req or req[0] in seen_units:
            continue
        seen_units.add(req[0])
        if not any(d in paths for d in req[1]):
            missing.append((req[0], req[1]))

    msg = data.get("last_assistant_message") or ""
    if missing and "DOC-NOT-NEEDED:" not in msg:
        lines = "\n".join(
            f"- {u}: şunlardan en az birini güncelle → {' veya '.join(d)}"
            for u, d in missing
        )
        print(
            "Kod değiştirdin ama markdown API dokümanını güncellemedin (api-docs skill'i):\n"
            f"{lines}\n\n"
            "Endpoint/event/export/env/çalıştırma şekli değiştiyse dokümanı güncelle. "
            "Gerçekten gerekmiyorsa (sadece iç refactor, davranış ve API aynı) son raporuna "
            "'DOC-NOT-NEEDED: <gerekçe>' satırını ekle.",
            file=sys.stderr,
        )
        return 2

    # Geçti: bu agent'ın kayıtlarını temizle
    with open(log, "w", encoding="utf-8") as f:
        f.writelines(others)
    return 0


if __name__ == "__main__":
    sys.exit(main())
