import type { CreateReportInput } from '@trafik-gozu/api-client';
import type { DraftLocation } from './types';

/**
 * `location` of POST /api/v1/reports including the Phase 6 fields (docs/location/gps-and-time.md §6.2,
 * docs/api/drafts/phase-6-gps-time.overlay.json). packages/api-client (owner: web) does not know them yet (TG-0039), so the
 * type is extended here; the client serialises the object unchanged.
 */
export type ReportLocationInput = CreateReportInput['location'] & {
  source: 'device_gps' | 'manual';
  permissionStatus?: 'granted' | 'denied' | 'undetermined';
  permissionAccuracy?: 'precise' | 'approximate' | 'unknown';
  fixKind?: 'fresh' | 'last_known';
  /** Manual correction only. The server computes `deviceFixDistanceM` from it and never stores it. */
  deviceFix?: { latitude: number; longitude: number };
};

/**
 * Builds the API location from a draft location with an explicit ALLOW-LIST: altitude, heading, speed or anything else a
 * (possibly legacy / tampered) persisted draft might carry never leaves the device (data minimisation, Phase 6 decision 4).
 *
 * Mirrors the cross-field rules the API enforces (400 otherwise), so a draft never produces an invalid request:
 * `fixKind` / `mockProvider` / `accuracyM` only with `device_gps`, `deviceFix` only with `manual`, `permissionAccuracy`
 * is `unknown` unless the permission is `granted`. Legacy drafts without `source` were always device GPS.
 */
export function buildLocationInput(loc: DraftLocation): ReportLocationInput {
  const source = loc.source ?? 'device_gps';
  const status = loc.permissionStatus;
  // device_gps without a granted permission cannot happen for a real fix; drop the contradicting claim instead of a 400.
  const statusOut = source === 'device_gps' && status !== undefined && status !== 'granted' ? undefined : status;
  const accuracyOut = loc.permissionAccuracy === undefined ? undefined : statusOut === 'granted' ? loc.permissionAccuracy : 'unknown';
  return {
    latitude: loc.latitude,
    longitude: loc.longitude,
    source,
    ...(source === 'device_gps' && loc.accuracyM !== undefined ? { accuracyM: loc.accuracyM } : {}),
    ...(loc.capturedAt ? { capturedAt: loc.capturedAt } : {}),
    ...(source === 'device_gps' && loc.mocked !== undefined ? { mockProvider: loc.mocked } : {}),
    ...(statusOut ? { permissionStatus: statusOut } : {}),
    ...(accuracyOut ? { permissionAccuracy: accuracyOut } : {}),
    ...(source === 'device_gps' && loc.fixKind ? { fixKind: loc.fixKind } : {}),
    ...(source === 'manual' && loc.deviceFix ? { deviceFix: { latitude: loc.deviceFix.latitude, longitude: loc.deviceFix.longitude } } : {}),
  };
}
