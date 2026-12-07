import { Body, Controller, Delete, Get, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiBearerAuth,
  ApiHeader,
  ApiNoContentResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { ErrorResponse, type Paginated } from '../common/dto/api-response.js';
import { CurrentActor, Roles } from '../auth/auth.decorators.js';
import { WriteRateLimit } from '../common/rate-limit/rate-limit.js';
import type { Actor } from '../auth/auth.guard.js';
import { CLIENT_TIME_HEADER, CLIENT_TIME_MAX_LENGTH } from './report-time.js';
import { CreateReportDto, IDEMPOTENCY_HEADER, ListReportsQueryDto, UpdateReportDto } from './dto/report-request.dto.js';
import {
  ReportEnvelope,
  ReportListEnvelope,
  type ReportResponseDto,
  type ReportSummaryResponseDto,
} from './dto/report-response.dto.js';
import { ReportsService } from './reports.service.js';

const uuidPipe = new ParseUUIDPipe({ version: undefined, errorHttpStatusCode: HttpStatus.BAD_REQUEST });

@ApiTags('reports')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ type: ErrorResponse, description: 'Missing, invalid or expired access token' })
@ApiForbiddenResponse({ type: ErrorResponse, description: 'Authenticated but not allowed' })
@Roles('CITIZEN', 'REVIEWER', 'ADMIN')
@Controller({ path: 'reports', version: '1' })
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Get()
  @ApiOperation({ summary: 'List reports (citizens: own reports; reviewers: all)' })
  @ApiOkResponse({ type: ReportListEnvelope })
  @ApiBadRequestResponse({ type: ErrorResponse })
  @ApiForbiddenResponse({ type: ErrorResponse })
  list(@Query() query: ListReportsQueryDto, @CurrentActor() actor: Actor): Promise<Paginated<ReportSummaryResponseDto>> {
    return this.reports.list(query, actor);
  }

  @Get(':reportId')
  @ApiOperation({ summary: 'Get a report by id' })
  @ApiOkResponse({ type: ReportEnvelope })
  @ApiBadRequestResponse({ type: ErrorResponse, description: 'id is not a UUID' })
  @ApiNotFoundResponse({ type: ErrorResponse })
  get(@Param('reportId', uuidPipe) id: string, @CurrentActor() actor: Actor): Promise<ReportResponseDto> {
    return this.reports.getById(id, actor);
  }

  @Post()
  @Roles('CITIZEN')
  @WriteRateLimit()
  @ApiOperation({
    summary: 'Step 1 – create a DRAFT report with evidence metadata (idempotent)',
    description:
      'Send the same `Idempotency-Key` (UUID) when retrying: the existing report is returned (200) instead of a duplicate. ' +
      'Then upload each evidence file (POST …/evidence/{id}/uploads → PUT to the presigned URL → POST …/complete) and finally POST …/submit.',
  })
  @ApiHeader({ name: 'Idempotency-Key', required: true, description: 'Client-generated UUID, one per logical report' })
  @ApiHeader({
    name: 'X-Client-Time',
    required: false,
    description:
      'Device clock at send time, ISO-8601 with offset (Z allowed). Used once to measure clockSkewSec when the draft is created. Missing = clockSkewSec null; ' +
      'malformed or without offset = 400 VALIDATION_FAILED. Not part of the Idempotency-Key payload comparison.',
    schema: { type: 'string', maxLength: CLIENT_TIME_MAX_LENGTH, example: '2026-12-06T10:15:00.000+03:00' },
  })
  @ApiCreatedResponse({ type: ReportEnvelope, description: 'Draft created' })
  @ApiOkResponse({ type: ReportEnvelope, description: 'Replay of an earlier request with the same Idempotency-Key' })
  @ApiBadRequestResponse({ type: ErrorResponse })
  @ApiConflictResponse({ type: ErrorResponse, description: 'Idempotency-Key reused for a different report' })
  async create(
    @Body() dto: CreateReportDto,
    @Headers(IDEMPOTENCY_HEADER) idempotencyKey: string | undefined,
    @Headers(CLIENT_TIME_HEADER) clientTime: string | undefined,
    @CurrentActor() actor: Actor,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ReportResponseDto> {
    const { report, created } = await this.reports.create(dto, actor, idempotencyKey, clientTime);
    res.status(created ? HttpStatus.CREATED : HttpStatus.OK);
    return report;
  }

  @Post(':reportId/submit')
  @Roles('CITIZEN')
  @WriteRateLimit()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Step 3 – confirm the report (DRAFT → SUBMITTED, idempotent)',
    description: 'Requires all evidence uploaded and verified. Returns the report with its tracking code. Repeated calls return the same result.',
  })
  @ApiOkResponse({ type: ReportEnvelope })
  @ApiNotFoundResponse({ type: ErrorResponse })
  @ApiUnprocessableEntityResponse({ type: ErrorResponse, description: 'Evidence missing or not uploaded (EVIDENCE_INCOMPLETE)' })
  submit(@Param('reportId', uuidPipe) id: string, @CurrentActor() actor: Actor): Promise<ReportResponseDto> {
    return this.reports.submit(id, actor);
  }

  @Delete(':reportId')
  @Roles('CITIZEN')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Cancel a DRAFT (submitted reports cannot be deleted)' })
  @ApiNoContentResponse()
  @ApiNotFoundResponse({ type: ErrorResponse })
  @ApiUnprocessableEntityResponse({ type: ErrorResponse })
  async cancel(@Param('reportId', uuidPipe) id: string, @CurrentActor() actor: Actor): Promise<void> {
    await this.reports.deleteDraft(id, actor);
  }

  @Patch(':reportId')
  @ApiOperation({ summary: 'Update report content (reporter) or status (per transition rules)' })
  @ApiOkResponse({ type: ReportEnvelope })
  @ApiBadRequestResponse({ type: ErrorResponse })
  @ApiForbiddenResponse({ type: ErrorResponse })
  @ApiNotFoundResponse({ type: ErrorResponse })
  @ApiConflictResponse({ type: ErrorResponse, description: 'Version conflict (optimistic locking)' })
  @ApiUnprocessableEntityResponse({ type: ErrorResponse, description: 'Invalid status transition' })
  update(
    @Param('reportId', uuidPipe) id: string,
    @Body() dto: UpdateReportDto,
    @CurrentActor() actor: Actor,
  ): Promise<ReportResponseDto> {
    return this.reports.update(id, dto, actor);
  }
}
