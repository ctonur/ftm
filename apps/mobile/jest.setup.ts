/**
 * Global test doubles for native/network auth modules. No test ever talks to a real IdP or
 * the device keystore; individual tests can override behaviour via the exported jest.fn()s.
 */

// expo-secure-store → in-memory map (reset before each test)
const mockSecureStore = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'WHEN_UNLOCKED_THIS_DEVICE_ONLY',
  getItemAsync: jest.fn(async (k: string) => mockSecureStore.get(k) ?? null),
  setItemAsync: jest.fn(async (k: string, v: string) => void mockSecureStore.set(k, v)),
  deleteItemAsync: jest.fn(async (k: string) => void mockSecureStore.delete(k)),
  __store: mockSecureStore,
}));

// expo-auth-session → static discovery, no network; token calls fail unless a test overrides them
jest.mock('expo-auth-session', () => {
  const discovery = {
    authorizationEndpoint: 'http://kc.test/realms/trafik-gozu/protocol/openid-connect/auth',
    tokenEndpoint: 'http://kc.test/realms/trafik-gozu/protocol/openid-connect/token',
    revocationEndpoint: 'http://kc.test/realms/trafik-gozu/protocol/openid-connect/revoke',
    endSessionEndpoint: 'http://kc.test/realms/trafik-gozu/protocol/openid-connect/logout',
  };
  class AuthRequest {
    static last: AuthRequest | null = null;
    static nextResult: unknown = { type: 'cancel' };
    codeVerifier = 'test-code-verifier';
    config: Record<string, unknown>;
    constructor(cfg: Record<string, unknown>) {
      this.config = cfg;
      AuthRequest.last = this;
    }
    promptAsync = jest.fn(async () => AuthRequest.nextResult);
  }
  return {
    ResponseType: { Code: 'code' },
    CodeChallengeMethod: { S256: 'S256' },
    makeRedirectUri: jest.fn(() => 'trafikgozu://auth/callback'),
    fetchDiscoveryAsync: jest.fn(async () => discovery),
    exchangeCodeAsync: jest.fn(async () => {
      throw Object.assign(new Error('not mocked'), { code: 'invalid_grant' });
    }),
    refreshAsync: jest.fn(async () => {
      throw Object.assign(new Error('not mocked'), { code: 'invalid_grant' });
    }),
    AuthRequest,
  };
});

jest.mock('expo-web-browser', () => ({ maybeCompleteAuthSession: jest.fn() }));


// ----------------------------------------------------------------------------- Phase 4 native modules

/**
 * expo-file-system → in-memory file system. The REAL draft storage code (draftStorage.ts) runs
 * against it, so persistence, byte-identical copies and SHA-256 are exercised in tests.
 * `File#upload` delegates to `__fs.uploadHandler` (set per test).
 */
jest.mock('expo-file-system', () => {
  const { createHash } = require('node:crypto') as typeof import('node:crypto');
  const files = new Map<string, Uint8Array>();
  const dirs = new Set<string>(['file:///document']);
  const state: { uploadHandler: ((uri: string, url: string, opts: Record<string, any>) => Promise<{ status: number; body: string; headers: Record<string, string> }>) | null } = {
    uploadHandler: null,
  };
  const join = (parts: unknown[]) =>
    parts
      .map((p) => (typeof p === 'string' ? p : (p as { uri: string }).uri))
      .map((p, i) => (i === 0 ? p.replace(/\/+$/, '') : p.replace(/^\/+|\/+$/g, '')))
      .join('/');
  class Directory {
    uri: string;
    constructor(...parts: unknown[]) {
      this.uri = join(parts);
    }
    get exists() {
      return dirs.has(this.uri);
    }
    create() {
      dirs.add(this.uri);
    }
    delete() {
      for (const k of [...files.keys()]) if (k.startsWith(`${this.uri}/`)) files.delete(k);
      for (const d of [...dirs]) if (d === this.uri || d.startsWith(`${this.uri}/`)) dirs.delete(d);
    }
    list() {
      const prefix = `${this.uri}/`;
      const children = new Set<string>();
      for (const k of [...files.keys(), ...dirs]) if (k.startsWith(prefix)) children.add(prefix + k.slice(prefix.length).split('/')[0]);
      return [...children].map((c) => (dirs.has(c) ? new Directory(c) : new File(c)));
    }
  }
  class File {
    uri: string;
    constructor(...parts: unknown[]) {
      this.uri = join(parts);
    }
    get exists() {
      return files.has(this.uri);
    }
    get size() {
      return files.get(this.uri)?.length ?? 0;
    }
    create() {
      if (!files.has(this.uri)) files.set(this.uri, new Uint8Array());
    }
    async write(content: string | Uint8Array) {
      files.set(this.uri, typeof content === 'string' ? new TextEncoder().encode(content) : content);
    }
    async text() {
      const b = files.get(this.uri);
      if (!b) throw new Error(`ENOENT ${this.uri}`);
      return new TextDecoder().decode(b);
    }
    async bytes() {
      const b = files.get(this.uri);
      if (!b) throw new Error(`ENOENT ${this.uri}`);
      return b;
    }
    async copy(dest: File) {
      const b = files.get(this.uri);
      if (!b) throw new Error(`ENOENT ${this.uri}`);
      files.set(dest.uri, new Uint8Array(b)); // byte-for-byte
    }
    delete() {
      files.delete(this.uri);
    }
    async digest(alg: string) {
      if (alg !== 'SHA-256') throw new Error('unsupported');
      const b = files.get(this.uri);
      if (!b) throw new Error(`ENOENT ${this.uri}`);
      return createHash('sha256').update(b).digest('hex');
    }
    async upload(url: string, opts: Record<string, any>) {
      if (!state.uploadHandler) throw new Error('Network request failed');
      return state.uploadHandler(this.uri, url, opts);
    }
  }
  return {
    File,
    Directory,
    Paths: { document: new Directory('file:///document'), cache: new Directory('file:///cache') },
    UploadType: { BINARY_CONTENT: 0, MULTIPART: 1 },
    __fs: { files, dirs, state },
  };
});

jest.mock('expo-crypto', () => ({ randomUUID: () => (require('node:crypto') as typeof import('node:crypto')).randomUUID() }));

/** expo-camera → controllable permissions + imperative camera handle (`__camera`). */
jest.mock('expo-camera', () => {
  const React = require('react') as typeof import('react');
  const { View } = require('react-native') as typeof import('react-native');
  type MockPerm = { granted: boolean; canAskAgain: boolean; status: string };
  const perms: { camera: MockPerm; microphone: MockPerm; __grantOnRequest: boolean; __canAskAfterDeny: boolean } = {
    camera: { granted: true, canAskAgain: true, status: 'granted' },
    microphone: { granted: true, canAskAgain: true, status: 'granted' },
    __grantOnRequest: true,
    __canAskAfterDeny: true,
  };
  const camera = {
    takePictureAsync: jest.fn(async () => ({ uri: 'file:///cache/camera/photo.jpg', width: 4032, height: 3024, format: 'jpg' })),
    recordAsync: jest.fn(async () => ({ uri: 'file:///cache/camera/video.mp4' })),
    stopRecording: jest.fn(),
  };
  const usePerm = (key: 'camera' | 'microphone') => () => {
    const [p, setP] = React.useState({ ...perms[key] });
    const request = async () => {
      const next = perms[key].canAskAgain ? { granted: perms.__grantOnRequest, canAskAgain: perms.__grantOnRequest ? true : perms.__canAskAfterDeny, status: perms.__grantOnRequest ? 'granted' : 'denied' } : p;
      setP(next);
      return next;
    };
    return [p, request, request] as const;
  };
  const CameraView = React.forwardRef((props: Record<string, unknown>, ref) => {
    React.useImperativeHandle(ref, () => camera);
    return React.createElement(View, { testID: props.testID as string, accessibilityLabel: `camera-${props.mode}` });
  });
  return { CameraView, useCameraPermissions: usePerm('camera'), useMicrophonePermissions: usePerm('microphone'), __camera: camera, __perms: perms };
});

jest.mock('expo-image-picker', () => ({
  requestMediaLibraryPermissionsAsync: jest.fn(async () => ({ granted: true, canAskAgain: true, status: 'granted' })),
  launchImageLibraryAsync: jest.fn(async () => ({ canceled: true, assets: null })),
  UIImagePickerPreferredAssetRepresentationMode: { Automatic: 'automatic', Compatible: 'compatible', Current: 'current' },
  VideoExportPreset: { Passthrough: 0 },
}));

jest.mock('expo-location', () => ({
  requestForegroundPermissionsAsync: jest.fn(async () => ({ granted: true, canAskAgain: true, status: 'granted' })),
  getCurrentPositionAsync: jest.fn(async () => ({ coords: { latitude: 41.0082, longitude: 28.9784, accuracy: 6.5 }, timestamp: Date.parse('2026-11-30T08:00:00Z'), mocked: false })),
  getLastKnownPositionAsync: jest.fn(async () => null),
  reverseGeocodeAsync: jest.fn(async () => []),
  Accuracy: { Lowest: 1, Low: 2, Balanced: 3, High: 4, Highest: 5 },
}));
