#!/usr/bin/env bash
# Günlük OpenAPI senkronu (daily-sync skill'i ve nightly CI kullanır).
# Henüz var olmayan servisleri atlar; araç yoksa uyarır ama durmaz.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

TODAY="$(date +%F)"
OUT="build/openapi"
CONTRACTS="packages/contracts/openapi"
REPORT="build/openapi/drift-$TODAY.md"
mkdir -p "$OUT" build/api-docs

NEST_SERVICES=(report-service media-service review-service notification-service)
PY_SERVICES=(dataset-service ai-service)

have() { command -v "$1" >/dev/null 2>&1; }

echo "# OpenAPI sapma raporu: $TODAY" > "$REPORT"
echo "" >> "$REPORT"

export_nest() {
  local svc="$1" short="${1%-service}"
  [ -d "services/$svc" ] || { echo "- $svc: servis yok, atlandı" >> "$REPORT"; return; }
  if pnpm --filter "$svc" run openapi:export -- --out "$ROOT/$OUT/$short.yaml" >/dev/null 2>&1; then
    echo "  ✓ $svc dışa aktarıldı"
  else
    echo "- $svc: openapi:export başarısız veya script yok" >> "$REPORT"
  fi
}

export_py() {
  local svc="$1" short="${1%-service}"
  [ -d "services/$svc" ] || { echo "- $svc: servis yok, atlandı" >> "$REPORT"; return; }
  if (cd "services/$svc" && uv run python -m app.export_openapi > "$ROOT/$OUT/$short.yaml" 2>/dev/null); then
    echo "  ✓ $svc dışa aktarıldı"
  else
    echo "- $svc: export_openapi başarısız" >> "$REPORT"
  fi
}

echo "1/4 Koddan OpenAPI dışa aktarılıyor..."
for s in "${NEST_SERVICES[@]}"; do export_nest "$s"; done
for s in "${PY_SERVICES[@]}"; do export_py "$s"; done

echo "2/4 Sözleşme ile kod karşılaştırılıyor (oasdiff)..."
echo "" >> "$REPORT"; echo "## Sözleşme ↔ kod farkları" >> "$REPORT"
if have oasdiff && [ -d "$CONTRACTS" ]; then
  for gen in "$OUT"/*.yaml; do
    [ -e "$gen" ] || continue
    name="$(basename "$gen")"
    [ "$name" = "openapi.bundle.yaml" ] && continue
    if [ -f "$CONTRACTS/$name" ]; then
      diff_out="$(oasdiff changelog "$CONTRACTS/$name" "$gen" 2>/dev/null)"
      if [ -n "$diff_out" ]; then
        { echo "### $name"; echo '```'; echo "$diff_out"; echo '```'; } >> "$REPORT"
      else
        echo "- $name: uyumlu" >> "$REPORT"
      fi
    else
      echo "- $name: sözleşme dosyası yok ($CONTRACTS/$name)" >> "$REPORT"
    fi
  done
else
  echo "- oasdiff kurulu değil veya sözleşme klasörü yok" >> "$REPORT"
fi

echo "3/4 Birleşik OpenAPI ve HTML doküman..."
if [ -d "$CONTRACTS" ] && ls "$CONTRACTS"/*.yaml >/dev/null 2>&1; then
  npx --yes @redocly/cli join "$CONTRACTS"/*.yaml -o "$OUT/openapi.bundle.yaml" >/dev/null 2>&1 \
    && npx --yes @redocly/cli build-docs "$OUT/openapi.bundle.yaml" -o build/api-docs/index.html >/dev/null 2>&1 \
    && echo "  ✓ build/api-docs/index.html" \
    || echo "- Redocly ile birleştirme veya HTML üretimi başarısız" >> "$REPORT"
else
  echo "- Sözleşme dosyası yok, birleştirme atlandı" >> "$REPORT"
fi

echo "4/4 Günlük snapshot..."
if [ -d "$CONTRACTS" ] && ls "$CONTRACTS"/*.yaml >/dev/null 2>&1; then
  last="$(ls -1d packages/contracts/snapshots/*/ 2>/dev/null | tail -1)"
  if [ -z "$last" ] || ! diff -rq "$CONTRACTS" "$last" >/dev/null 2>&1; then
    mkdir -p "packages/contracts/snapshots/$TODAY"
    cp "$CONTRACTS"/*.yaml "packages/contracts/snapshots/$TODAY/"
    echo "  ✓ snapshot: packages/contracts/snapshots/$TODAY"
  else
    echo "  - değişiklik yok, snapshot alınmadı"
  fi
fi

echo ""
echo "Rapor: $REPORT"
