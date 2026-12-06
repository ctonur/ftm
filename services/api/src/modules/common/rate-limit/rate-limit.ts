import { applyDecorators, CanActivate, HttpStatus, Inject, Injectable, Module, Optional, SetMetadata, type ExecutionContext } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiExtension } from '@nestjs/swagger';
import { APP_GUARD, Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import { MetricsService } from '../../metrics/metrics.service.js';
import { AppException, ErrorCode } from '../errors.js';

/**
 * Rate limiting (ADR-0013, OWASP API4 "Unrestricted Resource Consumption").
 *
 *   ip    – per client IP, shared by ALL routes, runs BEFORE authentication so that token-guessing and
 *           JWT-verification floods are cut off cheaply.
 *   user  – per authenticated user (id from the verified token) and per route, runs AFTER authentication.
 *           Routes that cost real work (creating reports, issuing upload/download URLs, verification) use the
 *           stricter "write" budget via @WriteRateLimit().
 *
 * Algorithm: sliding-window counter (current window + the weighted share of the previous one) – no burst of 2× the
 * limit at window boundaries, O(1) memory per key. Counters live in process memory (one API instance). With several
 * replicas implement RateLimitStore on a shared store (Redis) or enforce limits at the ingress as well
 * (docs/devops/deployment-readiness.md). Behind a reverse proxy set TRUST_PROXY_HOPS, otherwise all clients share the
 * proxy's address.
 */
export const WINDOW_MS = 60_000;

export interface RateLimitDecision {
  /** Requests counted in the sliding window, including this one. */
  count: number;
  /** Milliseconds until the oldest counted request leaves the window (≈ when a retry can succeed). */
  retryAfterMs: number;
}

export interface RateLimitStore {
  hit(key: string, windowMs: number, now: number): RateLimitDecision | Promise<RateLimitDecision>;
}

interface Bucket {
  windowStart: number;
  current: number;
  previous: number;
}

export class MemoryRateLimitStore implements RateLimitStore {
  private readonly buckets = new Map<string, Bucket>();
  private lastSweep = 0;

  hit(key: string, windowMs: number, now: number): RateLimitDecision {
    this.sweep(now, windowMs);
    let b = this.buckets.get(key);
    if (!b) {
      b = { windowStart: now - (now % windowMs), current: 0, previous: 0 };
      this.buckets.set(key, b);
    }
    const start = now - (now % windowMs);
    if (start !== b.windowStart) {
      b.previous = start - b.windowStart === windowMs ? b.current : 0; // a gap of ≥ 2 windows forgets everything
      b.current = 0;
      b.windowStart = start;
    }
    b.current += 1;
    const elapsed = now - b.windowStart;
    const count = b.current + Math.floor(b.previous * (1 - elapsed / windowMs));
    return { count, retryAfterMs: Math.max(1, windowMs - elapsed) };
  }

  /** Drops idle keys so the map cannot grow without bound (an attacker rotating IPs/ids must not exhaust memory). */
  private sweep(now: number, windowMs: number): void {
    if (now - this.lastSweep < windowMs) return;
    this.lastSweep = now;
    for (const [k, b] of this.buckets) if (now - b.windowStart >= 2 * windowMs) this.buckets.delete(k);
  }

  get size(): number {
    return this.buckets.size;
  }
}

export const RATE_LIMIT_STORE = Symbol('RATE_LIMIT_STORE');
const WRITE_KEY = 'rate-limit:write';
const SKIP_KEY = 'rate-limit:skip';

/** Stricter per-user budget for expensive routes (default 30/min, RATE_LIMIT_WRITE_PER_MINUTE). */
export const WriteRateLimit = () => applyDecorators(SetMetadata(WRITE_KEY, true), ApiExtension('x-rate-limit', 'write'));
/** Exempt a route/controller (health probes). */
export const SkipRateLimit = () => applyDecorators(SetMetadata(SKIP_KEY, true), ApiExtension('x-rate-limit', 'none'));

/** The only thing the limiter needs from authentication: who the caller is (set by AuthGuard). */
type RequestWithActor = Request & { actor?: { id: string } };

abstract class RateLimitGuard implements CanActivate {
  constructor(
    protected readonly store: RateLimitStore,
    protected readonly config: ConfigService,
    protected readonly reflector: Reflector,
    protected readonly metrics?: MetricsService,
  ) {}

  protected abstract readonly scope: 'ip' | 'user';
  protected abstract budget(ctx: ExecutionContext, req: Request): { key: string; limit: number };
  protected readonly exposeHeaders: boolean = false;

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (this.config.get<string>('RATE_LIMIT_ENABLED') === 'false') return true;
    if (this.reflector.getAllAndOverride<boolean>(SKIP_KEY, [ctx.getHandler(), ctx.getClass()])) return true;
    const http = ctx.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();
    const { key, limit } = this.budget(ctx, req);

    const now = Date.now();
    const d = await this.store.hit(key, WINDOW_MS, now);
    const retryAfter = Math.ceil(d.retryAfterMs / 1000);
    if (this.exposeHeaders) {
      res.setHeader('RateLimit-Limit', String(limit));
      res.setHeader('RateLimit-Remaining', String(Math.max(0, limit - d.count)));
      res.setHeader('RateLimit-Reset', String(retryAfter));
    }
    if (d.count > limit) {
      res.setHeader('Retry-After', String(retryAfter));
      this.metrics?.rateLimited.inc({ scope: this.scope });
      throw new AppException(ErrorCode.RATE_LIMITED, 'Too many requests. Please slow down and retry later.', HttpStatus.TOO_MANY_REQUESTS);
    }
    return true;
  }
}

@Injectable()
export class IpRateLimitGuard extends RateLimitGuard {
  protected readonly scope = 'ip' as const;
  constructor(@Inject(RATE_LIMIT_STORE) store: RateLimitStore, config: ConfigService, reflector: Reflector, @Optional() metrics?: MetricsService) {
    super(store, config, reflector, metrics);
  }
  protected budget(_ctx: ExecutionContext, req: Request) {
    return { key: `ip:${req.ip ?? 'unknown'}`, limit: this.config.get<number>('RATE_LIMIT_IP_PER_MINUTE') ?? 600 };
  }
}

@Injectable()
export class UserRateLimitGuard extends RateLimitGuard {
  protected override readonly exposeHeaders = true;
  protected readonly scope = 'user' as const;
  constructor(@Inject(RATE_LIMIT_STORE) store: RateLimitStore, config: ConfigService, reflector: Reflector, @Optional() metrics?: MetricsService) {
    super(store, config, reflector, metrics);
  }
  protected budget(ctx: ExecutionContext, req: Request) {
    const actor = (req as RequestWithActor).actor;
    const write = this.reflector.getAllAndOverride<boolean>(WRITE_KEY, [ctx.getHandler(), ctx.getClass()]);
    const route = `${ctx.getClass().name}.${ctx.getHandler().name}`;
    return {
      // Unauthenticated callers on public routes fall back to their IP.
      key: `user:${actor?.id ?? `ip:${req.ip ?? 'unknown'}`}:${route}`,
      limit: write ? (this.config.get<number>('RATE_LIMIT_WRITE_PER_MINUTE') ?? 30) : (this.config.get<number>('RATE_LIMIT_USER_PER_MINUTE') ?? 120),
    };
  }
}

@Module({
  providers: [{ provide: RATE_LIMIT_STORE, useFactory: () => new MemoryRateLimitStore() }, IpRateLimitGuard, UserRateLimitGuard], // one store per application instance (not per process)
  exports: [RATE_LIMIT_STORE, IpRateLimitGuard, UserRateLimitGuard],
})
class RateLimitCoreModule {}

/** Import BEFORE AuthModule: global guards run in module import order. */
@Module({ imports: [RateLimitCoreModule], providers: [{ provide: APP_GUARD, useExisting: IpRateLimitGuard }] })
export class IpRateLimitModule {}

/** Import AFTER AuthModule: needs `req.actor`. */
@Module({ imports: [RateLimitCoreModule], providers: [{ provide: APP_GUARD, useExisting: UserRateLimitGuard }] })
export class UserRateLimitModule {}
