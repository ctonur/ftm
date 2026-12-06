import { create } from 'zustand';
import { AuthError, decodeClaims, type AuthErrorCode, type OidcSession, type UserClaims } from '@/features/auth/oidc';

/**
 * Auth state for the UI. The source of truth for tokens is OidcSession (memory + secure storage);
 * this store only mirrors "who is logged in" and status for rendering.
 */
export type AuthStatus = 'restoring' | 'anonymous' | 'authenticating' | 'authenticated';

interface AuthState {
  status: AuthStatus;
  user: UserClaims | null;
  /** Convenience for existing screens. */
  displayName: string | null;
  error: AuthErrorCode | null;

  /** Binds the store to a session (production: oidcSession; tests: a fake). */
  attach(session: OidcSession): void;
  restore(): Promise<void>;
  completeLogin(code: string, codeVerifier: string): Promise<void>;
  setAuthenticating(): void;
  fail(code: AuthErrorCode): void;
  clearError(): void;
  signOut(): Promise<void>;
  /** Called when a refresh fails with an expired/revoked session. */
  sessionExpired(): void;
}

let session: OidcSession | null = null;

function signedIn(accessToken: string) {
  const user = decodeClaims(accessToken);
  return { status: 'authenticated' as const, user, displayName: user.name ?? user.email, error: null };
}

const anonymous = { status: 'anonymous' as const, user: null, displayName: null };

export const useAuthStore = create<AuthState>()((set) => ({
  status: 'restoring',
  user: null,
  displayName: null,
  error: null,

  attach(s) {
    session = s;
  },

  async restore() {
    if (!session) return set({ ...anonymous });
    set({ status: 'restoring', error: null });
    try {
      const t = await session.restore();
      set(t ? signedIn(t.accessToken) : { ...anonymous });
    } catch (err) {
      // Network problem: stay logged out in the UI for now but keep the stored token for next start.
      set({ ...anonymous, error: err instanceof AuthError ? err.code : 'network' });
    }
  },

  async completeLogin(code, codeVerifier) {
    if (!session) throw new AuthError('config', 'Auth session not attached');
    set({ status: 'authenticating', error: null });
    try {
      const t = await session.completeLogin(code, codeVerifier);
      set(signedIn(t.accessToken));
    } catch (err) {
      set({ ...anonymous, error: err instanceof AuthError ? err.code : 'provider_error' });
    }
  },

  setAuthenticating: () => set({ status: 'authenticating', error: null }),
  fail: (code) => set({ ...anonymous, error: code }),
  clearError: () => set({ error: null }),

  async signOut() {
    await session?.logout();
    set({ ...anonymous, error: null });
  },

  sessionExpired: () => set({ ...anonymous, error: 'session_expired' }),
}));

/** Turkish, user-facing messages per error code. */
export const AUTH_ERROR_MESSAGES: Record<AuthErrorCode, string> = {
  cancelled: 'Giriş iptal edildi.',
  network: 'Kimlik doğrulama sunucusuna ulaşılamadı. İnternet bağlantınızı kontrol edip tekrar deneyin.',
  invalid_grant: 'Giriş tamamlanamadı. Lütfen tekrar deneyin.',
  session_expired: 'Oturumunuzun süresi doldu. Lütfen tekrar giriş yapın.',
  provider_error: 'Giriş sırasında bir hata oluştu. Lütfen tekrar deneyin.',
  config: 'Uygulama yapılandırma hatası. Lütfen daha sonra tekrar deneyin.',
};
