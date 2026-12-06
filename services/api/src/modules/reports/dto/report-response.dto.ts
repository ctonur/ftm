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
