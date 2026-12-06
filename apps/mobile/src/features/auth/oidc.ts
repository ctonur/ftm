/**
 * OIDC client logic for Keycloak (Authorization Code + PKCE, public client – ADR-0009).
 *
 * Framework-free and dependency-injected so it can be unit-tested without a device:
 *  - `transport` wraps expo-auth-session's network calls (token / refresh / revoke)
 *  - `storage` wraps expo-secure-store
 *
 * Security rules:
 *  - No client secret anywhere in the app (the Keycloak client is public).
 *  - Only the refresh token is persisted, in the OS keystore (Keychain / Android Keystore).
 *    Access tokens live in memory only.
 *  - Refresh tokens are rotated by Keycloak; we always persist the newest one.
 */

export interface OidcConfig {
  issuer: string;
  clientId: string;
  redirectUri: string;
  scopes: string[];
}

export interface TokenSet {
  accessToken: string;
  refreshToken: string | null;
  idToken: string | null;
  /** Epoch seconds when the access token expires. */
  expiresAt: number;
}

export interface UserClaims {
  sub: string;
  email: string | null;
  name: string | null;
  roles: string[];
  identityProvider: string | null;
}

export interface Endpoints {
  tokenEndpoint: string;
  revocationEndpoint?: string;
  endSessionEndpoint?: string;
}

/** Narrow interface over expo-auth-session; production impl in session.ts. */
export interface OidcTransport {
  exchangeCode(p: { code: string; codeVerifier: string; redirectUri: string; clientId: string }, ep: Endpoints): Promise<RawTokenResponse>;
  refresh(p: { refreshToken: string; clientId: string }, ep: Endpoints): Promise<RawTokenResponse>;
  /** RP-initiated logout (back-channel): ends the Keycloak SSO session for this refresh token. */
  endSession(p: { refreshToken: string; clientId: string }, ep: Endpoints): Promise<void>;
}

export interface RawTokenResponse {
  accessToken: string;
  refreshToken?: string;
  idToken?: string;
  expiresIn?: number;
  issuedAt?: number;
}

export interface SecureStorage {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

export const REFRESH_TOKEN_KEY = 'tg.auth.refresh_token';
/** Refresh slightly before expiry to avoid sending tokens that expire in flight. */
export const REFRESH_MARGIN_SECONDS = 30;

/** Errors surfaced to the UI. `code` drives the (Turkish) message shown to users. */
export type AuthErrorCode = 'cancelled' | 'network' | 'invalid_grant' | 'session_expired' | 'provider_error' | 'config';

export class AuthError extends Error {
  constructor(
    public readonly code: AuthErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'AuthError';
  }
}

const now = () => Math.floor(Date.now() / 1000);

export function toTokenSet(raw: RawTokenResponse, previous?: TokenSet | null): TokenSet {
  const issuedAt = raw.issuedAt ?? now();
  return {
    accessToken: raw.accessToken,
    // Keycloak rotates refresh tokens; fall back to the previous one only if none was returned.
    refreshToken: raw.refreshToken ?? previous?.refreshToken ?? null,
    idToken: raw.idToken ?? previous?.idToken ?? null,
    expiresAt: issuedAt + (raw.expiresIn ?? 300),
  };
}

export function isFresh(t: TokenSet, marginSeconds = REFRESH_MARGIN_SECONDS): boolean {
  return now() < t.expiresAt - marginSeconds;
}

/**
 * Decodes (does NOT verify) the access-token payload for UI purposes only (name, roles).
 * Authorization decisions are made by the API, which verifies signatures.
 */
export function decodeClaims(accessToken: string): UserClaims {
  const part = accessToken.split('.')[1];
  if (!part) throw new AuthError('provider_error', 'Malformed access token');
  const json = JSON.parse(base64UrlDecode(part)) as Record<string, unknown>;
  const realm = json.realm_access as { roles?: unknown } | undefined;
  const roles = Array.isArray(realm?.roles) ? realm.roles.filter((r): r is string => typeof r === 'string') : [];
  return {
    sub: String(json.sub ?? ''),
    email: typeof json.email === 'string' ? json.email : null,
    name: typeof json.name === 'string' ? json.name : typeof json.preferred_username === 'string' ? json.preferred_username : null,
    roles: roles.filter((r) => r === 'CITIZEN' || r === 'REVIEWER' || r === 'ADMIN'),
    identityProvider: typeof json.identity_provider === 'string' ? json.identity_provider : null,
  };
}

function base64UrlDecode(input: string): string {
  const b64 = input.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(input.length / 4) * 4, '=');
  // atob is available in Hermes and Node ≥ 16; decode UTF-8 (e.g. Turkish names) properly.
  const binary = atob(b64);
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

/** Maps transport/provider failures to AuthError codes. */
export function classifyError(err: unknown): AuthError {
  if (err instanceof AuthError) return err;
  const e = err as { code?: string; error?: string; message?: string; params?: Record<string, string> };
  const code = e?.code ?? e?.error ?? e?.params?.error;
  if (code === 'invalid_grant') return new AuthError('invalid_grant', e.message ?? 'invalid_grant');
  const msg = e?.message ?? String(err);
  if (/network|fetch|timed? ?out|ECONN|Failed to connect/i.test(msg)) return new AuthError('network', msg);
  return new AuthError('provider_error', msg);
}

/**
 * Session manager. Keeps the current TokenSet in memory, persists the refresh token securely,
 * restores sessions at startup and de-duplicates concurrent refreshes.
 */
export class OidcSession {
  private tokens: TokenSet | null = null;
  private refreshing: Promise<TokenSet> | null = null;

  constructor(
    private readonly config: OidcConfig,
    private readonly transport: OidcTransport,
    private readonly storage: SecureStorage,
    private readonly endpoints: () => Promise<Endpoints>,
  ) {}

  get current(): TokenSet | null {
    return this.tokens;
  }

  /** Completes the PKCE flow after the browser redirected back with an authorization code. */
  async completeLogin(code: string, codeVerifier: string): Promise<TokenSet> {
    try {
      const raw = await this.transport.exchangeCode(
        { code, codeVerifier, redirectUri: this.config.redirectUri, clientId: this.config.clientId },
        await this.endpoints(),
      );
      return await this.accept(toTokenSet(raw));
    } catch (err) {
      throw classifyError(err);
    }
  }

  /**
   * Session restoration at app start: uses the stored refresh token (if any) to obtain a fresh
   * access token. Returns null when there is no session or it has expired/been revoked
   * (the stale token is deleted). Network errors are thrown so the UI can offer a retry
   * instead of silently logging the user out.
   */
  async restore(): Promise<TokenSet | null> {
    const stored = await this.storage.get(REFRESH_TOKEN_KEY);
    if (!stored) return null;
    try {
      return await this.refreshWith(stored);
    } catch (err) {
      const e = classifyError(err);
      if (e.code === 'invalid_grant') {
        await this.clear();
        return null;
      }
      throw e;
    }
  }

  /** Returns a valid access token, refreshing first if it is about to expire. */
  async getAccessToken(): Promise<string | null> {
    if (!this.tokens) return null;
    if (isFresh(this.tokens)) return this.tokens.accessToken;
    if (!this.tokens.refreshToken) {
      await this.clear();
      throw new AuthError('session_expired', 'Session expired');
    }
    const t = await this.refresh();
    return t.accessToken;
  }

  /** Forces a refresh (e.g. after the API answered 401 TOKEN_EXPIRED). Concurrent calls share one request. */
  async refresh(): Promise<TokenSet> {
    const rt = this.tokens?.refreshToken;
    if (!rt) throw new AuthError('session_expired', 'No refresh token');
    if (!this.refreshing) {
      this.refreshing = this.refreshWith(rt)
        .catch(async (err) => {
          const e = classifyError(err);
          if (e.code === 'invalid_grant') {
            await this.clear();
            throw new AuthError('session_expired', 'Session expired');
          }
          throw e;
        })
        .finally(() => {
          this.refreshing = null;
        });
    }
    return this.refreshing;
  }

  /**
   * Logout: ends the Keycloak session (best effort) and ALWAYS clears local state, so the user
   * is logged out on the device even when offline.
   */
  async logout(): Promise<void> {
    const rt = this.tokens?.refreshToken ?? (await this.storage.get(REFRESH_TOKEN_KEY));
    try {
      if (rt) await this.transport.endSession({ refreshToken: rt, clientId: this.config.clientId }, await this.endpoints());
    } catch {
      // Ignore: local logout must succeed regardless of connectivity.
    } finally {
      await this.clear();
    }
  }

  private async refreshWith(refreshToken: string): Promise<TokenSet> {
    const raw = await this.transport.refresh({ refreshToken, clientId: this.config.clientId }, await this.endpoints());
    return this.accept(toTokenSet(raw, this.tokens ?? { accessToken: '', refreshToken, idToken: null, expiresAt: 0 }));
  }

  private async accept(t: TokenSet): Promise<TokenSet> {
    this.tokens = t;
    if (t.refreshToken) await this.storage.set(REFRESH_TOKEN_KEY, t.refreshToken);
    return t;
  }

  private async clear(): Promise<void> {
    this.tokens = null;
    await this.storage.remove(REFRESH_TOKEN_KEY);
  }
}
