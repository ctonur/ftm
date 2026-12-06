import * as Location from 'expo-location';
import type { DraftLocation } from './types';

export type LocationResult =
  | { status: 'ok'; location: DraftLocation }
  | { status: 'denied'; canAskAgain: boolean }
  | { status: 'unavailable' };

/**
 * Captures the device position (foreground permission only, high accuracy).
 *
 * Privacy: NO reverse geocoding. The platform geocoders send coordinates to Google (Android) or
 * Apple (iOS) servers, which conflicts with the on-premise / KVKK principles (ADR-0003, ADR-0010).
 * An on-prem geocoder can label locations server-side later.
 */
export async function captureLocation(timeoutMs = 15_000): Promise<LocationResult> {
  const perm = await Location.requestForegroundPermissionsAsync();
  if (!perm.granted) return { status: 'denied', canAskAgain: perm.canAskAgain };

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const pos = await Promise.race([
      Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High }),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
      }),
    ]).finally(() => clearTimeout(timer)); // never leave the timeout pending after a fix arrived
    const fix = pos ?? (await Location.getLastKnownPositionAsync({ maxAge: 2 * 60_000, requiredAccuracy: 100 }));
    if (!fix) return { status: 'unavailable' };
    return {
      status: 'ok',
      location: {
        latitude: fix.coords.latitude,
        longitude: fix.coords.longitude,
        ...(fix.coords.accuracy !== null ? { accuracyM: Math.round(fix.coords.accuracy * 100) / 100 } : {}),
        capturedAt: new Date(fix.timestamp).toISOString(),
        ...(typeof fix.mocked === 'boolean' ? { mocked: fix.mocked } : {}), // Android only; absent = the platform cannot tell
      },
    };
  } catch {
    return { status: 'unavailable' };
  }
}
