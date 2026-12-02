import { ApiProperty } from '@nestjs/swagger';
import { EDITORIAL_STATUSES } from '../../editorial/domain/state-machine';
import { PublicRefDto, RelatedContentDto, TermRefDto } from '../../../shared/swagger';
import { INITIATIVE_TYPES } from '../domain/initiative';

/** Modelos de respuesta de iniciativas para la documentacion OpenAPI. */

export class InitiativeSummaryDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: 'Red comunitaria de salud mental' })
  title: string;

  @ApiProperty()
  summary: string;

  @ApiProperty({ enum: INITIATIVE_TYPES })
  type: string;

  @ApiProperty({ enum: EDITORIAL_STATUSES, description: 'Estado editorial.' })
  state: string;

  @ApiProperty({ type: [TermRefDto] })
  terms: TermRefDto[];

  @ApiProperty({ format: 'date-time', nullable: true })
  publishedAt: string | null;

  @ApiProperty({ format: 'date-time' })
  updatedAt: string;
}

class AuthorDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: 'Ana Autora' })
  displayName: string;
}

export class InitiativeDetailDto extends InitiativeSummaryDto {
  @ApiProperty({ format: 'date', nullable: true })
  startDate: string | null;

  @ApiProperty({ format: 'date', nullable: true })
  endDate: string | null;

  @ApiProperty({
    nullable: true,
    description: 'Resultados o logros de la iniciativa.',
  })
  results: string | null;

  @ApiProperty({ type: [AuthorDto] })
  authors: AuthorDto[];

  @ApiProperty({ type: [RelatedContentDto] })
  resources: RelatedContentDto[];

  @ApiProperty({ type: [RelatedContentDto] })
  courses: RelatedContentDto[];

  @ApiProperty({ format: 'date-time' })
  createdAt: string;
}

export class PublicInitiativeDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty()
  title: string;

  @ApiProperty()
  summary: string;

  @ApiProperty({ enum: INITIATIVE_TYPES })
  type: string;

  @ApiProperty({ format: 'date', nullable: true })
  startDate: string | null;

  @ApiProperty({ format: 'date', nullable: true })
  endDate: string | null;

  @ApiProperty({ nullable: true })
  results: string | null;

  @ApiProperty({ type: [TermRefDto] })
  terms: TermRefDto[];

  @ApiProperty({
    type: [String],
    example: ['Ana Autora'],
    description: 'Nombres de los autores (sin identificadores).',
  })
  authors: string[];

  @ApiProperty({
    type: [PublicRefDto],
    description: 'Solo recursos publicados.',
  })
  resources: PublicRefDto[];

  @ApiProperty({ type: [PublicRefDto], description: 'Solo cursos publicados.' })
  courses: PublicRefDto[];

  @ApiProperty({ format: 'date-time', nullable: true })
  publishedAt: string | null;
}
