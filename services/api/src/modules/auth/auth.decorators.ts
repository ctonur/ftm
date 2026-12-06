import { applyDecorators, createParamDecorator, SetMetadata, type ExecutionContext } from '@nestjs/common';
import { ApiExtension } from '@nestjs/swagger';
import type { Actor, RequestWithActor } from './auth.guard.js';
import type { AppRole } from './token-verifier.service.js';

export const IS_PUBLIC_KEY = 'auth:isPublic';
export const ROLES_KEY = 'auth:roles';

/** Opt a route out of authentication (health checks, docs). Everything else is protected. */
/** Also published in the OpenAPI document (x-access) so the API inventory is generated, not hand-maintained. */
export const Public = () => applyDecorators(SetMetadata(IS_PUBLIC_KEY, true), ApiExtension('x-access', 'public'));

/** Require at least one of the given roles (from the verified token). */
export const Roles = (...roles: AppRole[]) => applyDecorators(SetMetadata(ROLES_KEY, roles), ApiExtension('x-roles', roles));

/** Injects the authenticated actor resolved by AuthGuard. */
export const CurrentActor = createParamDecorator((_data: unknown, ctx: ExecutionContext): Actor => {
  const actor = ctx.switchToHttp().getRequest<RequestWithActor>().actor;
  if (!actor) throw new Error('CurrentActor used on a public route');
  return actor;
});
