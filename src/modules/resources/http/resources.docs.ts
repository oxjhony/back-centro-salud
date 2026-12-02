import { ApiProperty } from '@nestjs/swagger';
import { EDITORIAL_STATUSES } from '../../editorial/domain/state-machine';
import { PublicRefDto, RelatedContentDto, TermRefDto } from '../../../shared/swagger';
import { VISIBILITIES } from '../domain/resource';

/** Modelos de respuesta de recursos para la documentacion OpenAPI. */

export class VersionInfoDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({
    example: 2,
    description: 'Correlativo por recurso. Las versiones son inmutables.',
  })
  versionNumber: number;

  @ApiProperty({ example: 'guia-tamizaje.pdf' })
  originalFilename: string;

  @ApiProperty({
    example: 'application/pdf',
    description: 'Deducido del formato real del archivo, no del navegador.',
  })
  mimeType: string;

  @ApiProperty({ example: 254812 })
  sizeBytes: number;

  @ApiProperty({
    example: '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08',
    description: 'SHA-256 en hexadecimal.',
  })
  checksum: string;

  @ApiProperty({ format: 'uuid', description: 'Id de quien cargó la versión.' })
  uploadedBy: string;

  @ApiProperty({ format: 'date-time' })
  createdAt: string;
}

export class ResourceSummaryDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: 'Guía de tamizaje de depresión' })
  title: string;

  @ApiProperty()
  description: string;

  @ApiProperty({ example: 'CC BY 4.0' })
  license: string;

  @ApiProperty({ enum: VISIBILITIES })
  visibility: string;

  @ApiProperty({ enum: EDITORIAL_STATUSES, description: 'Estado editorial.' })
  state: string;

  @ApiProperty({ type: [TermRefDto] })
  terms: TermRefDto[];

  @ApiProperty({ example: 'Ana Autora' })
  ownerName: string;

  @ApiProperty({ type: VersionInfoDto, nullable: true })
  latestVersion: VersionInfoDto | null;

  @ApiProperty({ format: 'date-time', nullable: true })
  publishedAt: string | null;

  @ApiProperty({ format: 'date-time' })
  updatedAt: string;
}

export class ResourceDetailDto extends ResourceSummaryDto {
  @ApiProperty({ format: 'uuid' })
  createdBy: string;

  @ApiProperty({
    type: [VersionInfoDto],
    description: 'Todas las versiones cargadas.',
  })
  versions: VersionInfoDto[];

  @ApiProperty({ type: [RelatedContentDto] })
  initiatives: RelatedContentDto[];

  @ApiProperty({ type: [RelatedContentDto] })
  courses: RelatedContentDto[];

  @ApiProperty({ format: 'date-time' })
  createdAt: string;
}

export class PublicFileDto {
  @ApiProperty({ example: 2 })
  versionNumber: number;

  @ApiProperty({ example: 'guia-tamizaje.pdf' })
  originalFilename: string;

  @ApiProperty({ example: 'application/pdf' })
  mimeType: string;

  @ApiProperty({ example: 254812 })
  sizeBytes: number;

  @ApiProperty({ format: 'date-time' })
  uploadedAt: string;
}

export class PublicResourceSummaryDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty()
  title: string;

  @ApiProperty()
  description: string;

  @ApiProperty({ example: 'CC BY 4.0' })
  license: string;

  @ApiProperty({
    enum: VISIBILITIES,
    description: 'RESTRICTED se lista, pero descargarlo exige sesión.',
  })
  visibility: string;

  @ApiProperty({ type: [TermRefDto] })
  terms: TermRefDto[];

  @ApiProperty({ example: 'Ana Autora' })
  author: string;

  @ApiProperty({
    type: PublicFileDto,
    nullable: true,
    description: 'Última versión del archivo.',
  })
  file: PublicFileDto | null;

  @ApiProperty({ format: 'date-time', nullable: true })
  publishedAt: string | null;
}

export class PublicResourceDto extends PublicResourceSummaryDto {
  @ApiProperty({
    type: [PublicRefDto],
    description: 'Solo iniciativas publicadas.',
  })
  initiatives: PublicRefDto[];

  @ApiProperty({ type: [PublicRefDto], description: 'Solo cursos publicados.' })
  courses: PublicRefDto[];
}
