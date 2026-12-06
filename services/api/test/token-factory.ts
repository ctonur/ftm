/**
 * Test-only token factory: mints RS256 access tokens with Keycloak's claim layout, signed by a
 * key that exists only in memory. The app under test is wired to trust this key through the
 * JWKS_KEY_SOURCE provider override (see helpers.createTestApp) – production code is unchanged.
 *
 * Tests that must prove compatibility with the REAL Keycloak use test/auth-keycloak.int-spec.ts.
 */
import { randomUUID } from 'node:crypto';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type CryptoKey, type JWK, type JWTVerifyGetKey } from 'jose';

export const TEST_ISSUER = 'http://test-idp.local/realms/trafik-gozu';
export const TEST_AUDIENCE = 'trafik-gozu-api';

type Role = 'CITIZEN' | 'REVIEWER' | 'ADMIN';

export interface TestIdentity {
  sub: string;
  email: string;
  roles: Role[];
  name?: string;
  identityProvider?: string;
}

let keyPair: { privateKey: CryptoKey; jwks: JWTVerifyGetKey } | undefined;

async function keys() {
  if (!keyPair) {
    const { privateKey, publicKey } = await generateKeyPair('RS256');
    const jwk: JWK = { ...(await exportJWK(publicKey)), kid: 'test-key', alg: 'RS256', use: 'sig' };
    keyPair = { privateKey, jwks: createLocalJWKSet({ keys: [jwk] }) };
  }
  return keyPair;
}

export async function testKeySource(): Promise<JWTVerifyGetKey> {
  return (await keys()).jwks;
}

export function newIdentity(roles: Role[] = ['CITIZEN'], extra: Partial<TestIdentity> = {}): TestIdentity {
  const sub = randomUUID();
  return { sub, email: `${roles[roles.length - 1]!.toLowerCase()}-${sub.slice(0, 8)}@test.local`, roles, ...extra };
}

export async function accessToken(id: TestIdentity, claimOverrides: Record<string, unknown> = {}): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const claims: Record<string, unknown> = {
    iss: TEST_ISSUER,
    aud: [TEST_AUDIENCE, 'account'],
    sub: id.sub,
    typ: 'Bearer',
    azp: 'trafik-gozu-mobile',
    email: id.email,
    email_verified: true,
    name: id.name ?? `Test ${id.roles.join('/')}`,
    realm_access: { roles: [...id.roles, 'offline_access', 'default-roles-trafik-gozu'] },
    ...(id.identityProvider ? { identity_provider: id.identityProvider } : {}),
    iat: now,
    exp: now + 300,
    jti: randomUUID(),
    ...claimOverrides,
  };
  const clean = Object.fromEntries(Object.entries(claims).filter(([, v]) => v !== undefined));
  return new SignJWT(clean).setProtectedHeader({ alg: 'RS256', kid: 'test-key', typ: 'JWT' }).sign((await keys()).privateKey);
}

/** Convenience: Authorization header for an identity. */
export async function bearer(id: TestIdentity): Promise<{ authorization: string }> {
  return { authorization: `Bearer ${await accessToken(id)}` };
}
