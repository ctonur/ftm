import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';

export type LocationSourceCode = 'device_gps' | 'manual' | 'unknown';
export type PermissionStatusCode = 'granted' | 'denied' | 'undetermined';
export type PermissionAccuracyCode = 'precise' | 'approximate' | 'unknown';
export type FixKindCode = 'fresh' | 'last_known';

/** Largest radius `findNear` accepts (metres). A guard against accidental full-table scans, not a business rule. */
export const MAX_NEARBY_RADIUS_M = 50_000;
export const MAX_NEARBY_LIMIT = 500;
export const DEFAULT_NEARBY_LIMIT = 50;

export interface LocationInput {
  latitude: number;
  longitude: number;
  accuracyM?: number;
  /** Client-reported origin of the coordinates – never verified. */
  source?: 'device_gps' | 'manual';
  /** When the device obtained the fix (UTC instant). */
  capturedAt?: Date;
  mockProvider?: boolean;
  address?: string;
  city?: string;
  district?: string;
  /** Faz 6, client claims (never verified). Cross-field rules are enforced by the service and, as a backstop, by CHECK constraints. */
  permissionStatus?: PermissionStatusCode;
  permissionAccuracy?: PermissionAccuracyCode;
  fixKind?: FixKindCode;
  /**
   * Faz 6: the device's own GPS point at the moment of a MANUAL correction. It is used ONLY to compute `deviceFixDistanceM` inside
   * the same statement and is NEVER stored, logged or returned (Karar 5).
   */
  deviceFix?: { latitude: number; longitude: number };
}

export interface LocationView {
  id: string;
  latitude: number;
  longitude: number;
  accuracyM: number | null;
  source: LocationSourceCode;
  capturedAt: string | null;
  mockProvider: boolean | null;
  address: string | null;
  city: string | null;
  district: string | null;
  permissionStatus: PermissionStatusCode | null;
  permissionAccuracy: PermissionAccuracyCode | null;
  fixKind: FixKindCode | null;
  /** Server-measured metres between the manual point and the device fix that came with it; null otherwise. */
  deviceFixDistanceM: number | null;
}

/** A location found by a proximity search. Deliberately carries no coordinates (KVKK: callers join what they are entitled to see). */
export interface NearbyLocation {
  id: string;
  /** Geodesic distance on the WGS-84 spheroid, metres, rounded. */
  distanceM: number;
}

type Tx = Prisma.TransactionClient;

interface LocationRow {
  id: string;
  latitude: number;
  longitude: number;
  accuracy_m: string | null;
  source: string;
  captured_at: Date | null;
  mock_provider_detected: boolean | null;
  address: string | null;
  city: string | null;
  district: string | null;
  permission_status: string | null;
  permission_accuracy: string | null;
  fix_kind: string | null;
  device_fix_distance_m: number | null;
}

/**
 * Proximity query: locations within `radiusM` metres of a point, nearest first. `ST_DWithin` on the geography column is
 * index-assisted (GiST `locations_point_idx`); `ST_Distance` is evaluated only for the rows inside the radius.
 * Exported so the EXPLAIN test inspects exactly the SQL the repository runs.
 */
export function nearbyQuery(latitude: number, longitude: number, radiusM: number, limit: number): Prisma.Sql {
  return Prisma.sql`
    SELECT id::text, ROUND(ST_Distance(point, tg_point(${longitude}::float8, ${latitude}::float8)))::int AS distance_m
    FROM locations
    WHERE ST_DWithin(point, tg_point(${longitude}::float8, ${latitude}::float8), ${radiusM}::float8)
    ORDER BY ST_Distance(point, tg_point(${longitude}::float8, ${latitude}::float8)), id
    LIMIT ${limit}::int`;
}

/**
 * PostGIS access. `locations.point` is geography(Point,4326), which Prisma models as
 * Unsupported, so reads/writes use parameterised raw SQL (tagged templates – no string
 * concatenation, so no SQL injection). Note PostGIS order is (longitude, latitude). Points are built with tg_point(),
 * which REJECTS out-of-range coordinates – a plain geography cast would silently coerce them (migration pre_phase7_hardening).
 */
@Injectable()
export class LocationsRepository {
  constructor(private readonly prisma: PrismaService) {}

  async create(input: LocationInput, tx?: Tx): Promise<string> {
    const db = tx ?? this.prisma;
    const rows = await db.$queryRaw<{ id: string }[]>`
      INSERT INTO locations (point, accuracy_m, source, captured_at, mock_provider_detected, address, city, district,
                             permission_status, permission_accuracy, fix_kind, device_fix_distance_m)
      VALUES (
        tg_point(${input.longitude}::float8, ${input.latitude}::float8),
        ${input.accuracyM ?? null}, ${dbSource(input)}::location_source, ${input.capturedAt ?? null},
        ${input.mockProvider ?? null}, ${input.address ?? null}, ${input.city ?? null}, ${input.district ?? null},
        ${input.permissionStatus ?? null}, ${input.permissionAccuracy ?? null}, ${input.fixKind ?? null},
        ${deviceFixDistanceSql(input)}
      )
      RETURNING id::text`;
    const id = rows[0]?.id;
    if (!id) throw new Error('Location insert returned no id');
    return id;
  }

  async update(id: string, input: LocationInput, tx?: Tx): Promise<void> {
    const db = tx ?? this.prisma;
    await db.$executeRaw`
      UPDATE locations SET
        point = tg_point(${input.longitude}::float8, ${input.latitude}::float8),
        accuracy_m = ${input.accuracyM ?? null},
        source = ${dbSource(input)}::location_source,
        captured_at = ${input.capturedAt ?? null},
        mock_provider_detected = ${input.mockProvider ?? null},
        address = ${input.address ?? null},
        city = ${input.city ?? null},
        district = ${input.district ?? null},
        permission_status = ${input.permissionStatus ?? null},
        permission_accuracy = ${input.permissionAccuracy ?? null},
        fix_kind = ${input.fixKind ?? null},
        device_fix_distance_m = ${deviceFixDistanceSql(input)}
      WHERE id = ${id}::uuid`;
  }

  async findByIds(ids: string[], tx?: Tx): Promise<Map<string, LocationView>> {
    if (ids.length === 0) return new Map();
    const db = tx ?? this.prisma;
    const rows = await db.$queryRaw<LocationRow[]>`
      SELECT id::text, ST_Y(point::geometry) AS latitude, ST_X(point::geometry) AS longitude,
             accuracy_m::text, source::text, captured_at, mock_provider_detected, address, city, district,
             permission_status, permission_accuracy, fix_kind, device_fix_distance_m
      FROM locations WHERE id = ANY(${ids}::uuid[])`;
    return new Map(rows.map((r) => [r.id, toView(r)]));
  }

  /**
   * Locations within `radiusM` metres of the point, nearest first (ties by id). Returns ids and distances only.
   * @param radiusM 0 < radiusM <= {@link MAX_NEARBY_RADIUS_M}
   * @param limit   1..{@link MAX_NEARBY_LIMIT}, default {@link DEFAULT_NEARBY_LIMIT}
   * @throws RangeError for invalid coordinates or an out-of-range radius/limit. The message never contains the values
   *         (the database's own tg_point error would echo the coordinates, so they are checked here first).
   */
  async findNear(latitude: number, longitude: number, radiusM: number, limit = DEFAULT_NEARBY_LIMIT, tx?: Tx): Promise<NearbyLocation[]> {
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
      throw new RangeError('latitude/longitude out of range');
    }
    if (!Number.isFinite(radiusM) || radiusM <= 0 || radiusM > MAX_NEARBY_RADIUS_M) {
      throw new RangeError(`radiusM must be > 0 and <= ${MAX_NEARBY_RADIUS_M}`);
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_NEARBY_LIMIT) throw new RangeError(`limit must be an integer between 1 and ${MAX_NEARBY_LIMIT}`);
    const db = tx ?? this.prisma;
    const rows = await db.$queryRaw<{ id: string; distance_m: number }[]>(nearbyQuery(latitude, longitude, radiusM, limit));
    return rows.map((r) => ({ id: r.id, distanceM: Number(r.distance_m) }));
  }
}

/**
 * SQL expression for `device_fix_distance_m`: ROUND(ST_Distance(manual point, device fix)) in metres, or NULL when no device fix was
 * sent. The device point appears only as a bind parameter of this expression; it is never written to a column.
 * Only meaningful for `source = manual` (the service enforces that; a CHECK constraint backs it up).
 */
function deviceFixDistanceSql(input: LocationInput): Prisma.Sql {
  if (!input.deviceFix) return Prisma.sql`NULL::int`;
  return Prisma.sql`ROUND(ST_Distance(
    tg_point(${input.longitude}::float8, ${input.latitude}::float8),
    tg_point(${input.deviceFix.longitude}::float8, ${input.deviceFix.latitude}::float8)))::int`;
}

function toView(r: LocationRow): LocationView {
  return {
    id: r.id,
    latitude: Number(r.latitude),
    longitude: Number(r.longitude),
    accuracyM: r.accuracy_m === null ? null : Number(r.accuracy_m),
    source: r.source.toLowerCase() as LocationSourceCode,
    capturedAt: r.captured_at ? new Date(r.captured_at).toISOString() : null,
    mockProvider: r.mock_provider_detected,
    address: r.address,
    city: r.city,
    district: r.district,
    permissionStatus: r.permission_status as PermissionStatusCode | null,
    permissionAccuracy: r.permission_accuracy as PermissionAccuracyCode | null,
    fixKind: r.fix_kind as FixKindCode | null,
    deviceFixDistanceM: r.device_fix_distance_m === null ? null : Number(r.device_fix_distance_m),
  };
}

function dbSource(input: LocationInput): 'DEVICE_GPS' | 'MANUAL' | 'UNKNOWN' {
  return input.source === 'device_gps' ? 'DEVICE_GPS' : input.source === 'manual' ? 'MANUAL' : 'UNKNOWN';
}
