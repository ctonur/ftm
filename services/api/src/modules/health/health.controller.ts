import { Controller, Get, HttpStatus } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiProperty, ApiServiceUnavailableResponse, ApiTags } from '@nestjs/swagger';
import { Public } from '../auth/auth.decorators.js';
import { SkipRateLimit } from '../common/rate-limit/rate-limit.js';
import { ErrorResponse, ResponseMeta } from '../common/dto/api-response.js';
import { AppException, ErrorCode } from '../common/errors.js';
import { HealthService, type HealthReport } from './health.service.js';

class HealthCheckDto {
  @ApiProperty({ example: 'up', enum: ['up', 'down'] }) status: 'up' | 'down';
  @ApiProperty({ example: 4 }) latencyMs: number;
  @ApiProperty({ required: false, example: '3.7.0' }) version?: string;
}
class HealthChecksDto {
  @ApiProperty({ type: HealthCheckDto }) database: HealthCheckDto;
  @ApiProperty({ type: HealthCheckDto }) postgis: HealthCheckDto;
  @ApiProperty({ type: HealthCheckDto, description: 'Evidence object storage (bucket reachable)' }) storage: HealthCheckDto;
}
class HealthDto {
  @ApiProperty({ example: 'ok', enum: ['ok', 'error'] }) status: 'ok' | 'error';
  @ApiProperty({ example: '0.2.0' }) version: string;
  @ApiProperty({ example: 152.3 }) uptimeSeconds: number;
  @ApiProperty({ type: HealthChecksDto }) checks: HealthChecksDto;
}
class HealthEnvelope {
  @ApiProperty({ type: HealthDto }) data: HealthDto;
  @ApiProperty({ type: ResponseMeta }) meta: ResponseMeta;
}

@ApiTags('health')
@Public()
@SkipRateLimit() // probes must never be rate limited
@Controller({ path: 'health', version: '1' })
export class HealthController {
  constructor(private readonly health: HealthService) {}

  @Get()
  @ApiOperation({ summary: 'Readiness: API + database + PostGIS + evidence storage' })
  @ApiOkResponse({ type: HealthEnvelope })
  @ApiServiceUnavailableResponse({ type: ErrorResponse, description: 'A dependency is down' })
  async check(): Promise<HealthReport> {
    const report = await this.health.check();
    if (report.status !== 'ok') {
      throw new AppException(
        ErrorCode.SERVICE_UNAVAILABLE,
        'One or more dependencies are unavailable.',
        HttpStatus.SERVICE_UNAVAILABLE,
        Object.entries(report.checks)
          .filter(([, c]) => c.status === 'down')
          .map(([name]) => ({ field: name, message: `${name} is down` })),
      );
    }
    return report;
  }

  @Get('live')
  @ApiOperation({ summary: 'Liveness: process is running (no dependency checks)' })
  live(): { status: 'ok' } {
    return { status: 'ok' };
  }
}
