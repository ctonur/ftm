import * as AuthSession from 'expo-auth-session';
import * as SecureStore from 'expo-secure-store';
import { buildOidcConfig } from './config';
import { OidcSession, type Endpoints, type OidcTransport, type RawTokenResponse, type SecureStorage } from './oidc';

/** expo-auth-session backed transport (the only place that talks to Keycloak's token endpoints). */
const transport: OidcTransport = {
  async exchangeCode({ code, codeVerifier, redirectUri, clientId }, ep) {
    const r = await AuthSession.exchangeCodeAsync(
      { code, clientId, redirectUri, extraParams: { code_verifier: codeVerifier } },
      { tokenEndpoint: ep.tokenEndpoint },
    );
    return fromTokenResponse(r);
  },
  async refresh({ refreshToken, clientId }, ep) {
    const r = await AuthSession.refreshAsync({ refreshToken, clientId }, { tokenEndpoint: ep.tokenEndpoint });
    return fromTokenResponse(r);
  },
  async endSession({ refreshToken, clientId }, ep) {
    if (!ep.endSessionEndpoint) return;
    // Keycloak supports back-channel RP-initiated logout with client_id + refresh_token (public client).
    const res = await fetch(ep.endSessionEndpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: `client_id=${encodeURIComponent(clientId)}&refresh_token=${encodeURIComponent(refreshToken)}`,
    });
    if (!res.ok && res.status !== 400) throw new Error(`logout failed (${res.status})`);
  },
};

function fromTokenResponse(r: AuthSession.TokenResponse): RawTokenResponse {
  return {
    accessToken: r.accessToken,
    refreshToken: r.refreshToken,
    idToken: r.idToken,
    expiresIn: r.expiresIn,
    issuedAt: r.issuedAt,
  };
}

const storage: SecureStorage = {
  get: (k) => SecureStore.getItemAsync(k),
  // Only readable after the device was unlocked once; never synced to other devices/backups.
  set: (k, v) => SecureStore.setItemAsync(k, v, { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY }),
  remove: (k) => SecureStore.deleteItemAsync(k),
};

let discovery: Promise<AuthSession.DiscoveryDocument> | null = null;

/**
 * Discovery is fetched manually (not via useAutoDiscovery) because the local issuer is plain
 * http://; Keycloak exposes the standard /.well-known/openid-configuration.
 */
export function getDiscovery(): Promise<AuthSession.DiscoveryDocument> {
  if (!discovery) {
    discovery = AuthSession.fetchDiscoveryAsync(getOidcConfig().issuer).catch((err) => {
      discovery = null; // allow retry after network errors
      throw err;
    });
  }
  return discovery;
}

const endpoints = async (): Promise<Endpoints> => {
  const d = await getDiscovery();
  return { tokenEndpoint: d.tokenEndpoint!, revocationEndpoint: d.revocationEndpoint, endSessionEndpoint: d.endSessionEndpoint };
};

// Created lazily: makeRedirectUri needs the Expo manifest, so nothing runs at import time.
let config: ReturnType<typeof buildOidcConfig> | null = null;
let session: OidcSession | null = null;

export function getOidcConfig() {
  return (config ??= buildOidcConfig());
}

export function getOidcSession(): OidcSession {
  return (session ??= new OidcSession(getOidcConfig(), transport, storage, endpoints));
}
