/**
 * End-to-end against the REAL local Keycloak (realm trafik-gozu):
 *   Authorization Code + PKCE (S256) with the public mobile client through Keycloak's real login
 *   form → token exchange → API call verified with Keycloak's real JWKS; refresh rotation;
 *   logout; Google IdP configuration.
 *
 * Needs: Keycloak reachable at KC_TEST_BASE_URL and the test-user passwords in the env
 * (scripts/test-api-integration.sh provides them). Skipped with a clear message otherwise.
 */
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
// @ts-expect-error – plain ESM helper shared with scripts (no type declarations)
import { exchangeCode, loginWithPkce, logout, refresh } from '../../../scripts/lib/oidc-browserless.mjs';

const KC = process.env.KC_TEST_BASE_URL; // e.g. http://127.0.0.1:8180 (reachable from the test runner)
const PUBLIC_URL = process.env.KC_TEST_PUBLIC_URL ?? 'http://localhost:8180'; // token issuer host
const REALM = 'trafik-gozu';
const CLIENT = { baseUrl: KC!, realm: REALM, clientId: 'trafik-gozu-mobile', redirectUri: 'trafikgozu://auth/callback' };
const USERS = {
  citizen: { username: 'vatandas@trafikgozu.local', password: process.env.KC_TEST_CITIZEN_PASSWORD },
  reviewer: { username: 'inceleme@trafikgozu.local', password: process.env.KC_TEST_REVIEWER_PASSWORD },
  admin: { username: 'yonetici@trafikgozu.local', password: process.env.KC_TEST_ADMIN_PASSWORD },
};
const enabled = Boolean(KC && USERS.citizen.password && USERS.reviewer.password && USERS.admin.password);
const d = enabled ? describe : describe.skip;
if (!enabled) console.warn('[auth-keycloak] skipped: KC_TEST_BASE_URL / KC_TEST_*_PASSWORD not set');

// Configure the API for the real issuer BEFORE importing the app (ConfigModule reads env at import).
process.env.AUTH_OIDC_ISSUER = `${PUBLIC_URL}/realms/${REALM}`;
process.env.AUTH_OIDC_JWKS_URI = `${KC}/realms/${REALM}/protocol/openid-connect/certs`;
process.env.AUTH_OIDC_AUDIENCE = 'trafik-gozu-api';
// Dynamic import on purpose: a static import of helpers.js would load AppModule (and its env
// validation) before the overrides above, making the API trust the test issuer instead.
const { createTestApp, submitReport } = await import('./helpers.js');

type Tokens = { access_token: string; refresh_token: string; id_token: string; expires_in: number };
const claims = (jwt: string) => JSON.parse(Buffer.from(jwt.split('.')[1]!, 'base64url').toString()) as Record<string, unknown>;

async function pkceLogin(user: { username: string; password?: string }): Promise<Tokens> {
  const login = await loginWithPkce({ ...CLIENT, username: user.username, password: user.password! });
  if (!login.ok) throw new Error(`login failed: ${login.error}`);
  const ex = await exchangeCode({ ...CLIENT, code: login.code, verifier: login.verifier });
  if (ex.status !== 200) throw new Error(`token exchange failed: ${JSON.stringify(ex.body)}`);
  return ex.body as Tokens;
}

let app: INestApplication<App>;
const http = () => request(app.getHttpServer());

d('Keycloak end-to-end (real IdP)', () => {
  beforeAll(async () => {
    app = await createTestApp({ keySource: 'keycloak' });
  });
  afterAll(async () => {
    await app?.close();
  });

  it('discovery: issuer, PKCE S256, logout and revocation endpoints', async () => {
    const res = await fetch(`${KC}/realms/${REALM}/.well-known/openid-configuration`);
    const doc = (await res.json()) as Record<string, unknown>;
    expect(doc.issuer).toBe(`${PUBLIC_URL}/realms/${REALM}`);
    expect(doc.code_challenge_methods_supported).toContain('S256');
    expect(doc.end_session_endpoint).toMatch(/\/logout$/);
    expect(doc.revocation_endpoint).toMatch(/\/revoke$/);
  });

  it('successful local login (Authorization Code + PKCE, public client, no secret) and API access', async () => {
    const t = await pkceLogin(USERS.citizen);
    const c = claims(t.access_token);
    expect(c).toMatchObject({ iss: `${PUBLIC_URL}/realms/${REALM}`, azp: 'trafik-gozu-mobile', typ: 'Bearer' });
    expect([c.aud].flat()).toContain('trafik-gozu-api');
    expect((c.realm_access as { roles: string[] }).roles).toContain('CITIZEN');
    expect(t.refresh_token).toBeTruthy();

    const me = await http().get('/api/v1/me').set('authorization', `Bearer ${t.access_token}`).expect(200);
    expect(me.body.data).toMatchObject({ email: USERS.citizen.username, roles: ['CITIZEN'], identityProvider: null });

    const submitted = await submitReport(app.getHttpServer(), `Bearer ${t.access_token}`);
    expect(submitted.status).toBe('submitted');
  });

  it('invalid credentials are rejected by Keycloak (no code issued)', async () => {
    const r = await loginWithPkce({ ...CLIENT, username: USERS.citizen.username, password: 'definitely-wrong-password' });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/Geçersiz kullanıcı adı veya şifre|Invalid username or password/);
  });

  it('PKCE is mandatory and bound to the verifier', async () => {
    const noPkce = await fetch(
      `${KC}/realms/${REALM}/protocol/openid-connect/auth?client_id=trafik-gozu-mobile&response_type=code&redirect_uri=${encodeURIComponent(CLIENT.redirectUri)}`,
      { redirect: 'manual' },
    );
    expect(noPkce.headers.get('location')).toMatch(/error=invalid_request/);

    const login = await loginWithPkce({ ...CLIENT, ...USERS.citizen, password: USERS.citizen.password! });
    const wrong = await exchangeCode({ ...CLIENT, code: login.code, verifier: 'x'.repeat(43) });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error).toBe('invalid_grant');
  });

  it('the mobile client cannot use the password grant and has no secret', async () => {
    const res = await fetch(`${KC}/realms/${REALM}/protocol/openid-connect/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'password', client_id: 'trafik-gozu-mobile', username: USERS.citizen.username, password: USERS.citizen.password! }),
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(((await res.json()) as { error: string }).error).toBe('unauthorized_client');
  });

  it('only registered redirect URIs are accepted', async () => {
    const res = await fetch(
      `${KC}/realms/${REALM}/protocol/openid-connect/auth?client_id=trafik-gozu-mobile&response_type=code&redirect_uri=${encodeURIComponent('https://evil.example/cb')}&code_challenge=${'a'.repeat(43)}&code_challenge_method=S256`,
    );
    expect(res.status).toBe(400);
    // Keycloak's Turkish bundle spells it "paremetre"; match the parameter name, not the wording.
    expect(await res.text()).toMatch(/redirect_uri/);
  });

  it('refresh token: returns a new access token, rotates, and the old refresh token is rejected', async () => {
    const t = await pkceLogin(USERS.citizen);
    const r1 = await refresh({ ...CLIENT, refreshToken: t.refresh_token });
    expect(r1.status).toBe(200);
    expect(r1.body.access_token).not.toBe(t.access_token);
    expect(r1.body.refresh_token).not.toBe(t.refresh_token);
    await http().get('/api/v1/me').set('authorization', `Bearer ${r1.body.access_token}`).expect(200);

    const reuse = await refresh({ ...CLIENT, refreshToken: t.refresh_token });
    expect(reuse.status).toBe(400);
    expect(reuse.body.error).toBe('invalid_grant');
  });

  it('logout ends the session: refresh token no longer works', async () => {
    const t = await pkceLogin(USERS.citizen);
    const lo = await logout({ ...CLIENT, refreshToken: t.refresh_token });
    expect(lo.status).toBe(204);
    const after = await refresh({ ...CLIENT, refreshToken: t.refresh_token });
    expect(after.status).toBe(400);
    expect(after.body.error).toBe('invalid_grant');
  });

  it('role authorization with real tokens: reviewer can review, citizen cannot', async () => {
    const citizen = await pkceLogin(USERS.citizen);
    const { id, version } = await submitReport(app.getHttpServer(), `Bearer ${citizen.access_token}`);

    const deny = await http().patch(`/api/v1/reports/${id}`).set('authorization', `Bearer ${citizen.access_token}`).send({ version, status: 'under_review' }).expect(403);
    expect(deny.body.error.code).toBe('FORBIDDEN');

    const reviewer = await pkceLogin(USERS.reviewer);
    expect((await http().get('/api/v1/me').set('authorization', `Bearer ${reviewer.access_token}`).expect(200)).body.data.roles).toEqual(['CITIZEN', 'REVIEWER']);
    await http().patch(`/api/v1/reports/${id}`).set('authorization', `Bearer ${reviewer.access_token}`).send({ version, status: 'under_review' }).expect(200);

    const admin = await pkceLogin(USERS.admin);
    expect((await http().get('/api/v1/me').set('authorization', `Bearer ${admin.access_token}`).expect(200)).body.data.roles).toEqual(['CITIZEN', 'ADMIN']);
  });

  it('a Keycloak ID token is not accepted as an API access token', async () => {
    const t = await pkceLogin(USERS.citizen);
    const res = await http().get('/api/v1/me').set('authorization', `Bearer ${t.id_token}`).expect(401);
    expect(res.body.error.code).toBe('TOKEN_INVALID');
  });

  it('self-registration is enabled (prompt=create shows the registration form)', async () => {
    const res = await fetch(
      `${KC}/realms/${REALM}/protocol/openid-connect/auth?client_id=trafik-gozu-mobile&response_type=code&redirect_uri=${encodeURIComponent(CLIENT.redirectUri)}&prompt=create&code_challenge=${'a'.repeat(43)}&code_challenge_method=S256`,
    );
    expect(await res.text()).toMatch(/kc-register-form/);
  });

  it('Google login configuration matches the environment', async () => {
    const res = await fetch(
      `${KC}/realms/${REALM}/protocol/openid-connect/auth?client_id=trafik-gozu-mobile&response_type=code&redirect_uri=${encodeURIComponent(CLIENT.redirectUri)}&code_challenge=${'a'.repeat(43)}&code_challenge_method=S256`,
    );
    const html = await res.text();
    const googleConfigured = Boolean(process.env.GOOGLE_CLIENT_ID);
    if (googleConfigured) {
      expect(html).toMatch(/social-google|\/broker\/google\/login/);
      // kc_idp_hint=google must redirect straight to Google's authorization endpoint
      const hint = await fetch(
        `${KC}/realms/${REALM}/protocol/openid-connect/auth?client_id=trafik-gozu-mobile&response_type=code&redirect_uri=${encodeURIComponent(CLIENT.redirectUri)}&kc_idp_hint=google&code_challenge=${'a'.repeat(43)}&code_challenge_method=S256`,
        { redirect: 'manual' },
      );
      expect(hint.status).toBe(302);
    } else {
      // Without credentials no half-configured provider is shown (configure.sh removes it).
      expect(html).not.toMatch(/\/broker\/google\/login/);
    }
  });
});
