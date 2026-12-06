#!/usr/bin/env bash
# Trafik Gözü – idempotent Keycloak configuration (runs as the one-shot `keycloak-config` job).
#
# Realm import (trafik-gozu-realm.json) only happens on the FIRST start. This script runs on every
# `up` and reconciles settings that come from the environment:
#   1. Test-user passwords   <- KC_TEST_*_PASSWORD   (local dev only)
#   2. Google identity provider:
#        GOOGLE_CLIENT_ID + GOOGLE_CLIENT_SECRET set  -> create/update + enable the `google` IdP
#        not set                                       -> remove it (no half-configured provider)
# Secrets are passed to kcadm via environment/stdin only and are never echoed.
set -euo pipefail

KCADM=/opt/keycloak/bin/kcadm.sh
REALM=${KC_REALM:-trafik-gozu}
SERVER=${KC_INTERNAL_URL:-http://keycloak:8080}
export HOME=/tmp   # kcadm writes its config to $HOME/.keycloak

log() { echo "[keycloak-config] $*"; }

log "logging in to $SERVER as bootstrap admin"
# Retry: right after Postgres restarts, Keycloak may still hold stale pooled DB connections and
# answer the first requests with 500 (observed 2026-11-15). It recovers within seconds.
for attempt in 1 2 3 4 5 6; do
  if "$KCADM" config credentials --server "$SERVER" --realm master \
       --user "$KC_BOOTSTRAP_ADMIN_USERNAME" --password "$KC_BOOTSTRAP_ADMIN_PASSWORD" >/dev/null 2>&1; then
    break
  fi
  if [ "$attempt" = 6 ]; then log "ERROR: admin login failed after $attempt attempts"; exit 1; fi
  log "admin login failed (attempt $attempt), retrying in 5s"
  sleep 5
done

# --- 0. default role: every user (incl. self-registered and Google-brokered) is a CITIZEN ----
# The realm import does not reliably apply custom composites to the default role, so reconcile it.
# Because default-roles-<realm> is a composite, this also applies to users created earlier.
# Security audit trail of the identity provider (logins, failed logins, logouts, token refresh/revocation, account changes),
# kept 30 days. Idempotent. Admin events are recorded without their payloads (they can contain secrets).
"$KCADM" update events/config -r "$REALM" \
  -s eventsEnabled=true -s eventsExpiration=2592000 -s adminEventsEnabled=true -s adminEventsDetailsEnabled=false \
  -s 'enabledEventTypes=["LOGIN","LOGIN_ERROR","LOGOUT","LOGOUT_ERROR","REFRESH_TOKEN","REFRESH_TOKEN_ERROR","CODE_TO_TOKEN","CODE_TO_TOKEN_ERROR","REGISTER","REGISTER_ERROR","UPDATE_PASSWORD","UPDATE_PASSWORD_ERROR","RESET_PASSWORD","RESET_PASSWORD_ERROR","REMOVE_TOTP","UPDATE_TOTP","DELETE_ACCOUNT","USER_DISABLED_BY_PERMANENT_LOCKOUT","USER_DISABLED_BY_TEMPORARY_LOCKOUT","INTROSPECT_TOKEN","INTROSPECT_TOKEN_ERROR","REVOKE_GRANT","REVOKE_GRANT_ERROR","IDENTITY_PROVIDER_LOGIN","IDENTITY_PROVIDER_LOGIN_ERROR"]' >/dev/null
log "realm event logging enabled (30 days)"

if ! "$KCADM" get "roles/default-roles-$REALM/composites/realm" -r "$REALM" --fields name | grep -q '"CITIZEN"'; then
  "$KCADM" add-roles -r "$REALM" --rname "default-roles-$REALM" --rolename CITIZEN >/dev/null
  log "default role: CITIZEN added to default-roles-$REALM"
else
  log "default role: CITIZEN already included"
fi

# --- 1. test users ---------------------------------------------------------------------------
set_password() {
  local username=$1 password=$2
  if [ -z "$password" ]; then log "skip $username (no password configured)"; return; fi
  if "$KCADM" get users -r "$REALM" -q "username=$username" -q exact=true --fields id | grep -q '"id"'; then
    "$KCADM" set-password -r "$REALM" --username "$username" --new-password "$password" >/dev/null
    log "test user $username: password synced"
  else
    log "test user $username: not found (realm imported without it?)"
  fi
}
set_password "vatandas@trafikgozu.local" "${KC_TEST_CITIZEN_PASSWORD:-}"
set_password "inceleme@trafikgozu.local" "${KC_TEST_REVIEWER_PASSWORD:-}"
set_password "yonetici@trafikgozu.local" "${KC_TEST_ADMIN_PASSWORD:-}"

# --- 2. Google identity provider ------------------------------------------------------------
has_google() { "$KCADM" get identity-provider/instances/google -r "$REALM" >/dev/null 2>&1; }

if [ -n "${GOOGLE_CLIENT_ID:-}" ] && [ -n "${GOOGLE_CLIENT_SECRET:-}" ]; then
  # Built with jq-free JSON via printf %s of trusted, validated values.
  case "$GOOGLE_CLIENT_ID" in
    *[!A-Za-z0-9._-]*) log "ERROR: GOOGLE_CLIENT_ID contains unexpected characters"; exit 1 ;;
  esac
  ACTION=create; TARGET=identity-provider/instances
  if has_google; then ACTION=update; TARGET=identity-provider/instances/google; fi
  # Secret is read from a file descriptor, not the command line (not visible in `ps`).
  "$KCADM" "$ACTION" "$TARGET" -r "$REALM" -f - >/dev/null <<EOF
{
  "alias": "google",
  "displayName": "Google",
  "providerId": "google",
  "enabled": true,
  "trustEmail": true,
  "storeToken": false,
  "addReadTokenRoleOnCreate": false,
  "firstBrokerLoginFlowAlias": "first broker login",
  "config": {
    "clientId": "${GOOGLE_CLIENT_ID}",
    "clientSecret": "${GOOGLE_CLIENT_SECRET}",
    "defaultScope": "openid profile email",
    "syncMode": "IMPORT",
    "guiOrder": "1",
    "hideOnLoginPage": "false"
  }
}
EOF
  log "Google identity provider: ${ACTION}d and enabled"
else
  if has_google; then
    "$KCADM" delete identity-provider/instances/google -r "$REALM"
    log "Google identity provider: removed (GOOGLE_CLIENT_ID/GOOGLE_CLIENT_SECRET not set)"
  else
    log "Google identity provider: not configured (GOOGLE_CLIENT_ID/GOOGLE_CLIENT_SECRET not set)"
  fi
fi

log "done"
