# Pre-Phase-7 hardening – recovery plan

Written and **exercised before** any database or architecture change (rule: "create a recovery plan first"). Date: 2026-12-01.

## Recovery points taken

| What | Where | How verified |
|---|---|---|
| Application DB, Keycloak DB, roles, evidence + thumbnails, source snapshot (no git history exists yet) | `backups/20261201T220146Z.tar.enc` (encrypted, AES-256-CBC + PBKDF2) | made by `scripts/backup.sh`; source tree included |
| Same, with real data (a submitted report with 3 evidence files, thumbnails, 14 locations, 4 Keycloak users) | `backups/20261201T220316Z.tar.enc` | `scripts/restore-verify.sh` → **15/15** checks; wrong passphrase and a flipped byte are both detected |

The passphrase is `BACKUP_PASSPHRASE` in the local `.env` (git-ignored). Without it the backups cannot be opened – keep a copy outside the repository.
`backups/` is git-ignored. The repository has no commits, so the snapshot inside the backup is the only source-level recovery point.

## Changes covered by this plan

| Change | Reversible by | Verified |
|---|---|---|
| Migration `20261201120000_pre_phase7_hardening` (UUIDv7 defaults, new columns, indexes, constraints, triggers) | `services/api/prisma/rollbacks/20261201120000_pre_phase7_hardening.down.sql` (single transaction) | `scripts/verify-migration-rollback.sh`: applied to a copy of real data → no row or id changed → rollback → schema dump **identical** to the one before, row counts identical, migration record removed |
| Runtime database role `tg_api` (least privilege) + `db-roles` job | revert `DATABASE_URL` of the `api` service to the owner role in `docker-compose.yml`; `DROP OWNED BY tg_api; DROP ROLE tg_api;` | integration tests run as `tg_api` |
| API code, mobile code, compose limits, CI files | restore the source tree from the backup snapshot (`tar -xzf repo-snapshot.tgz`) | – |

The migration is additive only (no `DROP`, no `UPDATE` of existing rows, no change of any existing value). Its first statement refuses to run if
the new unique index would fail, **before** anything is changed.

## How to recover

1. **Stop writers**: `scripts/compose.sh stop api`.
2. **Schema rollback only** (data kept): `psql -v ON_ERROR_STOP=1 -1 -f services/api/prisma/rollbacks/<migration>.down.sql` as the owner role.
3. **Full database restore**: unpack the backup (`openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -in <file>.tar.enc | tar -x`), create an empty database,
   `pg_restore --exit-on-error -d <db> postgres-app.dump`; swap names (`ALTER DATABASE … RENAME`) or point `DATABASE_URL` at it. Keycloak the same with `postgres-keycloak.dump`.
   Procedure and its caveats: [docs/database/backup-restore.md](../database/backup-restore.md).
4. **Evidence objects**: copy `minio/<bucket>/…` back with `mc cp --recursive` (object keys equal the `evidence.storage_key` column).
5. **Source**: extract `repo-snapshot.tgz`.
6. **Check**: `scripts/restore-verify.sh` against the same backup shows what the restored state should look like (row counts, migrations, evidence hashes).

## Failure modes considered

| Failure | Handling |
|---|---|
| Migration fails half-way | Prisma marks it failed; run the rollback script (idempotent `IF EXISTS`), then `prisma migrate resolve --rolled-back <name>`; the guard statement stops the known failure (duplicate evidence hashes) before any change |
| API cannot connect as `tg_api` after the switch | `db-roles` job log shows the grant error; temporarily point `DATABASE_URL` back to the owner (documented above) |
| MinIO volume lost | evidence objects restored from the backup mirror; DB rows still carry the hashes to re-verify them (`restore-verify.sh` does exactly that) |
| Backup passphrase lost | backups are unrecoverable by design; keep the passphrase in the organisation's secret store |
