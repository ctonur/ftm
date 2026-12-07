import type { LocationPermissionResponse } from 'expo-location';

/** Foreground location permission as reported to the API (`permissionStatus`). */
export type PermissionStatus = 'granted' | 'denied' | 'undetermined';
/** Precise / approximate authorization as reported to the API (`permissionAccuracy`). */
export type PermissionAccuracy = 'precise' | 'approximate' | 'unknown';

export interface PermissionInfo {
  status: PermissionStatus;
  accuracy: PermissionAccuracy;
}

const STATUSES: readonly string[] = ['granted', 'denied', 'undetermined'];

/**
 * Maps an Expo `LocationPermissionResponse` to the API vocabulary (docs/location/gps-and-time.md §6.2).
 *
 * - iOS 14+: `ios.accuracy` `full` -> precise, `reduced` -> approximate.
 * - Android: `android.accuracy` `fine` -> precise, `coarse` -> approximate, `none` -> unknown.
 * - No platform detail (older OS, web, test doubles) -> unknown. Accuracy is only meaningful when the permission is
 *   granted; otherwise it is always `unknown` (the API rejects anything else).
 *
 * @param response Result of `requestForegroundPermissionsAsync()` / `getForegroundPermissionsAsync()`.
 */
export function describePermission(response: Pick<LocationPermissionResponse, 'status' | 'ios' | 'android'>): PermissionInfo {
  const status: PermissionStatus = STATUSES.includes(response.status) ? (response.status as PermissionStatus) : 'undetermined';
  if (status !== 'granted') return { status, accuracy: 'unknown' };
  const ios = response.ios?.accuracy;
  if (ios === 'full') return { status, accuracy: 'precise' };
  if (ios === 'reduced') return { status, accuracy: 'approximate' };
  const android = response.android?.accuracy;
  if (android === 'fine') return { status, accuracy: 'precise' };
  if (android === 'coarse') return { status, accuracy: 'approximate' };
  return { status, accuracy: 'unknown' };
}
