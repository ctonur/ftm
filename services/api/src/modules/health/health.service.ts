import { Injectable } from '@nestjs/common';
import { EvidenceStorageService } from '../evidence/evidence-storage.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { APP_VERSION } from '../../version.js';

export interface DependencyCheck {
  status: 'up' | 'down';
  latencyMs: number;
  version?: string;
}

export interface HealthReport {
  status: 'ok' | 'error';
  version: string;
  uptimeSeconds: number;
  checks: { database: DependencyCheck; postgis: DependencyCheck; storage: DependencyCheck };
}

const CHECK_TIMEOUT_MS = 3_000;

@Injectable()
export class HealthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: EvidenceStorageService,
  ) {}

  async check(): Promise<HealthReport> {
    const database = await this.timed(async () => {
      await this.prisma.$queryRaw`SELECT 1`;
      return undefined;
    });
    const postgis =
      database.status === 'up'
        ? await this.timed(async () => {
            const rows = await this.prisma.$queryRaw<{ v: string }[]>`SELECT postgis_lib_version() AS v`;
            return rows[0]?.v;
          })
        : { status: 'down' as const, latencyMs: 0 };
    const storage = await this.timed(async () => {
      if (!(await this.storage.isHealthy())) throw new Error('bucket unavailable');
      return undefined;
    });

    return {
      status: [database, postgis, storage].every((c) => c.status === 'up') ? 'ok' : 'error',
      version: APP_VERSION,
      uptimeSeconds: Math.round(process.uptime() * 10) / 10,
      checks: { database, postgis, storage },
    };
  }

  private async timed(fn: () => Promise<string | undefined>): Promise<DependencyCheck> {
    const start = performance.now();
    try {
      const version = await Promise.race([
        fn(),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), CHECK_TIMEOUT_MS).unref()),
      ]);
      return { status: 'up', latencyMs: Math.round(performance.now() - start), ...(version ? { version } : {}) };
    } catch {
      return { status: 'down', latencyMs: Math.round(performance.now() - start) };
    }
  }
}
