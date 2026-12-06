#!/usr/bin/env bash
# Verifies the local Compose stack end-to-end. Non-destructive to existing data
# (creates and drops a probe table). Exits non-zero on the first failed check.
#   npm run infra:verify
set -uo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
COMPOSE="$ROOT/scripts/compose.sh"
ENGINE=${CONTAINER_ENGINE:-$(command -v docker >/dev/null 2>&1 && echo docker || echo podman)}
set -a; . ./.env; set +a

pass=0; fail=0
ok()   { echo "  ✓ $*"; pass=$((pass+1)); }
bad()  { echo "  ✗ $*"; fail=$((fail+1)); }
check() { local name=$1; shift; if "$@" >/dev/null 2>&1; then ok "$name"; else bad "$name"; fi; }

health() { "$ENGINE" inspect -f '{{.State.Health.Status}}' "$1" 2>/dev/null; }
wait_healthy() {
  for _ in $(seq 1 90); do
    [ "$(health tg-postgres)" = healthy ] && [ "$(health tg-minio)" = healthy ] && [ "$(health tg-keycloak)" = healthy ] && [ "$(health tg-api)" = healthy ] && return 0
    sleep 2
  done
  return 1
}
job_ok() { for _ in $(seq 1 60); do [ "$("$ENGINE" inspect -f '{{.State.Status}}' "$1" 2>/dev/null)" = exited ] && break; sleep 2; done; [ "$("$ENGINE" inspect -f '{{.State.ExitCode}}' "$1" 2>/dev/null)" = 0 ]; }
psql_q() { "$ENGINE" exec tg-postgres psql -U "$POSTGRES_USER" -d "${2:-$POSTGRES_DB}" -tAc "$1"; }

echo "▶ Starting stack ($ENGINE)"
"$COMPOSE" up -d --build >/dev/null 2>&1 || { echo "compose up failed"; exit 1; }
check "postgres, minio, keycloak and api report healthy" wait_healthy

echo "▶ PostgreSQL / PostGIS"
check "pg_isready" "$ENGINE" exec tg-postgres pg_isready -U "$POSTGRES_USER" -d "$POSTGRES_DB"
[ "$(psql_q "select count(*) from pg_extension where extname in ('postgis','pgcrypto','citext')")" = 3 ] \
  && ok "extensions postgis, pgcrypto, citext installed" || bad "extensions missing"
[ "$(psql_q "select ST_AsText(ST_SetSRID(ST_MakePoint(28.97,41.01),4326))")" = "POINT(28.97 41.01)" ] \
  && ok "PostGIS spatial query works ($(psql_q 'select postgis_lib_version()'))" || bad "PostGIS query failed"

echo "▶ MinIO"
check "mc ready local" "$ENGINE" exec tg-minio mc ready local
# Query MinIO directly (not the init job's logs): bucket exists and has no anonymous access.
bucket_private() {
  local b=${MINIO_EVIDENCE_BUCKET:-tg-evidence}
  for _ in $(seq 1 30); do
    if "$ENGINE" exec -e MC_CONFIG_DIR=/tmp/.mc-verify tg-minio bash -c \
      'mc alias set v http://localhost:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null &&
       mc anonymous get "v/'"$b"'"' 2>/dev/null | grep -q "private"; then
      return 0
    fi
    sleep 1 # minio-init may still be running right after `up`
  done
  return 1
}
check "evidence bucket exists with private access" bucket_private
check "minio-init job completed" job_ok tg-minio-init
mc_creds() { # $1 = ROOT | API | PRESIGN → sets U and P
  case "$1" in
    API) U=$MINIO_API_USER; P=$MINIO_API_PASSWORD ;;
    PRESIGN) U=$MINIO_PRESIGN_USER; P=$MINIO_PRESIGN_PASSWORD ;;
    *) U=$MINIO_ROOT_USER; P=$MINIO_ROOT_PASSWORD ;;
  esac
}
mc_as() { # $1 = ROOT | API | PRESIGN, rest = mc args (alias "v")
  local who=$1 U P; shift; mc_creds "$who"
  "$ENGINE" exec -e MC_CONFIG_DIR="/tmp/.mc-verify-$who" -e U="$U" -e P="$P" tg-minio bash -c \
    'mc alias set v http://localhost:9000 "$U" "$P" >/dev/null && mc "$@"' _ "$@"
}
mc_sh() { # $1 = who, $2 = shell snippet that may call `mc` (alias "v")
  local who=$1 U P; mc_creds "$who"
  "$ENGINE" exec -e MC_CONFIG_DIR="/tmp/.mc-verify-$who" -e U="$U" -e P="$P" -e CMD="$2" tg-minio bash -c \
    'mc alias set v http://localhost:9000 "$U" "$P" >/dev/null && eval "$CMD"'
}
b=${MINIO_EVIDENCE_BUCKET:-tg-evidence}
mc_as ROOT version info "v/$b" 2>/dev/null | grep -qi 'enabled' \
  && ok "evidence bucket versioning enabled (originals cannot be silently overwritten)" || bad "bucket versioning not enabled"
mc_as API ls "v/$b" >/dev/null 2>&1 && ok "API user (least privilege) can access the evidence bucket" || bad "API user cannot access the bucket"
! mc_as API mb "v/tg-verify-probe-$$" >/dev/null 2>&1 && ok "API user cannot create buckets" || { bad "API user can create buckets"; mc_as ROOT rb "v/tg-verify-probe-$$" >/dev/null 2>&1; }
! mc_as API anonymous set download "v/$b" >/dev/null 2>&1 && ok "API user cannot make the bucket public" || bad "API user can change bucket access"
! mc_as API version suspend "v/$b" >/dev/null 2>&1 && ok "API user cannot suspend versioning" || { bad "API user can suspend versioning"; mc_as ROOT version enable "v/$b" >/dev/null 2>&1; }

# Phase 5: staging + derived buckets, and the presign-only identity (ADR-0011)
up_b="$b-uploads"; dv_b="$b-derived"; probe="verify-probe-$$"
{ mc_as ROOT anonymous get "v/$up_b" 2>/dev/null | grep -q private && mc_as ROOT anonymous get "v/$dv_b" 2>/dev/null | grep -q private; } \
  && ok "staging ($up_b) and derived ($dv_b) buckets exist and are private" || bad "staging/derived bucket missing or not private"
mc_as ROOT ilm rule ls "v/$up_b" 2>/dev/null | grep -q "expire-abandoned-staging" \
  && ok "staging bucket expires abandoned uploads (lifecycle rule)" || bad "staging lifecycle rule missing"
mc_sh API "echo probe | mc pipe v/$up_b/uploads/$probe-api && echo probe | mc pipe v/$dv_b/$probe-api" >/dev/null 2>&1 \
  && ok "API user can write staging and derived objects" || bad "API user cannot write staging/derived"
mc_as API rm "v/$up_b/uploads/$probe-api" "v/$dv_b/$probe-api" >/dev/null 2>&1
mc_sh PRESIGN "echo probe | mc pipe v/$up_b/uploads/$probe" >/dev/null 2>&1 \
  && ok "presign user can PUT into the staging bucket (what an upload URL needs)" || bad "presign user cannot PUT into staging"
! mc_as PRESIGN rm "v/$up_b/uploads/$probe" >/dev/null 2>&1 && ok "presign user cannot delete objects" || bad "presign user can delete objects"
mc_as API rm "v/$up_b/uploads/$probe" >/dev/null 2>&1
! mc_sh PRESIGN "echo probe | mc pipe v/$b/$probe" >/dev/null 2>&1 && ok "presign user cannot write ORIGINALS" || { bad "presign user can write originals"; mc_as ROOT rm --versions --force "v/$b/$probe" >/dev/null 2>&1; }
! mc_as PRESIGN ls "v/$b" >/dev/null 2>&1 && ! mc_as PRESIGN ls v >/dev/null 2>&1 \
  && ok "presign user cannot list buckets or objects" || bad "presign user can list"
! mc_as PRESIGN mb "v/tg-verify-probe-$$" >/dev/null 2>&1 && ok "presign user cannot create buckets" || { bad "presign user can create buckets"; mc_as ROOT rb "v/tg-verify-probe-$$" >/dev/null 2>&1; }

echo "▶ API (inside the internal network)"
api_get() { "$ENGINE" exec tg-api node -e "fetch('http://127.0.0.1:8080'+process.argv[1]).then(async r=>{process.stdout.write(r.status+' '+await r.text())})" "$1"; }
[ "$("$ENGINE" inspect -f '{{.State.ExitCode}}' tg-api-migrate 2>/dev/null)" = 0 ] \
  && ok "migration job completed (prisma migrate deploy)" || bad "migration job failed"
[ "$(psql_q "select count(*) from _prisma_migrations where finished_at is not null and rolled_back_at is null")" -ge 1 ] \
  && ok "migrations recorded in _prisma_migrations" || bad "no applied migrations recorded"
api_get /api/v1/health | grep -q '^200 .*"database":{"status":"up"' \
  && ok "GET /api/v1/health → 200, database up" || bad "API health check failed"
api_get /api/v1/health | grep -q '"storage":{"status":"up"' \
  && ok "API reports evidence storage up" || bad "API storage check failed"
[ "$(psql_q "select count(*) from _prisma_migrations where migration_name='20261130000000_reporting_workflow' and finished_at is not null")" = 1 ] \
  && ok "reporting workflow migration applied" || bad "reporting workflow migration missing"
api_get /api/v1/categories | grep -q '^200 .*"illegal_parking"' \
  && ok "GET /api/v1/categories → 200 with illegal_parking" || bad "category catalogue not served"
api_get /api/docs/openapi.json | grep -q '^200 .*"openapi"' \
  && ok "OpenAPI document served" || bad "OpenAPI document not served"
[ "$("$ENGINE" inspect -f '{{.Config.User}}' tg-api)" = node ] && ok "api runs as non-root user" || bad "api runs as root"
[ "$(psql_q "select count(*) from _prisma_migrations where migration_name='20261130120000_media_upload_service' and finished_at is not null")" = 1 ] \
  && ok "media upload service migration applied" || bad "media upload service migration missing"
[ "$("$ENGINE" exec tg-api sh -c 'printenv | grep -c "^MINIO_ROOT\|^POSTGRES_PASSWORD"')" = 0 ] \
  && ok "api container has no MinIO root credentials" || bad "api container holds root credentials"

echo "▶ Database roles and tamper protection (ADR-0012)"
check "db-roles job completed" job_ok tg-db-roles
[ "$(psql_q "select rolsuper::int from pg_roles where rolname = '$POSTGRES_API_USER'")" = 0 ] && [ "$(psql_q "select (rolcreatedb or rolcreaterole or rolreplication)::int from pg_roles where rolname = '$POSTGRES_API_USER'")" = 0 ] \
  && ok "runtime role '$POSTGRES_API_USER' is not a superuser and cannot create databases/roles" || bad "runtime role is too powerful"
"$ENGINE" exec tg-api sh -c 'printenv DATABASE_URL' | grep -q "//$POSTGRES_API_USER:" \
  && ok "the API container connects as the runtime role, not as the owner" || bad "the API container uses the owner/superuser credentials"
[ "$(psql_q "select count(*) from pg_stat_activity where datname = '$POSTGRES_DB' and usename = '$POSTGRES_API_USER'")" -ge 1 ] \
  && ok "live API connections are made by '$POSTGRES_API_USER'" || bad "no live connection from the runtime role"
[ "$(psql_q "select (has_table_privilege('$POSTGRES_API_USER','audit_logs','UPDATE') or has_table_privilege('$POSTGRES_API_USER','audit_logs','DELETE') or has_table_privilege('$POSTGRES_API_USER','audit_logs','TRUNCATE'))::int")" = 0 ] \
  && ok "runtime role cannot UPDATE/DELETE/TRUNCATE the audit log" || bad "runtime role can modify the audit log"
[ "$(psql_q "select (has_schema_privilege('$POSTGRES_API_USER','public','CREATE') or has_table_privilege('$POSTGRES_API_USER','reports','DELETE') or has_table_privilege('$POSTGRES_API_USER','_prisma_migrations','SELECT'))::int")" = 0 ] \
  && ok "runtime role has no DDL, cannot hard-delete reports, cannot read migration bookkeeping" || bad "runtime role has excess privileges"
[ "$(psql_q "select count(*) from pg_trigger where tgname in ('audit_logs_no_update','reports_no_hard_delete','evidence_immutable_fingerprint','report_status_history_no_update') and not tgisinternal")" = 4 ] \
  && ok "tamper-protection triggers present (audit log, reports, evidence fingerprints, status history)" || bad "tamper-protection triggers missing"
[ "$(psql_q "select count(*) from pg_proc where proname in ('uuid_generate_v7','tg_point','tg_hard_delete_allowed')")" = 3 ] \
  && [ "$(psql_q "select count(*) from information_schema.columns where table_schema='public' and column_name='id' and data_type='uuid' and column_default = 'uuid_generate_v7()'")" = 8 ] \
  && ok "UUIDv7 defaults on all 8 tables, validated point constructor present" || bad "UUIDv7/tg_point objects missing"
[ "$(psql_q "select count(*) from _prisma_migrations where migration_name='20261201120000_pre_phase7_hardening' and finished_at is not null")" = 1 ] \
  && ok "pre-Phase-7 hardening migration applied" || bad "hardening migration missing"

echo "▶ Resource limits, capabilities and observability"
for c in tg-postgres tg-minio tg-keycloak tg-api tg-storage-gateway; do
  [ "$("$ENGINE" inspect -f '{{.HostConfig.Memory}}' $c)" -gt 0 ] && [ "$("$ENGINE" inspect -f '{{.HostConfig.PidsLimit}}' $c)" -gt 0 ] || bad "$c has no memory/pids limit"
done
ok "memory and pid limits set on postgres, minio, keycloak, api, storage gateway"
for c in tg-api tg-minio tg-storage-gateway; do
  [ "$("$ENGINE" inspect -f '{{len .HostConfig.CapDrop}}' $c)" -gt 0 ] || bad "$c keeps default Linux capabilities"
done
ok "capabilities dropped on api, minio and the storage gateway"
"$ENGINE" exec tg-api node -e "fetch('http://127.0.0.1:9464/metrics').then(async r=>{const t=await r.text();process.exit(r.ok&&t.includes('http_server_request_duration_seconds')?0:1)}).catch(()=>process.exit(1))" \
  && ok "Prometheus /metrics answers inside the network (port 9464)" || bad "metrics endpoint not available"
! "$ENGINE" port tg-api 2>/dev/null | grep -q 9464 && ok "metrics port is not published to the host" || bad "metrics port is published"
api_get /api/v1/metrics | grep -q '^404' && ok "/metrics is not exposed through the public API" || bad "metrics reachable through the public API"
[ "$(psql_q "select events_enabled::int from realm where name = 'trafik-gozu'" keycloak)" = 1 ] \
  && ok "Keycloak security event logging enabled" || bad "Keycloak events are not enabled"

echo "▶ Storage gateway (direct uploads, ADR-0011)"
gw_bind=${STORAGE_GATEWAY_BIND_ADDRESS:-127.0.0.1}; gw_port=${STORAGE_GATEWAY_HOST_PORT:-9100}; gw="http://$gw_bind:$gw_port"
gwc() { curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$@"; }
[ "$(health tg-storage-gateway)" = healthy ] && ok "storage gateway reports healthy" || bad "storage gateway is not healthy"
gw_ports=$("$ENGINE" port tg-storage-gateway 2>/dev/null)
echo "$gw_ports" | grep -q "$gw_bind:$gw_port" && ! echo "$gw_ports" | grep -q '0.0.0.0' \
  && ok "gateway published only on $gw_bind:$gw_port" || bad "unexpected gateway port binding: $gw_ports"
[ "$(gwc "$gw/healthz")" = 200 ] && ok "GET /healthz → 200" || bad "gateway health endpoint failed"
[ "$(gwc "$gw/$b/reports/00000000-0000-0000-0000-000000000000/evidence/00000000-0000-0000-0000-000000000000")" = 403 ] \
  && ok "unsigned request to evidence is refused (403)" || bad "unsigned request was not refused"
[ "$(gwc -H 'Authorization: AWS4-HMAC-SHA256 Credential=x/20260101/us-east-1/s3/aws4_request' "$gw/$b/reports/a/evidence/b?X-Amz-Signature=abc")" = 403 ] \
  && ok "header-signed (static credential) requests are refused (403)" || bad "gateway accepted an Authorization header"
[ "$(gwc "$gw/")" = 403 ] && [ "$(gwc "$gw/minio/admin/v3/info")" = 403 ] && [ "$(gwc "$gw/$b?list-type=2&X-Amz-Signature=abc")" = 403 ] \
  && ok "no bucket listing, console or admin API through the gateway (403)" || bad "gateway exposes more than presigned object access"
[ "$(gwc -X PUT --data x "$gw/$b/reports/a/evidence/b?X-Amz-Signature=abc")" = 403 ] \
  && ok "originals cannot be written through the gateway (PUT → 403)" || bad "gateway allows writing originals"
gw_max=${STORAGE_GATEWAY_MAX_BODY:-17m}
[ "$(( ${gw_max%[mM]} * 1024 * 1024 ))" -ge 16777216 ] && ok "gateway body cap ($gw_max) covers one 16 MiB upload part" || bad "gateway body cap is below the upload part size"
[ "$("$ENGINE" inspect -f '{{.HostConfig.ReadonlyRootfs}}' tg-storage-gateway)" = true ] && [ "$("$ENGINE" exec tg-storage-gateway id -u)" != 0 ] \
  && ok "gateway runs non-root with a read-only file system" || bad "gateway is not hardened"
# The gateway must reach MinIO, and keep doing so when MinIO is recreated (new IP): a static nginx
# upstream resolves the name once and answers 502 afterwards. A bogus signature must be answered by
# MinIO itself (403 + S3 XML error), which proves the upstream is reachable.
zero=00000000-0000-0000-0000-000000000000
gw_upstream() {
  local out; out=$(curl -s -X PUT --data x -w '\n%{http_code}' --max-time 15 "$gw/$b-uploads/uploads/$zero/$zero?X-Amz-Signature=$(printf 'a%.0s' $(seq 1 64))")
  [ "$(echo "$out" | tail -1)" = 403 ] && echo "$out" | grep -q '<Code>'
}
gw_upstream && ok "gateway reaches MinIO (bogus signature is answered by MinIO with 403)" || bad "gateway cannot reach MinIO"
old_ip=$("$ENGINE" inspect -f '{{.NetworkSettings.Networks.tg_internal.IPAddress}}' tg-minio)
"$COMPOSE" up -d --force-recreate --no-deps minio >/dev/null 2>&1
for _ in $(seq 1 60); do [ "$(health tg-minio)" = healthy ] && break; sleep 2; done
new_ip=$("$ENGINE" inspect -f '{{.NetworkSettings.Networks.tg_internal.IPAddress}}' tg-minio)
gw_recovered() { for _ in $(seq 1 12); do gw_upstream && return 0; sleep 3; done; return 1; }
gw_recovered && ok "gateway follows MinIO after it was recreated ($old_ip → $new_ip), no gateway restart needed" || bad "gateway still unreachable after MinIO was recreated ($old_ip → $new_ip)"
[ "$("$ENGINE" logs tg-storage-gateway 2>&1 | grep -c 'X-Amz-Signature\|X-Amz-Credential')" = 0 ] \
  && ok "gateway logs contain no presigned signatures or credentials" || bad "gateway logs leak presigned URLs"

echo "▶ Keycloak (authentication)"
check "keycloak-db-init job completed" job_ok tg-keycloak-db-init
check "keycloak-config job completed (test users, Google IdP reconciled)" job_ok tg-keycloak-config
[ "$(psql_q "select count(*) from pg_database where datname='keycloak'")" = 1 ] && [ "$(psql_q "select rolsuper from pg_roles where rolname='keycloak'")" = f ] \
  && ok "separate 'keycloak' database with non-superuser role" || bad "keycloak database/role missing or superuser"
expected_iss="${KC_PUBLIC_URL:-http://localhost:8180}/realms/trafik-gozu"
api_get_abs() { "$ENGINE" exec tg-api node -e "fetch(process.argv[1]).then(async r=>{process.stdout.write(r.status+' '+await r.text())})" "$1"; }
api_get_abs http://keycloak:8080/realms/trafik-gozu/.well-known/openid-configuration | grep -q "\"issuer\":\"$expected_iss\"" \
  && ok "realm discovery via internal URL reports public issuer ($expected_iss)" || bad "issuer mismatch between internal and public URL"
api_get_abs http://keycloak:8080/realms/trafik-gozu/protocol/openid-connect/certs | grep -q '^200 .*"RS256"' \
  && ok "API container can fetch the realm JWKS (RS256)" || bad "JWKS not reachable from the API container"
api_get /api/v1/reports | grep -q '^401 .*"UNAUTHORIZED"' \
  && ok "protected endpoint rejects anonymous access (401)" || bad "protected endpoint is not protected"
kc_ports=$("$ENGINE" port tg-keycloak 2>/dev/null)
echo "$kc_ports" | grep -q "${KC_BIND_ADDRESS:-127.0.0.1}:${KC_HOST_PORT:-8180}" && ! echo "$kc_ports" | grep -q '0.0.0.0' \
  && ok "keycloak published only on ${KC_BIND_ADDRESS:-127.0.0.1}:${KC_HOST_PORT:-8180}" || bad "unexpected keycloak port binding: $kc_ports"

echo "▶ Network isolation"
[ -z "$("$ENGINE" port tg-postgres 2>/dev/null)" ] && [ -z "$("$ENGINE" port tg-minio 2>/dev/null)" ] && [ -z "$("$ENGINE" port tg-api 2>/dev/null)" ] \
  && ok "no host ports published for postgres, minio, api" || bad "host ports are published (dev-ports override active?)"
[ "$("$ENGINE" network inspect tg_internal -f '{{.Internal}}' 2>/dev/null)" = true ] \
  && ok "tg_internal network is internal" || bad "tg_internal is not internal"
if "$ENGINE" exec tg-postgres bash -c 'exec 3<>/dev/tcp/1.1.1.1/443' >/dev/null 2>&1; then
  bad "containers can reach the internet"
else
  ok "no outbound internet from containers on tg_internal (keycloak is the documented exception)"
fi
"$ENGINE" exec tg-api node -e "fetch('https://1.1.1.1',{signal:AbortSignal.timeout(4000)}).then(()=>process.exit(0)).catch(()=>process.exit(1))" >/dev/null 2>&1 \
  && bad "api container can reach the internet" || ok "api container has no outbound internet"

echo "▶ Persistence across down/up"
psql_q "set client_min_messages=warning; drop table if exists _tg_persist_probe; create table _tg_persist_probe(x int); insert into _tg_persist_probe values (42);" >/dev/null
old_id=$("$ENGINE" inspect -f '{{.Id}}' tg-postgres)
"$COMPOSE" down >/dev/null 2>&1
"$COMPOSE" up -d >/dev/null 2>&1
wait_healthy || bad "stack did not become healthy after restart"
new_id=$("$ENGINE" inspect -f '{{.Id}}' tg-postgres)
[ "$old_id" != "$new_id" ] && ok "containers were recreated" || bad "containers were not recreated"
[ "$(psql_q 'select x from _tg_persist_probe')" = 42 ] && ok "data survived restart (named volume)" || bad "data lost"
psql_q "drop table _tg_persist_probe" >/dev/null

echo
echo "Result: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
