import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import sharp from 'sharp';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/bootstrap.js';
import { JWKS_KEY_SOURCE } from '../src/modules/auth/jwks.provider.js';
import { buildMp4 } from '../src/modules/evidence/mp4-duration.js';
import { testKeySource } from './token-factory.js';

export const testDbUrl = (): string => {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error('TEST_DATABASE_URL not set');
  return url;
};

/**
 * Boots the real AppModule with the production HTTP pipeline against the test database.
 * Environment is prepared by test/setup-env.ts before AppModule is imported.
 *
 * keySource 'test' (default): trusts the in-memory test signing key (token-factory.ts).
 * keySource 'keycloak':       uses the real remote JWKS from the running Keycloak (no override).
 */
export async function createTestApp(opts: { keySource?: 'test' | 'keycloak' } = {}): Promise<INestApplication<App>> {
  let builder = Test.createTestingModule({ imports: [AppModule] });
  if ((opts.keySource ?? 'test') === 'test') {
    builder = builder.overrideProvider(JWKS_KEY_SOURCE).useValue(await testKeySource());
  }
  const moduleRef = await builder.compile();
  const app = moduleRef.createNestApplication<INestApplication<App>>({ bufferLogs: true });
  configureApp(app);
  await app.init();
  return app;
}

/** Direct SQL access for fixtures and assertions (bypasses the app on purpose). */
export async function withDb<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: testDbUrl() });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

export const minutesAgo = (m: number): string => new Date(Date.now() - m * 60_000).toISOString();

// ----------------------------------------------------------------------------- evidence fixtures

/**
 * A minimal JPEG with an EXIF APP1 segment (camera make + DateTimeOriginal + GPS IFD pointer).
 * The API never parses it – the point is that the stored object must be byte-identical,
 * EXIF included (ADR-0010 "preserve original evidence").
 */
export function jpegWithExif(marker = 'TrafikGozuTestCam'): Buffer {
  const ascii = (s: string) => Buffer.from(`${s}\0`, 'ascii');
  const make = ascii(marker);
  const dto = ascii('2026:11:30 09:15:00');
  // TIFF header (little endian) + IFD0 with 2 entries: Make (0x010F), DateTime (0x0132)
  const ifdOffset = 8;
  const entries = 2;
  const dataStart = ifdOffset + 2 + entries * 12 + 4;
  const tiff = Buffer.alloc(dataStart + make.length + dto.length);
  tiff.write('II', 0, 'ascii');
  tiff.writeUInt16LE(42, 2);
  tiff.writeUInt32LE(ifdOffset, 4);
  tiff.writeUInt16LE(entries, ifdOffset);
  const entry = (i: number, tag: number, value: Buffer, off: number) => {
    const at = ifdOffset + 2 + i * 12;
    tiff.writeUInt16LE(tag, at);
    tiff.writeUInt16LE(2, at + 2); // ASCII
    tiff.writeUInt32LE(value.length, at + 4);
    tiff.writeUInt32LE(off, at + 8);
    value.copy(tiff, off);
  };
  entry(0, 0x010f, make, dataStart);
  entry(1, 0x0132, dto, dataStart + make.length);
  const exif = Buffer.concat([Buffer.from('Exif\0\0', 'binary'), tiff]);
  const app1 = Buffer.alloc(4);
  app1.writeUInt16BE(0xffe1, 0);
  app1.writeUInt16BE(exif.length + 2, 2);
  const filler = randomBytes(2048); // "image data"
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app1, exif, Buffer.from([0xff, 0xda]), filler, Buffer.from([0xff, 0xd9])]);
}

export interface EvidenceFixture {
  bytes: Buffer;
  meta: {
    kind: 'photo' | 'video';
    mimeType: string;
    sizeBytes: number;
    sha256: string;
    capturedAt: string;
    durationSeconds?: number;
    originalFilename?: string;
  };
}

/** A REAL, decodable JPEG (for thumbnail tests) with camera EXIF incl. GPS. */
export async function realJpeg(opts: { width?: number; height?: number; make?: string; orientation?: number } = {}): Promise<Buffer> {
  const width = opts.width ?? 1600;
  const height = opts.height ?? 1200;
  const noise = randomBytes(width * height * 3); // incompressible → realistic size, unique hash
  return sharp(noise, { raw: { width, height, channels: 3 } })
    .jpeg({ quality: 70 })
    .withMetadata(opts.orientation ? { orientation: opts.orientation } : {})
    .withExif({
      IFD0: { Make: opts.make ?? 'TrafikGozuTestCam', Model: 'Phase5', DateTime: '2026:11:30 09:15:00' },
      IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '41/1 0/1 2952/100', GPSLongitudeRef: 'E', GPSLongitude: '28/1 58/1 4224/100' },
    })
    .toBuffer();
}

export async function realPng(width = 640, height = 480): Promise<Buffer> {
  return sharp(randomBytes(width * height * 3), { raw: { width, height, channels: 3 } }).png({ compressionLevel: 1 }).toBuffer();
}

/** Minimal HEIC-like container (ftyp heic). Enough for type detection; not decodable (no thumbnail). */
export function heicLike(size = 32 * 1024): Buffer {
  const ftypBody = Buffer.concat([Buffer.from('heicmif1heicmif1', 'latin1').subarray(0, 4), Buffer.alloc(4), Buffer.from('mif1heic', 'latin1')]);
  const ftyp = Buffer.alloc(8);
  ftyp.writeUInt32BE(8 + ftypBody.length, 0);
  ftyp.write('ftyp', 4, 'latin1');
  return Buffer.concat([ftyp, ftypBody, randomBytes(size)]);
}

export function fixture(bytes: Buffer, mimeType: string, extra: Partial<EvidenceFixture['meta']> = {}): EvidenceFixture {
  const kind = mimeType.startsWith('video/') ? 'video' : 'photo';
  return { bytes, meta: { kind, mimeType, sizeBytes: bytes.length, sha256: sha256Hex(bytes), capturedAt: minutesAgo(31), ...extra } };
}

export function photo(bytes: Buffer = jpegWithExif()): EvidenceFixture {
  return { bytes, meta: { kind: 'photo', mimeType: 'image/jpeg', sizeBytes: bytes.length, sha256: sha256Hex(bytes), capturedAt: minutesAgo(31) } };
}

/** A valid MP4 container (moov/mvhd with the given duration) padded to ~`size` bytes of unique payload. */
export function video(
  seconds = 12,
  size = 64 * 1024,
  opts: { mimeType?: string; brand?: string; moovAtEnd?: boolean; track?: { width: number; height: number; fps: number; rotation?: 0 | 90 | 180 | 270 } } = {},
): EvidenceFixture {
  const bytes = buildMp4({ durationMs: seconds * 1000, payloadBytes: Math.max(256, size - 400), moovAtEnd: opts.moovAtEnd ?? true, brand: opts.brand, ...(opts.track ? { video: opts.track } : {}) });
  randomBytes(32).copy(bytes, bytes.indexOf(Buffer.from('mdat')) + 4); // unique hash per fixture
  return {
    bytes,
    meta: {
      kind: 'video',
      mimeType: opts.mimeType ?? 'video/mp4',
      sizeBytes: bytes.length,
      sha256: sha256Hex(bytes),
      capturedAt: minutesAgo(31),
      durationSeconds: seconds,
    },
  };
}

export const sha256Hex = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

export function validReport(overrides: Record<string, unknown> = {}, evidence: EvidenceFixture[] = [photo()]): Record<string, unknown> {
  return {
    category: 'illegal_parking',
    incidentAt: minutesAgo(30),
    location: { latitude: 41.0082, longitude: 28.9784, accuracyM: 8.5, city: 'İstanbul', district: 'Fatih' },
    description: 'Kaldırıma park etmiş.',
    evidence: evidence.map((e) => e.meta),
    ...overrides,
  };
}

type Http = ReturnType<typeof request>;

// ----------------------------------------------------------------------------- direct (presigned) upload

export interface UploadAuthorization {
  uploadId: string;
  mode: 'single' | 'multipart';
  status: string;
  url: string | null;
  headers: Record<string, string>;
  partSize: number | null;
  partCount: number | null;
  parts: { partNumber: number; sizeBytes: number; url: string }[];
  uploadedParts: { partNumber: number; sizeBytes: number }[];
  completePath: string;
  expiresAt: string;
  urlExpiresAt: string | null;
}

/** PUT bytes to a presigned URL exactly like a device would (no credentials, only the URL). */
export async function putPresigned(url: string, body: Buffer, headers: Record<string, string> = {}): Promise<{ status: number; text: string; etag: string | null }> {
  const res = await fetch(url, { method: 'PUT', body: new Uint8Array(body), headers });
  return { status: res.status, text: await res.text(), etag: res.headers.get('etag') };
}

/** Uploads all bytes for an authorization (single PUT or every missing part). */
export async function uploadAllParts(auth: UploadAuthorization, bytes: Buffer): Promise<void> {
  if (auth.mode === 'single') {
    const r = await putPresigned(auth.url!, bytes, auth.headers);
    if (r.status !== 200) throw new Error(`presigned PUT failed: ${r.status} ${r.text}`);
    return;
  }
  for (const p of auth.parts) {
    const start = (p.partNumber - 1) * auth.partSize!;
    const r = await putPresigned(p.url, bytes.subarray(start, start + p.sizeBytes));
    if (r.status !== 200) throw new Error(`part ${p.partNumber} failed: ${r.status} ${r.text}`);
  }
}

/** authorize → direct PUT(s) through the storage gateway → complete. Returns the verified evidence. */
export async function directUpload(server: App, authorization: string, reportId: string, evidenceId: string, bytes: Buffer): Promise<Record<string, unknown>> {
  const authz = await request(server).post(`/api/v1/reports/${reportId}/evidence/${evidenceId}/uploads`).set({ authorization });
  if (authz.status !== 201) throw new Error(`authorize failed: ${authz.status} ${JSON.stringify(authz.body)}`);
  await uploadAllParts(authz.body.data as UploadAuthorization, bytes);
  const done = await request(server).post((authz.body.data as UploadAuthorization).completePath).set({ authorization });
  if (done.status !== 200) throw new Error(`complete failed: ${done.status} ${JSON.stringify(done.body)}`);
  return done.body.data;
}

/**
 * Full citizen workflow through the HTTP API: create DRAFT → upload every evidence file DIRECTLY to
 * object storage (presigned, via the storage gateway) → submit. Returns the submitted report.
 */
export async function submitReport(
  server: App,
  authorization: string,
  overrides: Record<string, unknown> = {},
  evidence: EvidenceFixture[] = [photo()],
): Promise<{ id: string; version: number; trackingCode: string; status: string }> {
  const http = (): Http => request(server);
  const created = await http()
    .post('/api/v1/reports')
    .set({ authorization, 'idempotency-key': randomUUID() })
    .send(validReport(overrides, evidence));
  if (created.status !== 201) throw new Error(`create failed: ${created.status} ${JSON.stringify(created.body)}`);
  const report = created.body.data as { id: string; evidence: { id: string; sha256: string }[] };
  for (const ev of report.evidence) {
    const fx = evidence.find((e) => e.meta.sha256 === ev.sha256)!;
    await directUpload(server, authorization, report.id, ev.id, fx.bytes);
  }
  const submitted = await http().post(`/api/v1/reports/${report.id}/submit`).set({ authorization });
  if (submitted.status !== 200) throw new Error(`submit failed: ${submitted.status} ${JSON.stringify(submitted.body)}`);
  return submitted.body.data;
}
