#!/usr/bin/env python3
"""PreToolUse (Edit|Write|NotebookEdit): agent sahiplik ve secret koruması.

- Secret dosyalarına (.env, *.pem ...) kimse yazamaz (.env.example ve *.enc hariç).
- Korunan dosyalara (CLAUDE.md, .claude/*) sadece ana oturum (insan) yazabilir.
- Proje agent'ları sadece ownership.json'daki kendi yollarına yazabilir.
Engelleme: exit 2 + stderr (Claude'a gerekçe olarak döner).
"""
from __future__ import annotations

import json
import os
import sys
from fnmatch import fnmatch


def match_any(path: str, patterns: list[str]) -> bool:
    return any(fnmatch(path, p) for p in patterns)


def main() -> int:
    try:
        data = json.load(sys.stdin)
    except Exception:
        return 0  # bozuk girdi: engelleme yapma

    tool_input = data.get("tool_input") or {}
    file_path = tool_input.get("file_path") or tool_input.get("notebook_path")
    if not file_path:
        return 0

    root = os.environ.get("CLAUDE_PROJECT_DIR") or data.get("cwd") or os.getcwd()
    try:
        rel = os.path.relpath(os.path.realpath(file_path), os.path.realpath(root))
    except ValueError:
        rel = file_path
    if rel.startswith(".."):
        # Proje dışı (scratchpad vb.): bu guard'ın konusu değil
        return 0

    cfg_path = os.path.join(root, ".claude", "ownership.json")
    try:
        with open(cfg_path, encoding="utf-8") as f:
            cfg = json.load(f)
    except Exception as exc:
        print(f"ownership.json okunamadı: {exc}", file=sys.stderr)
        return 0

    agent = data.get("agent_type") or ""

    # 1) Secret koruması: herkes için
    if match_any(rel, cfg.get("secrets", [])) and not match_any(rel, cfg.get("secrets_allow", [])):
        print(
            f"ENGELLENDİ: '{rel}' bir secret dosyası. Secret'lar repoya ve agent'lara açık değildir. "
            "Örnek değerler için .env.example kullan; gerçek değerler SOPS ile şifrelenir.",
            file=sys.stderr,
        )
        return 2

    agents = cfg.get("agents", {})

    # 2) Ana oturum (insan yönetiminde): serbest
    if not agent:
        return 0

    # 3) Korunan dosyalar: hiçbir agent yazamaz
    if match_any(rel, cfg.get("protected", [])):
        print(
            f"ENGELLENDİ: '{rel}' korunan bir dosya (agent tanımları, hook'lar, ayarlar, CLAUDE.md). "
            "Değişiklik gerekiyorsa gerekçesini raporuna yaz; insan karar verir.",
            file=sys.stderr,
        )
        return 2

    # 4) Proje agent'ı değilse (Explore, general-purpose ...): korunanlar dışında serbest
    if agent not in agents:
        return 0

    allowed = [p.replace("{agent}", agent) for p in cfg.get("common", [])] + agents[agent]
    if match_any(rel, allowed):
        return 0

    owners = [a for a, pats in agents.items() if match_any(rel, pats)]
    owner_txt = ", ".join(owners) if owners else "tanımsız (architect'e sor)"
    print(
        f"ENGELLENDİ: '{agent}' agent'ı '{rel}' yoluna yazamaz. Bu yolun sahibi: {owner_txt}. "
        "Değişiklik gerekiyorsa docs/tasks/ altındaki günlük görev dosyasına sahibine yönelik bir görev ekle "
        "ve raporunda belirt.",
        file=sys.stderr,
    )
    return 2


if __name__ == "__main__":
    sys.exit(main())
