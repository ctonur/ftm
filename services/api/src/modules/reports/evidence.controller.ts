import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Put, Req } from '@nestjs/common';
import type { Request } from 'express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConflictResponse,
  ApiConsumes,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiGoneResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiPayloadTooLargeResponse,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
  ApiUnprocessableEntityResponse,
  ApiUnsupportedMediaTypeResponse,
} from '@nestjs/swagger';
import { ErrorResponse, ResponseMeta } from '../common/dto/api-response.js';
import { CurrentActor, Roles } from '../auth/auth.decorators.js';
import { WriteRateLimit } from '../common/rate-limit/rate-limit.js';
import type { Actor } from '../auth/auth.guard.js';
import type { EvidenceView } from '../evidence/evidence.service.js';
import { ALLOWED_MIME_TYPES, EvidenceMetadataDto } from './dto/report-request.dto.js';
import { EvidenceResponseDto } from './dto/report-response.dto.js';
import { EvidenceUploadService, type DownloadView, type UploadView } from './evidence-upload.service.js';

class EvidenceEnvelope {
  @ApiProperty({ type: EvidenceResponseDto }) data: EvidenceResponseDto;
  @ApiProperty({ type: ResponseMeta }) meta: ResponseMeta;
}

class EvidenceListEnvelope {
  @ApiProperty({ type: [EvidenceResponseDto] }) data: EvidenceResponseDto[];
  @ApiProperty({ type: ResponseMeta }) meta: ResponseMeta;
}

class UploadPartDto {
  @ApiProperty() partNumber: number;
  @ApiProperty() sizeBytes: number;
  @ApiPropertyOptional({ description: 'Presigned PUT URL for this part (short-lived)' }) url?: string;
}

class UploadAuthorizationDto {
  @ApiProperty({ format: 'uuid' }) uploadId: string;
  @ApiProperty({ format: 'uuid' }) evidenceId: string;
  @ApiProperty({ enum: ['single', 'multipart', 'proxy'] }) mode: string;
  @ApiProperty({ enum: ['authorized', 'verifying', 'verified', 'failed', 'aborted', 'expired'] }) status: string;
  @ApiProperty({ enum: ['PUT'] }) method: 'PUT';
  @ApiPropertyOptional({ nullable: true, type: String, description: 'Presigned single-PUT URL (mode=single)' }) url: string | null;
  @ApiProperty({ type: 'object', additionalProperties: { type: 'string' } }) headers: Record<string, string>;
  @ApiPropertyOptional({ nullable: true, type: Number }) partSize: number | null;
  @ApiPropertyOptional({ nullable: true, type: Number }) partCount: number | null;
  @ApiProperty({ type: [UploadPartDto], description: 'Parts still to upload (mode=multipart)' }) parts: UploadPartDto[];
  @ApiProperty({ type: [UploadPartDto], description: 'Parts already stored' }) uploadedParts: UploadPartDto[];
  @ApiProperty({ format: 'date-time' }) expiresAt: string;
  @ApiPropertyOptional({ nullable: true, type: String, format: 'date-time' }) urlExpiresAt: string | null;
  @ApiProperty() completePath: string;
  @ApiPropertyOptional({ nullable: true, type: String }) failureCode: string | null;
}

class UploadEnvelope {
  @ApiProperty({ type: UploadAuthorizationDto }) data: UploadAuthorizationDto;
  @ApiProperty({ type: ResponseMeta }) meta: ResponseMeta;
}

class DownloadDto {
  @ApiProperty({ description: 'Presigned GET URL, pinned to the verified object version' }) url: string;
  @ApiProperty({ format: 'date-time' }) expiresAt: string;
  @ApiProperty() mimeType: string;
  @ApiProperty() sizeBytes: number;
  @ApiProperty() sha256: string;
}

class DownloadEnvelope {
  @ApiProperty({ type: DownloadDto }) data: DownloadDto;
  @ApiProperty({ type: ResponseMeta }) meta: ResponseMeta;
}

const uuidPipe = new ParseUUIDPipe({ version: undefined, errorHttpStatusCode: HttpStatus.BAD_REQUEST });

/**
 * Evidence management and media upload (Phase 5, ADR-0011). Mutations are reporter-only and only
 * while the report is a draft; downloads follow the report visibility rules.
 */
@ApiTags('evidence')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ type: ErrorResponse, description: 'Missing, invalid or expired access token' })
@ApiForbiddenResponse({ type: ErrorResponse, description: 'Authenticated but not allowed' })
@ApiNotFoundResponse({ type: ErrorResponse, description: 'Report/evidence/upload not found (or not yours)' })
@Controller({ path: 'reports/:reportId/evidence', version: '1' })
export class EvidenceController {
  constructor(private readonly uploads: EvidenceUploadService) {}

  @Get()
  @Roles('CITIZEN', 'REVIEWER', 'ADMIN')
  @ApiOperation({
    summary: 'List the evidence of a report',
    description: 'Reporter, or reviewers/admins for submitted reports (never for other people\'s drafts). Metadata only – use download-url for the bytes.',
  })
  @ApiOkResponse({ type: EvidenceListEnvelope })
  list(@Param('reportId', uuidPipe) id: string, @CurrentActor() actor: Actor): Promise<EvidenceView[]> {
    return this.uploads.listEvidence(id, actor);
  }

  @Get(':evidenceId')
  @Roles('CITIZEN', 'REVIEWER', 'ADMIN')
  @ApiOperation({ summary: 'Get one evidence item (metadata, verification state, server-measured media properties)' })
  @ApiOkResponse({ type: EvidenceEnvelope })
  getOne(@Param('reportId', uuidPipe) id: string, @Param('evidenceId', uuidPipe) evidenceId: string, @CurrentActor() actor: Actor): Promise<EvidenceView> {
    return this.uploads.getEvidence(id, evidenceId, actor);
  }

  @Post()
  @Roles('CITIZEN')
  @WriteRateLimit()
  @ApiOperation({ summary: 'Add an evidence item (metadata) to a draft' })
  @ApiCreatedResponse({ type: EvidenceEnvelope })
  @ApiConflictResponse({ type: ErrorResponse, description: 'Same file already attached (DUPLICATE_EVIDENCE)' })
  @ApiUnprocessableEntityResponse({ type: ErrorResponse, description: 'Report is not a draft' })
  add(@Param('reportId', uuidPipe) id: string, @Body() dto: EvidenceMetadataDto, @CurrentActor() actor: Actor): Promise<EvidenceView> {
    return this.uploads.addEvidence(id, dto, actor);
  }

  @Delete(':evidenceId')
  @Roles('CITIZEN')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Remove an evidence item from a draft (stored and staged bytes are discarded)' })
  @ApiNoContentResponse()
  async remove(@Param('reportId', uuidPipe) id: string, @Param('evidenceId', uuidPipe) evidenceId: string, @CurrentActor() actor: Actor): Promise<void> {
    await this.uploads.removeEvidence(id, evidenceId, actor);
  }

  @Post(':evidenceId/uploads')
  @Roles('CITIZEN')
  @WriteRateLimit()
  @ApiOperation({
    summary: 'Request an upload authorization (presigned direct upload to object storage)',
    description:
      'Returns a controlled upload reference and short-lived presigned PUT URL(s) for the storage gateway. Files larger than the part ' +
      'size use multipart: PUT each part to its URL, then POST completePath. A new authorization supersedes earlier ones.',
  })
  @ApiCreatedResponse({ type: UploadEnvelope })
  @ApiConflictResponse({ type: ErrorResponse, description: 'Already uploaded (EVIDENCE_ALREADY_UPLOADED) or verification running' })
  @ApiTooManyRequestsResponse({ type: ErrorResponse, description: 'Too many attempts (UPLOAD_LIMIT_REACHED)' })
  authorize(@Param('reportId', uuidPipe) id: string, @Param('evidenceId', uuidPipe) evidenceId: string, @CurrentActor() actor: Actor): Promise<UploadView> {
    return this.uploads.authorize(id, evidenceId, actor);
  }

  @Get(':evidenceId/uploads/:uploadId')
  @Roles('CITIZEN')
  @ApiOperation({ summary: 'Upload state for resuming: stored parts and fresh URLs for the missing parts' })
  @ApiOkResponse({ type: UploadEnvelope })
  getUpload(
    @Param('reportId', uuidPipe) id: string,
    @Param('evidenceId', uuidPipe) evidenceId: string,
    @Param('uploadId', uuidPipe) uploadId: string,
    @CurrentActor() actor: Actor,
  ): Promise<UploadView> {
    return this.uploads.getUpload(id, evidenceId, uploadId, actor);
  }

  @Post(':evidenceId/uploads/:uploadId/complete')
  @Roles('CITIZEN')
  @WriteRateLimit()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Finish an upload: the server verifies size, SHA-256, file type and video duration, then records the evidence',
    description: 'Idempotent – completing again returns the verified evidence.',
  })
  @ApiOkResponse({ type: EvidenceEnvelope })
  @ApiConflictResponse({ type: ErrorResponse, description: 'Verification already running / file changed during verification' })
  @ApiGoneResponse({ type: ErrorResponse, description: 'Upload expired or no longer active – request a new authorization' })
  @ApiUnprocessableEntityResponse({
    type: ErrorResponse,
    description: 'UPLOAD_INCOMPLETE, EVIDENCE_INTEGRITY_FAILED, EVIDENCE_TYPE_MISMATCH, EVIDENCE_DURATION_EXCEEDED, EVIDENCE_UNREADABLE',
  })
  complete(
    @Param('reportId', uuidPipe) id: string,
    @Param('evidenceId', uuidPipe) evidenceId: string,
    @Param('uploadId', uuidPipe) uploadId: string,
    @CurrentActor() actor: Actor,
  ): Promise<EvidenceView> {
    return this.uploads.complete(id, evidenceId, uploadId, actor);
  }

  @Delete(':evidenceId/uploads/:uploadId')
  @Roles('CITIZEN')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Abort an upload (staged bytes and multipart parts are discarded)' })
  @ApiNoContentResponse()
  async abort(
    @Param('reportId', uuidPipe) id: string,
    @Param('evidenceId', uuidPipe) evidenceId: string,
    @Param('uploadId', uuidPipe) uploadId: string,
    @CurrentActor() actor: Actor,
  ): Promise<void> {
    await this.uploads.abort(id, evidenceId, uploadId, actor);
  }

  @Put(':evidenceId/content')
  @Roles('CITIZEN')
  @WriteRateLimit()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Fallback: upload the ORIGINAL bytes through the API (idempotent)',
    description:
      'For clients that cannot reach the storage gateway. Raw body, Content-Type = declared mimeType, Content-Length = declared size. ' +
      'Same verification as the direct upload; the file is stored unchanged (EXIF preserved).',
  })
  @ApiConsumes(...ALLOWED_MIME_TYPES)
  @ApiBody({ schema: { type: 'string', format: 'binary' } })
  @ApiOkResponse({ type: EvidenceEnvelope })
  @ApiUnsupportedMediaTypeResponse({ type: ErrorResponse })
  @ApiPayloadTooLargeResponse({ type: ErrorResponse })
  @ApiUnprocessableEntityResponse({ type: ErrorResponse, description: 'Verification failed, or report no longer a draft' })
  proxyUpload(
    @Param('reportId', uuidPipe) id: string,
    @Param('evidenceId', uuidPipe) evidenceId: string,
    @Req() req: Request,
    @CurrentActor() actor: Actor,
  ): Promise<EvidenceView> {
    return this.uploads.proxyUpload(id, evidenceId, req, req.headers, actor);
  }

  @Get(':evidenceId/download-url')
  @Roles('CITIZEN', 'REVIEWER', 'ADMIN')
  @WriteRateLimit()
  @ApiOperation({
    summary: 'Short-lived download URL for the verified ORIGINAL (audited)',
    description: 'Reporter, or reviewers/admins for submitted reports. The URL is pinned to the verified object version.',
  })
  @ApiOkResponse({ type: DownloadEnvelope })
  @ApiConflictResponse({ type: ErrorResponse, description: 'Not uploaded yet (EVIDENCE_NOT_AVAILABLE)' })
  downloadUrl(@Param('reportId', uuidPipe) id: string, @Param('evidenceId', uuidPipe) evidenceId: string, @CurrentActor() actor: Actor): Promise<DownloadView> {
    return this.uploads.downloadUrl(id, evidenceId, actor);
  }

  @Get(':evidenceId/thumbnail-url')
  @Roles('CITIZEN', 'REVIEWER', 'ADMIN')
  @WriteRateLimit()
  @ApiOperation({ summary: 'Short-lived URL for the derived thumbnail (metadata stripped), if one exists' })
  @ApiOkResponse({ type: DownloadEnvelope })
  thumbnailUrl(@Param('reportId', uuidPipe) id: string, @Param('evidenceId', uuidPipe) evidenceId: string, @CurrentActor() actor: Actor): Promise<DownloadView> {
    return this.uploads.thumbnailUrl(id, evidenceId, actor);
  }
}
