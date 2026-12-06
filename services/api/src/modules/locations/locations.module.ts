import { Module } from '@nestjs/common';
import { LocationsRepository } from './locations.repository.js';

@Module({
  providers: [LocationsRepository],
  exports: [LocationsRepository],
})
export class LocationsModule {}
