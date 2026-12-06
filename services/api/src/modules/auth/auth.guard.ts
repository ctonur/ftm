import { HttpStatus, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { RequestContext } from '../common/context/request-context.js';
import { AppException, ErrorCode } from '../common/errors.js';
import { UsersService } from '../users/users.service.js';
import { IS_PUBLIC_KEY, ROLES_KEY } from './auth.decorators.js';
import { TokenVerifierService, type AppRole } from './token-verifier.service.js';

/** The authenticated caller, derived ONLY from a verified access token. */
export interface Actor {
  /** Local user id (users.id). */
  id: string;
  /** Keycloak subject (`sub`). */
  subject: string;
  /** Roles from the CURRENT token (authoritative). */
  roles: AppRole[];
  email: string | null;
}

export type RequestWithActor = Request & { actor?: Actor };

const BEARER = /^Bearer ([A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+)$/;

/**
 * Global guard (registered as APP_GUARD): every route requires a valid bearer token unless marked
 * @Public(). Then enforces @Roles(...) if present. Default-deny: new endpoints are protected
 * automatically.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly verifier: TokenVerifierService,
    private readonly users: UsersService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, targets)) return true;

    const req = context.switchToHttp().getRequest<RequestWithActor>();
    const header = req.headers.authorization;
    const token = header ? BEARER.exec(header)?.[1] : undefined;
    if (!token) {
      throw new AppException(
        header ? ErrorCode.TOKEN_INVALID : ErrorCode.UNAUTHORIZED,
        header ? 'Malformed Authorization header.' : 'Authentication required.',
        HttpStatus.UNAUTHORIZED,
      );
    }

    const principal = await this.verifier.verify(token);
    if (principal.roles.length === 0) {
      throw new AppException(ErrorCode.FORBIDDEN, 'Account has no application role.', HttpStatus.FORBIDDEN);
    }

    const user = await this.users.resolvePrincipal(principal);
    req.actor = { id: user.id, subject: principal.subject, roles: principal.roles, email: user.email };
    const ctx = RequestContext.get();
    if (ctx) ctx.userId = user.id;

    const required = this.reflector.getAllAndOverride<AppRole[] | undefined>(ROLES_KEY, targets);
    if (required && required.length > 0 && !required.some((r) => principal.roles.includes(r))) {
      throw new AppException(ErrorCode.FORBIDDEN, 'You do not have permission to perform this action.', HttpStatus.FORBIDDEN);
    }
    return true;
  }
}
