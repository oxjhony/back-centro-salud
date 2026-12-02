import { ApiProperty } from '@nestjs/swagger';
import { EDITORIAL_STATUSES } from '../../editorial/domain/state-machine';
import { PublicRefDto, RelatedContentDto, TermRefDto } from '../../../shared/swagger';
import { COURSE_MODALITIES, COURSE_TYPES } from '../domain/course';

/** Modelos de respuesta de cursos para la documentacion OpenAPI. */

export class LmsLinkDto {
  @ApiProperty({
    nullable: true,
    example: 'cvsp-salud-mental',
    description: 'idnumber del curso en Moodle.',
  })
  externalId: string | null;

  @ApiProperty({
    nullable: true,
    example: 'https://moodle.example/course/view.php?id=12',
  })
  url: string | null;

  @ApiProperty({
    enum: ['NOT_LINKED', 'PENDING', 'VERIFIED', 'ERROR', 'ORPHAN'],
    description:
      'NOT_LINKED: sin idnumber. PENDING: Moodle no respondió (se conserva un VERIFIED previo). VERIFIED: un único curso coincide. ' +
      'ERROR: cero o varios cursos. ORPHAN: el curso ya no existe en Moodle.',
  })
  status: string;

  @ApiProperty({ format: 'date-time', nullable: true })
  verifiedAt: string | null;

  @ApiProperty({
    nullable: true,
    example: 'curso_no_encontrado',
    description:
      'Código saneado del último problema: lms_inalcanzable, token_invalido, respuesta_invalida, idnumber_duplicado o curso_no_encontrado.',
  })
  error: string | null;
}

export class CourseSummaryDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: 'Primeros auxilios psicológicos' })
  title: string;

  @ApiProperty()
  summary: string;

  @ApiProperty({ enum: COURSE_TYPES })
  type: string;

  @ApiProperty({ enum: COURSE_MODALITIES })
  modality: string;

  @ApiProperty({ nullable: true, example: '40 horas' })
  duration: string | null;

  @ApiProperty({ format: 'date', nullable: true })
  startDate: string | null;

  @ApiProperty({ format: 'date', nullable: true })
  endDate: string | null;

  @ApiProperty({ enum: EDITORIAL_STATUSES, description: 'Estado editorial.' })
  state: string;

  @ApiProperty({ type: [TermRefDto] })
  terms: TermRefDto[];

  @ApiProperty({ type: LmsLinkDto })
  link: LmsLinkDto;

  @ApiProperty({ format: 'date-time', nullable: true })
  publishedAt: string | null;

  @ApiProperty({ format: 'date-time' })
  updatedAt: string;
}

export class CourseDetailDto extends CourseSummaryDto {
  @ApiProperty({ nullable: true, example: 30 })
  capacity: number | null;

  @ApiProperty({ nullable: true })
  requirements: string | null;

  @ApiProperty({
    nullable: true,
    description: 'Cómo acceder si no hay enlace verificado con Moodle.',
  })
  accessInstructions: string | null;

  @ApiProperty({
    format: 'uuid',
    description: 'Id del gestor que creó la ficha.',
  })
  createdBy: string;

  @ApiProperty({ type: [RelatedContentDto] })
  initiatives: RelatedContentDto[];

  @ApiProperty({ type: [RelatedContentDto] })
  resources: RelatedContentDto[];

  @ApiProperty({ format: 'date-time' })
  createdAt: string;
}

export class CourseAccessDto {
  @ApiProperty({
    enum: ['LMS', 'INSTRUCTIONS', 'UNAVAILABLE'],
    description: 'LMS: enlace verificado (`url`). INSTRUCTIONS: texto alternativo (`text`). UNAVAILABLE: ninguno.',
  })
  kind: string;

  @ApiProperty({ required: false, description: 'Solo cuando `kind` es LMS.' })
  url?: string;

  @ApiProperty({
    required: false,
    description: 'Solo cuando `kind` es INSTRUCTIONS.',
  })
  text?: string;
}

export class PublicCourseDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty()
  title: string;

  @ApiProperty()
  summary: string;

  @ApiProperty({ enum: COURSE_TYPES })
  type: string;

  @ApiProperty({ enum: COURSE_MODALITIES })
  modality: string;

  @ApiProperty({ nullable: true })
  duration: string | null;

  @ApiProperty({ format: 'date', nullable: true })
  startDate: string | null;

  @ApiProperty({ format: 'date', nullable: true })
  endDate: string | null;

  @ApiProperty({ nullable: true })
  capacity: number | null;

  @ApiProperty({ nullable: true })
  requirements: string | null;

  @ApiProperty({ type: [TermRefDto] })
  terms: TermRefDto[];

  @ApiProperty({ type: CourseAccessDto })
  access: CourseAccessDto;

  @ApiProperty({
    type: [PublicRefDto],
    description: 'Solo iniciativas publicadas.',
  })
  initiatives: PublicRefDto[];

  @ApiProperty({
    type: [PublicRefDto],
    description: 'Solo recursos publicados.',
  })
  resources: PublicRefDto[];

  @ApiProperty({ format: 'date-time', nullable: true })
  publishedAt: string | null;
}

export class ReconciliationSummaryDto {
  @ApiProperty({
    format: 'uuid',
    description: 'Agrupa las entradas de esta corrida en el registro de integraciones.',
  })
  correlationId: string;

  @ApiProperty({ example: 12, description: 'Fichas con idnumber revisadas.' })
  reviewed: number;

  @ApiProperty({ example: 10 })
  verified: number;

  @ApiProperty({
    example: 1,
    description: 'Fichas cuyo curso ya no existe en Moodle.',
  })
  orphaned: number;

  @ApiProperty({
    example: 1,
    description: 'Cero o varios cursos con ese idnumber.',
  })
  withError: number;

  @ApiProperty({ example: 0, description: 'Moodle no respondió.' })
  unanswered: number;
}
