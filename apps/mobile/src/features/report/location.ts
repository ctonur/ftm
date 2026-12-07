import * as Location from 'expo-location';
import { describePermission, type PermissionInfo } from '@/features/location/permission';
import type { DraftLocation } from './types';

export type LocationResult =
  | { status: 'ok'; location: DraftLocation }
  /** The user refused (or the OS blocks) location. `permission` is what gets reported with a manually chosen point. */
  | { status: 'denied'; canAskAgain: boolean; permission: PermissionInfo }
  /** Permission granted but no fix (GPS off, indoors, timeout). NEVER filled with a made-up coordinate. */
  | { status: 'unavailable'; permission: PermissionInfo };

/**
 * Captures the device position (foreground permission only, high accuracy).
 *
 * Reported with the fix (docs/location/gps-and-time.md §6.2): the permission state and precise/approximate
 * authorization, and `fixKind` (`fresh` vs the OS's cached `last_known` position, TG-0034). `source` stays `device_gps`.
 * Only latitude, longitude, accuracy, fix time and the mock flag are kept: altitude, heading and speed are deliberately
 * NOT read from the result (data minimisation, Phase 6 decision 4).
 *
 * Privacy: NO reverse geocoding. The platform geocoders send coordinates to Google (Android) or
 * Apple (iOS) servers, which conflicts with the on-premise / KVKK principles (ADR-0003, ADR-0010).
 * An on-prem geocoder can label locations server-side later.
 */
export async function captureLocation(timeoutMs = 15_000): Promise<LocationResult> {
  const perm = await Location.requestForegroundPermissionsAsync();
  const permission = describePermission(perm);
  if (!perm.granted) return { status: 'denied', canAskAgain: perm.canAskAgain, permission };

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const fresh = await Promise.race([
      Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High }),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
      }),
    ]).finally(() => clearTimeout(timer)); // never leave the timeout pending after a fix arrived
    const fix = fresh ?? (await Location.getLastKnownPositionAsync({ maxAge: 2 * 60_000, requiredAccuracy: 100 }));
    if (!fix) return { status: 'unavailable', permission };
    return {
      status: 'ok',
      location: {
        latitude: fix.coords.latitude,
        longitude: fix.coords.longitude,
        ...(fix.coords.accuracy !== null ? { accuracyM: Math.round(fix.coords.accuracy * 100) / 100 } : {}),
        capturedAt: new Date(fix.timestamp).toISOString(),
        ...(typeof fix.mocked === 'boolean' ? { mocked: fix.mocked } : {}), // Android only; absent = the platform cannot tell
        source: 'device_gps',
        permissionStatus: permission.status,
        permissionAccuracy: permission.accuracy,
        fixKind: fresh ? 'fresh' : 'last_known',
      },
    };
  } catch {
    return { status: 'unavailable', permission };
  }
}

/**
 * Builds a manually chosen location (map pin). No accuracy, no fix time, no mock flag: a chosen point is a claim, not a
 * measurement. The device's own point (if any) rides along as `deviceFix` so the server can compute the distance
 * ("claim vs measurement"); it is never stored there.
 *
 * @param point Chosen coordinate.
 * @param previous Location currently in the draft (device fix or an earlier manual choice).
 * @param permission Permission state of this session; falls back to what `previous` recorded.
 */
export function manualLocation(
  point: { latitude: number; longitude: number },
  previous: DraftLocation | null,
  permission?: PermissionInfo,
): DraftLocation {
  const deviceFix = previous ? (previous.source === 'manual' ? previous.deviceFix : { latitude: previous.latitude, longitude: previous.longitude }) : undefined;
  const status = permission?.status ?? previous?.permissionStatus;
  const accuracy = permission?.accuracy ?? previous?.permissionAccuracy;
  return {
    latitude: point.latitude,
    longitude: point.longitude,
    source: 'manual',
    ...(status ? { permissionStatus: status } : {}),
    ...(accuracy ? { permissionAccuracy: accuracy } : {}),
    ...(deviceFix ? { deviceFix } : {}),
  };
}
