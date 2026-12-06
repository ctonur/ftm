import { OidcSession, REFRESH_TOKEN_KEY, type OidcTransport, type SecureStorage } from '@/features/auth/oidc';
import { b64urlJson } from './test-utils';
import { useAuthStore } from '@/stores/authStore';
import { useSettingsStore } from '@/stores/settingsStore';

const b64 = (o: unknown) => b64urlJson(o);
const access = (roles = ['CITIZEN']) =>
  `${b64({ alg: 'RS256' })}.${b64({ sub: 'kc-1', name: 'Demo Vatandaş', email: 'vatandas@trafikgozu.local', realm_access: { roles } })}.sig`;

function makeSession(overrides: Partial<OidcTransport> = {}) {
  const store = new Map<string, string>();
  const storage: SecureStorage = {
    get: async (k) => store.get(k) ?? null,
    set: async (k, v) => void store.set(k, v),
    remove: async (k) => void store.delete(k),
  };
  const transport: OidcTransport = {
    exchangeCode: jest.fn(async () => ({ accessToken: access(), refreshToken: 'rt-1', expiresIn: 300 })),
    refresh: jest.fn(async () => ({ accessToken: access(['CITIZEN', 'REVIEWER']), refreshToken: 'rt-2', expiresIn: 300 })),
    endSession: jest.fn(async () => undefined),
    ...overrides,
  };
  const session = new OidcSession(
    { issuer: 'http://kc', clientId: 'trafik-gozu-mobile', redirectUri: 'trafikgozu://auth/callback', scopes: [] },
    transport,
    storage,
    async () => ({ tokenEndpoint: 'http://kc/token', endSessionEndpoint: 'http://kc/logout' }),
  );
  return { session, store, transport };
}

beforeEach(() => useAuthStore.setState({ status: 'restoring', user: null, displayName: null, error: null }));

describe('authStore', () => {
  it('starts in "restoring" until the session check completes', () => {
    expect(useAuthStore.getState().status).toBe('restoring');
  });

  it('restore without a stored session → anonymous', async () => {
    useAuthStore.getState().attach(makeSession().session);
    await useAuthStore.getState().restore();
    expect(useAuthStore.getState()).toMatchObject({ status: 'anonymous', user: null, error: null });
  });

  it('restore with a stored refresh token → authenticated with user claims', async () => {
    const { session, store } = makeSession();
    store.set(REFRESH_TOKEN_KEY, 'rt-1');
    useAuthStore.getState().attach(session);
    await useAuthStore.getState().restore();
    expect(useAuthStore.getState()).toMatchObject({
      status: 'authenticated',
      displayName: 'Demo Vatandaş',
      user: { sub: 'kc-1', email: 'vatandas@trafikgozu.local', roles: ['CITIZEN', 'REVIEWER'] },
    });
  });

  it('restore while offline → anonymous with a network error (token kept for retry)', async () => {
    const { session, store } = makeSession({ refresh: jest.fn(async () => Promise.reject(new Error('Network request failed'))) });
    store.set(REFRESH_TOKEN_KEY, 'rt-1');
    useAuthStore.getState().attach(session);
    await useAuthStore.getState().restore();
    expect(useAuthStore.getState()).toMatchObject({ status: 'anonymous', error: 'network' });
    expect(store.get(REFRESH_TOKEN_KEY)).toBe('rt-1');
  });

  it('completeLogin → authenticated; failure → anonymous with error', async () => {
    const ok = makeSession();
    useAuthStore.getState().attach(ok.session);
    await useAuthStore.getState().completeLogin('code', 'verifier');
    expect(useAuthStore.getState().status).toBe('authenticated');

    const bad = makeSession({ exchangeCode: jest.fn(async () => Promise.reject(Object.assign(new Error('x'), { code: 'invalid_grant' }))) });
    useAuthStore.getState().attach(bad.session);
    await useAuthStore.getState().completeLogin('code', 'verifier');
    expect(useAuthStore.getState()).toMatchObject({ status: 'anonymous', error: 'invalid_grant' });
  });

  it('signOut ends the Keycloak session and clears identity and storage', async () => {
    const { session, store, transport } = makeSession();
    useAuthStore.getState().attach(session);
    await useAuthStore.getState().completeLogin('code', 'verifier');
    await useAuthStore.getState().signOut();
    expect(transport.endSession).toHaveBeenCalled();
    expect(useAuthStore.getState()).toMatchObject({ status: 'anonymous', user: null, displayName: null });
    expect(store.has(REFRESH_TOKEN_KEY)).toBe(false);
  });

  it('sessionExpired → anonymous with session_expired', () => {
    useAuthStore.setState({ status: 'authenticated', displayName: 'x' });
    useAuthStore.getState().sessionExpired();
    expect(useAuthStore.getState()).toMatchObject({ status: 'anonymous', error: 'session_expired' });
  });
});

describe('settingsStore', () => {
  it('is privacy-preserving by default', () => {
    expect(useSettingsStore.getState().confirmLocationSharing).toBe(true);
  });
});
