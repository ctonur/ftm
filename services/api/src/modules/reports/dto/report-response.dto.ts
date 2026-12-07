import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PaginationMeta, ResponseMeta } from '../../common/dto/api-response.js';
import { REPORT_STATUSES, type ReportStatusCode } from '../report.constants.js';

export class LocationResponseDto {
  @ApiProperty({ example: 41.0082 }) latitude: number;
  @ApiProperty({ example: 28.9784 }) longitude: number;
  @ApiPropertyOptional({ nullable: true, type: Number, example: 8.5 }) accuracyM: number | null;
  @ApiProperty({ enum: ['device_gps', 'manual', 'unknown'], description: 'Client-reported origin. Coordinates are NOT independently verified.' })
  source: 'device_gps' | 'manual' | 'unknown';
  @ApiPropertyOptional({ nullable: true, type: String, format: 'date-time', description: 'GPS fix time on the DEVICE clock (untrusted)' }) capturedAt: string | null;
  @ApiPropertyOptional({ nullable: true, type: Boolean, description: 'Device reported a mock-location provider (Android); null = unknown' }) mockProvider: boolean | null;
  @ApiPropertyOptional({ nullable: true, type: String }) address: string | null;
  @ApiPropertyOptional({ nullable: true, type: String }) city: string | null;
  @ApiPropertyOptional({ nullable: true, type: String }) district: string | null;
  @ApiPropertyOptional({ nullable: true, type: String, enum: ['granted', 'denied', 'undetermined'], description: 'Client-reported permission state; null = not reported.' })
  permissionStatus: 'granted' | 'denied' | 'undetermined' | null;
  @ApiPropertyOptional({ nullable: true, type: String, enum: ['precise', 'approximate', 'unknown'], description: 'Client-reported accuracy authorization; null = not reported.' })
  permissionAccuracy: 'precise' | 'approximate' | 'unknown' | null;
  @ApiPropertyOptional({ nullable: true, type: String, enum: ['fresh', 'last_known'], description: 'Client-reported fix kind (device_gps only); null = not reported or not applicable.' })
  fixKind: 'fresh' | 'last_known' | null;
  @ApiPropertyOptional({
    nullable: true,
    type: 'integer',
    minimum: 0,
    example: 37,
    description:
      'Computed by the SERVER (ST_Distance, metres, rounded) between the manual point and the device fix sent with it. Only for source=manual with deviceFix; null otherwise. The device point itself is not stored.',
  })
  deviceFixDistanceM: number | null;
}

export class EvidenceResponseDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ enum: ['photo', 'video'] }) kind: 'photo' | 'video';
  @ApiProperty({ enum: ['pending_upload', 'uploaded', 'rejected'] }) status: 'pending_upload' | 'uploaded' | 'rejected';
  @ApiProperty() mimeType: string;
  @ApiProperty() sizeBytes: number;
  @ApiProperty({ description: 'SHA-256 computed on the device' }) sha256: string;
  @ApiProperty({ description: 'Stored bytes verified against the device hash' }) verified: boolean;
  @ApiPropertyOptional({ nullable: true, type: String, format: 'date-time', description: 'Capture time on the DEVICE clock (untrusted)' }) capturedAt: string | null;
  @ApiPropertyOptional({ nullable: true, type: Number, description: 'UTC offset in minutes of the capture time as reported by the device' }) capturedUtcOffsetMinutes: number | null;
  @ApiPropertyOptional({ nullable: true, type: String, format: 'date-time', description: 'Server receipt (verification) time' }) uploadedAt: string | null;
  @ApiPropertyOptional({ nullable: true, type: Number, description: 'Pixel width measured by the server' }) width: number | null;
  @ApiPropertyOptional({ nullable: true, type: Number, description: 'Pixel height measured by the server' }) height: number | null;
  @ApiPropertyOptional({ nullable: true, type: Number, description: 'Video frame rate measured by the server' }) fps: number | null;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
  @ApiPropertyOptional({ nullable: true, type: String, description: 'API-proxied PUT target (fallback) while pending' }) uploadPath: string | null;
  @ApiPropertyOptional({ nullable: true, type: String, description: 'POST here to get a presigned direct-upload authorization while pending' })
  uploadsPath: string | null;
  @ApiPropertyOptional({ nullable: true, type: String }) originalFilename: string | null;
  @ApiPropertyOptional({ nullable: true, type: Number, description: 'Video length measured by the server (seconds)' }) durationSeconds: number | null;
  @ApiProperty({ enum: ['pending', 'processing', 'ready', 'failed'], description: 'Derived-preview processing of verified evidence' })
  processingStatus: 'pending' | 'processing' | 'ready' | 'failed';
  @ApiProperty() thumbnailAvailable: boolean;
}

export class StatusHistoryResponseDto {
  @ApiPropertyOptional({ enum: REPORT_STATUSES, nullable: true }) fromStatus: ReportStatusCode | null;
  @ApiProperty({ enum: REPORT_STATUSES }) toStatus: ReportStatusCode;
  @ApiPropertyOptional({ nullable: true, type: String }) reason: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
}

/** List item – no evidence/history to keep list payloads small. */
export class ReportSummaryResponseDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ example: 'TG-2026-000123' }) trackingCode: string;
  @ApiProperty({ example: 'illegal_parking' }) category: string;
  @ApiProperty({ example: 'Yanlış Park' }) categoryLabel: string;
  @ApiProperty({ enum: REPORT_STATUSES }) status: ReportStatusCode;
  @ApiProperty({ format: 'date-time', description: 'When the citizen says it happened (UTC instant, client-reported)' }) incidentAt: string;
  @ApiPropertyOptional({ nullable: true, type: Number, example: 180, description: 'UTC offset in minutes of the incident time as the client sent it (+03:00 = 180); null = not recorded' })
  incidentUtcOffsetMinutes: number | null;
  @ApiPropertyOptional({ format: 'date-time', nullable: true, type: String, description: 'Null while draft' }) submittedAt: string | null;
  @ApiPropertyOptional({ nullable: true, type: String, example: 'Fatih, İstanbul' }) locationLabel: string | null;
  @ApiProperty() version: number;
}

export class ReportResponseDto extends ReportSummaryResponseDto {
  @ApiPropertyOptional({ nullable: true, type: String }) description: string | null;
  @ApiPropertyOptional({ type: LocationResponseDto, nullable: true }) location: LocationResponseDto | null;
  @ApiProperty({ type: [EvidenceResponseDto] }) evidence: EvidenceResponseDto[];
  @ApiProperty({ type: [StatusHistoryResponseDto] }) statusHistory: StatusHistoryResponseDto[];
  @ApiPropertyOptional({ nullable: true, type: String, example: 'Europe/Istanbul', description: 'IANA time zone as sent by the client; null = not reported.' })
  deviceTimezone: string | null;
  @ApiPropertyOptional({
    nullable: true,
    type: 'integer',
    example: 4,
    description:
      'Measured by the SERVER once, when the draft was created: X-Client-Time minus server receipt time, seconds (positive = device clock ahead). ' +
      'Includes network latency. Not changed by idempotent replays, PATCH or submit. null = header not sent.',
  })
  clockSkewSec: number | null;
  @ApiProperty({
    enum: ['clock_skew', 'timezone_offset_mismatch'],
    isArray: true,
    example: [],
    description:
      'Derived at read time, not stored. clock_skew: |clockSkewSec| above the configured threshold. timezone_offset_mismatch: the offset of deviceTimezone at incidentAt differs ' +
      'from incidentUtcOffsetMinutes. Hints for reviewers, never a verdict. Always present (may be empty); clients must ignore unknown values.',
  })
  timeWarnings: ('clock_skew' | 'timezone_offset_mismatch')[];
  @ApiProperty({ format: 'date-time', description: 'Server receipt time of the draft' }) createdAt: string;
  @ApiProperty({ format: 'date-time' }) updatedAt: string;
}

export class ReportEnvelope {
  @ApiProperty({ type: ReportResponseDto }) data: ReportResponseDto;
  @ApiProperty({ type: ResponseMeta }) meta: ResponseMeta;
}

export class ReportListEnvelope {
  @ApiProperty({ type: [ReportSummaryResponseDto] }) data: ReportSummaryResponseDto[];
  @ApiProperty({ type: PaginationMeta }) meta: PaginationMeta;
}
