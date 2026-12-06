import { HttpStatus, Injectable } from '@nestjs/common';
import type { ViolationCategory } from '../../generated/prisma/client.js';
import { AppException, ErrorCode } from '../common/errors.js';
import { PrismaService } from '../prisma/prisma.service.js';

export interface CategoryView {
  code: string;
  label: string;
  description: string | null;
  icon: string | null;
  minEvidence: number;
  maxEvidence: number;
  allowedMediaKinds: ('photo' | 'video')[];
  maxVideoSeconds: number | null;
}

/** Catalogue of violation categories (data-driven, ADR-0010). Cached briefly: it changes rarely. */
@Injectable()
export class CategoriesService {
  private cache: { at: number; rows: ViolationCategory[] } | null = null;
  private static readonly TTL_MS = 30_000;

  constructor(private readonly prisma: PrismaService) {}

  async listEnabled(): Promise<CategoryView[]> {
    return (await this.enabledRows()).map(toView);
  }

  /** Returns the enabled category or throws 400 with a field error (unknown/disabled). */
  async requireEnabled(code: string, field = 'category'): Promise<ViolationCategory> {
    const row = (await this.enabledRows()).find((c) => c.code === code);
    if (!row) {
      throw new AppException(ErrorCode.VALIDATION_FAILED, 'Request validation failed.', HttpStatus.BAD_REQUEST, [
        { field, message: `${field} '${code}' is not an active violation category` },
      ]);
    }
    return row;
  }

  /** Any category (enabled or not) – existing reports keep their category if it is disabled later. */
  async find(code: string): Promise<ViolationCategory | null> {
    return this.prisma.violationCategory.findUnique({ where: { code } });
  }

  private async enabledRows(): Promise<ViolationCategory[]> {
    if (this.cache && Date.now() - this.cache.at < CategoriesService.TTL_MS) return this.cache.rows;
    const rows = await this.prisma.violationCategory.findMany({ where: { enabled: true }, orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }] });
    this.cache = { at: Date.now(), rows };
    return rows;
  }
}

export function toView(c: ViolationCategory): CategoryView {
  return {
    code: c.code,
    label: c.labelTr,
    description: c.descriptionTr,
    icon: c.icon,
    minEvidence: c.minEvidence,
    maxEvidence: c.maxEvidence,
    allowedMediaKinds: c.allowedMediaKinds.map((k) => (k === 'PHOTO' ? 'photo' : 'video')),
    maxVideoSeconds: c.maxVideoSeconds,
  };
}
