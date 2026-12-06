import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/**
 * Consistent response envelope.
 *
 *   Success:  { "data": <payload>, "meta": { correlationId, ...pagination? } }
 *   Error:    { "error": { code, message, details? }, "meta": { correlationId } }
 *
 * Controllers return plain payloads (or Paginated<T>); ResponseEnvelopeInterceptor wraps them.
 * Errors are produced by AllExceptionsFilter.
 */
export class ResponseMeta {
  @ApiProperty({ example: '6f1c2c1e-6c0b-4c8e-9a1a-1f0a9f2b7c11' })
  correlationId: string;
}

export class PaginationMeta extends ResponseMeta {
  @ApiProperty({ example: 1 }) page: number;
  @ApiProperty({ example: 20 }) pageSize: number;
  @ApiProperty({ example: 57 }) totalItems: number;
  @ApiProperty({ example: 3 }) totalPages: number;
}

export class ErrorDetail {
  @ApiPropertyOptional({ example: 'category' }) field?: string;
  @ApiProperty({ example: 'category must be one of the following values: …' }) message: string;
}

export class ErrorBody {
  @ApiProperty({ example: 'VALIDATION_FAILED' }) code: string;
  @ApiProperty({ example: 'Request validation failed.' }) message: string;
  @ApiPropertyOptional({ type: [ErrorDetail] }) details?: ErrorDetail[];
}

export class ErrorResponse {
  @ApiProperty({ type: ErrorBody }) error: ErrorBody;
  @ApiProperty({ type: ResponseMeta }) meta: ResponseMeta;
}

/** Marker returned by services for list endpoints; the interceptor maps it to data + meta. */
export class Paginated<T> {
  constructor(
    public readonly items: T[],
    public readonly page: number,
    public readonly pageSize: number,
    public readonly totalItems: number,
  ) {}

  get totalPages(): number {
    return this.totalItems === 0 ? 0 : Math.ceil(this.totalItems / this.pageSize);
  }
}
