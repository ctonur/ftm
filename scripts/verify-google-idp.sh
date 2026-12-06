#!/usr/bin/env bash
# Verifies the Google identity-provider WIRING in Keycloak without real Google credentials:
#   1. runs the real keycloak-config job with an obviously fake, temporary client id/secret
#   2. checks the login page shows "Google" and kc_idp_hint=google redirects to Google's
#      authorization endpoint with the expected client_id and Keycloak broker redirect_uri
#   3. re-runs keycloak-config with the values from .env (removes the fake provider again)
#
# It does NOT perform a Google login (that needs your own OAuth client – see
# docs/security/authentication.md). If real GOOGLE_* values are set in .env, step 1 is skipped
# and the real configuration is checked instead.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
set -a; . ./.env; set +a
COMPOSE="$ROOT/scripts/compose.sh"
KC="http://127.0.0.1:${KC_HOST_PORT:-8180}"
REALM=trafik-gozu
PUBLIC="${KC_PUBLIC_URL:-http://localhost:8180}"
FAKE_ID="fake-client-id-for-wiring-test-only.invalid"
pass=0; fail=0
ok()  { echo "  ✓ $*"; pass=$((pass+1)); }
bad() { echo "  ✗ $*"; fail=$((fail+1)); }

run_config() { "$COMPOSE" run --rm --no-deps "$@" keycloak-config >/tmp/tg-kc-config.log 2>&1; }

if [ -n "${GOOGLE_CLIENT_ID:-}" ]; then
  echo "▶ Real Google credentials found in .env – checking the real configuration"
  EXPECT_ID="$GOOGLE_CLIENT_ID"
  run_config
else
  echo "▶ No Google credentials in .env – temporarily configuring a FAKE provider (wiring test only)"
  EXPECT_ID="$FAKE_ID"
  run_config -e GOOGLE_CLIENT_ID="$FAKE_ID" -e GOOGLE_CLIENT_SECRET="fake-secret-wiring-test"
fi
grep -q 'Google identity provider: \(create\|update\)d and enabled' /tmp/tg-kc-config.log \
  && ok "keycloak-config created/updated the 'google' identity provider" || { bad "keycloak-config did not configure Google"; cat /tmp/tg-kc-config.log; }

CH=$(printf 'a%.0s' $(seq 1 43))
AUTH="$KC/realms/$REALM/protocol/openid-connect/auth?client_id=trafik-gozu-mobile&response_type=code&redirect_uri=trafikgozu%3A%2F%2Fauth%2Fcallback&code_challenge=$CH&code_challenge_method=S256"
curl -s "$AUTH" | grep -q "/broker/google/login" && ok "login page offers 'Google'" || bad "login page has no Google button"

# kc_idp_hint=google → Keycloak broker → 302 to accounts.google.com
loc=$(curl -s -o /dev/null -w '%{redirect_url}' -c /tmp/tg-kc-cookies -b /tmp/tg-kc-cookies "$AUTH&kc_idp_hint=google")
for _ in 1 2 3; do
  case "$loc" in https://accounts.google.com/*) break ;; esac
  [ -z "$loc" ] && break
  loc=$(curl -s -o /dev/null -w '%{redirect_url}' -c /tmp/tg-kc-cookies -b /tmp/tg-kc-cookies "${loc/localhost:${KC_HOST_PORT:-8180}/127.0.0.1:${KC_HOST_PORT:-8180}}")
done
rm -f /tmp/tg-kc-cookies
case "$loc" in
  https://accounts.google.com/*) ok "kc_idp_hint=google redirects to Google's authorization endpoint" ;;
  *) bad "kc_idp_hint=google did not redirect to Google (got: ${loc:-none})" ;;
esac
echo "$loc" | grep -q "client_id=$EXPECT_ID" && ok "redirect carries the configured client_id" || bad "client_id missing/wrong in redirect"
expected_cb=$(node -e 'process.stdout.write(encodeURIComponent(process.argv[1]))' "$PUBLIC/realms/$REALM/broker/google/endpoint")
echo "$loc" | grep -q "redirect_uri=$expected_cb" && ok "redirect_uri = $PUBLIC/realms/$REALM/broker/google/endpoint (register this in Google Cloud Console)" || bad "unexpected broker redirect_uri"
echo "$loc" | grep -q "scope=openid" && ok "requests scopes openid profile email" || bad "unexpected scopes"

if [ "$EXPECT_ID" = "$FAKE_ID" ]; then
  echo "▶ Restoring configuration from .env (removing the fake provider)"
  run_config
  grep -q 'Google identity provider: removed' /tmp/tg-kc-config.log && ok "fake provider removed" || bad "fake provider was not removed"
  curl -s "$AUTH" | grep -q "/broker/google/login" && bad "Google button still visible" || ok "login page no longer offers Google"
fi
rm -f /tmp/tg-kc-config.log
echo
echo "Result: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
