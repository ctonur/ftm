import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';

export type LocationSourceCode = 'device_gps' | 'manual' | 'unknown';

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
      INSERT INTO locations (point, accuracy_m, source, captured_at, mock_provider_detected, address, city, district)
      VALUES (
        tg_point(${input.longitude}::float8, ${input.latitude}::float8),
        ${input.accuracyM ?? null}, ${dbSource(input)}::location_source, ${input.capturedAt ?? null},
        ${input.mockProvider ?? null}, ${input.address ?? null}, ${input.city ?? null}, ${input.district ?? null}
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
        district = ${input.district ?? null}
      WHERE id = ${id}::uuid`;
  }

  async findByIds(ids: string[], tx?: Tx): Promise<Map<string, LocationView>> {
    if (ids.length === 0) return new Map();
    const db = tx ?? this.prisma;
    const rows = await db.$queryRaw<LocationRow[]>`
      SELECT id::text, ST_Y(point::geometry) AS latitude, ST_X(point::geometry) AS longitude,
             accuracy_m::text, source::text, captured_at, mock_provider_detected, address, city, district
      FROM locations WHERE id = ANY(${ids}::uuid[])`;
    return new Map(rows.map((r) => [r.id, toView(r)]));
  }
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
  };
}

function dbSource(input: LocationInput): 'DEVICE_GPS' | 'MANUAL' | 'UNKNOWN' {
  return input.source === 'device_gps' ? 'DEVICE_GPS' : input.source === 'manual' ? 'MANUAL' : 'UNKNOWN';
}
