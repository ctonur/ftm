import { createServer, type Server } from 'node:http';
import { Global, Injectable, Logger, Module, type MiddlewareConsumer, type NestMiddleware, type NestModule, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { NextFunction, Request, Response } from 'express';
import { MetricsService } from './metrics.service.js';

/**
 * Serves /metrics on a SEPARATE port (METRICS_PORT, default 9464; 0 = off) that is never published by Compose and never
 * routed by an ingress: metrics are for the monitoring system inside the network, not for the internet, and they stay
 * outside the authenticated, rate-limited public API. Bind address: METRICS_HOST (loopback by default; containers use 0.0.0.0).
 */
@Injectable()
export class MetricsServer implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(MetricsServer.name);
  private server?: Server;

  constructor(
    private readonly metrics: MetricsService,
    private readonly config: ConfigService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    const port = this.config.get<number>('METRICS_PORT') ?? 0;
    if (port === 0) return;
    const host = this.config.get<string>('METRICS_HOST') ?? '127.0.0.1';
    this.server = createServer((req, res) => {
      if (req.method === 'GET' && req.url === '/metrics') {
        this.metrics.render().then(
          (body) => res.writeHead(200, { 'content-type': this.metrics.registry.contentType, 'cache-control': 'no-store' }).end(body),
          () => res.writeHead(500).end(),
        );
      } else {
        res.writeHead(404).end();
      }
    });
    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(port, host, resolve);
    });
    this.logger.log(`Metrics on ${host}:${port}/metrics (internal only)`);
  }

  get address(): { port: number } | null {
    const a = this.server?.address();
    return a && typeof a === 'object' ? { port: a.port } : null;
  }

  async onApplicationShutdown(): Promise<void> {
    await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
  }
}

/** Records duration, in-flight count and status class of every API request, labelled by the matched route pattern. */
@Injectable()
export class HttpMetricsMiddleware implements NestMiddleware {
  constructor(private readonly metrics: MetricsService) {}

  use(req: Request, res: Response, next: NextFunction): void {
    const start = process.hrtime.bigint();
    this.metrics.httpInFlight.inc();
    res.once('close', () => {
      this.metrics.httpInFlight.dec();
      // For URLs no controller handles, Express still exposes the wildcard route of THIS middleware (`/api*path`): label those "unmatched".
      const pattern = typeof req.route?.path === 'string' && !req.route.path.includes('*') ? req.route.path : null;
      const route = pattern ? `${req.baseUrl ?? ''}${pattern}` : 'unmatched';
      this.metrics.httpDuration.observe(
        { method: req.method, route, status_class: `${Math.floor(res.statusCode / 100)}xx` },
        Number(process.hrtime.bigint() - start) / 1e9,
      );
    });
    next();
  }
}

@Global()
@Module({ providers: [MetricsService, MetricsServer, HttpMetricsMiddleware], exports: [MetricsService, MetricsServer] })
export class MetricsModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(HttpMetricsMiddleware).forRoutes('*path');
  }
}
