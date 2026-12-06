import { Module } from '@nestjs/common';
import { EvidenceModule } from '../evidence/evidence.module.js';
import { HealthController } from './health.controller.js';
import { HealthService } from './health.service.js';

@Module({
  imports: [EvidenceModule],
  controllers: [HealthController],
  providers: [HealthService],
})
export class HealthModule {}
