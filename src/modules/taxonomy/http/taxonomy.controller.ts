import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  ApiBody,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiProperty,
  ApiPropertyOptional,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { IsBoolean, IsIn, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';
import { APP_CONFIG, AppConfig } from '../../../shared/config';
import { ApiDomainError, ApiSession, ApiValidation, TermRefDto } from '../../../shared/swagger';
import { COURSE_MODALITIES, COURSE_TYPES } from '../../courses/domain/course';
import { EDITORIAL_STATUSES } from '../../editorial/domain/state-machine';
import { Permission, SessionUser } from '../../identity/domain/permissions';
import { CurrentUser, Public, RequirePermissions } from '../../identity/http/access';
import { INITIATIVE_TYPES } from '../../initiatives/domain/initiative';
import { ALLOWED_EXTENSIONS } from '../../resources/domain/file-format';
import { VISIBILITIES } from '../../resources/domain/resource';
import { TaxonomyService } from '../application/taxonomy.service';
import { TAXONOMY_TYPES, TaxonomyType, TermData } from '../domain/taxonomy';

class TermInput {
  @ApiProperty({
    example: 'Salud mental',
    minLength: 2,
    maxLength: 150,
    description: 'Se recortan y colapsan los espacios.',
  })
  @IsString()
  @MinLength(2)
  @MaxLength(150)
  name: string;

  @ApiPropertyOptional({
    format: 'uuid',
    nullable: true,
    description: 'Término padre, del mismo tipo. Vacío o null = término raíz.',
  })
  @IsOptional()
  @IsUUID()
  parentId?: string | null;

  @ApiPropertyOptional({
    default: true,
    description: 'Un término inactivo deja de ofrecerse para clasificar y filtrar.',
  })
  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

class NewTermInput extends TermInput {
  @ApiProperty({ enum: TAXONOMY_TYPES, example: 'THEME' })
  @IsIn(TAXONOMY_TYPES)
  type: TaxonomyType;
}

function toData(input: TermInput): TermData {
  return {
    name: input.name.trim().replace(/\s+/g, ' '),
    parentId: input.parentId || null,
    active: input.active ?? true,
  };
}

// ------------------------------------------------------------------------- Modelos de respuesta

class TermDto extends TermRefDto {
  @ApiProperty({ format: 'uuid', nullable: true })
  parentId: string | null;

  @ApiProperty()
  active: boolean;
}

class TermAdminDto extends TermDto {
  @ApiProperty({
    example: 4,
    description: 'Contenidos clasificados con este término.',
  })
  usage: number;

  @ApiProperty({ example: 0, description: 'Subtérminos directos.' })
  children: number;

  @ApiProperty({ format: 'date-time' })
  updatedAt: string;
}

class CatalogsDto {
  @ApiProperty({
    type: [TermDto],
    description: 'Términos activos de la taxonomía, de todos los tipos.',
  })
  terms: TermDto[];

  @ApiProperty({ enum: TAXONOMY_TYPES, isArray: true })
  taxonomyTypes: string[];

  @ApiProperty({ enum: EDITORIAL_STATUSES, isArray: true })
  editorialStatuses: string[];

  @ApiProperty({ enum: INITIATIVE_TYPES, isArray: true })
  initiativeTypes: string[];

  @ApiProperty({ enum: COURSE_TYPES, isArray: true })
  courseTypes: string[];

  @ApiProperty({ enum: COURSE_MODALITIES, isArray: true })
  courseModalities: string[];

  @ApiProperty({ enum: VISIBILITIES, isArray: true })
  visibilities: string[];

  @ApiProperty({
    type: [String],
    example: ALLOWED_EXTENSIONS,
    description: 'Extensiones de archivo admitidas para los recursos.',
  })
  resourceFormats: string[];

  @ApiProperty({
    example: 20971520,
    description: 'Tamaño máximo de cada archivo, en bytes.',
  })
  maxUploadBytes: number;
}

/**
 * Catalogos con los que se clasifica y se filtra (H-08): los terminos activos de la taxonomia
 * y las enumeraciones cerradas del modelo de datos.
 */
@ApiTags('Catálogos')
@Public()
@Controller('catalogs')
export class CatalogsController {
  constructor(
    private readonly taxonomy: TaxonomyService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'Catálogos',
    description:
      'Todo lo que un formulario o un filtro necesita: términos activos, enumeraciones del modelo y límites de carga.',
  })
  @ApiOkResponse({ type: CatalogsDto })
  async all() {
    return {
      terms: await this.taxonomy.active(),
      taxonomyTypes: TAXONOMY_TYPES,
      editorialStatuses: EDITORIAL_STATUSES,
      initiativeTypes: INITIATIVE_TYPES,
      courseTypes: COURSE_TYPES,
      courseModalities: COURSE_MODALITIES,
      visibilities: VISIBILITIES,
      resourceFormats: ALLOWED_EXTENSIONS,
      maxUploadBytes: this.config.storage.maxUploadBytes,
    };
  }
}

const TERM_ID = ApiParam({
  name: 'id',
  format: 'uuid',
  description: 'Id del término.',
});
const NOT_FOUND = ApiDomainError(404, 'El término no existe (`termino_no_encontrado`).');
const DUPLICATE = ApiDomainError(409, 'Ya existe un término con ese nombre bajo el mismo padre (`termino_duplicado`).');

@ApiTags('Administración: taxonomía')
@ApiSession(Permission.TaxonomyManage)
@Controller('admin/taxonomy')
@RequirePermissions(Permission.TaxonomyManage)
export class TaxonomyAdminController {
  constructor(private readonly taxonomy: TaxonomyService) {}

  @Get()
  @ApiOperation({
    summary: 'Listar términos',
    description: 'Incluye los inactivos y cuántos contenidos y subtérminos usan cada uno.',
  })
  @ApiQuery({
    name: 'type',
    required: false,
    enum: TAXONOMY_TYPES,
    description: 'Filtra por tipo. Un valor desconocido se ignora.',
  })
  @ApiOkResponse({ type: [TermAdminDto] })
  list(@Query('type') type?: string) {
    return this.taxonomy.list(TAXONOMY_TYPES.includes(type as TaxonomyType) ? (type as TaxonomyType) : undefined);
  }

  @Post()
  @ApiOperation({ summary: 'Crear término' })
  @ApiBody({ type: NewTermInput })
  @ApiCreatedResponse({ description: 'Término creado.', type: TermAdminDto })
  @ApiValidation()
  @DUPLICATE
  @ApiDomainError(422, 'El padre no existe o es de otro tipo (`padre_invalido`).')
  create(@CurrentUser() actor: SessionUser, @Body() input: NewTermInput) {
    return this.taxonomy.create(actor, input.type, toData(input));
  }

  @Put(':id')
  @TERM_ID
  @ApiOperation({
    summary: 'Editar término',
    description: 'Cambia nombre, padre o estado activo. El tipo no cambia.',
  })
  @ApiBody({ type: TermInput })
  @ApiOkResponse({ description: 'Término actualizado.', type: TermAdminDto })
  @ApiValidation()
  @NOT_FOUND
  @DUPLICATE
  @ApiDomainError(
    422,
    'El padre no existe, es de otro tipo o es el mismo término o uno de sus subtérminos (`padre_invalido`).',
  )
  update(@CurrentUser() actor: SessionUser, @Param('id', ParseUUIDPipe) id: string, @Body() input: TermInput) {
    return this.taxonomy.update(actor, id, toData(input));
  }

  @Delete(':id')
  @HttpCode(204)
  @TERM_ID
  @ApiOperation({
    summary: 'Borrar término',
    description: 'Solo si ningún contenido lo usa y no tiene subtérminos; si no, hay que desactivarlo.',
  })
  @ApiNoContentResponse({ description: 'Término borrado.' })
  @ApiValidation()
  @NOT_FOUND
  @ApiDomainError(409, 'El término clasifica contenidos o tiene subtérminos (`termino_en_uso`).')
  remove(@CurrentUser() actor: SessionUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.taxonomy.remove(actor, id);
  }
}
