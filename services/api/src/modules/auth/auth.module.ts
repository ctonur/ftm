import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { UsersModule } from '../users/users.module.js';
import { AuthGuard } from './auth.guard.js';
import { MeController } from './me.controller.js';
import { jwksProvider } from './jwks.provider.js';
import { TokenVerifierService } from './token-verifier.service.js';

/** OIDC bearer-token authentication + role-based authorization (ADR-0009). Global default-deny guard. */
@Module({
  imports: [UsersModule],
  controllers: [MeController],
  providers: [jwksProvider, TokenVerifierService, { provide: APP_GUARD, useClass: AuthGuard }],
  exports: [TokenVerifierService],
})
export class AuthModule {}
