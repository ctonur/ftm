/**
 * The Faz 6 API draft (docs/api/drafts/phase-6-gps-time.overlay.json) is the contract the code was written against
 * (docs/api/drafts/README.md rule 3/4). This test compares the LIVE OpenAPI document with the TG-0029 part of the draft, so a drift
 * between draft and code is caught before the snapshot is regenerated. Evidence metadata fields belong to TG-0031 and are skipped.
 *
 * HANDOFF: written by backend-core; services/api/test/** is owned by qa. Move to services/api/test/ and change './' to './'.
 */
import { readFileSync } from 'node:fs';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { createTestApp } from './helpers.js';

type Json = Record<string, any>;  
const overlay: { actions: { target: string; update: Json }[] } = JSON.parse(
  readFileSync(new URL('../../../docs/api/drafts/phase-6-gps-time.overlay.json', import.meta.url), 'utf8'),
);
const TG0031_SCHEMAS = new Set(['EvidenceResponseDto']);

let app: INestApplication<App>;
let live: Json;

beforeAll(async () => {
  app = await createTestApp();
  live = (await request(app.getHttpServer()).get('/api/docs/openapi.json').expect(200)).body;
});
afterAll(async () => {
  await app?.close();
});

/** Compare the facts clients depend on (type, enum, nullability, bounds, $ref); descriptions are free text. */
function sameShape(name: string, expected: Json, actual: Json | undefined): void {
  expect({ name, present: actual !== undefined }).toEqual({ name, present: true });
  const a = actual!;
  for (const key of ['$ref', 'type', 'enum', 'nullable', 'minimum', 'maximum', 'minLength', 'maxLength', 'pattern', 'format']) {
    if (expected[key] === undefined) continue;
    // nest-swagger emits `nullable` in 3.0 style next to the type; a $ref is compared as is
    expect({ name, key, value: a[key] }).toEqual({ name, key, value: expected[key] });
  }
  if (expected.items) {
    expect({ name, items: a.items?.enum ?? a.items?.type }).toEqual({ name, items: expected.items.enum ?? expected.items.type });
  }
}

describe('live OpenAPI document matches the TG-0029 part of the Faz 6 draft', () => {
  it('has a DeviceFixInputDto with required latitude and longitude, bounded', () => {
    const update = overlay.actions.find((a) => a.target === '$.components.schemas')!.update.DeviceFixInputDto as Json;
    const schema = live.components.schemas.DeviceFixInputDto as Json;
    expect(schema).toBeDefined();
    expect([...schema.required].sort()).toEqual([...update.required].sort());
    for (const p of ['latitude', 'longitude']) sameShape(p, update.properties[p], schema.properties[p]);
  });

  const propertyActions = overlay.actions.filter((a) => /^\$\.components\.schemas\.(\w+)\.properties$/.test(a.target));
  for (const action of propertyActions) {
    const schemaName = /^\$\.components\.schemas\.(\w+)\.properties$/.exec(action.target)![1]!;
    if (TG0031_SCHEMAS.has(schemaName)) continue;
    it(`${schemaName}: every drafted property exists with the drafted shape`, () => {
      const schema = live.components.schemas[schemaName] as Json;
      expect(schema).toBeDefined();
      for (const [prop, expected] of Object.entries(action.update as Json)) sameShape(`${schemaName}.${prop}`, expected, schema.properties[prop]);
    });
  }

  it('ReportResponseDto lists timeWarnings as required (always present, may be empty); the other new fields are optional', () => {
    const required: string[] = live.components.schemas.ReportResponseDto.required;
    expect(required).toContain('timeWarnings');
    for (const p of ['deviceTimezone', 'clockSkewSec']) expect(required).not.toContain(p);
  });

  it('ReportSummaryResponseDto is unchanged: no location or time metadata in the list item', () => {
    const props = Object.keys(live.components.schemas.ReportSummaryResponseDto.properties);
    for (const p of ['deviceTimezone', 'clockSkewSec', 'timeWarnings', 'location', 'permissionStatus', 'deviceFixDistanceM']) expect(props).not.toContain(p);
  });

  it('CreateReportDto.deviceTimezone is optional; the PATCH body has no deviceTimezone', () => {
    expect(live.components.schemas.CreateReportDto.required).not.toContain('deviceTimezone');
    expect(Object.keys(live.components.schemas.UpdateReportDto.properties)).not.toContain('deviceTimezone');
  });

  it('LocationInputDto has no response-only fields (deviceFixDistanceM is computed by the server)', () => {
    expect(Object.keys(live.components.schemas.LocationInputDto.properties)).not.toContain('deviceFixDistanceM');
  });

  it('POST /api/v1/reports documents the optional X-Client-Time header (inline parameter; the draft used a shared $ref, equivalent for clients)', () => {
    const expected = overlay.actions.find((a) => a.target === '$.components')!.update.parameters.XClientTime as Json;
    const params: Json[] = live.paths['/api/v1/reports'].post.parameters;
    const header = params.find((p) => p.name === 'X-Client-Time');
    expect(header).toBeDefined();
    expect(header).toMatchObject({ in: 'header', required: false });
    expect(header!.schema.maxLength).toBe(expected.schema.maxLength);
    expect(params.find((p) => p.name === 'Idempotency-Key')).toBeDefined();
  });

  it('the evidence capturedAt description no longer mentions EXIF/gallery as the source (gallery is closed, TG-0025)', () => {
    const description: string = live.components.schemas.EvidenceMetadataDto.properties.capturedAt.description;
    expect(description).toMatch(/DEVICE clock/);
    expect(description).toMatch(/in-app camera/);
  });
});
