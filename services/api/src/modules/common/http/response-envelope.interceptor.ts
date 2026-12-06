import { Injectable, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import { map, type Observable } from 'rxjs';
import { Paginated } from '../dto/api-response.js';
import { RequestContext } from '../context/request-context.js';

@Injectable()
export class ResponseEnvelopeInterceptor implements NestInterceptor {
  intercept(_context: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next.handle().pipe(
      map((payload: unknown) => {
        const correlationId = RequestContext.correlationId() ?? 'unknown';
        if (payload instanceof Paginated) {
          return {
            data: payload.items,
            meta: {
              correlationId,
              page: payload.page,
              pageSize: payload.pageSize,
              totalItems: payload.totalItems,
              totalPages: payload.totalPages,
            },
          };
        }
        return { data: payload ?? null, meta: { correlationId } };
      }),
    );
  }
}
