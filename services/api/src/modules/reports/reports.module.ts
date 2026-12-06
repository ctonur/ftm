import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { EvidenceModule } from '../evidence/evidence.module.js';
import { LocationsModule } from '../locations/locations.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { CategoriesController } from './categories.controller.js';
import { CategoriesService } from './categories.service.js';
import { EvidenceUploadService } from './evidence-upload.service.js';
import { EvidenceController } from './evidence.controller.js';
import { ReportsController } from './reports.controller.js';
import { ReportsService } from './reports.service.js';

@Module({
  imports: [LocationsModule, EvidenceModule, AuditModule, NotificationsModule],
  controllers: [ReportsController, EvidenceController, CategoriesController],
  providers: [ReportsService, EvidenceUploadService, CategoriesService],
})
export class ReportsModule {}
