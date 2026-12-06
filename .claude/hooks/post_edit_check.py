#!/usr/bin/env python3
"""PostToolUse (Edit|Write): düzenlenen dosyayı formatla ve lint et.

Araç yoksa sessizce geçer (repo henüz iskelet aşamasında olabilir).
Kalan lint hatası varsa exit 2 ile stderr'i Claude'a geri verir, Claude düzeltir.
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys


def find_up(start: str, rel: str, stop: str) -> str | None:
    cur = os.path.dirname(start)
    stop = os.path.realpath(stop)
    while True:
        cand = os.path.join(cur, rel)
        if os.path.exists(cand):
            return cand
        if os.path.realpath(cur) == stop or os.path.dirname(cur) == cur:
            return None
        cur = os.path.dirname(cur)


def run(cmd: list[str], cwd: str) -> tuple[int, str]:
    try:
        p = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, timeout=90)
        return p.returncode, (p.stdout + p.stderr).strip()
    except Exception as exc:  # timeout, missing binary
        return 0, f"(atlandı: {exc})"


def main() -> int:
    try:
        data = json.load(sys.stdin)
    except Exception:
        return 0
    fp = (data.get("tool_input") or {}).get("file_path")
    if not fp or not os.path.isfile(fp):
        return 0
    root = os.environ.get("CLAUDE_PROJECT_DIR") or data.get("cwd") or os.getcwd()
    if os.path.relpath(fp, root).startswith(".."):
        return 0

    ext = os.path.splitext(fp)[1].lower()
    name = os.path.basename(fp)
    problems: list[str] = []

    if ext in {".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json", ".css", ".md", ".yaml", ".yml"}:
        prettier = find_up(fp, "node_modules/.bin/prettier", root)
        if prettier and ext != ".md":
            run([prettier, "--write", "--log-level", "warn", fp], os.path.dirname(prettier))
    if ext in {".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"}:
        eslint = find_up(fp, "node_modules/.bin/eslint", root)
        if eslint:
            pkg_dir = os.path.dirname(os.path.dirname(os.path.dirname(eslint)))
            code, out = run([eslint, "--fix", "--max-warnings=0", fp], pkg_dir)
            if code != 0:
                problems.append(f"ESLint:\n{out[-3000:]}")

    if ext == ".py" and shutil.which("ruff"):
        run(["ruff", "format", fp], root)
        code, out = run(["ruff", "check", "--fix", fp], root)
        if code != 0:
            problems.append(f"ruff:\n{out[-3000:]}")

    if (name == "Dockerfile" or name.startswith("Dockerfile.")) and shutil.which("hadolint"):
        code, out = run(["hadolint", fp], root)
        if code != 0:
            problems.append(f"hadolint:\n{out[-2000:]}")

    if ext == ".tf" and shutil.which("terraform"):
        run(["terraform", "fmt", fp], root)

    rel = os.path.relpath(fp, root)
    if rel.startswith("packages/contracts/openapi/") and ext in {".yaml", ".yml"}:
        spectral = find_up(fp, "node_modules/.bin/spectral", root) or shutil.which("spectral")
        if spectral:
            code, out = run([spectral, "lint", "--fail-severity=error", fp], root)
            if code != 0:
                problems.append(f"Spectral (OpenAPI):\n{out[-3000:]}")

    if problems:
        print(f"'{rel}' dosyasında düzeltilmesi gereken sorunlar var:\n\n" + "\n\n".join(problems), file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
