import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { errors as joseErrors, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from 'jose';
import { AppException, ErrorCode } from '../common/errors.js';
import { JWKS_KEY_SOURCE } from './jwks.provider.js';

/** Roles the API understands. Keycloak realm roles with the same names (ADR-0009). */
import { APP_ROLES, type AppRole, type VerifiedPrincipal } from '../common/identity.js';

export { APP_ROLES };
export type { AppRole, VerifiedPrincipal };

interface KeycloakClaims extends JWTPayload {
  typ?: string;
  azp?: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
  preferred_username?: string;
  identity_provider?: string;
  realm_access?: { roles?: unknown };
}

/** Only asymmetric algorithms – never HS* (shared secret) or "none". */
const ALLOWED_ALGS = ['RS256', 'RS384', 'RS512', 'PS256', 'PS384', 'PS512', 'ES256', 'ES384', 'ES512', 'EdDSA'];

/**
 * Validates OIDC access tokens (JWT) issued by Keycloak:
 *   signature (JWKS, asymmetric algs only) · `iss` exact match · `aud` contains the API audience ·
 *   `exp`/`nbf` with small clock tolerance · `typ` = Bearer (rejects ID/refresh tokens) · `sub` present.
 * Signing keys come from the injected JWKS key source (see jwks.provider.ts).
 */
@Injectable()
export class TokenVerifierService {
  private readonly logger = new Logger(TokenVerifierService.name);
  private readonly issuer: string;
  private readonly audience: string;
  private readonly clockTolerance: number;

  constructor(
    config: ConfigService,
    @Inject(JWKS_KEY_SOURCE) private readonly jwks: JWTVerifyGetKey,
  ) {
    this.issuer = config.getOrThrow<string>('AUTH_OIDC_ISSUER').replace(/\/+$/, '');
    this.audience = config.getOrThrow<string>('AUTH_OIDC_AUDIENCE');
    this.clockTolerance = Number(config.get('AUTH_CLOCK_TOLERANCE_SECONDS') ?? 30);
  }

  async verify(token: string): Promise<VerifiedPrincipal> {
    let payload: KeycloakClaims;
    try {
      ({ payload } = await jwtVerify<KeycloakClaims>(token, this.jwks, {
        issuer: this.issuer,
        audience: this.audience,
        algorithms: ALLOWED_ALGS,
        clockTolerance: this.clockTolerance,
        requiredClaims: ['exp', 'iat', 'sub'],
      }));
    } catch (err) {
      throw this.toAuthError(err);
    }

    // Keycloak marks token kinds in `typ`; only access tokens may call the API.
    if (payload.typ !== undefined && payload.typ !== 'Bearer') {
      throw unauthorized(ErrorCode.TOKEN_INVALID, 'Token is not an access token.');
    }

    const rawRoles = Array.isArray(payload.realm_access?.roles) ? payload.realm_access.roles : [];
    const roles = APP_ROLES.filter((r) => rawRoles.includes(r));

    return {
      subject: payload.sub!,
      email: typeof payload.email === 'string' ? payload.email : null,
      emailVerified: payload.email_verified === true,
      name: typeof payload.name === 'string' ? payload.name : null,
      roles,
      identityProvider: typeof payload.identity_provider === 'string' ? payload.identity_provider : null,
      clientId: typeof payload.azp === 'string' ? payload.azp : null,
    };
  }

  private toAuthError(err: unknown): AppException {
    if (err instanceof joseErrors.JWTExpired) {
      return unauthorized(ErrorCode.TOKEN_EXPIRED, 'Access token has expired.');
    }
    if (err instanceof joseErrors.JWKSTimeout || (err instanceof Error && /fetch failed|ECONNREFUSED|ENOTFOUND/.test(err.message))) {
      this.logger.error({ err }, 'Unable to fetch signing keys from the identity provider');
      return new AppException(ErrorCode.SERVICE_UNAVAILABLE, 'Authentication service is unavailable.', HttpStatus.SERVICE_UNAVAILABLE);
    }
    if (err instanceof joseErrors.JWTClaimValidationFailed) {
      // Do not echo claim values back; say which check failed.
      return unauthorized(ErrorCode.TOKEN_INVALID, `Access token rejected (${err.claim} check failed).`);
    }
    return unauthorized(ErrorCode.TOKEN_INVALID, 'Access token is invalid.');
  }
}

function unauthorized(code: ErrorCode, message: string): AppException {
  return new AppException(code, message, HttpStatus.UNAUTHORIZED);
}
