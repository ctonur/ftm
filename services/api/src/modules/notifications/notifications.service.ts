import { Injectable, Logger } from '@nestjs/common';
import type { ReportStatusCode } from '../common/report-status.js';

export interface StatusChangedEvent {
  reportId: string;
  trackingCode: string;
  reporterId: string;
  from: ReportStatusCode;
  to: ReportStatusCode;
}

/**
 * Notification seam (Phase 2 = log only).
 *
 * Delivery channels (push, SMS, e-mail) are NOT implemented yet; the on-prem push strategy
 * still needs an ADR (see ADR-0003). This service is called AFTER the DB transaction commits,
 * so a delivery failure can never roll back a status change.
 */
@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  reportStatusChanged(event: StatusChangedEvent): void {
    this.logger.log(
      { event: 'notification.report_status_changed', reportId: event.reportId, from: event.from, to: event.to },
      'Status change notification queued (delivery not implemented)',
    );
  }
}
