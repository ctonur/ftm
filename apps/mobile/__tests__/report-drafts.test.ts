/**
 * Drafts, media import, MIME helpers and location – running the REAL draftStorage code
 * against the in-memory expo-file-system double (jest.setup.ts).
 */
import { createHash } from 'node:crypto';
import * as FileSystem from 'expo-file-system';
import * as Location from 'expo-location';
import { fileDraftStorage } from '@/features/report/draftStorage';
import { selectDraftsOf, useDraftStore } from '@/features/report/draftStore';
import { captureLocation } from '@/features/report/location';
import { mimeTypeFor } from '@/features/report/media';
import type { PickedMedia } from '@/features/report/types';

const fs = (FileSystem as unknown as { __fs: { files: Map<string, Uint8Array> } }).__fs;
const location = Location as jest.Mocked<typeof Location>;

const RULES = { code: 'illegal_parking', minEvidence: 1, maxEvidence: 5, allowedMediaKinds: ['photo', 'video'] as ('photo' | 'video')[], maxVideoSeconds: 60 };
const initial = useDraftStore.getState();

/** Places a fake "original" file (with an EXIF marker) where the camera would. */
function originalFile(name: string, marker = name): { uri: string; bytes: Uint8Array; sha256: string } {
  const bytes = new TextEncoder().encode(`\xff\xd8 Exif\0\0 Make=${marker} DateTimeOriginal=2026:11:30 09:15:00 …pixels…`);
  const uri = `file:///cache/camera/${name}`;
  fs.files.set(uri, bytes);
  return { uri, bytes, sha256: createHash('sha256').update(bytes).digest('hex') };
}

const photo = (uri: string, extra: Partial<PickedMedia> = {}): PickedMedia => ({
  uri,
  kind: 'photo',
  mimeType: 'image/jpeg',
  source: 'camera',
  capturedAt: '2026-11-30T09:15:00.000+03:00',
  ...extra,
});

beforeEach(() => {
  useDraftStore.setState(initial, true);
  useDraftStore.getState().attach(fileDraftStorage);
  jest.clearAllMocks();
});

async function newDraft(ownerSub = 'kc-user-1') {
  return useDraftStore.getState().createDraft({ ownerSub, category: 'illegal_parking', categoryLabel: 'Yanlış Park', rules: RULES });
}

// ---------------------------------------------------------------------------
describe('draft saving & restoration (application restart)', () => {
  it('persists every change to the device and restores it in a fresh app session', async () => {
    const d = await newDraft();
    const src = originalFile('a.jpg');
    await useDraftStore.getState().addEvidence(d.id, [photo(src.uri)]);
    await useDraftStore.getState().setDescription(d.id, 'Kaldırıma park etmiş');
    await useDraftStore.getState().setLocation(d.id, { latitude: 41.01, longitude: 28.97, accuracyM: 5, capturedAt: '2026-11-30T06:16:00.000Z' });

    // "Restart": wipe in-memory state, hydrate from storage.
    useDraftStore.setState(initial, true);
    useDraftStore.getState().attach(fileDraftStorage);
    expect(useDraftStore.getState().drafts).toEqual({});
    await useDraftStore.getState().hydrate();

    const restored = useDraftStore.getState().drafts[d.id]!;
    expect(restored).toMatchObject({
      category: 'illegal_parking',
      categoryLabel: 'Yanlış Park',
      description: 'Kaldırıma park etmiş',
      location: { latitude: 41.01, longitude: 28.97 },
      evidence: [{ kind: 'photo', sha256: src.sha256, sizeBytes: src.bytes.length }],
    });
    expect(fs.files.has(restored.evidence[0]!.uri)).toBe(true); // media copy survives too
  });

  it('closed gallery path: legacy gallery evidence is purged on restart; camera evidence and submitting drafts are kept', async () => {
    const d = await newDraft();
    const cam = originalFile('cam.jpg', 'cam');
    const legacy = originalFile('legacy.jpg', 'legacy');
    await useDraftStore.getState().addEvidence(d.id, [photo(cam.uri), photo(legacy.uri)]);
    // Simulate a draft written by an older app version: the 2nd item came from the gallery.
    const stored = useDraftStore.getState().drafts[d.id]!;
    const legacyUri = stored.evidence[1]!.uri;
    await fileDraftStorage.save({ ...stored, evidence: [stored.evidence[0]!, { ...stored.evidence[1]!, source: 'gallery' as never }] });
    const submitting = await newDraft('kc-user-2');
    await useDraftStore.getState().addEvidence(submitting.id, [photo(originalFile('s.jpg', 's').uri)]);
    const sub = useDraftStore.getState().drafts[submitting.id]!;
    await fileDraftStorage.save({
      ...sub,
      evidence: [{ ...sub.evidence[0]!, source: 'gallery' as never }],
      submission: { idempotencyKey: 'k', phase: 'uploading', serverReportId: 's', updatedAt: 'x' },
    });

    useDraftStore.setState(initial, true);
    useDraftStore.getState().attach(fileDraftStorage);
    await useDraftStore.getState().hydrate();

    const restored = useDraftStore.getState().drafts[d.id]!;
    expect(restored.evidence.map((e) => e.source)).toEqual(['camera']);
    expect(fs.files.has(legacyUri)).toBe(false); // the on-device copy is deleted as well
    expect(fs.files.has(restored.evidence[0]!.uri)).toBe(true);
    expect(useDraftStore.getState().drafts[submitting.id]!.evidence).toHaveLength(1); // mid-submission draft untouched
  });

  it('a corrupt draft record does not break restoration of the others', async () => {
    const good = await newDraft();
    fs.files.set('file:///document/report-drafts/00000000-0000-4000-8000-000000000000/draft.json', new TextEncoder().encode('{ not json'));
    useDraftStore.setState(initial, true);
    useDraftStore.getState().attach(fileDraftStorage);
    await useDraftStore.getState().hydrate();
    expect(Object.keys(useDraftStore.getState().drafts)).toEqual([good.id]);
  });

  it('drafts are scoped to their owner', async () => {
    const mine = await newDraft('me');
    await newDraft('someone-else');
    expect(selectDraftsOf(useDraftStore.getState().drafts, 'me').map((d) => d.id)).toEqual([mine.id]);
    expect(selectDraftsOf(useDraftStore.getState().drafts, undefined)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
describe('evidence import – original preserved', () => {
  it('copies the original byte-for-byte (EXIF untouched) and hashes the copy', async () => {
    const d = await newDraft();
    const src = originalFile('exif.jpg', 'TG-TestCam');
    await useDraftStore.getState().addEvidence(d.id, [photo(src.uri)]);
    const ev = useDraftStore.getState().drafts[d.id]!.evidence[0]!;
    const copy = fs.files.get(ev.uri)!;
    expect(ev.uri).toMatch(new RegExp(`^file:///document/report-drafts/${d.id}/[0-9a-f-]{36}\\.jpg$`));
    expect(Buffer.from(copy).equals(Buffer.from(src.bytes))).toBe(true);
    expect(new TextDecoder().decode(copy)).toContain('Make=TG-TestCam');
    expect(ev.sha256).toBe(src.sha256);
    expect(fs.files.has(src.uri)).toBe(true); // the source is not moved or modified
  });

  it('multiple evidence: adds several items, ignores duplicates and enforces the category maximum', async () => {
    const d = await newDraft();
    const files = ['1.jpg', '2.jpg', '3.jpg', '4.jpg', '5.jpg', '6.jpg'].map((n) => originalFile(n));
    const res = await useDraftStore.getState().addEvidence(d.id, [photo(files[0]!.uri), photo(files[0]!.uri), ...files.slice(1).map((f) => photo(f.uri))]);
    const draft = useDraftStore.getState().drafts[d.id]!;
    expect(draft.evidence).toHaveLength(5); // maxEvidence
    expect(new Set(draft.evidence.map((e) => e.sha256)).size).toBe(5);
    expect(res).toEqual({ added: 5, skipped: 2 }); // 1 duplicate (same file, no slot used) + 1 over the limit
  });

  it('removing evidence deletes the local copy', async () => {
    const d = await newDraft();
    await useDraftStore.getState().addEvidence(d.id, [photo(originalFile('r.jpg').uri)]);
    const ev = useDraftStore.getState().drafts[d.id]!.evidence[0]!;
    await useDraftStore.getState().removeEvidence(d.id, ev.id);
    expect(useDraftStore.getState().drafts[d.id]!.evidence).toEqual([]);
    expect(fs.files.has(ev.uri)).toBe(false);
  });

  it('cancellation removes the draft and all its media from the device', async () => {
    const d = await newDraft();
    await useDraftStore.getState().addEvidence(d.id, [photo(originalFile('c.jpg').uri)]);
    await useDraftStore.getState().discard(d.id);
    expect(useDraftStore.getState().drafts[d.id]).toBeUndefined();
    expect([...fs.files.keys()].some((k) => k.includes(d.id))).toBe(false);
  });

  it('once a server draft exists the description and location are locked, but evidence stays editable until submitted', async () => {
    const d = await newDraft();
    await useDraftStore.getState().setSubmission(d.id, { idempotencyKey: 'k', phase: 'uploading', serverReportId: 's', updatedAt: 'x' }); // e.g. app was killed mid-upload
    await useDraftStore.getState().setDescription(d.id, 'changed');
    expect(useDraftStore.getState().drafts[d.id]!.description).not.toBe('changed');
    await expect(useDraftStore.getState().addEvidence(d.id, [photo(originalFile('replacement.jpg').uri)])).resolves.toMatchObject({ added: 1 });
  });

  it('evidence is locked once the report was submitted', async () => {
    const d = await newDraft();
    await useDraftStore.getState().setSubmission(d.id, { idempotencyKey: 'k', phase: 'submitted', serverReportId: 's', trackingCode: 'TG-2026-000001', updatedAt: 'x' });
    await expect(useDraftStore.getState().addEvidence(d.id, [photo(originalFile('late.jpg').uri)])).rejects.toThrow(/being submitted/);
  });
});

// ---------------------------------------------------------------------------
describe('MIME helpers', () => {
  it('derives MIME types from declared type or extension', () => {
    expect(mimeTypeFor('file:///x.MOV')).toBe('video/quicktime');
    expect(mimeTypeFor('file:///x', 'image/jpeg')).toBe('image/jpeg');
    expect(mimeTypeFor('file:///x.gif', 'image/gif')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
describe('location', () => {
  it('captures coordinates and accuracy WITHOUT reverse geocoding (no coordinates sent to Google/Apple)', async () => {
    const res = await captureLocation();
    expect(res).toEqual({
      status: 'ok',
      location: {
        latitude: 41.0082,
        longitude: 28.9784,
        accuracyM: 6.5,
        capturedAt: '2026-11-30T08:00:00.000Z',
        mocked: false,
        source: 'device_gps',
        permissionStatus: 'granted',
        permissionAccuracy: 'unknown', // the test double reports no platform detail
        fixKind: 'fresh',
      },
    });
    // `mocked: false` is kept: Android says the fix is NOT from a mock provider. (iOS reports nothing → the field is absent = unknown.)
    expect(location.getCurrentPositionAsync).toHaveBeenCalledWith({ accuracy: Location.Accuracy.High });
    expect(location.reverseGeocodeAsync).not.toHaveBeenCalled();
  });

  it('denied permission → denied (with canAskAgain)', async () => {
    location.requestForegroundPermissionsAsync.mockResolvedValueOnce({ granted: false, canAskAgain: false, status: 'denied' } as never);
    expect(await captureLocation()).toEqual({ status: 'denied', canAskAgain: false, permission: { status: 'denied', accuracy: 'unknown' } });
  });

  it('flags mock-location providers', async () => {
    location.getCurrentPositionAsync.mockResolvedValueOnce({ coords: { latitude: 1, longitude: 2, accuracy: null }, timestamp: 0, mocked: true } as never);
    const res = await captureLocation();
    expect(res.status === 'ok' && res.location.mocked).toBe(true);
  });

  it('no fix available → unavailable', async () => {
    location.getCurrentPositionAsync.mockRejectedValueOnce(new Error('Location services off'));
    expect(await captureLocation()).toEqual({ status: 'unavailable', permission: { status: 'granted', accuracy: 'unknown' } });
  });
});
