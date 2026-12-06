/**
 * Browserless Authorization Code + PKCE (S256) flow against Keycloak's real login form.
 * Used by integration tests and scripts to prove the exact flow the mobile app uses
 * (public client, no secret), without a browser. Node 22+ (global fetch).
 *
 * It submits the HTML login form exactly like a browser would and captures the redirect
 * to the app's custom-scheme redirect URI.
 */
import { createHash, randomBytes } from 'node:crypto';

const b64url = (buf) => Buffer.from(buf).toString('base64url');

export function createPkce() {
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
}

/** Minimal cookie jar for the Keycloak login session. */
class Jar {
  #cookies = new Map();
  store(res) {
    for (const c of res.headers.getSetCookie?.() ?? []) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      this.#cookies.set(pair.slice(0, i).trim(), pair.slice(i + 1));
    }
  }
  header() {
    return [...this.#cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }
}

function decodeHtml(s) {
  return s.replace(/&amp;/g, '&').replace(/&#x3d;|&#61;/gi, '=').replace(/&quot;/g, '"');
}

/**
 * @param {object} o
 * @param {string} o.baseUrl   Keycloak URL reachable from this process, e.g. http://127.0.0.1:8180
 * @param {string} o.realm
 * @param {string} o.clientId  public client (trafik-gozu-mobile)
 * @param {string} o.redirectUri e.g. trafikgozu://auth/callback
 * @param {string} o.username
 * @param {string} o.password
 * @param {Record<string,string>} [o.extraParams]
 * @returns {Promise<{ ok: true, code: string, verifier: string, state: string } | { ok: false, error: string, html?: string }>}
 */
export async function loginWithPkce(o) {
  const { verifier, challenge } = createPkce();
  const state = b64url(randomBytes(16));
  const jar = new Jar();
  const authUrl = new URL(`${o.baseUrl}/realms/${o.realm}/protocol/openid-connect/auth`);
  Object.entries({
    client_id: o.clientId,
    response_type: 'code',
    redirect_uri: o.redirectUri,
    scope: 'openid profile email',
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    ...(o.extraParams ?? {}),
  }).forEach(([k, v]) => authUrl.searchParams.set(k, v));

  const page = await fetch(authUrl, { redirect: 'manual' });
  jar.store(page);
  if (page.status >= 300 && page.status < 400) {
    return { ok: false, error: `unexpected redirect: ${page.headers.get('location')}` };
  }
  const html = await page.text();
  const action = /<form[^>]*id="kc-form-login"[^>]*action="([^"]+)"/.exec(html)?.[1];
  if (!action) return { ok: false, error: 'login form not found', html };

  const res = await fetch(decodeHtml(action), {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: jar.header() },
    body: new URLSearchParams({ username: o.username, password: o.password, credentialId: '' }),
  });
  const location = res.headers.get('location');
  if (!location || !location.startsWith(o.redirectUri)) {
    const body = await res.text();
    const msg = /<span[^>]*id="input-error"[^>]*>\s*([^<]+?)\s*</.exec(body)?.[1] ?? /kc-feedback-text">([^<]+)</.exec(body)?.[1];
    return { ok: false, error: msg ? decodeHtml(msg) : `login rejected (HTTP ${res.status})`, html: body };
  }
  const params = new URL(location).searchParams;
  if (params.get('error')) return { ok: false, error: params.get('error') };
  if (params.get('state') !== state) return { ok: false, error: 'state mismatch' };
  return { ok: true, code: params.get('code'), verifier, state };
}

export async function exchangeCode({ baseUrl, realm, clientId, redirectUri, code, verifier }) {
  const res = await fetch(`${baseUrl}/realms/${realm}/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', client_id: clientId, redirect_uri: redirectUri, code, code_verifier: verifier }),
  });
  return { status: res.status, body: await res.json() };
}

export async function refresh({ baseUrl, realm, clientId, refreshToken }) {
  const res = await fetch(`${baseUrl}/realms/${realm}/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', client_id: clientId, refresh_token: refreshToken }),
  });
  return { status: res.status, body: await res.json() };
}

/** RP-initiated logout via back-channel: ends the SSO session for this refresh token. */
export async function logout({ baseUrl, realm, clientId, refreshToken }) {
  const res = await fetch(`${baseUrl}/realms/${realm}/protocol/openid-connect/logout`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId, refresh_token: refreshToken }),
  });
  return { status: res.status };
}
