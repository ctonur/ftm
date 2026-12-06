import type { Provider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createRemoteJWKSet, type JWTVerifyGetKey } from 'jose';

/** Injection token for the signing-key resolver used to verify access tokens. */
export const JWKS_KEY_SOURCE = Symbol('JWKS_KEY_SOURCE');

/**
 * Remote JWKS from Keycloak, cached; unknown `kid`s trigger a rate-limited refetch, so key
 * rotation works without restarts. Tests override this provider with a local key set.
 */
export const jwksProvider: Provider = {
  provide: JWKS_KEY_SOURCE,
  inject: [ConfigService],
  useFactory: (config: ConfigService): JWTVerifyGetKey => {
    const issuer = config.getOrThrow<string>('AUTH_OIDC_ISSUER').replace(/\/+$/, '');
    const uri = config.get<string>('AUTH_OIDC_JWKS_URI') ?? `${issuer}/protocol/openid-connect/certs`;
    return createRemoteJWKSet(new URL(uri), {
      timeoutDuration: 5_000,
      cooldownDuration: 30_000,
      cacheMaxAge: 10 * 60_000,
    });
  },
};
