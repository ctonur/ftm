import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiForbiddenResponse, ApiOkResponse, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags, ApiUnauthorizedResponse } from '@nestjs/swagger';
import { ErrorResponse, ResponseMeta } from '../common/dto/api-response.js';
import { UsersService } from '../users/users.service.js';
import { CurrentActor } from './auth.decorators.js';
import type { Actor } from './auth.guard.js';
import { APP_ROLES, type AppRole } from './token-verifier.service.js';

class MeDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ example: 'vatandas@trafikgozu.local' }) email: string;
  @ApiProperty({ example: 'Demo Vatandaş' }) fullName: string;
  @ApiProperty({ enum: APP_ROLES, isArray: true, description: 'Roles from the current access token' }) roles: AppRole[];
  @ApiPropertyOptional({ nullable: true, type: String, example: 'google', description: 'null = local account' })
  identityProvider: string | null;
  @ApiProperty() emailVerified: boolean;
}
class MeEnvelope {
  @ApiProperty({ type: MeDto }) data: MeDto;
  @ApiProperty({ type: ResponseMeta }) meta: ResponseMeta;
}

@ApiTags('auth')
@ApiBearerAuth()
@Controller({ path: 'me', version: '1' })
export class MeController {
  constructor(private readonly users: UsersService) {}

  @Get()
  @ApiOperation({ summary: 'Current user profile (provisioned from the identity provider on first call)' })
  @ApiOkResponse({ type: MeEnvelope })
  @ApiUnauthorizedResponse({ type: ErrorResponse })
  @ApiForbiddenResponse({ type: ErrorResponse })
  async me(@CurrentActor() actor: Actor): Promise<MeDto> {
    const user = await this.users.findActiveById(actor.id);
    // AuthGuard just resolved this user; absence would be a race with deactivation.
    if (!user) throw new Error('Authenticated user disappeared');
    return {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      roles: actor.roles,
      identityProvider: user.identityProvider,
      emailVerified: user.emailVerified,
    };
  }
}
