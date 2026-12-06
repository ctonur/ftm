# GPS, location and time — what is stored, what it means, how it can be abused

Review date: 2026-12-02 · Code: `locations/` (API), `apps/mobile/src/features/report/{location,time,media}.ts` · Tests: `location-time.int-spec`, `database-hardening.int-spec`, `time.spec`, mobile `report-time`/`report-drafts`/`report-submission`.

**Rule of this platform: nothing the device reports about *where* or *when* is represented as verified.** Values are stored as reported, labelled with their origin, and shown to reviewers as claims.

## 1. The four different moments (never merged)

| Moment | Field | Who says so | Trust | Stored as |
|---|---|---|---|---|
| When the incident happened | `reports.incident_at` + `incident_utc_offset_min` | the citizen (default: the earliest evidence capture time), through the app | claim; validated only for plausibility (not in the future, ≤ 90 days old) | UTC instant + the offset the client wrote |
| When the media was captured | `evidence.captured_at` + `captured_utc_offset_min` | the **device clock** (camera: now; gallery: EXIF `DateTimeOriginal` with `OffsetTimeOriginal` when present) | untrusted (editable, clock may be wrong) | UTC instant + offset |
| When the GPS fix was taken | `locations.captured_at` | the device clock | untrusted | UTC instant |
| When the **server** received things | `reports.created_at` (draft), `evidence.uploaded_at` (verified file), `reports.submitted_at` (submission), `audit_logs.created_at` | the server clock | the only trustworthy times | UTC (`timestamptz`) |

A device whose clock is hours off therefore shows up as a visible gap between device time and server receipt time (tested: a photo "captured" 3 h before upload is stored unchanged, not "corrected").

**UTC and offsets.** Every instant is stored as `timestamptz` (UTC). The citizen's local clock is preserved by storing the **UTC offset in minutes** (`+03:00` → 180; allowed range ±14 h): `2026-12-01T10:15:00+03:00` is `07:15Z` with offset 180, so "10:15 on the citizen's clock" is never lost.
An ISO string **without** any offset is ambiguous: it is interpreted as **UTC** (never as the server's time zone, which would make results depend on where the container runs) and its offset is recorded as *unknown* (`NULL`). An offset of `0` means the client wrote `Z`/`+00:00` — it may simply be a UTC serialisation, not proof that the citizen was in UTC.
The mobile app now writes the device's UTC offset (DST-aware) instead of `Z`; older clients keep working. Rows created before this review have `NULL` offsets (not invented).

## 2. Coordinates

| Property | Rule |
|---|---|
| Datum / order | WGS-84 (SRID 4326), PostGIS `geography(Point,4326)`; (longitude, latitude) order inside PostGIS, the API uses `latitude`/`longitude` names |
| Validity | latitude −90…90, longitude −180…180, **validated before** the geography cast by `tg_point()` (a cast alone silently coerces `lat 91`); the API DTO rejects them with 400 first |
| Accuracy | `accuracy_m` metres, 0…100 000 (as reported by the OS; the app rounds to 0.01 m) |
| Origin | `source`: `device_gps`, `manual`, or `unknown` (not stated / legacy rows) |
| Mock provider | `mock_provider_detected`: Android reports mock-location providers; `NULL` = platform cannot tell (iOS, older rows) |
| Fix time | `captured_at` (device clock, not in the future) |
| Address/city/district | optional text; the app does **no reverse geocoding** (would send coordinates to Google/Apple) |

**Where the location comes from in the app:** the position of the *device when the report is being prepared* (high accuracy, 15 s timeout, last known fix ≤ 2 min old and ≤ 100 m accuracy as fallback). It is **not necessarily where the photo or video was taken**: a gallery item may be from yesterday elsewhere. The EXIF GPS inside the original file is preserved
but is **not compared** with the reported coordinates (recommended, §4). Manual location entry is supported by the API (`source: manual`), but the current app offers none.

**Missing or denied permission:** the editor explains and links to the system settings; without a location the review screen refuses to continue ("Konum bilgisi gerekli"), and the API refuses a report without `location` (400). A report can therefore not silently be created without a position.

## 3. PostGIS usage and tests

| Capability | Evidence |
|---|---|
| Point storage in lon/lat order, SRID 4326 | `location-time.int-spec` |
| Real-world distance on the spheroid | Istanbul–Ankara computed between 345 and 355 km (true ≈ 350 km) |
| Radius search (`ST_DWithin`) | finds the near report, excludes the distant one, wide radius finds both |
| Spatial index | `EXPLAIN` uses the GiST index `locations_point_idx`; at 200 000 locations: radius 500 m ≈ 11 ms, 10 nearest ≈ 5 ms ([index-review](../database/index-review.md)) |
| Runtime role can use PostGIS | the same query run as the least-privilege role |
| Invalid coordinates | 13 API cases (range, type, null, accuracy, enum, future fix time) + 6 database cases (incl. NaN, NULL) |

## 4. Abuse and spoofing — limitations and mitigations

| Scenario | What the platform does today | Residual risk / recommended mitigation |
|---|---|---|
| Mock-location app on Android | `mockProvider` flag stored and returned to reviewers | detection is advisory: root/Frida/emulator hide it; **iOS reports nothing**. Treat the flag as a hint, never as proof either way |
| GPS spoofing hardware/emulator, GPX replay | none | undetectable by the app. Mitigations that are *not* implemented: compare EXIF GPS with the reported point and flag a large distance; compare reported location with **network/IP geolocation** only as a weak signal; require corroboration (several reports); reviewer judgement |
| Device clock manipulation | device times are labelled untrusted; server times are authoritative; gaps are visible | add a reviewer warning when `|created_at − captured_at|` is large; consider an `X-Client-Time` skew measurement at request time (not implemented) |
| EXIF editing (time, GPS, device) | EXIF is preserved verbatim and **not trusted** | metadata is evidence *of what the file says*, not of the scene ([evidence-architecture](../media/evidence-architecture.md) §4) |
| Re-using an old or someone else's media | incident time must be ≤ 90 days old; the same file cannot appear twice **in one report** | **no cross-report/cross-user duplicate detection** — a global lookup on `sha256` (indexed per report today) would flag re-submitted files; recommended |
| Reporting a place the user is not at | – | nothing prevents it; reviewer verification and corroboration are the control |
| Location of a *bystander* (privacy) | location is personal data: shown only to the reporter and authorised reviewers; no reverse geocoding; push payloads must not contain it ([phase-7-readiness](../notifications/phase-7-readiness.md)) | – |
| Excessive/flood reporting | rate limits, idempotency, per-category limits | – |

## 5. Findings

| # | Finding | Class |
|---|---|---|
| G1 | Incident, device-capture, GPS-fix and server-receipt times are separate, UTC-stored, with the client offset preserved | **PASS** |
| G2 | Coordinates validated in API **and** database; provenance recorded; nothing marked verified | **PASS** |
| G3 | PostGIS queries correct and indexed (tested, measured) | **PASS** |
| G4 | The reported location is the device position at preparation time, not necessarily the capture place; EXIF GPS is not compared | **WARNING** |
| G5 | Mock-location detection is advisory only and absent on iOS | **WARNING** |
| G6 | No cross-user duplicate-media detection | **WARNING** |
| G7 | Legacy rows have unknown offset/source | **WARNING** (honest `NULL`/`unknown`) |
| G8 | Real GPS hardware and permission dialogs on devices were not tested (mocks only) | **NOT VERIFIED** |
