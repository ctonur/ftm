/**
 * Phase 4 UI: category selection → evidence (camera / gallery) → description / location →
 * review & confirm (progress, duplicate taps, network interruption) → tracking ID.
 */
import { createHash, randomUUID } from 'node:crypto';
import { Alert, Linking } from 'react-native';
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import * as FileSystem from 'expo-file-system';
import * as ImagePicker from 'expo-image-picker';
import * as Location from 'expo-location';
import { ApiError } from '@trafik-gozu/api-client';
import { fileDraftStorage } from '@/features/report/draftStorage';
import { useDraftStore } from '@/features/report/draftStore';
import { CameraCaptureScreen } from '@/screens/CameraCaptureScreen';
import { DraftEditorScreen } from '@/screens/DraftEditorScreen';
import { ReportCategoriesScreen } from '@/screens/ReportCategoriesScreen';
import { ReviewSubmitScreen } from '@/screens/ReviewSubmitScreen';
import { SubmittedScreen } from '@/screens/SubmittedScreen';
import { useAuthStore } from '@/stores/authStore';
import { renderWithProviders } from './test-utils';

// ---- router ----------------------------------------------------------------------------------
const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
let mockParams: Record<string, string> = {};
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useRouter: () => mockRouter,
  useLocalSearchParams: () => mockParams,
}));

// ---- API (categories) + submission transport -------------------------------------------------
const mockApi = { listCategories: jest.fn() };
// Getter: jest.mock factories are hoisted above `const mockApi` (TDZ) – resolve lazily.
jest.mock('@/lib/api', () => ({
  get api() {
    return mockApi;
  },
}));

const mockTransport = {
  createReport: jest.fn(),
  getReport: jest.fn(),
  submitReport: jest.fn(),
  authorizeUpload: jest.fn(),
  getUpload: jest.fn(),
  completeUpload: jest.fn(),
  putBytes: jest.fn(),
};
jest.mock('@/features/report/submissionTransport', () => {
  const { useDraftStore: store } = jest.requireActual('@/features/report/draftStore');
  const { fileDraftStorage: storage } = jest.requireActual('@/features/report/draftStorage');
  return {
    submissionDeps: {
      api: {
        createReport: (...a: unknown[]) => mockTransport.createReport(...a),
        getReport: (...a: unknown[]) => mockTransport.getReport(...a),
        submitReport: (...a: unknown[]) => mockTransport.submitReport(...a),
        authorizeUpload: (...a: unknown[]) => mockTransport.authorizeUpload(...a),
        getUpload: (...a: unknown[]) => mockTransport.getUpload(...a),
        completeUpload: (...a: unknown[]) => mockTransport.completeUpload(...a),
      },
      putBytes: (...a: unknown[]) => mockTransport.putBytes(...a),
      persist: (id: string, sub: unknown, ev: unknown) => store.getState().setSubmission(id, sub, ev),
      fileExists: (uri: string) => storage.exists(uri),
      newIdempotencyKey: () => (jest.requireActual('node:crypto') as typeof import('node:crypto')).randomUUID(),
    },
  };
});

const fs = (FileSystem as unknown as { __fs: { files: Map<string, Uint8Array> } }).__fs;
const camera = jest.requireMock('expo-camera') as { __camera: { takePictureAsync: jest.Mock; recordAsync: jest.Mock; stopRecording: jest.Mock }; __perms: Record<string, any> };
const picker = ImagePicker as jest.Mocked<typeof ImagePicker>;

const CATEGORY = {
  code: 'illegal_parking',
  label: 'Yanlış Park',
  description: 'Kurallara aykırı park etmiş araçlar',
  icon: 'car',
  minEvidence: 1,
  maxEvidence: 5,
  allowedMediaKinds: ['photo', 'video'] as ('photo' | 'video')[],
  maxVideoSeconds: 60,
};
const RULES = { code: CATEGORY.code, minEvidence: 1, maxEvidence: 5, allowedMediaKinds: CATEGORY.allowedMediaKinds, maxVideoSeconds: 60 };
const initialDrafts = useDraftStore.getState();
const initialAuth = useAuthStore.getState();

function signIn() {
  useAuthStore.setState({
    status: 'authenticated',
    user: { sub: 'kc-citizen', email: 'vatandas@trafikgozu.local', name: 'Demo Vatandaş', roles: ['CITIZEN'], identityProvider: null },
    displayName: 'Demo Vatandaş',
  });
}

function placeFile(uri: string, size = 2048): string {
  fs.files.set(uri, new Uint8Array(Array.from({ length: size }, (_, i) => (i * 31 + uri.length) % 256)));
  return uri;
}

async function draftWith(opts: { evidence?: number; location?: boolean; description?: string } = {}) {
  const s = useDraftStore.getState();
  const d = await s.createDraft({ ownerSub: 'kc-citizen', category: CATEGORY.code, categoryLabel: CATEGORY.label, rules: RULES });
  if (opts.evidence) {
    await s.addEvidence(
      d.id,
      Array.from({ length: opts.evidence }, (_, i) => ({ uri: placeFile(`file:///cache/e${i}.jpg`, 1500 + i * 500), kind: 'photo' as const, mimeType: 'image/jpeg', source: 'camera' as const, capturedAt: new Date(Date.now() - 120_000).toISOString() })),
    );
  }
  if (opts.location) await s.setLocation(d.id, { latitude: 41.0082, longitude: 28.9784, accuracyM: 7, capturedAt: new Date().toISOString() });
  if (opts.description) await s.setDescription(d.id, opts.description);
  mockParams = { id: d.id };
  return useDraftStore.getState().drafts[d.id]!;
}

/**
 * Fake API + storage used by the submission transport: idempotent create, presigned direct upload
 * (authorize → PUT → complete with SHA-256 verification), idempotent submit.
 */
function wireFakeServer() {
  const reports = new Map<string, any>();
  const uploads = new Map<string, { reportId: string; evidenceId: string; bytes?: Uint8Array }>();
  const evidenceOf = (rid: string, eid: string) => reports.get(rid).evidence.find((e: any) => e.id === eid);
  const view = (uploadId: string, mimeType: string) => ({
    uploadId,
    mode: 'single',
    status: 'authorized',
    url: `https://storage.test/uploads/${uploadId}`,
    headers: { 'Content-Type': mimeType },
    partSize: null,
    partCount: null,
    parts: [],
    uploadedParts: [],
  });

  mockTransport.createReport.mockImplementation(async (input: any, key: string) => {
    const existing = [...reports.values()].find((r) => r.key === key);
    if (existing) return structuredClone(existing);
    const id = randomUUID();
    const r = {
      id,
      key,
      trackingCode: 'TG-2026-000042',
      status: 'draft',
      evidence: input.evidence.map((e: any) => ({ id: randomUUID(), sha256: e.sha256, mimeType: e.mimeType, status: 'pending_upload', uploadPath: null })),
    };
    reports.set(id, r);
    return structuredClone(r);
  });
  mockTransport.getReport.mockImplementation(async (id: string) => structuredClone(reports.get(id)));
  mockTransport.authorizeUpload.mockImplementation(async (reportId: string, evidenceId: string) => {
    const uploadId = randomUUID();
    uploads.set(uploadId, { reportId, evidenceId });
    return view(uploadId, evidenceOf(reportId, evidenceId).mimeType);
  });
  mockTransport.getUpload.mockImplementation(async (reportId: string, evidenceId: string, uploadId: string) =>
    view(uploadId, evidenceOf(reportId, evidenceId).mimeType),
  );
  mockTransport.putBytes.mockImplementation(async (uri: string, url: string, _range: unknown, onProgress: (n: number) => void) => {
    const bytes = fs.files.get(uri)!;
    onProgress(bytes.length / 2);
    uploads.get(url.split('/').pop()!)!.bytes = bytes;
    onProgress(bytes.length);
    return { status: 200, body: '' };
  });
  mockTransport.completeUpload.mockImplementation(async (reportId: string, evidenceId: string, uploadId: string) => {
    const ev = evidenceOf(reportId, evidenceId);
    const bytes = uploads.get(uploadId)?.bytes;
    if (!bytes) throw new ApiError(422, 'incomplete', 'UPLOAD_INCOMPLETE');
    if (createHash('sha256').update(bytes).digest('hex') !== ev.sha256) throw new ApiError(422, 'integrity', 'EVIDENCE_INTEGRITY_FAILED');
    ev.status = 'uploaded';
    return structuredClone(ev);
  });
  mockTransport.submitReport.mockImplementation(async (id: string) => {
    const r = reports.get(id);
    r.status = 'submitted';
    return structuredClone(r);
  });
  return reports;
}

beforeEach(() => {
  jest.clearAllMocks();
  useDraftStore.setState(initialDrafts, true);
  useDraftStore.getState().attach(fileDraftStorage);
  useAuthStore.setState(initialAuth, true);
  mockParams = {};
  mockApi.listCategories.mockResolvedValue([CATEGORY]);
  Object.assign(camera.__perms, {
    camera: { granted: true, canAskAgain: true, status: 'granted' },
    microphone: { granted: true, canAskAgain: true, status: 'granted' },
    __grantOnRequest: true,
    __canAskAfterDeny: true,
  });
  jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined as never);
});

// ---------------------------------------------------------------------------
describe('category selection', () => {
  it('requires login before reporting', async () => {
    useAuthStore.setState({ status: 'anonymous' });
    await renderWithProviders(<ReportCategoriesScreen />);
    expect(screen.getByTestId('report-login-required')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('report-login'));
    expect(mockRouter.push).toHaveBeenCalledWith('/login');
  });

  it('lists the server catalogue ("Yanlış Park") and starts a draft for the chosen category', async () => {
    signIn();
    await renderWithProviders(<ReportCategoriesScreen />);
    expect(await screen.findByText('Yanlış Park')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('category-illegal_parking'));
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith(expect.stringMatching(/^\/report\/draft\/[0-9a-f-]{36}$/)));
    const [draft] = Object.values(useDraftStore.getState().drafts);
    expect(draft).toMatchObject({ ownerSub: 'kc-citizen', category: 'illegal_parking', categoryLabel: 'Yanlış Park', rules: RULES, evidence: [] });
  });

  it('shows a retry when the catalogue cannot be loaded (offline)', async () => {
    signIn();
    mockApi.listCategories.mockRejectedValue(new TypeError('Network request failed'));
    await renderWithProviders(<ReportCategoriesScreen />);
    expect(await screen.findByTestId('categories-error', {}, { timeout: 5000 })).toBeOnTheScreen();
  });
});

// ---------------------------------------------------------------------------
describe('camera access & capture', () => {
  it('asks for camera permission and opens the camera once granted', async () => {
    camera.__perms.camera = { granted: false, canAskAgain: true, status: 'undetermined' };
    await draftWith();
    await renderWithProviders(<CameraCaptureScreen />);
    expect(screen.getByTestId('camera-permission')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('camera-grant'));
    expect(await screen.findByTestId('camera-view')).toBeOnTheScreen();
  });

  it('permanently denied camera → explains and links to the system settings', async () => {
    camera.__perms.camera = { granted: false, canAskAgain: false, status: 'denied' };
    await draftWith();
    await renderWithProviders(<CameraCaptureScreen />);
    expect(screen.getByText(/Kamera izni kapalı/)).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('camera-settings'));
    expect(Linking.openSettings).toHaveBeenCalled();
  });

  it('photo capture: stores the original (EXIF requested, quality 1) in the draft', async () => {
    const d = await draftWith();
    placeFile('file:///cache/camera/photo.jpg', 4096);
    await renderWithProviders(<CameraCaptureScreen />);
    await fireEvent.press(screen.getByTestId('camera-shutter'));
    await waitFor(() => expect(mockRouter.back).toHaveBeenCalled());
    expect(camera.__camera.takePictureAsync).toHaveBeenCalledWith({ quality: 1, exif: true });
    const ev = useDraftStore.getState().drafts[d.id]!.evidence;
    expect(ev).toEqual([expect.objectContaining({ kind: 'photo', mimeType: 'image/jpeg', source: 'camera', sizeBytes: 4096, width: 4032, height: 3024 })]);
    expect(Buffer.from(fs.files.get(ev[0]!.uri)!).equals(Buffer.from(fs.files.get('file:///cache/camera/photo.jpg')!))).toBe(true);
  });

  it('video capture: records with the category limit and stores duration', async () => {
    const d = await draftWith();
    placeFile('file:///cache/camera/video.mp4', 8192);
    let finish!: (v: { uri: string }) => void;
    camera.__camera.recordAsync.mockImplementationOnce(() => new Promise((r) => (finish = r)));
    await renderWithProviders(<CameraCaptureScreen />);
    await fireEvent.press(screen.getByTestId('camera-mode-video'));
    await fireEvent.press(screen.getByTestId('camera-record'));
    expect(camera.__camera.recordAsync).toHaveBeenCalledWith({ maxDuration: 60 });
    expect(screen.getByLabelText('Kaydı durdur')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('camera-record')); // stop
    expect(camera.__camera.stopRecording).toHaveBeenCalled();
    await act(async () => finish({ uri: 'file:///cache/camera/video.mp4' }));
    await waitFor(() => expect(mockRouter.back).toHaveBeenCalled());
    expect(useDraftStore.getState().drafts[d.id]!.evidence).toEqual([
      expect.objectContaining({ kind: 'video', mimeType: 'video/mp4', source: 'camera', durationSeconds: expect.any(Number) }),
    ]);
  });

  it('without microphone permission video is recorded muted (not blocked)', async () => {
    camera.__perms.microphone = { granted: false, canAskAgain: false, status: 'denied' };
    await draftWith();
    await renderWithProviders(<CameraCaptureScreen />);
    await fireEvent.press(screen.getByTestId('camera-mode-video'));
    expect(screen.getByText(/video sessiz kaydedilecek/)).toBeOnTheScreen();
  });
});

// ---------------------------------------------------------------------------
describe('draft editor: gallery, description, location, saving, cancellation', () => {
  it('gallery: multiple evidence selection is added to the draft', async () => {
    const d = await draftWith({ location: true });
    placeFile('file:///cache/g1.jpg');
    placeFile('file:///cache/g2.mp4', 9000);
    picker.launchImageLibraryAsync.mockResolvedValueOnce({
      canceled: false,
      assets: [
        { uri: 'file:///cache/g1.jpg', type: 'image', mimeType: 'image/jpeg', width: 1, height: 1, exif: { DateTimeOriginal: '2026:11:30 09:00:00', OffsetTimeOriginal: '+03:00' } },
        { uri: 'file:///cache/g2.mp4', type: 'video', mimeType: 'video/mp4', width: 1, height: 1, duration: 8000 },
      ],
    } as never);
    await renderWithProviders(<DraftEditorScreen />);
    await fireEvent.press(screen.getByTestId('add-gallery'));
    await waitFor(() => expect(useDraftStore.getState().drafts[d.id]!.evidence).toHaveLength(2));
    expect(await screen.findByTestId('evidence-1')).toBeOnTheScreen();
    expect(picker.launchImageLibraryAsync).toHaveBeenCalledWith(expect.objectContaining({ allowsMultipleSelection: true, selectionLimit: 5 }));
  });

  it('gallery permission denied → message with settings link', async () => {
    await draftWith({ location: true });
    picker.requestMediaLibraryPermissionsAsync.mockResolvedValueOnce({ granted: false, canAskAgain: false, status: 'denied' } as never);
    await renderWithProviders(<DraftEditorScreen />);
    await fireEvent.press(screen.getByTestId('add-gallery'));
    expect(await screen.findByText(/Galeri erişimi kapalı/)).toBeOnTheScreen();
    await fireEvent.press(screen.getByText('Ayarları aç'));
    expect(Linking.openSettings).toHaveBeenCalled();
  });

  it('captures the location automatically; denied permission is explained', async () => {
    (Location.requestForegroundPermissionsAsync as jest.Mock).mockResolvedValueOnce({ granted: false, canAskAgain: true, status: 'denied' });
    const d = await draftWith();
    await renderWithProviders(<DraftEditorScreen />);
    expect(await screen.findByTestId('location-notice')).toHaveTextContent(/Konum izni verilmedi/);
    await fireEvent.press(screen.getByTestId('refresh-location')); // granted this time (default mock)
    await waitFor(() => expect(useDraftStore.getState().drafts[d.id]!.location).toMatchObject({ latitude: 41.0082, longitude: 28.9784 }));
    expect(await screen.findByTestId('location-value')).toHaveTextContent(/41\.00820, 28\.97840/);
  });

  it('validation error: description longer than 2000 characters blocks continuing', async () => {
    await draftWith({ evidence: 1, location: true });
    await renderWithProviders(<DraftEditorScreen />);
    await fireEvent.changeText(screen.getByTestId('draft-description'), 'x'.repeat(2001));
    expect(await screen.findByTestId('description-error')).toHaveTextContent('Açıklama en fazla 2000 karakter olabilir.');
    await fireEvent.press(screen.getByTestId('draft-continue'));
    expect(mockRouter.push).not.toHaveBeenCalled();
  });

  it('draft saving: "Taslağı kaydet" persists the description and leaves', async () => {
    const d = await draftWith({ evidence: 1, location: true });
    await renderWithProviders(<DraftEditorScreen />);
    await fireEvent.changeText(screen.getByTestId('draft-description'), 'Yaya geçidine park');
    await fireEvent.press(screen.getByTestId('draft-save'));
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith('/reports'));
    const stored = JSON.parse(new TextDecoder().decode(fs.files.get(`file:///document/report-drafts/${d.id}/draft.json`)!));
    expect(stored.description).toBe('Yaya geçidine park');
  });

  it('cancellation: confirmed discard deletes the draft', async () => {
    const d = await draftWith({ evidence: 1, location: true });
    jest.spyOn(Alert, 'alert').mockImplementation((_t, _m, buttons) => buttons?.find((b) => b.style === 'destructive')?.onPress?.());
    await renderWithProviders(<DraftEditorScreen />);
    await fireEvent.press(screen.getByTestId('draft-cancel'));
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith('/home'));
    expect(useDraftStore.getState().drafts[d.id]).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
describe('replacing a file the server refused', () => {
  async function refusedDraft() {
    const d = await draftWith({ evidence: 2, location: true, description: 'Kaldırıma park' });
    const evidence = d.evidence.map((e, i) => (i === 0 ? { ...e, rejected: 'rejected' as const } : e));
    await useDraftStore.getState().setSubmission(d.id, { idempotencyKey: randomUUID(), phase: 'failed', serverReportId: randomUUID(), lastError: 'rejected', updatedAt: new Date().toISOString() }, evidence);
    return useDraftStore.getState().drafts[d.id]!;
  }

  it('the editor marks the refused file and still allows replacing it, while description and location stay locked', async () => {
    const d = await refusedDraft();
    await renderWithProviders(<DraftEditorScreen />);
    expect(screen.getByTestId('rejected-evidence-hint')).toHaveTextContent(/1 kanıt sunucu tarafından kabul edilmedi/);
    expect(screen.getByTestId('evidence-rejected-0')).toBeOnTheScreen();
    expect(screen.queryByTestId('evidence-rejected-1')).toBeNull();
    expect(screen.getByTestId('add-gallery')).toBeOnTheScreen();
    expect(screen.getByTestId('draft-description').props.editable).toBe(false);
    expect(screen.queryByTestId('refresh-location')).toBeNull();

    await fireEvent.press(screen.getByTestId('evidence-remove-0'));
    await waitFor(() => expect(useDraftStore.getState().drafts[d.id]!.evidence).toHaveLength(1));
    expect(screen.queryByTestId('rejected-evidence-hint')).toBeNull();
  });

  it('the review screen offers "Kanıtları düzenle" after a refusal and keeps nothing else changed', async () => {
    wireFakeServer();
    await draftWith({ evidence: 1, location: true });
    mockTransport.completeUpload.mockImplementationOnce(async () => {
      throw new ApiError(422, 'refused', 'EVIDENCE_TYPE_MISMATCH');
    });
    await renderWithProviders(<ReviewSubmitScreen />);
    await fireEvent.press(screen.getByTestId('submit-confirm'));
    expect(await screen.findByTestId('submit-error')).toHaveTextContent(/Dosya türü desteklenmiyor veya dosya bozuk/);
    await fireEvent.press(screen.getByTestId('edit-evidence'));
    expect(mockRouter.back).toHaveBeenCalled();
  });
});

describe('review, confirmation & submission', () => {
  it('validation errors: missing evidence and location are listed and confirming is disabled', async () => {
    await draftWith();
    await renderWithProviders(<ReviewSubmitScreen />);
    expect(screen.getByTestId('review-issues')).toHaveTextContent(/En az bir fotoğraf veya video ekleyin\./);
    expect(screen.getByTestId('review-issues')).toHaveTextContent(/Konum bilgisi gerekli\./);
    expect(screen.getByTestId('submit-confirm')).toBeDisabled();
  });

  it('report submission: shows the evidence summary, progress, then navigates to the tracking ID', async () => {
    wireFakeServer();
    const d = await draftWith({ evidence: 2, location: true, description: 'Kaldırıma park' });
    let releaseUpload!: () => void;
    const gate = new Promise<void>((r) => (releaseUpload = r));
    const realPut = mockTransport.putBytes.getMockImplementation()!;
    mockTransport.putBytes.mockImplementationOnce(async (...args: any[]) => {
      args[3](100); // progress
      await gate;
      return realPut(...args);
    });

    await renderWithProviders(<ReviewSubmitScreen />);
    expect(screen.getByTestId('review-category')).toHaveTextContent(/Yanlış Park/);
    expect(screen.getByTestId('review-description')).toHaveTextContent(/Kaldırıma park/);
    expect(screen.getByText(/Emniyet Genel Müdürlüğü veya başka bir kurum tarafından kabul edildiği anlamına/)).toBeOnTheScreen();

    await fireEvent.press(screen.getByTestId('submit-confirm'));
    expect(await screen.findByTestId('submit-progress')).toHaveTextContent(/Kanıtlar yükleniyor/);
    expect(screen.getByTestId('upload-progress')).toBeOnTheScreen();
    expect(screen.getByTestId('upload-progress-text')).toHaveTextContent(/1\/2\. dosya/);

    await act(async () => releaseUpload());
    await waitFor(() =>
      expect(mockRouter.replace).toHaveBeenCalledWith({ pathname: '/report/submitted', params: { code: 'TG-2026-000042', id: expect.any(String) } }),
    );
    expect(mockTransport.submitReport).toHaveBeenCalledTimes(1);
    expect(useDraftStore.getState().drafts[d.id]).toBeUndefined(); // local copies removed after verified upload
  });

  it('duplicate submission: tapping again while it is uploading creates no second report or submit', async () => {
    wireFakeServer();
    await draftWith({ evidence: 1, location: true });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const realPut = mockTransport.putBytes.getMockImplementation()!;
    mockTransport.putBytes.mockImplementationOnce(async (...args: any[]) => {
      await gate;
      return realPut(...args);
    });

    await renderWithProviders(<ReviewSubmitScreen />);
    await fireEvent.press(screen.getByTestId('submit-confirm'));
    expect(await screen.findByTestId('submit-progress')).toBeOnTheScreen();
    expect(screen.getByTestId('submit-confirm')).toBeDisabled();
    await fireEvent.press(screen.getByTestId('submit-confirm')); // impatient extra taps
    await fireEvent.press(screen.getByTestId('submit-confirm'));

    await act(async () => release());
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledTimes(1));
    expect(mockTransport.createReport).toHaveBeenCalledTimes(1);
    expect(mockTransport.putBytes).toHaveBeenCalledTimes(1);
    expect(mockTransport.authorizeUpload).toHaveBeenCalledTimes(1);
    expect(mockTransport.submitReport).toHaveBeenCalledTimes(1);
  });

  it('network interruption: explains, keeps progress, and the retry resumes with the same idempotency key', async () => {
    wireFakeServer();
    const d = await draftWith({ evidence: 2, location: true });
    const realPut = mockTransport.putBytes.getMockImplementation()!;
    let call = 0;
    mockTransport.putBytes.mockImplementation(async (...args: any[]) => {
      call += 1;
      if (call === 2) throw new TypeError('Network request failed');
      return realPut(...args);
    });

    await renderWithProviders(<ReviewSubmitScreen />);
    await fireEvent.press(screen.getByTestId('submit-confirm'));
    expect(await screen.findByTestId('submit-error')).toHaveTextContent(/Bağlantı kesildi\. Yüklenen dosyalar korunuyor/);
    expect(screen.getByTestId('submit-confirm')).toHaveTextContent(/Gönderime devam et/);
    const key = useDraftStore.getState().drafts[d.id]!.submission!.idempotencyKey;
    expect(useDraftStore.getState().drafts[d.id]!.evidence.filter((e) => e.uploaded)).toHaveLength(1);

    await fireEvent.press(screen.getByTestId('submit-confirm'));
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith(expect.objectContaining({ pathname: '/report/submitted' })));
    expect(mockTransport.createReport).toHaveBeenCalledTimes(1);
    expect(mockTransport.createReport.mock.calls[0]![1]).toBe(key);
    expect(call).toBe(3); // the already uploaded file was not sent again
  });

  it('application restart: a half-finished submission is offered for resumption', async () => {
    await draftWith({ evidence: 1, location: true });
    const id = mockParams.id!;
    await useDraftStore.getState().setSubmission(id, { idempotencyKey: randomUUID(), phase: 'failed', serverReportId: randomUUID(), lastError: 'network', updatedAt: new Date().toISOString() });
    // restart
    useDraftStore.setState(initialDrafts, true);
    useDraftStore.getState().attach(fileDraftStorage);
    await useDraftStore.getState().hydrate();
    await renderWithProviders(<ReviewSubmitScreen />);
    expect(screen.getByTestId('submit-resume')).toHaveTextContent(/yarıda kaldı/);
    expect(screen.getByTestId('submit-confirm')).toHaveTextContent(/Gönderime devam et/);
  });
});

// ---------------------------------------------------------------------------
describe('tracking ID screen', () => {
  it('shows the tracking ID and never claims official acceptance', async () => {
    mockParams = { code: 'TG-2026-000042', id: randomUUID() };
    await renderWithProviders(<SubmittedScreen />);
    expect(screen.getByTestId('tracking-code')).toHaveTextContent('TG-2026-000042');
    expect(screen.getByTestId('submitted-disclaimer')).toHaveTextContent(/kabul edildiği ya da işlem başlatıldığı anlamına\s+gelmez/);
    // No positive claim anywhere (note: JS \b is not Unicode-aware, so match whole phrases).
    expect(screen.queryByText(/(bildiriminiz|başvurunuz) (onaylandı|kabul edildi)(\.|\s|$)|ceza (kesildi|yazıldı)/i)).toBeNull();
  });
});
