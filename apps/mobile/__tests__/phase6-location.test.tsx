/**
 * Phase 6 (TG-0030, TG-0034): location permission + precision, IANA time zone, X-Client-Time, manual correction on a map
 * that only talks to the LOCAL tile server, and the data-minimisation rule (no altitude / heading / speed).
 */
import { Image } from 'react-native';
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import * as Location from 'expo-location';
import * as FileSystem from 'expo-file-system';
import { LocationPickerModal, MIN_PICK_ZOOM } from '@/components/LocationPickerModal';
import { TileMap } from '@/components/TileMap';
import { createTileProvider, isLocalTileTemplate, isPrivateHost } from '@/features/location/mapProvider';
import { describePermission } from '@/features/location/permission';
import { project, roundCoordinate, unproject, visibleTiles } from '@/features/location/tileMath';
import { fileDraftStorage } from '@/features/report/draftStorage';
import { useDraftStore } from '@/features/report/draftStore';
import { captureLocation, manualLocation } from '@/features/report/location';
import { buildLocationInput } from '@/features/report/locationPayload';
import { submitDraft, type SubmissionDeps } from '@/features/report/submission';
import { deviceTimeZone, isoWithOffset } from '@/features/report/time';
import type { DraftLocation } from '@/features/report/types';
import { withClientTime } from '@/lib/clientTime';
import { DraftEditorScreen } from '@/screens/DraftEditorScreen';
import { renderWithProviders } from './test-utils';

const location = Location as jest.Mocked<typeof Location>;
const LOCAL = 'http://localhost:8090/tiles/{z}/{x}/{y}.png';
const provider = createTileProvider(LOCAL, { apiBaseUrl: 'http://localhost:8080' })!;

// ---- router + map provider doubles (for the editor screen) -------------------------------------
let mockParams: Record<string, string> = {};
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
  useLocalSearchParams: () => mockParams,
}));
let mockMapEnabled = true;
jest.mock('@/features/location/mapProvider', () => {
  const actual = jest.requireActual('@/features/location/mapProvider');
  return {
    ...actual,
    getMapProvider: () => (mockMapEnabled ? actual.createTileProvider('http://localhost:8090/tiles/{z}/{x}/{y}.png', { apiBaseUrl: 'http://localhost:8080' }) : null),
  };
});

const RULES = { code: 'illegal_parking', minEvidence: 1, maxEvidence: 5, allowedMediaKinds: ['photo', 'video'] as ('photo' | 'video')[], maxVideoSeconds: 60 };
const initialDrafts = useDraftStore.getState();

beforeEach(() => {
  jest.clearAllMocks();
  mockMapEnabled = true;
  useDraftStore.setState(initialDrafts, true);
  useDraftStore.getState().attach(fileDraftStorage);
});

// ================================================================== permission vocabulary
describe('describePermission (Expo -> API vocabulary, docs/location/gps-and-time.md §6.2)', () => {
  it.each([
    [{ status: 'granted', ios: { scope: 'whenInUse', accuracy: 'full' } }, { status: 'granted', accuracy: 'precise' }],
    [{ status: 'granted', ios: { scope: 'whenInUse', accuracy: 'reduced' } }, { status: 'granted', accuracy: 'approximate' }],
    [{ status: 'granted', android: { accuracy: 'fine' } }, { status: 'granted', accuracy: 'precise' }],
    [{ status: 'granted', android: { accuracy: 'coarse' } }, { status: 'granted', accuracy: 'approximate' }],
    [{ status: 'granted', android: { accuracy: 'none' } }, { status: 'granted', accuracy: 'unknown' }],
    [{ status: 'granted' }, { status: 'granted', accuracy: 'unknown' }],
    [{ status: 'denied', ios: { scope: 'none', accuracy: 'full' } }, { status: 'denied', accuracy: 'unknown' }],
    [{ status: 'undetermined' }, { status: 'undetermined', accuracy: 'unknown' }],
    [{ status: 'something-new' }, { status: 'undetermined', accuracy: 'unknown' }],
  ])('%j -> %j', (input, expected) => {
    expect(describePermission(input as never)).toEqual(expected);
  });
});

// ================================================================== capture (TG-0034 + minimisation)
describe('captureLocation', () => {
  it('reports permission, precision and fixKind=fresh; keeps source=device_gps', async () => {
    location.requestForegroundPermissionsAsync.mockResolvedValueOnce({ granted: true, canAskAgain: true, status: 'granted', ios: { scope: 'whenInUse', accuracy: 'reduced' } } as never);
    const res = await captureLocation();
    expect(res.status === 'ok' && res.location).toMatchObject({ source: 'device_gps', permissionStatus: 'granted', permissionAccuracy: 'approximate', fixKind: 'fresh' });
  });

  it('falls back to the last known position and says so (fixKind=last_known), never claiming a fresh fix', async () => {
    location.getCurrentPositionAsync.mockReturnValueOnce(new Promise(() => undefined) as never); // never resolves -> timeout
    location.getLastKnownPositionAsync.mockResolvedValueOnce({ coords: { latitude: 41.1, longitude: 29.1, accuracy: 30 }, timestamp: Date.parse('2026-12-01T06:00:00Z') } as never);
    const res = await captureLocation(5);
    expect(res.status === 'ok' && res.location).toMatchObject({ latitude: 41.1, longitude: 29.1, source: 'device_gps', fixKind: 'last_known', capturedAt: '2026-12-01T06:00:00.000Z' });
  });

  it('GPS unavailable: no coordinate is invented (status unavailable carries only the permission)', async () => {
    location.getCurrentPositionAsync.mockRejectedValueOnce(new Error('off'));
    const res = await captureLocation();
    expect(res).toEqual({ status: 'unavailable', permission: { status: 'granted', accuracy: 'unknown' } });
    expect(res).not.toHaveProperty('location');
  });

  it('keeps ONLY latitude/longitude/accuracy/time/mock flag: altitude, heading and speed are dropped', async () => {
    location.getCurrentPositionAsync.mockResolvedValueOnce({
      coords: { latitude: 41, longitude: 29, accuracy: 5, altitude: 123, altitudeAccuracy: 3, heading: 90, speed: 4 },
      timestamp: 0,
      mocked: false,
    } as never);
    const res = await captureLocation();
    const json = JSON.stringify(res);
    expect(json).not.toMatch(/altitude|heading|speed|course/i);
  });
});

// ================================================================== manual location + payload
describe('manualLocation + buildLocationInput', () => {
  const gps: DraftLocation = { latitude: 41, longitude: 29, accuracyM: 8, capturedAt: '2026-12-01T06:00:00.000Z', mocked: false, source: 'device_gps', permissionStatus: 'granted', permissionAccuracy: 'approximate', fixKind: 'fresh' };

  it('correcting a GPS fix: MANUAL with the device point as deviceFix; no accuracy / fix time / mock flag / fixKind', () => {
    const m = manualLocation({ latitude: 41.002, longitude: 29.003 }, gps);
    expect(m).toEqual({ latitude: 41.002, longitude: 29.003, source: 'manual', permissionStatus: 'granted', permissionAccuracy: 'approximate', deviceFix: { latitude: 41, longitude: 29 } });
    expect(buildLocationInput(m)).toEqual({
      latitude: 41.002,
      longitude: 29.003,
      source: 'manual',
      permissionStatus: 'granted',
      permissionAccuracy: 'approximate',
      deviceFix: { latitude: 41, longitude: 29 },
    });
  });

  it('re-correcting a manual point keeps the ORIGINAL device fix (not the earlier manual point)', () => {
    const first = manualLocation({ latitude: 41.002, longitude: 29.003 }, gps);
    const second = manualLocation({ latitude: 41.01, longitude: 29.01 }, first);
    expect(second.deviceFix).toEqual({ latitude: 41, longitude: 29 });
  });

  it('permission denied + map: MANUAL with denied/unknown and NO deviceFix', () => {
    const m = manualLocation({ latitude: 41.5, longitude: 29.5 }, null, { status: 'denied', accuracy: 'unknown' });
    expect(buildLocationInput(m)).toEqual({ latitude: 41.5, longitude: 29.5, source: 'manual', permissionStatus: 'denied', permissionAccuracy: 'unknown' });
  });

  it('device GPS payload carries permission, fixKind and accuracy, never deviceFix', () => {
    expect(buildLocationInput({ ...gps, deviceFix: { latitude: 1, longitude: 2 } })).toEqual({
      latitude: 41,
      longitude: 29,
      accuracyM: 8,
      source: 'device_gps',
      capturedAt: '2026-12-01T06:00:00.000Z',
      mockProvider: false,
      permissionStatus: 'granted',
      permissionAccuracy: 'approximate',
      fixKind: 'fresh',
    });
  });

  it('legacy drafts (no source / permission fields) keep the old payload shape', () => {
    expect(buildLocationInput({ latitude: 41, longitude: 29, accuracyM: 5, capturedAt: '2026-12-01T06:00:00.000Z' })).toEqual({
      latitude: 41,
      longitude: 29,
      accuracyM: 5,
      source: 'device_gps',
      capturedAt: '2026-12-01T06:00:00.000Z',
    });
  });

  it('never leaks altitude / heading / speed even if a persisted draft carries them', () => {
    const tampered = { ...gps, altitude: 100, heading: 10, speed: 3, course: 1, altitudeM: 5 } as unknown as DraftLocation;
    expect(JSON.stringify(buildLocationInput(tampered))).not.toMatch(/altitude|heading|speed|course/i);
  });

  it('avoids cross-field combinations the API rejects with 400', () => {
    // device_gps with a non-granted permission claim: the contradicting claim is dropped
    const odd = buildLocationInput({ ...gps, permissionStatus: 'denied', permissionAccuracy: 'precise' });
    expect(odd).not.toHaveProperty('permissionStatus');
    expect(odd.permissionAccuracy).toBe('unknown');
    // manual: fixKind is not allowed
    expect(buildLocationInput({ latitude: 1, longitude: 2, source: 'manual', fixKind: 'fresh' })).not.toHaveProperty('fixKind');
  });
});

// ================================================================== time zone + X-Client-Time
describe('deviceTimeZone', () => {
  it('accepts IANA names the runtime knows', () => {
    expect(deviceTimeZone(() => 'Europe/Istanbul')).toBe('Europe/Istanbul');
    expect(deviceTimeZone(() => 'America/Argentina/Buenos_Aires')).toBe('America/Argentina/Buenos_Aires');
    expect(deviceTimeZone(() => 'UTC')).toBe('UTC');
  });
  it('omits (never guesses) when unknown, malformed or throwing', () => {
    expect(deviceTimeZone(() => undefined)).toBeUndefined();
    expect(deviceTimeZone(() => '')).toBeUndefined();
    expect(deviceTimeZone(() => 'GMT+03:00')).toBeUndefined();
    expect(deviceTimeZone(() => 'Mars/Olympus_Mons')).toBeUndefined();
    expect(deviceTimeZone(() => 'x'.repeat(65))).toBeUndefined();
    expect(deviceTimeZone(() => { throw new Error('no Intl'); })).toBeUndefined();
  });
  it('reads the real runtime zone by default', () => {
    expect(deviceTimeZone()).toMatch(/^[A-Za-z]/);
  });
});

describe('withClientTime (X-Client-Time stamped at SEND time of every attempt)', () => {
  const root = 'http://localhost:8080/api/v1';
  it('adds the header to POST /reports only, fresh for each call, with the device offset', async () => {
    const base = jest.fn(async () => new Response('{}'));
    let t = Date.parse('2026-12-06T07:15:00Z');
    const f = withClientTime(base as unknown as typeof fetch, root, () => new Date(t));
    await f(`${root}/reports`, { method: 'POST', headers: { 'Idempotency-Key': 'k' } });
    t += 3 * 60 * 60 * 1000; // a retry hours later (offline draft)
    await f(`${root}/reports?x=1`, { method: 'POST', headers: {} });
    const [h1, h2] = base.mock.calls.map((c) => ((c as unknown as [string, RequestInit])[1].headers as Record<string, string>)['X-Client-Time']!);
    expect(h1).toMatch(/^2026-12-06T\d{2}:15:00\.000[+-]\d{2}:\d{2}$/);
    expect(h1!.length).toBeLessThanOrEqual(40);
    expect(Date.parse(h2!) - Date.parse(h1!)).toBe(3 * 60 * 60 * 1000);
    expect(((base.mock.calls[0] as unknown as [string, RequestInit])[1].headers as Record<string, string>)['Idempotency-Key']).toBe('k'); // other headers kept
  });
  it('leaves every other call untouched', async () => {
    const base = jest.fn(async () => new Response('{}'));
    const f = withClientTime(base as unknown as typeof fetch, root);
    await f(`${root}/reports`);
    await f(`${root}/reports/abc/submit`, { method: 'POST' });
    await f(`${root}/reports/abc/evidence`, { method: 'POST' });
    await f(`${root}/categories`, { method: 'POST' });
    for (const c of base.mock.calls) expect(((c as unknown as [string, RequestInit?])[1]?.headers ?? {}) as object).not.toHaveProperty('X-Client-Time');
  });
  it('isoWithOffset output is accepted as offset-ISO (sanity for the header format)', () => {
    expect(isoWithOffset(new Date('2026-12-06T07:15:00Z'), 180)).toBe('2026-12-06T10:15:00.000+03:00');
  });
});

// ================================================================== what POST /reports carries
describe('create request body', () => {
  const fs = (FileSystem as unknown as { __fs: { files: Map<string, Uint8Array> } }).__fs;
  it('sends deviceTimezone, permission, fixKind and (for a manual point) deviceFix; no altitude / heading', async () => {
    const s = useDraftStore.getState();
    const d = await s.createDraft({ ownerSub: 'kc-1', category: 'illegal_parking', categoryLabel: 'Yanlış Park', rules: RULES });
    fs.files.set('file:///cache/p6.jpg', new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]));
    await s.addEvidence(d.id, [{ uri: 'file:///cache/p6.jpg', kind: 'photo', mimeType: 'image/jpeg', source: 'camera', capturedAt: new Date().toISOString() }]);
    await s.setLocation(d.id, manualLocation({ latitude: 41.002, longitude: 29.003 }, { latitude: 41, longitude: 29, accuracyM: 9, capturedAt: new Date().toISOString(), source: 'device_gps', permissionStatus: 'granted', permissionAccuracy: 'approximate', fixKind: 'last_known' }));
    const createReport = jest.fn(async () => {
      throw new Error('stop after create');
    });
    const deps = { api: { createReport }, persist: async (id: string, sub: never, ev: never) => useDraftStore.getState().setSubmission(id, sub, ev), fileExists: () => true, newIdempotencyKey: () => 'key-1' } as unknown as SubmissionDeps;
    await expect(submitDraft(useDraftStore.getState().drafts[d.id]!, deps)).rejects.toBeDefined();
    const [input] = createReport.mock.calls[0] as unknown as [{ location: Record<string, unknown>; deviceTimezone?: string }];
    expect(input.deviceTimezone).toBe(deviceTimeZone());
    expect(input.location).toEqual({
      latitude: 41.002,
      longitude: 29.003,
      source: 'manual',
      permissionStatus: 'granted',
      permissionAccuracy: 'approximate',
      deviceFix: { latitude: 41, longitude: 29 },
    });
    expect(JSON.stringify(input)).not.toMatch(/altitude|heading|speed|course/i);
  });
});

// ================================================================== local tiles only
describe('map: only the local tile server is ever requested', () => {
  it.each([
    ['http://localhost:8090/tiles/{z}/{x}/{y}.png', true],
    ['http://127.0.0.1:8090/{z}/{x}/{y}.png', true],
    ['http://10.0.2.2:8090/{z}/{x}/{y}.png', true],
    ['http://192.168.1.20/{z}/{x}/{y}.png', true],
    ['http://172.20.0.5/{z}/{x}/{y}.png', true],
    ['http://tiles.trafikgozu.local/{z}/{x}/{y}.png', true],
    ['https://tile.openstreetmap.org/{z}/{x}/{y}.png', false],
    ['https://a.tile.openstreetmap.org/{z}/{x}/{y}.png', false],
    ['http://172.32.0.1/{z}/{x}/{y}.png', false], // outside RFC 1918
    ['http://localhost.evil.com/{z}/{x}/{y}.png', false],
    ['http://user:pw@localhost/{z}/{x}/{y}.png', false],
    ['http://localhost:8090/tiles.png', false], // no {z}/{x}/{y}
    ['ftp://localhost/{z}/{x}/{y}.png', false],
    ['//localhost/{z}/{x}/{y}.png', false],
  ])('%s -> %s', (tpl, ok) => {
    expect(isLocalTileTemplate(tpl, 'http://localhost:8080')).toBe(ok);
  });

  it('the API host itself is allowed (tiles served by the same organisation), another public host is not', () => {
    expect(isLocalTileTemplate('https://api.example.org/tiles/{z}/{x}/{y}.png', 'https://api.example.org')).toBe(true);
    expect(isLocalTileTemplate('https://cdn.example.org/tiles/{z}/{x}/{y}.png', 'https://api.example.org')).toBe(false);
  });

  it('isPrivateHost basics', () => {
    expect(isPrivateHost('8.8.8.8')).toBe(false);
    expect(isPrivateHost('LOCALHOST')).toBe(true);
  });

  it('createTileProvider refuses public servers and an unset template (no map instead of a leak)', () => {
    expect(createTileProvider('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { apiBaseUrl: 'http://localhost:8080' })).toBeNull();
    expect(createTileProvider(undefined)).toBeNull();
    expect(provider.tileUrl(16, 36000, 24000)).toBe('http://localhost:8090/tiles/16/36000/24000.png');
  });

  it('every tile the map renders points to the local server; no fetch is made by the map code', async () => {
    const fetchSpy = jest.spyOn(globalThis, 'fetch');
    await renderWithProviders(<TileMap provider={provider} center={{ latitude: 41.0082, longitude: 28.9784 }} zoom={16} onCenterChange={() => undefined} testID="m" />);
    await act(async () => {
      fireEvent(screen.getByTestId('m'), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 600 } } });
    });
    const tiles = screen.getAllByTestId('map-tile');
    expect(tiles.length).toBeGreaterThan(6);
    for (const t of tiles) expect((t.props.source as { uri: string }).uri).toMatch(/^http:\/\/localhost:8090\/tiles\/16\/\d+\/\d+\.png$/);
    expect(screen.getByTestId('map-attribution')).toHaveTextContent(/OpenStreetMap/);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});

describe('tile math', () => {
  it('project/unproject round-trips and tiles wrap around the antimeridian', () => {
    const p = { latitude: 41.0082, longitude: 28.9784 };
    const back = unproject(project(p, 17), 17);
    expect(back.latitude).toBeCloseTo(p.latitude, 6);
    expect(back.longitude).toBeCloseTo(p.longitude, 6);
    const edge = visibleTiles({ latitude: 0, longitude: 179.99 }, 3, 800, 300);
    expect(edge.every((t) => t.x >= 0 && t.x < 8)).toBe(true);
    expect(visibleTiles({ latitude: 0, longitude: 0 }, 3, 0, 0)).toEqual([]);
    expect(roundCoordinate(41.123456789)).toBe(41.123457);
  });
});

// ================================================================== picker
describe('LocationPickerModal', () => {
  it('without a pre-selected point it opens on an overview; confirming is impossible until zoomed in (no invented coordinate)', async () => {
    const onConfirm = jest.fn();
    await renderWithProviders(<LocationPickerModal visible provider={provider} initial={null} onConfirm={onConfirm} onClose={() => undefined} />);
    expect(screen.getByTestId('picker-confirm')).toBeDisabled();
    await fireEvent.press(screen.getByTestId('picker-confirm'));
    expect(onConfirm).not.toHaveBeenCalled();
    for (let i = 0; i < MIN_PICK_ZOOM - 5; i++) await fireEvent.press(screen.getByTestId('zoom-in'));
    expect(screen.getByTestId('picker-confirm')).toBeEnabled();
  });

  it('starting from the device point, fine adjustment moves the pin and confirm returns a rounded coordinate', async () => {
    const onConfirm = jest.fn();
    await renderWithProviders(<LocationPickerModal visible provider={provider} initial={{ latitude: 41.0082, longitude: 28.9784 }} onConfirm={onConfirm} onClose={() => undefined} />);
    await fireEvent.press(screen.getByTestId('nudge-n'));
    await fireEvent.press(screen.getByTestId('picker-confirm'));
    const [pt] = onConfirm.mock.calls[0] as [{ latitude: number; longitude: number }];
    expect(pt.latitude).toBeGreaterThan(41.0082); // moved north
    expect(pt.longitude).toBeCloseTo(28.9784, 5);
    expect(String(pt.latitude).split('.')[1]!.length).toBeLessThanOrEqual(6);
  });

  it('with no local tile server it explains and loads no tile at all', async () => {
    await renderWithProviders(<LocationPickerModal visible provider={null} initial={null} onConfirm={() => undefined} onClose={() => undefined} />);
    expect(screen.getByTestId('picker-no-map')).toBeOnTheScreen();
    expect(screen.queryAllByTestId('map-tile')).toHaveLength(0);
    expect(screen.queryByTestId('picker-confirm')).toBeNull();
  });
});

// ================================================================== editor flows
async function emptyDraft() {
  const d = await useDraftStore.getState().createDraft({ ownerSub: 'kc-1', category: 'illegal_parking', categoryLabel: 'Yanlış Park', rules: RULES });
  mockParams = { id: d.id };
  return d;
}
const locationOf = (id: string) => useDraftStore.getState().drafts[id]!.location;

describe('draft editor: permission and manual correction flows', () => {
  it('permission denied: explained, location stays EMPTY, map selection stores MANUAL with denied/unknown and no deviceFix', async () => {
    location.requestForegroundPermissionsAsync.mockResolvedValueOnce({ granted: false, canAskAgain: true, status: 'denied' } as never);
    const d = await emptyDraft();
    await renderWithProviders(<DraftEditorScreen />);
    expect(await screen.findByTestId('location-notice')).toHaveTextContent(/haritadan seçin/);
    expect(locationOf(d.id)).toBeNull();

    await fireEvent.press(screen.getByTestId('pick-on-map'));
    for (let i = 0; i < MIN_PICK_ZOOM - 5; i++) await fireEvent.press(screen.getByTestId('zoom-in'));
    await fireEvent.press(screen.getByTestId('picker-confirm'));
    await waitFor(() => expect(locationOf(d.id)?.source).toBe('manual'));
    const loc = locationOf(d.id)!;
    expect(loc).toMatchObject({ source: 'manual', permissionStatus: 'denied', permissionAccuracy: 'unknown' });
    expect(loc).not.toHaveProperty('deviceFix');
    expect(await screen.findByTestId('location-hint')).toHaveTextContent(/siz seçtiniz/);
  });

  it('approximate permission: explained; correcting on the map stores MANUAL with the device fix as deviceFix', async () => {
    location.requestForegroundPermissionsAsync.mockResolvedValueOnce({ granted: true, canAskAgain: true, status: 'granted', ios: { scope: 'whenInUse', accuracy: 'reduced' } } as never);
    const d = await emptyDraft();
    await renderWithProviders(<DraftEditorScreen />);
    expect(await screen.findByTestId('location-hint')).toHaveTextContent(/Yaklaşık konum izni/);
    expect(locationOf(d.id)).toMatchObject({ source: 'device_gps', permissionAccuracy: 'approximate', fixKind: 'fresh' });

    await fireEvent.press(screen.getByTestId('pick-on-map'));
    await fireEvent.press(screen.getByTestId('nudge-e'));
    await fireEvent.press(screen.getByTestId('picker-confirm'));
    await waitFor(() => expect(locationOf(d.id)?.source).toBe('manual'));
    expect(locationOf(d.id)).toMatchObject({ permissionStatus: 'granted', permissionAccuracy: 'approximate', deviceFix: { latitude: 41.0082, longitude: 28.9784 } });
    expect(locationOf(d.id)!.longitude).toBeGreaterThan(28.9784);
  });

  it('GPS unavailable: nothing is stored, the user is offered the map', async () => {
    location.getCurrentPositionAsync.mockRejectedValueOnce(new Error('off'));
    const d = await emptyDraft();
    await renderWithProviders(<DraftEditorScreen />);
    expect(await screen.findByTestId('location-notice')).toHaveTextContent(/Konum alınamadı/);
    expect(locationOf(d.id)).toBeNull();
    expect(screen.getByTestId('pick-on-map')).toHaveTextContent(/Haritadan seç/);
  });

  it('last known position: the user is told it may be old', async () => {
    location.getCurrentPositionAsync.mockReturnValueOnce(new Promise(() => undefined) as never);
    location.getLastKnownPositionAsync.mockResolvedValueOnce({ coords: { latitude: 41.1, longitude: 29.1, accuracy: 20 }, timestamp: Date.now() } as never);
    jest.useFakeTimers();
    const d = await emptyDraft();
    await renderWithProviders(<DraftEditorScreen />);
    await act(async () => {
      jest.advanceTimersByTime(16_000);
    });
    jest.useRealTimers();
    await waitFor(() => expect(locationOf(d.id)?.fixKind).toBe('last_known'));
    expect(await screen.findByTestId('location-hint')).toHaveTextContent(/son bilinen konum/);
  });

  it('without a local tile server no map button is shown (and the notice does not promise one)', async () => {
    mockMapEnabled = false;
    location.requestForegroundPermissionsAsync.mockResolvedValueOnce({ granted: false, canAskAgain: true, status: 'denied' } as never);
    await emptyDraft();
    await renderWithProviders(<DraftEditorScreen />);
    expect(await screen.findByTestId('location-notice')).not.toHaveTextContent(/haritadan/);
    expect(screen.queryByTestId('pick-on-map')).toBeNull();
  });

  it('touch targets and labels: map controls are buttons with labels', async () => {
    await emptyDraft();
    await renderWithProviders(<DraftEditorScreen />);
    await waitFor(() => expect(screen.getByTestId('pick-on-map')).toBeOnTheScreen());
    await fireEvent.press(screen.getByTestId('pick-on-map'));
    for (const id of ['zoom-in', 'zoom-out', 'nudge-n', 'nudge-s', 'nudge-e', 'nudge-w', 'picker-confirm', 'picker-close']) {
      expect(screen.getByTestId(id).props.accessibilityRole).toBe('button');
      expect(screen.getByTestId(id).props.accessibilityLabel).toBeTruthy();
    }
    expect(Image).toBeDefined();
  });
});
