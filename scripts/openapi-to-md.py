#!/usr/bin/env python3
"""OpenAPI sözleşmesinden markdown API referansı üretir.

  scripts/openapi-to-md.py                       # packages/contracts/openapi/*.yaml → docs/api/<ad>.md
  scripts/openapi-to-md.py <in.yaml> <out.md>    # tek dosya

Üretilen dosyalar elle düzenlenmez; kaynak sözleşmedir. daily-sync her gün çalıştırır.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

try:
    import yaml
except ImportError:
    sys.exit("PyYAML gerekli: uv run --with pyyaml scripts/openapi-to-md.py")

ROOT = Path(__file__).resolve().parent.parent
METHODS = ["get", "post", "put", "patch", "delete"]


def ref(spec: dict, obj: dict) -> dict:
    seen = 0
    while isinstance(obj, dict) and "$ref" in obj and seen < 10:
        node = spec
        for part in obj["$ref"].lstrip("#/").split("/"):
            node = node.get(part, {})
        obj, seen = node, seen + 1
    return obj or {}


def tname(spec: dict, s: dict) -> str:
    if not s:
        return "-"
    if "$ref" in s:
        return "`" + s["$ref"].split("/")[-1] + "`"
    if "allOf" in s:
        return " + ".join(tname(spec, x) for x in s["allOf"])
    t = s.get("type", "object")
    if t == "array":
        return f"{tname(spec, s.get('items', {}))}[]"
    extra = []
    if "enum" in s:
        extra.append("enum: " + ", ".join(map(str, s["enum"])))
    if "format" in s:
        extra.append(s["format"])
    return f"{t}" + (f" ({'; '.join(extra)})" if extra else "")


def props_table(spec: dict, schema: dict, depth: int = 0) -> list[str]:
    schema = ref(spec, schema)
    if "allOf" in schema:
        merged: dict = {"properties": {}, "required": []}
        for part in schema["allOf"]:
            p = ref(spec, part)
            merged["properties"].update(p.get("properties", {}))
            merged["required"] += p.get("required", [])
        schema = merged
    props = schema.get("properties", {})
    if not props:
        return [f"Tip: {tname(spec, schema)}"]
    req = set(schema.get("required", []))
    rows = ["| Alan | Tip | Zorunlu | Açıklama |", "|---|---|---|---|"]
    for k, v in props.items():
        desc = (ref(spec, v).get("description") or v.get("description") or "").replace(
            "\n", " "
        )
        rows.append(
            f"| `{k}` | {tname(spec, v)} | {'evet' if k in req else ''} | {desc} |"
        )
    return rows


def example(spec: dict, schema: dict) -> str | None:
    s = ref(spec, schema)
    if "example" in s:
        return json.dumps(s["example"], ensure_ascii=False, indent=2)
    props = s.get("properties")
    if props and all(
        "example" in ref(spec, v) or "example" in v for v in props.values()
    ):
        return json.dumps(
            {
                k: (v.get("example") if "example" in v else ref(spec, v).get("example"))
                for k, v in props.items()
            },
            ensure_ascii=False,
            indent=2,
        )
    return None


def render(spec: dict, src: str) -> str:
    info = spec.get("info", {})
    out = [
        f"# {info.get('title', 'API')} — API referansı",
        "",
        f"> **Otomatik üretildi** (`scripts/openapi-to-md.py`) — kaynak: `{src}`. Elle düzenleme; sözleşmeyi değiştir.",
        f"> Sürüm: {info.get('version', '-')}",
        "",
    ]
    if info.get("description"):
        out += [info["description"].strip(), ""]
    servers = ", ".join(f"`{s.get('url')}`" for s in spec.get("servers", []))
    if servers:
        out += [f"**Sunucu:** {servers}", ""]
    out += [
        "## Endpoint özeti",
        "",
        "| Method | Path | Özet | Roller |",
        "|---|---|---|---|",
    ]
    ops = []
    for path, item in spec.get("paths", {}).items():
        for m in METHODS:
            if m in item:
                op = item[m]
                ops.append((path, m, op, item.get("parameters", [])))
                roles = ", ".join(op.get("x-roles", [])) or "-"
                anchor = (
                    f"{m}-{path}".lower()
                    .replace("/", "")
                    .replace("{", "")
                    .replace("}", "")
                )
                out.append(
                    f"| {m.upper()} | [`{path}`](#{anchor}) | {op.get('summary', '')} | {roles} |"
                )
    for path, m, op, common in ops:
        out += ["", f"## {m.upper()} {path}", ""]
        if op.get("summary"):
            out.append(f"**{op['summary']}**")
        if op.get("description"):
            out += ["", op["description"].strip()]
        out += [
            "",
            f"- operationId: `{op.get('operationId', '-')}`",
            f"- Roller: {', '.join(op.get('x-roles', [])) or '-'}",
        ]
        params = [ref(spec, p) for p in common + op.get("parameters", [])]
        if params:
            out += [
                "",
                "### Parametreler",
                "",
                "| Ad | Yer | Tip | Zorunlu | Açıklama |",
                "|---|---|---|---|---|",
            ]
            for p in params:
                out.append(
                    f"| `{p.get('name')}` | {p.get('in')} | {tname(spec, p.get('schema', {}))} | "
                    f"{'evet' if p.get('required') else ''} | {(p.get('description') or '').strip()} |"
                )
        rb = ref(spec, op.get("requestBody", {}))
        if rb.get("content"):
            ctype, media = next(iter(rb["content"].items()))
            out += ["", f"### İstek gövdesi (`{ctype}`)", ""] + props_table(
                spec, media.get("schema", {})
            )
            ex = example(spec, media.get("schema", {}))
            if ex:
                out += ["", "```json", ex, "```"]
        out += ["", "### Yanıtlar", "", "| Kod | Açıklama | Gövde |", "|---|---|---|"]
        for code, r in op.get("responses", {}).items():
            r = ref(spec, r)
            body = "-"
            if r.get("content"):
                ctype, media = next(iter(r["content"].items()))
                body = f"{tname(spec, media.get('schema', {}))} (`{ctype}`)"
            out.append(f"| {code} | {(r.get('description') or '').strip()} | {body} |")
    schemas = spec.get("components", {}).get("schemas", {})
    if schemas:
        out += ["", "## Şemalar"]
        for name, s in schemas.items():
            out += ["", f"### `{name}`", ""]
            if s.get("description"):
                out += [s["description"].strip(), ""]
            out += props_table(spec, s)
    return "\n".join(out) + "\n"


def convert(src: Path, dst: Path) -> None:
    spec = yaml.safe_load(src.read_text(encoding="utf-8"))
    dst.parent.mkdir(parents=True, exist_ok=True)
    try:
        rel = src.resolve().relative_to(ROOT)
    except ValueError:
        rel = src
    dst.write_text(render(spec, str(rel)), encoding="utf-8")
    print(f"✓ {dst}")


def main() -> None:
    if len(sys.argv) == 3:
        convert(Path(sys.argv[1]), Path(sys.argv[2]))
        return
    srcs = sorted((ROOT / "packages/contracts/openapi").glob("*.yaml"))
    if not srcs:
        print("packages/contracts/openapi/*.yaml yok — üretilecek bir şey yok.")
        return
    for s in srcs:
        convert(s, ROOT / "docs/api" / f"{s.stem}.md")


if __name__ == "__main__":
    main()
