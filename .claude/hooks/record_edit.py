#!/usr/bin/env python3
"""PostToolUse (Edit|Write): bir agent'ın hangi dosyaları değiştirdiğini kaydeder (doc_guard için).

Kayıt: .claude/state/edits.jsonl (git'e girmez). Ana oturum kaydedilmez.
"""

from __future__ import annotations

import json
import os
import sys


def main() -> int:
    try:
        data = json.load(sys.stdin)
    except (json.JSONDecodeError, ValueError):
        return 0
    agent_id = data.get("agent_id")
    fp = (data.get("tool_input") or {}).get("file_path")
    if not agent_id or not fp:
        return 0
    root = os.environ.get("CLAUDE_PROJECT_DIR") or data.get("cwd") or os.getcwd()
    rel = os.path.relpath(fp, root)
    if rel.startswith(".."):
        return 0
    state = os.path.join(root, ".claude", "state")
    os.makedirs(state, exist_ok=True)
    with open(os.path.join(state, "edits.jsonl"), "a", encoding="utf-8") as f:
        f.write(
            json.dumps(
                {
                    "agent_id": agent_id,
                    "agent_type": data.get("agent_type"),
                    "path": rel,
                }
            )
            + "\n"
        )
    return 0


if __name__ == "__main__":
    sys.exit(main())
