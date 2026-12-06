#!/usr/bin/env python3
"""PreToolUse: hassas bilgi dışarı gönderilmeden önce insan onayı ister.

Dışarı veri gönderebilen araçlar: MCP araçları, WebFetch, WebSearch ve ağ komutu içeren Bash.
Aranan veriler: kredi kartı numarası (Luhn), IBAN, TC kimlik no (checksum), API anahtarı ve
token kalıpları, özel anahtar blokları, ödeme ve fatura anahtar kelimeleri.
Bulursa engellemez, "ask" döner: işlemi insan görür ve onaylar ya da reddeder.
"""

from __future__ import annotations

import json
import re
import sys

NET_CMD = re.compile(
    r"\b(curl|wget|gh|hf|http|httpie|nc|scp|rsync|ssh|doctl|aws|gcloud|az|npx|pnpm\s+publish|npm\s+publish|twine)\b"
)

SECRET_PATTERNS = {
    "API anahtarı / token": re.compile(
        r"(sk-[A-Za-z0-9_-]{16,}|sk-ant-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|"
        r"hf_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|dop_v1_[a-f0-9]{20,}|"
        r"eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})"
    ),
    "özel anahtar": re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----"),
    "IBAN": re.compile(r"\bTR\d{2}\s?(\d{4}\s?){5}\d{2}\b", re.IGNORECASE),
    "ödeme / fatura bilgisi": re.compile(
        r"\b(kredi kart[ıi]|card ?number|cvv|cvc|son kullanma tarihi|billing|fatura bilgi|payment method|ödeme bilgi)\b",
        re.IGNORECASE,
    ),
}


def luhn_ok(num: str) -> bool:
    digits = [int(c) for c in num][::-1]
    total = sum(
        d if i % 2 == 0 else (d * 2 - 9 if d * 2 > 9 else d * 2)
        for i, d in enumerate(digits)
    )
    return total % 10 == 0


def has_card(text: str) -> bool:
    for m in re.finditer(r"\b(?:\d[ -]?){13,19}\b", text):
        num = re.sub(r"\D", "", m.group())
        if 13 <= len(num) <= 19 and luhn_ok(num):
            return True
    return False


def tc_ok(n: str) -> bool:
    if len(n) != 11 or n[0] == "0":
        return False
    d = [int(c) for c in n]
    if ((sum(d[0:9:2]) * 7 - sum(d[1:8:2])) % 10) != d[9]:
        return False
    return sum(d[:10]) % 10 == d[10]


def has_tc(text: str) -> bool:
    return any(tc_ok(m.group()) for m in re.finditer(r"\b\d{11}\b", text))


def main() -> int:
    try:
        data = json.load(sys.stdin)
    except (json.JSONDecodeError, ValueError):
        return 0
    tool = data.get("tool_name") or ""
    tin = data.get("tool_input") or {}
    if tool == "Bash" and not NET_CMD.search(tin.get("command", "")):
        return 0  # ağ komutu yok: dışarı veri gitmez
    text = json.dumps(tin, ensure_ascii=False)

    found = [name for name, rx in SECRET_PATTERNS.items() if rx.search(text)]
    if has_card(text):
        found.append("kredi kartı numarası")
    if has_tc(text):
        found.append("TC kimlik numarası")
    if not found:
        return 0

    reason = (
        f"Hassas bilgi tespit edildi ({', '.join(found)}) ve '{tool}' aracı veriyi dışarı gönderebilir. "
        "Kural (CLAUDE.md): Ödeme, kimlik, secret ve kişisel veriler insan onayı olmadan paylaşılmaz."
    )
    print(
        json.dumps(
            {
                "hookSpecificOutput": {
                    "hookEventName": "PreToolUse",
                    "permissionDecision": "ask",
                    "permissionDecisionReason": reason,
                }
            },
            ensure_ascii=False,
        )
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
