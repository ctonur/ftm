import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDefined,
  IsIn,
  IsObject,
  IsInt,
  IsISO8601,
  IsLatitude,
  IsLongitude,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { PaginationQueryDto } from '../../common/pagination/pagination-query.dto.js';
import {
  CATEGORY_CODE_PATTERN,
  MAX_EVIDENCE_BYTES,
  MAX_EVIDENCE_PER_REPORT,
  REPORT_STATUSES,
  type ReportStatusCode,
} from '../report.constants.js';

const categoryMessage = { message: 'category must be a category code like "illegal_parking"' };

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/** Must equal SUPPORTED_MIME_TYPES in apps/mobile/src/features/report/media.ts (contract test). */
export const ALLOWED_MIME_TYPES = ['image/jpeg', 'image/png', 'image/heic', 'image/heif', 'image/webp', 'video/mp4', 'video/quicktime'] as const;

/** Faz 6: IANA time zone identifier shape (also enforced by a CHECK constraint); the server additionally checks its Intl data. */
export const IANA_TIMEZONE_PATTERN_SOURCE = '^[A-Za-z][A-Za-z0-9_+-]*(/[A-Za-z0-9_+-]+)*$';
export const IANA_TIMEZONE_PATTERN = new RegExp(IANA_TIMEZONE_PATTERN_SOURCE);
export const PERMISSION_STATUSES = ['granted', 'denied', 'undetermined'] as const;
export const PERMISSION_ACCURACIES = ['precise', 'approximate', 'unknown'] as const;
export const FIX_KINDS = ['fresh', 'last_known'] as const;

/**
 * Device GPS fix at the moment the citizen corrected the location manually. Used ONLY to compute `deviceFixDistanceM` in the
 * same request: never stored, logged or returned (Faz 6 Karar 5).
 */
@ApiSchema({
  description:
    'Device GPS fix at the moment the citizen corrected the location manually. Used ONLY to compute deviceFixDistanceM in the same request; never stored, logged or returned. ' +
    'Allowed only with source=manual (400 VALIDATION_FAILED otherwise).',
})
export class DeviceFixInputDto {
  @ApiProperty({ example: 41.0085, minimum: -90, maximum: 90 })
  @IsLatitude()
  @Type(() => Number)
  latitude: number;

  @ApiProperty({ example: 28.9779, minimum: -180, maximum: 180 })
  @IsLongitude()
  @Type(() => Number)
  longitude: number;
}

export class LocationInputDto {
  @ApiProperty({ example: 41.0082, minimum: -90, maximum: 90 })
  @IsLatitude()
  @Type(() => Number)
  latitude: number;

  @ApiProperty({ example: 28.9784, minimum: -180, maximum: 180 })
  @IsLongitude()
  @Type(() => Number)
  longitude: number;

  @ApiPropertyOptional({ example: 8.5, description: 'Horizontal accuracy in metres' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100_000)
  accuracyM?: number;

  @ApiPropertyOptional({
    enum: ['device_gps', 'manual'],
    description:
      'Where the coordinates came from. Always client-reported and NOT independently verified by the platform; ' +
      'omitted = unknown.',
  })
  @IsOptional()
  @IsIn(['device_gps', 'manual'])
  source?: 'device_gps' | 'manual';

  @ApiPropertyOptional({
    example: '2026-11-14T08:14:52+03:00',
    description: 'When the device obtained the GPS fix (device clock – untrusted). Not in the future.',
  })
  @IsOptional()
  @IsISO8601({ strict: true })
  capturedAt?: string;

  @ApiPropertyOptional({ description: 'The device reported a mock-location provider (Android). A flag for reviewers, not proof of anything.' })
  @IsOptional()
  @IsBoolean()
  mockProvider?: boolean;

  @ApiPropertyOptional({
    enum: PERMISSION_STATUSES,
    example: 'granted',
    description:
      "Foreground location permission when the location was captured or chosen (client claim). With source=device_gps only 'granted' is accepted " +
      '(400 VALIDATION_FAILED otherwise). Omitted = not reported.',
  })
  @IsOptional()
  @IsIn(PERMISSION_STATUSES)
  permissionStatus?: (typeof PERMISSION_STATUSES)[number];

  @ApiPropertyOptional({
    enum: PERMISSION_ACCURACIES,
    example: 'precise',
    description:
      "Accuracy authorization (iOS full/reduced, Android fine/coarse; anything else = unknown). Must be omitted or 'unknown' unless permissionStatus=granted. Omitted = not reported.",
  })
  @IsOptional()
  @IsIn(PERMISSION_ACCURACIES)
  permissionAccuracy?: (typeof PERMISSION_ACCURACIES)[number];

  @ApiPropertyOptional({
    enum: FIX_KINDS,
    example: 'fresh',
    description: 'How the device fix was obtained: a new fix or the OS last-known position. Only allowed with source=device_gps. Omitted = not reported.',
  })
  @IsOptional()
  @IsIn(FIX_KINDS)
  fixKind?: (typeof FIX_KINDS)[number];

  @ApiPropertyOptional({ type: DeviceFixInputDto })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => DeviceFixInputDto)
  deviceFix?: DeviceFixInputDto;

  @ApiPropertyOptional({ example: 'Atatürk Cd. No:1', maxLength: 500 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  address?: string;

  @ApiPropertyOptional({ example: 'İstanbul', maxLength: 100 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  city?: string;

  @ApiPropertyOptional({ example: 'Fatih', maxLength: 100 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  district?: string;
}

export class EvidenceMetadataDto {
  @ApiProperty({ enum: ['photo', 'video'] })
  @IsIn(['photo', 'video'])
  kind: 'photo' | 'video';

  @ApiProperty({ enum: ALLOWED_MIME_TYPES })
  @IsIn(ALLOWED_MIME_TYPES)
  mimeType: string;

  @ApiProperty({ example: 2_481_331, maximum: MAX_EVIDENCE_BYTES })
  @IsInt()
  @Min(1)
  @Max(MAX_EVIDENCE_BYTES)
  sizeBytes: number;

  @ApiProperty({ example: 'a3f1…', description: 'Hex SHA-256 of the original file (64 chars)' })
  @Matches(/^[0-9a-fA-F]{64}$/, { message: 'sha256 must be a 64-character hex string' })
  sha256: string;

  @ApiPropertyOptional({
    example: '2026-11-14T08:15:00+03:00',
    description:
      "Capture time on the DEVICE clock when the in-app camera took the media (untrusted). The file's own EXIF/QuickTime time is read server-side (metadataCapturedAt).",
  })
  @IsOptional()
  @IsISO8601({ strict: true })
  capturedAt?: string;

  @ApiPropertyOptional({ example: 12.5, description: 'Video length in seconds (required for videos)' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  @Max(3600)
  durationSeconds?: number;

  @ApiPropertyOptional({ example: 'IMG_2041.HEIC', maxLength: 255, description: 'Device file name (informational; sanitised server-side)' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  originalFilename?: string;
}

export class CreateReportDto {
  @ApiProperty({ example: 'illegal_parking', description: 'An ENABLED code from GET /api/v1/categories' })
  @IsString()
  @Matches(CATEGORY_CODE_PATTERN, categoryMessage)
  category: string;

  @ApiProperty({ example: '2026-11-14T08:15:00+03:00', description: 'ISO-8601 with offset; not in the future, max 90 days old' })
  @IsISO8601({ strict: true, strictSeparator: true })
  incidentAt: string;

  @ApiProperty({ type: LocationInputDto })
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => LocationInputDto)
  location: LocationInputDto;

  @ApiPropertyOptional({
    maxLength: 64,
    minLength: 1,
    pattern: IANA_TIMEZONE_PATTERN_SOURCE,
    example: 'Europe/Istanbul',
    description:
      'IANA time zone of the device when the report was sent (client claim). Validated by the server\'s Intl time zone data (400 VALIDATION_FAILED if unknown). ' +
      'Supplementary only: the UTC offset in incidentAt stays the primary record and is never recomputed from this value. Cannot be changed by PATCH.',
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  @Matches(IANA_TIMEZONE_PATTERN, { message: 'deviceTimezone must be an IANA time zone like "Europe/Istanbul"' })
  deviceTimezone?: string;

  @ApiPropertyOptional({ maxLength: 2000, example: 'Kırmızı ışıkta geçti.' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  description?: string;

  @ApiProperty({
    type: [EvidenceMetadataDto],
    minItems: 1,
    maxItems: MAX_EVIDENCE_PER_REPORT,
    description: 'Metadata only. Per-category limits apply (minEvidence/maxEvidence/allowedMediaKinds/maxVideoSeconds).',
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_EVIDENCE_PER_REPORT)
  @ValidateNested({ each: true })
  @Type(() => EvidenceMetadataDto)
  evidence: EvidenceMetadataDto[];
}

/**
 * Partial update. Content fields are editable by the reporter only while the report is
 * draft/submitted; `status` changes follow STATUS_TRANSITIONS. `version` is required for
 * optimistic concurrency (send the version you last read).
 */
/** Header used for idempotent report creation. */
export const IDEMPOTENCY_HEADER = 'idempotency-key';

export class UpdateReportDto {
  @ApiProperty({ example: 1, description: 'Current version of the report (optimistic locking)' })
  @IsInt()
  @Min(1)
  version: number;

  @ApiPropertyOptional({ example: 'illegal_parking' })
  @IsOptional()
  @IsString()
  @Matches(CATEGORY_CODE_PATTERN, categoryMessage)
  category?: string;

  @ApiPropertyOptional({ example: '2026-11-14T08:15:00+03:00' })
  @IsOptional()
  @IsISO8601({ strict: true, strictSeparator: true })
  incidentAt?: string;

  @ApiPropertyOptional({ type: LocationInputDto })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => LocationInputDto)
  location?: LocationInputDto;

  @ApiPropertyOptional({ maxLength: 2000, nullable: true })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(2000)
  description?: string;

  @ApiPropertyOptional({ enum: REPORT_STATUSES })
  @IsOptional()
  @IsIn(REPORT_STATUSES)
  status?: ReportStatusCode;

  @ApiPropertyOptional({ maxLength: 1000, description: 'Required when status = rejected' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(1000)
  statusReason?: string;
}

export const REPORT_SORT_FIELDS = ['createdAt', 'incidentAt'] as const;

export class ListReportsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: REPORT_STATUSES })
  @IsOptional()
  @IsIn(REPORT_STATUSES)
  status?: ReportStatusCode;

  @ApiPropertyOptional({ example: 'illegal_parking' })
  @IsOptional()
  @IsString()
  @Matches(CATEGORY_CODE_PATTERN, categoryMessage)
  category?: string;

  @ApiPropertyOptional({ description: 'Reviewers only: filter by reporter' })
  @IsOptional()
  @IsUUID('all')
  reporterId?: string;

  @ApiPropertyOptional({ enum: REPORT_SORT_FIELDS, default: 'createdAt' })
  @IsOptional()
  @IsIn(REPORT_SORT_FIELDS)
  sortBy: (typeof REPORT_SORT_FIELDS)[number] = 'createdAt';

  @ApiPropertyOptional({ enum: ['asc', 'desc'], default: 'desc' })
  @IsOptional()
  @IsIn(['asc', 'desc'])
  sortOrder: 'asc' | 'desc' = 'desc';
}
