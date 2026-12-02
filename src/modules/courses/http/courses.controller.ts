import {
  applyDecorators,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  ApiBody,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiProperty,
  ApiPropertyOptional,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { pageRequest } from '../../../shared/persistence';
import { oneOf, termIdsFrom, textFrom } from '../../../shared/query';
import {
  ApiDomainError,
  ApiPageQuery,
  ApiPageResponse,
  ApiSession,
  ApiTermQuery,
  ApiTextQuery,
  ApiValidation,
} from '../../../shared/swagger';
import { Permission, SessionUser } from '../../identity/domain/permissions';
import { CurrentUser, Public, RequirePermissions } from '../../identity/http/access';
import { CoursesService } from '../application/courses.service';
import { LmsLinkService } from '../application/lms-link.service';
import { COURSE_MODALITIES, COURSE_TYPES, CourseData } from '../domain/course';
import { CourseDetailDto, CourseSummaryDto, PublicCourseDto, ReconciliationSummaryDto } from './courses.docs';

class CourseInput {
  @ApiProperty({
    example: 'Primeros auxilios psicológicos',
    minLength: 3,
    maxLength: 255,
  })
  @IsString()
  @MinLength(3)
  @MaxLength(255)
  title: string;

  @ApiProperty({
    example: 'Curso introductorio para equipos de atención primaria.',
    minLength: 1,
    maxLength: 5000,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(5000)
  summary: string;

  @ApiProperty({ enum: COURSE_TYPES, example: 'COURSE' })
  @IsIn(COURSE_TYPES)
  type: string;

  @ApiProperty({ enum: COURSE_MODALITIES, example: 'VIRTUAL' })
  @IsIn(COURSE_MODALITIES)
  modality: string;

  @ApiPropertyOptional({ nullable: true, maxLength: 100, example: '40 horas' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  duration?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    format: 'date',
    example: '2026-03-01',
    description: 'Fecha ISO (AAAA-MM-DD).',
  })
  @IsOptional()
  @IsISO8601({ strict: true })
  @MaxLength(10)
  startDate?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    format: 'date',
    example: '2026-05-30',
    description: 'Fecha ISO (AAAA-MM-DD). No puede ser anterior a `startDate`.',
  })
  @IsOptional()
  @IsISO8601({ strict: true })
  @MaxLength(10)
  endDate?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    minimum: 1,
    example: 30,
    description: 'Cupos disponibles.',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  capacity?: number | null;

  @ApiPropertyOptional({ nullable: true, maxLength: 3000 })
  @IsOptional()
  @IsString()
  @MaxLength(3000)
  requirements?: string | null;

  /** idnumber del curso en Moodle (Course.moodleExternalId). Vacio = ficha sin enlace directo. */
  @ApiPropertyOptional({
    nullable: true,
    maxLength: 100,
    example: 'cvsp-primeros-auxilios-2026',
    description:
      'idnumber del curso en Moodle. Se verifica contra el LMS al guardar; vacío deja la ficha sin enlace. ' +
      'Los nuevos siguen la forma `cvsp-<slug>` en minúsculas.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  moodleExternalId?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: 2000,
    description: 'Cómo inscribirse si no hay enlace verificado. Publicar exige esto o un enlace VERIFIED.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  accessInstructions?: string | null;

  @ApiPropertyOptional({
    type: [String],
    format: 'uuid',
    maxItems: 40,
    description: 'Términos de la taxonomía.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(40)
  @IsUUID('all', { each: true })
  termIds?: string[];

  @ApiPropertyOptional({
    type: [String],
    format: 'uuid',
    maxItems: 40,
    description: 'Iniciativas asociadas.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(40)
  @IsUUID('all', { each: true })
  initiativeIds?: string[];

  @ApiPropertyOptional({
    type: [String],
    format: 'uuid',
    maxItems: 40,
    description: 'Recursos asociados.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(40)
  @IsUUID('all', { each: true })
  resourceIds?: string[];
}

function toData(input: CourseInput): CourseData {
  return {
    title: input.title.trim(),
    summary: input.summary.trim(),
    type: input.type,
    modality: input.modality,
    duration: input.duration?.trim() || null,
    startDate: input.startDate || null,
    endDate: input.endDate || null,
    capacity: input.capacity ?? null,
    requirements: input.requirements?.trim() || null,
    accessInstructions: input.accessInstructions?.trim() || null,
    termIds: input.termIds ?? [],
    initiativeIds: input.initiativeIds ?? [],
    resourceIds: input.resourceIds ?? [],
  };
}

const COURSE_ID = ApiParam({
  name: 'id',
  format: 'uuid',
  description: 'Id del curso.',
});
const NOT_FOUND = applyDecorators(
  ApiValidation(),
  ApiDomainError(404, 'El curso no existe o no es tuyo (`curso_no_encontrado`).'),
);

@ApiTags('Cursos')
@Controller('courses')
export class CoursesController {
  constructor(private readonly service: CoursesService) {}

  @Post()
  @RequirePermissions(Permission.CourseManage)
  @ApiSession(Permission.CourseManage)
  @ApiOperation({
    summary: 'Crear ficha de curso',
    description:
      'Crea la ficha en borrador (DRAFT). Si trae `moodleExternalId`, verifica el enlace contra Moodle; ' +
      'con cero o varios cursos la ficha se guarda igual, con el enlace en ERROR.',
  })
  @ApiBody({ type: CourseInput })
  @ApiCreatedResponse({ description: 'Ficha creada.', type: CourseDetailDto })
  @ApiValidation()
  @ApiDomainError(409, 'Otra ficha ya está enlazada a ese curso de Moodle (`idnumber_en_uso`).')
  @ApiDomainError(
    422,
    'Fechas incoherentes (`fechas_incoherentes`), idnumber mal formado (`idnumber_invalido`), término inexistente o ' +
      'inactivo (`catalogo_invalido`) o iniciativa/recurso que no se puede asociar (`contenido_invalido`).',
  )
  create(@CurrentUser() actor: SessionUser, @Body() input: CourseInput) {
    return this.service.create(actor, toData(input), input.moodleExternalId);
  }

  @Get('mine')
  @RequirePermissions(Permission.CourseManage)
  @ApiSession(Permission.CourseManage)
  @ApiOperation({
    summary: 'Mis cursos',
    description: 'Fichas creadas por la persona, en cualquier estado editorial.',
  })
  @ApiOkResponse({ type: [CourseSummaryDto] })
  mine(@CurrentUser() actor: SessionUser) {
    return this.service.mine(actor);
  }

  @Put(':id')
  @RequirePermissions(Permission.CourseManage)
  @COURSE_ID
  @ApiSession(Permission.CourseManage)
  @ApiOperation({
    summary: 'Editar ficha de curso',
    description:
      'Reemplaza los datos de una ficha propia en borrador o devuelta, y vuelve a verificar el enlace con Moodle.',
  })
  @ApiBody({ type: CourseInput })
  @ApiOkResponse({ description: 'Ficha actualizada.', type: CourseDetailDto })
  @NOT_FOUND
  @ApiDomainError(
    409,
    'La ficha no está en DRAFT ni RETURNED (`no_editable`) u otra ficha ya usa ese idnumber (`idnumber_en_uso`).',
  )
  @ApiDomainError(
    422,
    'Fechas incoherentes (`fechas_incoherentes`), idnumber mal formado (`idnumber_invalido`), término inexistente o ' +
      'inactivo (`catalogo_invalido`) o iniciativa/recurso que no se puede asociar (`contenido_invalido`).',
  )
  update(@CurrentUser() actor: SessionUser, @Param('id', ParseUUIDPipe) id: string, @Body() input: CourseInput) {
    return this.service.update(actor, id, toData(input), input.moodleExternalId);
  }

  @Post(':id/verify-link')
  @HttpCode(200)
  @RequirePermissions(Permission.CourseManage)
  @COURSE_ID
  @ApiSession(Permission.CourseManage)
  @ApiOperation({
    summary: 'Reverificar enlace con Moodle',
    description: 'Vuelve a consultar Moodle por el idnumber de la ficha sin tocar su contenido ni su estado editorial.',
  })
  @ApiOkResponse({
    description: 'Ficha con el enlace actualizado (ver `link.status`).',
    type: CourseDetailDto,
  })
  @NOT_FOUND
  @ApiDomainError(409, 'La ficha no tiene idnumber de Moodle (`sin_enlace`).')
  verifyLink(@CurrentUser() actor: SessionUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.verifyLink(actor, id);
  }

  @Get(':id')
  @COURSE_ID
  @ApiSession()
  @ApiOperation({
    summary: 'Ver ficha de curso (gestión)',
    description: 'Ficha completa. La ve quien la creó y quien tiene `content:review`; para el resto responde 404.',
  })
  @ApiOkResponse({ type: CourseDetailDto })
  @NOT_FOUND
  get(@CurrentUser() actor: SessionUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.getForUser(actor, id);
  }
}

@ApiTags('Cursos públicos')
@Public()
@Controller('public/courses')
export class PublicCoursesController {
  constructor(private readonly service: CoursesService) {}

  @Get()
  @ApiOperation({
    summary: 'Buscar cursos publicados',
    description:
      'Catálogo público. Sale siempre de la base local: nunca consulta Moodle. Filtros inválidos se ignoran.',
  })
  @ApiTextQuery()
  @ApiQuery({
    name: 'type',
    required: false,
    enum: COURSE_TYPES,
    description: 'Tipo de curso. Un valor desconocido se ignora.',
  })
  @ApiQuery({
    name: 'modality',
    required: false,
    enum: COURSE_MODALITIES,
    description: 'Modalidad. Un valor desconocido se ignora.',
  })
  @ApiTermQuery()
  @ApiPageQuery()
  @ApiPageResponse(PublicCourseDto, 'Página de cursos publicados.')
  search(@Query() query: Record<string, unknown>) {
    return this.service.searchPublished(
      {
        q: textFrom(query.q),
        type: oneOf(query.type, COURSE_TYPES),
        modality: oneOf(query.modality, COURSE_MODALITIES),
        termIds: termIdsFrom(query),
      },
      pageRequest(query.page, query.pageSize),
    );
  }

  @Get(':id')
  @COURSE_ID
  @ApiOperation({
    summary: 'Ver curso publicado',
    description: 'Ficha pública: muestra el enlace a Moodle solo si está verificado; si no, la instrucción de acceso.',
  })
  @ApiOkResponse({ type: PublicCourseDto })
  @ApiValidation()
  @ApiDomainError(404, 'El curso no existe o no está publicado (`curso_no_encontrado`).')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.getPublished(id);
  }
}

@ApiTags('Administración: operación')
@ApiSession(Permission.IntegrationOperate)
@Controller('admin/moodle')
@RequirePermissions(Permission.IntegrationOperate)
export class MoodleAdminController {
  constructor(private readonly links: LmsLinkService) {}

  @Post('reconcile')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Conciliar enlaces con Moodle',
    description:
      'Revalida todas las fichas enlazadas contra Moodle. Un curso que desapareció queda ORPHAN; cada llamada ' +
      'queda en el registro de integraciones con el mismo `correlationId`.',
  })
  @ApiOkResponse({ type: ReconciliationSummaryDto })
  reconcile(@CurrentUser() actor: SessionUser) {
    return this.links.reconcile(actor);
  }
}
