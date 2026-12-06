/**
 * Drafts, media import, gallery, EXIF time and location – running the REAL draftStorage code
 * against the in-memory expo-file-system double (jest.setup.ts).
 */
import { createHash } from 'node:crypto';
import * as FileSystem from 'expo-file-system';
import * as ImagePicker from 'expo-image-picker';
import * as Location from 'expo-location';
import { fileDraftStorage } from '@/features/report/draftStorage';
import { selectDraftsOf, useDraftStore } from '@/features/report/draftStore';
import { captureLocation } from '@/features/report/location';
import { exifDateToIso, mimeTypeFor, pickFromGallery } from '@/features/report/media';
import type { PickedMedia } from '@/features/report/types';

const fs = (FileSystem as unknown as { __fs: { files: Map<string, Uint8Array> } }).__fs;
const picker = ImagePicker as jest.Mocked<typeof ImagePicker>;
const location = Location as jest.Mocked<typeof Location>;

const RULES = { code: 'illegal_parking', minEvidence: 1, maxEvidence: 5, allowedMediaKinds: ['photo', 'video'] as ('photo' | 'video')[], maxVideoSeconds: 60 };
const initial = useDraftStore.getState();

/** Places a fake "original" file (with an EXIF marker) where the camera/picker would. */
function originalFile(name: string, marker = name): { uri: string; bytes: Uint8Array; sha256: string } {
  const bytes = new TextEncoder().encode(`\xff\xd8 Exif\0\0 Make=${marker} DateTimeOriginal=2026:11:30 09:15:00 …pixels…`);
  const uri = `file:///cache/picker/${name}`;
  fs.files.set(uri, bytes);
  return { uri, bytes, sha256: createHash('sha256').update(bytes).digest('hex') };
}

const photo = (uri: string, extra: Partial<PickedMedia> = {}): PickedMedia => ({
  uri,
  kind: 'photo',
  mimeType: 'image/jpeg',
  source: 'gallery',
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
describe('gallery access', () => {
  it('denied permission → reports denial (and whether the OS will ask again)', async () => {
    picker.requestMediaLibraryPermissionsAsync.mockResolvedValueOnce({ granted: false, canAskAgain: false, status: 'denied' } as never);
    expect(await pickFromGallery(5)).toEqual({ status: 'denied', canAskAgain: false });
    expect(picker.launchImageLibraryAsync).not.toHaveBeenCalled();
  });

  it('opens the picker with original-preserving options and multiple selection', async () => {
    picker.launchImageLibraryAsync.mockResolvedValueOnce({ canceled: true, assets: null } as never);
    expect(await pickFromGallery(3)).toEqual({ status: 'cancelled' });
    expect(picker.launchImageLibraryAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        mediaTypes: ['images', 'videos'],
        allowsMultipleSelection: true,
        selectionLimit: 3,
        quality: 1,
        allowsEditing: false,
        exif: true,
        preferredAssetRepresentationMode: 'current',
        videoExportPreset: 0,
      }),
    );
  });

  it('maps photos and videos (EXIF capture time, duration ms → s) and rejects unsupported types', async () => {
    picker.launchImageLibraryAsync.mockResolvedValueOnce({
      canceled: false,
      assets: [
        { uri: 'file:///cache/p1.heic', type: 'image', mimeType: 'image/heic', width: 1, height: 1, exif: { DateTimeOriginal: '2026:11:30 09:15:00', OffsetTimeOriginal: '+03:00' } },
        { uri: 'file:///cache/v1.mov', type: 'video', mimeType: 'video/quicktime', width: 1, height: 1, duration: 12_400 },
        { uri: 'file:///cache/doc.gif', type: 'image', mimeType: 'image/gif', width: 1, height: 1 },
      ],
    } as never);
    const res = await pickFromGallery(5);
    expect(res).toEqual({
      status: 'picked',
      rejected: 1,
      items: [
        expect.objectContaining({ kind: 'photo', mimeType: 'image/heic', source: 'gallery', capturedAt: '2026-11-30T09:15:00.000+03:00' }),
        expect.objectContaining({ kind: 'video', mimeType: 'video/quicktime', durationSeconds: 12.4, capturedAt: null }),
      ],
    });
  });
});

describe('EXIF date & MIME helpers', () => {
  it('converts EXIF DateTimeOriginal with and without offset', () => {
    expect(exifDateToIso({ DateTimeOriginal: '2026:11:30 09:15:00', OffsetTimeOriginal: '+03:00' })).toBe('2026-11-30T09:15:00.000+03:00'); // same instant as 06:15Z, original zone kept
    expect(new Date(exifDateToIso({ DateTimeOriginal: '2026:11:30 09:15:00' })!).getTime()).toBe(new Date(2026, 10, 30, 9, 15, 0).getTime());
    expect(exifDateToIso({ DateTimeOriginal: 'garbage' })).toBeNull();
    expect(exifDateToIso(null)).toBeNull();
  });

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
    expect(res).toEqual({ status: 'ok', location: { latitude: 41.0082, longitude: 28.9784, accuracyM: 6.5, capturedAt: '2026-11-30T08:00:00.000Z', mocked: false } });
    // `mocked: false` is kept: Android says the fix is NOT from a mock provider. (iOS reports nothing → the field is absent = unknown.)
    expect(location.getCurrentPositionAsync).toHaveBeenCalledWith({ accuracy: Location.Accuracy.High });
    expect(location.reverseGeocodeAsync).not.toHaveBeenCalled();
  });

  it('denied permission → denied (with canAskAgain)', async () => {
    location.requestForegroundPermissionsAsync.mockResolvedValueOnce({ granted: false, canAskAgain: false, status: 'denied' } as never);
    expect(await captureLocation()).toEqual({ status: 'denied', canAskAgain: false });
  });

  it('flags mock-location providers', async () => {
    location.getCurrentPositionAsync.mockResolvedValueOnce({ coords: { latitude: 1, longitude: 2, accuracy: null }, timestamp: 0, mocked: true } as never);
    const res = await captureLocation();
    expect(res.status === 'ok' && res.location.mocked).toBe(true);
  });

  it('no fix available → unavailable', async () => {
    location.getCurrentPositionAsync.mockRejectedValueOnce(new Error('Location services off'));
    expect(await captureLocation()).toEqual({ status: 'unavailable' });
  });
});
