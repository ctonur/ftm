# Backup and restore

Scripts: [`scripts/backup.sh`](../../scripts/backup.sh) · [`scripts/restore-verify.sh`](../../scripts/restore-verify.sh) ·
[`scripts/verify-migration-rollback.sh`](../../scripts/verify-migration-rollback.sh) · npm: `npm run backup`, `npm run backup:verify`,
`npm run migration:rollback-check -- <migration>`.
The recovery plan of the pre-Phase-7 hardening, which uses these scripts, is in [pre-phase-7-recovery-plan](../reviews/pre-phase-7-recovery-plan.md).

## 1. What a backup contains

`scripts/backup.sh` writes one directory under `backups/` (git-ignored) and, when `BACKUP_PASSPHRASE` is set, packs it into **`<UTC timestamp>.tar.enc`**
(AES-256-CBC, PBKDF2 with 600 000 iterations, random salt) plus a `.sha256` file, and removes the plaintext.

| File | Content | Why |
|---|---|---|
| `postgres-app.dump` | `pg_dump -Fc` of the application database | reports, evidence metadata and **hashes**, locations, audit trail |
| `postgres-keycloak.dump` | `pg_dump -Fc` of the `keycloak` database | realm, users, credentials (hashed), sessions — losing it means every citizen loses their account |
| `postgres-globals.sql` | `pg_dumpall --globals-only` | **roles** (with password *hashes*). Required: the dump contains `GRANT`s to them (see §4) |
| `minio/<bucket>/…` | original evidence and thumbnails, current object versions | the files the hashes in the database refer to |
| `minio-versions.tsv` | every object version (key, version id, size, ETag, delete marker) | records what the mirror cannot contain: non-current versions |
| `repo-snapshot.tgz` | source tree (no `node_modules`, no build output, no `.git`) | the repository has no commit history yet |
| `manifest.json` | PostgreSQL version, applied migrations, **row counts per table**, uploaded-evidence count, Keycloak user count | what the restore is checked against |
| `SHA256SUMS` | checksum of every file above | detects damage inside the backup |

**Not included:** the staging bucket (ephemeral by design), `.env` and every secret (back those up through the organisation's secret store, never next to the backup),
Docker images (rebuilt from source), MinIO non-current object versions' *content* (listed, not copied: the application never overwrites evidence, so each
object has one version unless an operator intervenes — for byte-level protection use storage replication or Object Lock, see
[evidence-architecture](../media/evidence-architecture.md)).

**Consistency.** The database is dumped first and the objects afterwards. An evidence row only exists after its object was verified and copied, so the
backup can contain *objects without a row* (uploaded while the backup ran — harmless, reported by the restore check) but never *rows without an object*, except
for objects deleted during the backup window. The two stores are not snapshotted atomically; for an atomic point in time, quiesce the API
(`scripts/compose.sh stop api`) for the few seconds the backup takes.

## 2. Taking a backup

```bash
npm run backup                         # needs the stack running; uses BACKUP_PASSPHRASE from .env
BACKUP_DIR=/mnt/offsite scripts/backup.sh --no-repo
```

* **Passphrase:** `BACKUP_PASSPHRASE` (≥ 32 random hex characters). Keep it in a secret store **separate from the backups**; without it a backup cannot be opened,
  and that is intended. Rotate by taking a new backup with the new passphrase; old backups keep their old one.
* Without a passphrase the script leaves the backup **unencrypted** and says so. Never store that.
* **Scheduling is not part of the repository.** Run it from cron / a systemd timer / a Kubernetes `CronJob` and copy the `.tar.enc` + `.sha256` off the host.
  Proposed policy (needs the data controller's approval): daily for 30 days, monthly for 12 months. **RPO = the backup interval** (no WAL archiving, see §6).
* Size: 1.3 MB for an empty system, 38 MB with 16 reports of test media and a Keycloak database; evidence dominates at scale.

## 3. Verifying a backup — restore into a separate environment

```bash
npm run backup:verify                  # new backup, then restore it into a throw-away database and check it
scripts/restore-verify.sh backups/<timestamp>.tar.enc
```

The script starts a **separate PostgreSQL container with no network and no volume** (nothing in the running stack is touched), restores roles, both databases
(`pg_restore --exit-on-error`, which also proves every foreign key and constraint can be re-created), then checks:

1. archive checksum, decryption, per-file checksums (`SHA256SUMS`)
2. applied migrations = manifest · row counts of all 9 tables = manifest · all constraints validated · audit triggers present
3. PostGIS available · GiST index present · a spatial query returns the right result for **every** restored location
4. Keycloak database restored with the recorded number of users
5. **every uploaded evidence row has an object in the backup whose SHA-256 equals the hash stored in the database** (this proves the two halves of the backup belong together and that the files were not damaged), and no object is orphaned

Exit code 0 only if every check passed. The container is removed even on failure.

**Executed during this review** (real data: a submitted report with a 17 MiB multipart video, photos with EXIF/GPS, thumbnails, 14 locations, 4 Keycloak users):

| Test | Result |
|---|---|
| restore of a backup with real evidence | **15 / 15 checks passed** (3 evidence objects, 0 missing, 0 hash mismatches, 0 orphans, spatial query on 14 locations) |
| wrong passphrase | detected: `decryption failed`, exit ≠ 0 (this test first exposed a bug — the script let `.env` override an explicit passphrase — fixed) |
| one flipped byte in the archive | detected: archive checksum **and** per-file checksum fail, exit ≠ 0 |
| migration `20261201120000` applied to and rolled back from a copy of real data | schema dump identical before/after, row counts and all identifiers unchanged |
| migration `20261202090000` the same | identical |

Not yet measured: restore time for production-sized data (**NOT VERIFIED**).

## 4. Restoring after a disaster

Order matters; every step can be rehearsed with the throw-away procedure above.

1. Provision PostgreSQL 17 + PostGIS 3 (the project's `postgres/Dockerfile`), MinIO, Keycloak (same versions as recorded in the manifest / `docker-compose.yml`).
2. Decrypt: `openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -in <ts>.tar.enc | tar -x` (`BACKUP_PASSPHRASE` via `-pass env:BACKUP_PASSPHRASE`). Verify `SHA256SUMS`.
3. **Roles first**: `psql -d postgres -f postgres-globals.sql` (errors for the already existing bootstrap role are expected). Without the roles `pg_restore` stops at the first `GRANT … TO tg_api` — found while testing, see §3.
4. `createdb`, then `pg_restore --exit-on-error -d <db> postgres-app.dump`; the same for `keycloak`. Do **not** run Prisma migrations first: the dump contains the schema and `_prisma_migrations`.
5. Copy `minio/<bucket>/…` into the new buckets (`mc cp --recursive`, buckets created with versioning on by `minio-init`). Object keys equal `evidence.storage_key`.
6. Start the stack (`api-migrate` is a no-op, `db-roles` re-applies grants). Run `scripts/restore-verify.sh` against the same backup to know what "correct" looks like, then spot-check one report in the app.
7. Evidence rows verified before Phase 5 have no `storage_version_id`; after a restore into fresh buckets every object has a **new** version id, so pinned download URLs would fail. Backfill the ids from the new bucket (the guard allows filling a NULL, and replacing an existing id needs the owner role and a conscious decision).

## 5. Security of backups

* Encrypted at rest with a passphrase that is not stored with them; integrity is checked by SHA-256 before use.
* A backup contains personal data (e-mail addresses, locations, photos/videos with EXIF, Keycloak password hashes). Treat it with the same access control as the production data, store a copy
  off-site in another failure domain, and delete expired backups. Restoring into a non-production environment requires a decision of the data controller (KVKK).
* The source snapshot **excludes `.env`, `*.pem`, `*.key`, `node_modules`, build output and `backups/`** (a first version of the script did include `.env` — database and MinIO root passwords and the backup passphrase itself —
  which defeated "keep the passphrase separate"; found while writing this document and fixed, with a test below). Secrets belong in the organisation's secret store and are re-created from it on restore.

## 6. Known limits

| Limit | Class |
|---|---|
| No continuous WAL archiving / point-in-time recovery: data between two backups is lost on a disaster. For stricter RPO add `pgBackRest` or `wal-g` with the same encryption and off-site rules | **WARNING** |
| Backups are not scheduled by the repository | **WARNING** |
| MinIO non-current versions are listed but not copied | **WARNING** |
| DB and object store are backed up sequentially, not atomically | **WARNING** (documented, ordering chosen to avoid rows without objects) |
| Restore time and backup duration at production volume | **NOT VERIFIED** |
| Restoring the Keycloak database into a running realm (versus an empty one) | **NOT VERIFIED** |
| Backup encryption key escrow/rotation process | **NOT VERIFIED** (organisational) |
