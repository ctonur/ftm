import { useCallback, useEffect, useState } from 'react';
import * as AuthSession from 'expo-auth-session';
import * as WebBrowser from 'expo-web-browser';
import { useAuthStore } from '@/stores/authStore';
import { GOOGLE_IDP_HINT } from './config';
import { getDiscovery, getOidcConfig } from './session';

// Closes the auth popup on web; no-op on native.
WebBrowser.maybeCompleteAuthSession();

export type LoginMethod = 'password' | 'google' | 'register';

/**
 * Starts the Keycloak Authorization Code + PKCE flow in the system browser
 * (ASWebAuthenticationSession / Chrome Custom Tabs). Credentials are typed into Keycloak's page,
 * never into the app. Google login uses Keycloak identity brokering via `kc_idp_hint=google`.
 */
export function useLogin() {
  const completeLogin = useAuthStore((s) => s.completeLogin);
  const setAuthenticating = useAuthStore((s) => s.setAuthenticating);
  const fail = useAuthStore((s) => s.fail);
  const [discovery, setDiscovery] = useState<AuthSession.DiscoveryDocument | null>(null);

  useEffect(() => {
    let alive = true;
    getDiscovery()
      .then((d) => alive && setDiscovery(d))
      .catch(() => alive && setDiscovery(null));
    return () => {
      alive = false;
    };
  }, []);

  const login = useCallback(
    async (method: LoginMethod) => {
      setAuthenticating();
      try {
        const d = discovery ?? (await getDiscovery());
        const oidcConfig = getOidcConfig();
        const request = new AuthSession.AuthRequest({
          clientId: oidcConfig.clientId,
          redirectUri: oidcConfig.redirectUri,
          scopes: oidcConfig.scopes,
          responseType: AuthSession.ResponseType.Code,
          usePKCE: true,
          codeChallengeMethod: AuthSession.CodeChallengeMethod.S256,
          extraParams: {
            ui_locales: 'tr',
            ...(method === 'google' ? { kc_idp_hint: GOOGLE_IDP_HINT } : {}),
            ...(method === 'register' ? { prompt: 'create' } : {}),
          },
        });
        const result = await request.promptAsync(d);
        if (result.type === 'success' && result.params.code && request.codeVerifier) {
          await completeLogin(result.params.code, request.codeVerifier);
        } else if (result.type === 'cancel' || result.type === 'dismiss') {
          fail('cancelled');
        } else if (result.type === 'error') {
          fail(result.params?.error === 'access_denied' ? 'cancelled' : 'provider_error');
        } else {
          fail('provider_error');
        }
      } catch {
        fail('network');
      }
    },
    [discovery, completeLogin, setAuthenticating, fail],
  );

  return { login, ready: discovery !== null };
}
