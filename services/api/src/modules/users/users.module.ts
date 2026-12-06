import { Module } from '@nestjs/common';
import { UsersService } from './users.service.js';

/** Local user records, provisioned just-in-time from verified identity-provider principals (ADR-0009). */
@Module({
  providers: [UsersService],
  exports: [UsersService],
})
export class UsersModule {}
