import { API_PREFIX, createApiClient } from '@trafik-gozu/api-client';
import { getOidcSession } from '@/features/auth/session';
import { useAuthStore } from '@/stores/authStore';
import { config } from './config';
import { withClientTime } from './clientTime';

/**
 * Authenticated API client. Access tokens come from the OIDC session (refreshed shortly before
 * expiry); if the API still answers 401 TOKEN_EXPIRED, the session is refreshed once and the
 * request retried. A failed refresh ends the session in the UI.
 */
export const api = createApiClient({
  baseUrl: config.apiBaseUrl,
  // Resolve `fetch` per call so test doubles installed later are honoured.
  fetchImpl: withClientTime((input, init) => fetch(input, init), `${config.apiBaseUrl.replace(/\/+$/, '')}${API_PREFIX}`),
  getAccessToken: async () => {
    try {
      return await getOidcSession().getAccessToken();
    } catch {
      useAuthStore.getState().sessionExpired();
      return null;
    }
  },
  onTokenExpired: async () => {
    try {
      await getOidcSession().refresh();
      return true;
    } catch {
      useAuthStore.getState().sessionExpired();
      return false;
    }
  },
});
