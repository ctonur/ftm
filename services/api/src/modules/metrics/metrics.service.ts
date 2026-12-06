import { Injectable } from '@nestjs/common';
import { collectDefaultMetrics, Counter, Gauge, Histogram, Registry } from 'prom-client';

/**
 * Prometheus metrics (docs/observability/observability-architecture.md). One registry per application instance.
 * Label values are low-cardinality on purpose: HTTP routes are the matched route PATTERN (`/reports/:reportId`), never the
 * raw URL, and nothing personal (user, report or evidence ids, IP addresses) is ever used as a label.
 */
@Injectable()
export class MetricsService {
  readonly registry = new Registry();

  readonly httpDuration = new Histogram({
    name: 'http_server_request_duration_seconds',
    help: 'HTTP request duration',
    labelNames: ['method', 'route', 'status_class'] as const,
    buckets: [0.005, 0.025, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30],
    registers: [this.registry],
  });
  readonly httpInFlight = new Gauge({ name: 'http_server_requests_in_flight', help: 'Requests currently being processed', registers: [this.registry] });
  readonly rateLimited = new Counter({ name: 'tg_rate_limited_total', help: 'Requests rejected by rate limiting', labelNames: ['scope'] as const, registers: [this.registry] });
  readonly uploadAuthorizations = new Counter({ name: 'tg_upload_authorizations_total', help: 'Upload authorizations issued', labelNames: ['mode'] as const, registers: [this.registry] });
  readonly evidenceVerification = new Counter({
    name: 'tg_evidence_verification_total',
    help: 'Evidence verification outcomes (verified or the rejection reason)',
    labelNames: ['result'] as const,
    registers: [this.registry],
  });
  readonly evidenceBytes = new Counter({ name: 'tg_evidence_verified_bytes_total', help: 'Bytes of verified evidence', registers: [this.registry] });
  readonly thumbnailJobs = new Counter({ name: 'tg_thumbnail_jobs_total', help: 'Derived-preview jobs by result', labelNames: ['result'] as const, registers: [this.registry] });
  readonly reportsSubmitted = new Counter({ name: 'tg_reports_submitted_total', help: 'Reports moved from draft to submitted', registers: [this.registry] });

  constructor() {
    collectDefaultMetrics({ register: this.registry, prefix: 'tg_api_' });
  }

  render(): Promise<string> {
    return this.registry.metrics();
  }
}
