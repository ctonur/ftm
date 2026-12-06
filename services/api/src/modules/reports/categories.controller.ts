import { Controller, Get } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Public } from '../auth/auth.decorators.js';
import { ResponseMeta } from '../common/dto/api-response.js';
import { CategoriesService, type CategoryView } from './categories.service.js';

class CategoryDto {
  @ApiProperty({ example: 'illegal_parking' }) code: string;
  @ApiProperty({ example: 'Yanlış Park' }) label: string;
  @ApiPropertyOptional({ nullable: true, type: String }) description: string | null;
  @ApiPropertyOptional({ nullable: true, type: String, example: 'car' }) icon: string | null;
  @ApiProperty({ example: 1 }) minEvidence: number;
  @ApiProperty({ example: 5 }) maxEvidence: number;
  @ApiProperty({ enum: ['photo', 'video'], isArray: true }) allowedMediaKinds: ('photo' | 'video')[];
  @ApiPropertyOptional({ nullable: true, type: Number, example: 60 }) maxVideoSeconds: number | null;
}
class CategoryListEnvelope {
  @ApiProperty({ type: [CategoryDto] }) data: CategoryDto[];
  @ApiProperty({ type: ResponseMeta }) meta: ResponseMeta;
}

@ApiTags('reports')
@Public()
@Controller({ path: 'categories', version: '1' })
export class CategoriesController {
  constructor(private readonly categories: CategoriesService) {}

  @Get()
  @ApiOperation({ summary: 'Active violation categories with their evidence rules (public, no personal data)' })
  @ApiOkResponse({ type: CategoryListEnvelope })
  list(): Promise<CategoryView[]> {
    return this.categories.listEnabled();
  }
}
