import * as AuthSession from 'expo-auth-session';
import type { OidcConfig } from './oidc';

/**
 * Public OIDC configuration (EXPO_PUBLIC_* values are inlined into the bundle and are NOT secret).
 * There is intentionally no client secret: `trafik-gozu-mobile` is a public Keycloak client using PKCE.
 *
 * Local default: Keycloak on the dev machine. On a physical phone use your LAN IP in
 * apps/mobile/.env (see docs/security/authentication.md).
 */
export const OIDC_ISSUER = process.env.EXPO_PUBLIC_OIDC_ISSUER ?? 'http://localhost:8180/realms/trafik-gozu';
export const OIDC_CLIENT_ID = process.env.EXPO_PUBLIC_OIDC_CLIENT_ID ?? 'trafik-gozu-mobile';

/** Keycloak alias of the Google identity provider (configured by keycloak-config when credentials exist). */
export const GOOGLE_IDP_HINT = 'google';

export function buildOidcConfig(): OidcConfig {
  return {
    issuer: OIDC_ISSUER,
    clientId: OIDC_CLIENT_ID,
    // Dev builds/production: trafikgozu://auth/callback · Expo Go: exp://<host>/--/auth/callback
    redirectUri: AuthSession.makeRedirectUri({ scheme: 'trafikgozu', path: 'auth/callback' }),
    scopes: ['openid', 'profile', 'email', 'offline_access'],
  };
}
