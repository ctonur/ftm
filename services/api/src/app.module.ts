import { Module, type MiddlewareConsumer, type NestModule } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import { LoggerModule } from 'nestjs-pino';
import { validateEnv } from './config/env.js';
import { AuditModule } from './modules/audit/audit.module.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { AllExceptionsFilter } from './modules/common/filters/all-exceptions.filter.js';
import { IpRateLimitModule, UserRateLimitModule } from './modules/common/rate-limit/rate-limit.js';
import { RequestContextMiddleware } from './modules/common/http/request-context.middleware.js';
import { ResponseEnvelopeInterceptor } from './modules/common/http/response-envelope.interceptor.js';
import { buildLoggerParams } from './modules/common/logging/logger.config.js';
import { EvidenceModule } from './modules/evidence/evidence.module.js';
import { HealthModule } from './modules/health/health.module.js';
import { LocationsModule } from './modules/locations/locations.module.js';
import { NotificationsModule } from './modules/notifications/notifications.module.js';
import { MetricsModule } from './modules/metrics/metrics.module.js';
import { PrismaModule } from './modules/prisma/prisma.module.js';
import { ReportsModule } from './modules/reports/reports.module.js';
import { UsersModule } from './modules/users/users.module.js';

/** Modular monolith root. Modules communicate via exported providers only (ADR-0007). */
@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, cache: true, validate: validateEnv, ignoreEnvFile: true }),
    LoggerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        buildLoggerParams({
          NODE_ENV: config.getOrThrow<string>('NODE_ENV'),
          LOG_LEVEL: config.getOrThrow<string>('LOG_LEVEL'),
          LOG_PRETTY: config.get<string>('LOG_PRETTY'),
        }),
    }),
    PrismaModule,
    MetricsModule,
    IpRateLimitModule, // before AuthModule: floods are cut before tokens are verified
    AuthModule,
    UserRateLimitModule, // after AuthModule: per-user limits need the authenticated actor
    HealthModule,
    UsersModule,
    ReportsModule,
    EvidenceModule,
    LocationsModule,
    NotificationsModule,
    AuditModule,
  ],
  providers: [
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
    { provide: APP_INTERCEPTOR, useClass: ResponseEnvelopeInterceptor },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestContextMiddleware).forRoutes('*path');
  }
}
