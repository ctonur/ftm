import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { EvidenceStorageService } from './evidence-storage.service.js';
import { EvidenceVerifierService } from './evidence-verifier.service.js';
import { EvidenceService } from './evidence.service.js';
import { ThumbnailService } from './thumbnail.service.js';

@Module({
  imports: [AuditModule],
  providers: [EvidenceService, EvidenceStorageService, EvidenceVerifierService, ThumbnailService],
  exports: [EvidenceService, EvidenceStorageService, EvidenceVerifierService, ThumbnailService],
})
export class EvidenceModule {}
