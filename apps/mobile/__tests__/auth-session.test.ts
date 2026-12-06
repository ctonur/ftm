/**
 * OidcSession: session restoration, token refresh (incl. rotation and de-duplication),
 * logout and error handling – with an in-memory fake of the Keycloak token endpoint and
 * of the secure storage (the production adapters are thin wrappers around expo modules).
 */
import { b64urlJson } from './test-utils';
import {
  AuthError,
  OidcSession,
  REFRESH_TOKEN_KEY,
  decodeClaims,
  type OidcTransport,
  type RawTokenResponse,
  type SecureStorage,
} from '@/features/auth/oidc';

const config = { issuer: 'http://kc/realms/trafik-gozu', clientId: 'trafik-gozu-mobile', redirectUri: 'trafikgozu://auth/callback', scopes: ['openid'] };
const endpoints = async () => ({ tokenEndpoint: 'http://kc/token', endSessionEndpoint: 'http://kc/logout' });

function jwt(payload: Record<string, unknown>): string {
  const b64 = (o: unknown) => b64urlJson(o);
  return `${b64({ alg: 'RS256' })}.${b64(payload)}.sig`;
}

class MemoryStorage implements SecureStorage {
  data = new Map<string, string>();
  get = jest.fn(async (k: string) => this.data.get(k) ?? null);
  set = jest.fn(async (k: string, v: string) => void this.data.set(k, v));
  remove = jest.fn(async (k: string) => void this.data.delete(k));
}

/** Fake Keycloak: rotates refresh tokens, rejects reused/revoked ones with invalid_grant. */
class FakeKeycloak implements OidcTransport {
  private seq = 0;
  valid = new Set<string>();
  expiresIn = 300;
  offline = false;
  calls = { exchange: 0, refresh: 0, endSession: 0 };

  private issue(): RawTokenResponse {
    const rt = `rt-${++this.seq}`;
    this.valid.add(rt);
    return { accessToken: jwt({ sub: 'u1', email: 'vatandas@trafikgozu.local', name: 'Demo Vatandaş', realm_access: { roles: ['CITIZEN', 'offline_access'] }, n: this.seq }), refreshToken: rt, expiresIn: this.expiresIn };
  }
  private net() {
    if (this.offline) throw new Error('Network request failed');
  }
  exchangeCode = jest.fn(async (p: { code: string; codeVerifier: string }) => {
    this.net();
    this.calls.exchange++;
    if (p.code !== 'good-code' || !p.codeVerifier) throw Object.assign(new Error('Code not valid'), { code: 'invalid_grant' });
    return this.issue();
  });
  refresh = jest.fn(async (p: { refreshToken: string }) => {
    this.net();
    this.calls.refresh++;
    if (!this.valid.has(p.refreshToken)) throw Object.assign(new Error('Token is not active'), { code: 'invalid_grant' });
    this.valid.delete(p.refreshToken); // rotation: old token becomes invalid
    return this.issue();
  });
  endSession = jest.fn(async (p: { refreshToken: string }) => {
    this.net();
    this.calls.endSession++;
    this.valid.delete(p.refreshToken);
  });
}

let kc: FakeKeycloak;
let storage: MemoryStorage;
let session: OidcSession;

beforeEach(() => {
  kc = new FakeKeycloak();
  storage = new MemoryStorage();
  session = new OidcSession(config, kc, storage, endpoints);
});

describe('login (code exchange)', () => {
  it('exchanges the code with the PKCE verifier and stores only the refresh token securely', async () => {
    const t = await session.completeLogin('good-code', 'verifier-123');
    expect(kc.exchangeCode).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'good-code', codeVerifier: 'verifier-123', clientId: 'trafik-gozu-mobile', redirectUri: 'trafikgozu://auth/callback' }),
      expect.anything(),
    );
    expect(storage.data.get(REFRESH_TOKEN_KEY)).toBe(t.refreshToken);
    expect([...storage.data.values()]).not.toContain(t.accessToken); // access token: memory only
  });

  it('maps an invalid code to invalid_grant', async () => {
    await expect(session.completeLogin('bad-code', 'v')).rejects.toMatchObject({ code: 'invalid_grant' });
  });

  it('maps network failures to network', async () => {
    kc.offline = true;
    await expect(session.completeLogin('good-code', 'v')).rejects.toMatchObject({ code: 'network' });
  });
});

describe('session restoration', () => {
  it('returns null when nothing is stored', async () => {
    expect(await session.restore()).toBeNull();
    expect(kc.calls.refresh).toBe(0);
  });

  it('restores a session from the stored refresh token (fresh access token, rotated refresh token)', async () => {
    const first = await session.completeLogin('good-code', 'v');
    const restarted = new OidcSession(config, kc, storage, endpoints); // simulates app restart
    const t = await restarted.restore();
    expect(t?.accessToken).toBeTruthy();
    expect(t?.refreshToken).not.toBe(first.refreshToken);
    expect(storage.data.get(REFRESH_TOKEN_KEY)).toBe(t?.refreshToken);
  });

  it('clears a revoked/expired stored session and returns null', async () => {
    storage.data.set(REFRESH_TOKEN_KEY, 'rt-revoked');
    expect(await session.restore()).toBeNull();
    expect(storage.data.has(REFRESH_TOKEN_KEY)).toBe(false);
  });

  it('keeps the stored token and throws on network errors (no silent logout when offline)', async () => {
    await session.completeLogin('good-code', 'v');
    kc.offline = true;
    const restarted = new OidcSession(config, kc, storage, endpoints);
    await expect(restarted.restore()).rejects.toMatchObject({ code: 'network' });
    expect(storage.data.has(REFRESH_TOKEN_KEY)).toBe(true);
  });
});

describe('token refresh', () => {
  it('returns the cached access token while fresh (no network)', async () => {
    const t = await session.completeLogin('good-code', 'v');
    expect(await session.getAccessToken()).toBe(t.accessToken);
    expect(kc.calls.refresh).toBe(0);
  });

  it('refreshes automatically shortly before expiry and persists the rotated refresh token', async () => {
    kc.expiresIn = 10; // within the 30 s safety margin → treated as expiring
    const t = await session.completeLogin('good-code', 'v');
    kc.expiresIn = 300;
    const access = await session.getAccessToken();
    expect(access).not.toBe(t.accessToken);
    expect(kc.calls.refresh).toBe(1);
    expect(storage.data.get(REFRESH_TOKEN_KEY)).toBe(session.current?.refreshToken);
    expect(kc.valid.has(t.refreshToken!)).toBe(false);
  });

  it('de-duplicates concurrent refreshes (one request, rotation-safe)', async () => {
    await session.completeLogin('good-code', 'v');
    const results = await Promise.all([session.refresh(), session.refresh(), session.refresh()]);
    expect(kc.calls.refresh).toBe(1);
    expect(new Set(results.map((r) => r.accessToken)).size).toBe(1);
  });

  it('ends the session with session_expired when the refresh token was revoked', async () => {
    const t = await session.completeLogin('good-code', 'v');
    kc.valid.delete(t.refreshToken!); // e.g. admin revoked, or logged out elsewhere
    await expect(session.refresh()).rejects.toMatchObject({ code: 'session_expired' });
    expect(session.current).toBeNull();
    expect(storage.data.has(REFRESH_TOKEN_KEY)).toBe(false);
  });
});

describe('logout', () => {
  it('ends the Keycloak session and clears local state', async () => {
    const t = await session.completeLogin('good-code', 'v');
    await session.logout();
    expect(kc.endSession).toHaveBeenCalledWith(expect.objectContaining({ refreshToken: t.refreshToken, clientId: 'trafik-gozu-mobile' }), expect.anything());
    expect(session.current).toBeNull();
    expect(storage.data.has(REFRESH_TOKEN_KEY)).toBe(false);
    // the old refresh token can no longer restore a session
    expect(await new OidcSession(config, kc, storage, endpoints).restore()).toBeNull();
  });

  it('still logs out locally when offline', async () => {
    await session.completeLogin('good-code', 'v');
    kc.offline = true;
    await expect(session.logout()).resolves.toBeUndefined();
    expect(session.current).toBeNull();
    expect(storage.data.has(REFRESH_TOKEN_KEY)).toBe(false);
  });
});

describe('claims decoding (UI only)', () => {
  it('decodes UTF-8 names and keeps only application roles', () => {
    const c = decodeClaims(jwt({ sub: 's', name: 'Ayşe Gümüş', email: 'a@b.c', identity_provider: 'google', realm_access: { roles: ['offline_access', 'REVIEWER', 'CITIZEN'] } }));
    expect(c).toEqual({ sub: 's', name: 'Ayşe Gümüş', email: 'a@b.c', roles: ['REVIEWER', 'CITIZEN'], identityProvider: 'google' });
  });

  it('rejects malformed tokens', () => {
    expect(() => decodeClaims('garbage')).toThrow(AuthError);
  });
});
