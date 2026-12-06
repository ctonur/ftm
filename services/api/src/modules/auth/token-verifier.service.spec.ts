import { ConfigService } from '@nestjs/config';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type CryptoKey, type JWK } from 'jose';
import { AppException } from '../common/errors.js';
import { TokenVerifierService } from './token-verifier.service.js';

const ISSUER = 'http://localhost:8180/realms/trafik-gozu';
const AUDIENCE = 'trafik-gozu-api';

let trustedKey: CryptoKey;
let untrustedKey: CryptoKey;
let verifier: TokenVerifierService;

beforeAll(async () => {
  const trusted = await generateKeyPair('RS256');
  trustedKey = trusted.privateKey;
  ({ privateKey: untrustedKey } = await generateKeyPair('RS256'));
  const jwk: JWK = { ...(await exportJWK(trusted.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
  const config = new ConfigService({ AUTH_OIDC_ISSUER: ISSUER, AUTH_OIDC_AUDIENCE: AUDIENCE, AUTH_CLOCK_TOLERANCE_SECONDS: 30 });
  verifier = new TokenVerifierService(config, createLocalJWKSet({ keys: [jwk] }));
});

const now = () => Math.floor(Date.now() / 1000);

function token(overrides: Record<string, unknown> = {}, opts: { key?: CryptoKey; kid?: string; alg?: string } = {}) {
  const claims = {
    iss: ISSUER,
    aud: [AUDIENCE, 'account'],
    sub: 'kc-user-1',
    typ: 'Bearer',
    azp: 'trafik-gozu-mobile',
    email: 'vatandas@trafikgozu.local',
    email_verified: true,
    name: 'Demo Vatandaş',
    realm_access: { roles: ['CITIZEN', 'offline_access', 'default-roles-trafik-gozu'] },
    iat: now(),
    exp: now() + 300,
    ...overrides,
  };
  const clean = Object.fromEntries(Object.entries(claims).filter(([, v]) => v !== undefined));
  return new SignJWT(clean)
    .setProtectedHeader({ alg: opts.alg ?? 'RS256', kid: opts.kid ?? 'k1', typ: 'JWT' })
    .sign(opts.key ?? trustedKey);
}

async function errorCode(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return 'NO_ERROR';
  } catch (e) {
    return e instanceof AppException ? `${e.getStatus()} ${e.code}` : `UNEXPECTED ${(e as Error).message}`;
  }
}

describe('TokenVerifierService', () => {
  it('accepts a valid access token and maps the principal (only known app roles)', async () => {
    const p = await verifier.verify(await token());
    expect(p).toEqual({
      subject: 'kc-user-1',
      email: 'vatandas@trafikgozu.local',
      emailVerified: true,
      name: 'Demo Vatandaş',
      roles: ['CITIZEN'],
      identityProvider: null,
      clientId: 'trafik-gozu-mobile',
    });
  });

  it('maps the brokered identity provider (Google)', async () => {
    expect((await verifier.verify(await token({ identity_provider: 'google' }))).identityProvider).toBe('google');
  });

  it('rejects an expired token with TOKEN_EXPIRED', async () => {
    expect(await errorCode(verifier.verify(await token({ iat: now() - 900, exp: now() - 600 })))).toBe('401 TOKEN_EXPIRED');
  });

  it('tolerates small clock skew but not more', async () => {
    expect(await errorCode(verifier.verify(await token({ exp: now() - 10 })))).toBe('NO_ERROR');
    expect(await errorCode(verifier.verify(await token({ exp: now() - 60 })))).toBe('401 TOKEN_EXPIRED');
  });

  it('rejects a token not yet valid (nbf in the future)', async () => {
    expect(await errorCode(verifier.verify(await token({ nbf: now() + 600 })))).toBe('401 TOKEN_INVALID');
  });

  it('rejects a wrong issuer', async () => {
    expect(await errorCode(verifier.verify(await token({ iss: 'http://evil.example/realms/trafik-gozu' })))).toBe('401 TOKEN_INVALID');
    expect(await errorCode(verifier.verify(await token({ iss: 'http://localhost:8180/realms/master' })))).toBe('401 TOKEN_INVALID');
  });

  it('rejects a wrong or missing audience (token for another client)', async () => {
    expect(await errorCode(verifier.verify(await token({ aud: 'account' })))).toBe('401 TOKEN_INVALID');
    expect(await errorCode(verifier.verify(await token({ aud: undefined })))).toBe('401 TOKEN_INVALID');
  });

  it('rejects a token signed by an untrusted key (same kid)', async () => {
    expect(await errorCode(verifier.verify(await token({}, { key: untrustedKey })))).toBe('401 TOKEN_INVALID');
  });

  it('rejects an unknown kid', async () => {
    expect(await errorCode(verifier.verify(await token({}, { kid: 'other' })))).toBe('401 TOKEN_INVALID');
  });

  it('rejects alg=none and HS256 (algorithm confusion)', async () => {
    const [, p] = (await token()).split('.');
    const none = `${Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')}.${p}.`;
    expect(await errorCode(verifier.verify(none))).toBe('401 TOKEN_INVALID');
    const hs = await new SignJWT({ iss: ISSUER, aud: AUDIENCE, sub: 'x', iat: now(), exp: now() + 60 })
      .setProtectedHeader({ alg: 'HS256', kid: 'k1' })
      .sign(new TextEncoder().encode('a'.repeat(32)));
    expect(await errorCode(verifier.verify(hs))).toBe('401 TOKEN_INVALID');
  });

  it('rejects a tampered payload (role escalation attempt)', async () => {
    const [h, , s] = (await token()).split('.');
    const forged = Buffer.from(
      JSON.stringify({ iss: ISSUER, aud: AUDIENCE, sub: 'kc-user-1', typ: 'Bearer', realm_access: { roles: ['ADMIN'] }, iat: now(), exp: now() + 300 }),
    ).toString('base64url');
    expect(await errorCode(verifier.verify(`${h}.${forged}.${s}`))).toBe('401 TOKEN_INVALID');
  });

  it('rejects ID tokens / refresh tokens used as access tokens', async () => {
    expect(await errorCode(verifier.verify(await token({ typ: 'ID' })))).toBe('401 TOKEN_INVALID');
    expect(await errorCode(verifier.verify(await token({ typ: 'Refresh' })))).toBe('401 TOKEN_INVALID');
  });

  it('rejects tokens without sub or exp', async () => {
    expect(await errorCode(verifier.verify(await token({ sub: undefined })))).toBe('401 TOKEN_INVALID');
    expect(await errorCode(verifier.verify(await token({ exp: undefined })))).toBe('401 TOKEN_INVALID');
  });

  it('rejects garbage', async () => {
    expect(await errorCode(verifier.verify('not.a.jwt'))).toBe('401 TOKEN_INVALID');
  });

  it('ignores unknown realm roles and never grants roles from other claims', async () => {
    const p = await verifier.verify(await token({ realm_access: { roles: ['SUPERUSER', 'admin'] }, roles: ['ADMIN'] }));
    expect(p.roles).toEqual([]);
  });
});
