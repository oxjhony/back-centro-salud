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
  Res,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBody,
  ApiConsumes,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiProduces,
  ApiProperty,
  ApiPropertyOptional,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsIn, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';
import { Response } from 'express';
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
  CreatedIdDto,
  ErrorResponse,
  RelatedContentDto,
  SESSION_AUTH,
} from '../../../shared/swagger';
import { Permission, SessionUser } from '../../identity/domain/permissions';
import { CurrentUser, Public, RequirePermissions } from '../../identity/http/access';
import { Download, ResourcesService, UploadedFile as Upload } from '../application/resources.service';
import { ALLOWED_EXTENSIONS } from '../domain/file-format';
import { ResourceData, VISIBILITIES, Visibility } from '../domain/resource';
import { PublicResourceDto, PublicResourceSummaryDto, ResourceDetailDto, ResourceSummaryDto } from './resources.docs';

class ResourceInput {
  @ApiProperty({
    example: 'Guía de tamizaje de depresión',
    minLength: 3,
    maxLength: 255,
  })
  @IsString()
  @MinLength(3)
  @MaxLength(255)
  title: string;

  @ApiProperty({
    example: 'Instrumento PHQ-9 adaptado para atención primaria.',
    minLength: 1,
    maxLength: 5000,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(5000)
  description: string;

  @ApiProperty({
    example: 'CC BY 4.0',
    minLength: 2,
    maxLength: 120,
    description: 'Licencia de uso del contenido.',
  })
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  license: string;

  @ApiProperty({
    enum: VISIBILITIES,
    example: 'PUBLIC',
    description: 'RESTRICTED: se lista en el portal, pero descargarlo exige sesión.',
  })
  @IsIn(VISIBILITIES)
  visibility: Visibility;

  @ApiPropertyOptional({
    type: [String],
    format: 'uuid',
    maxItems: 40,
    description: 'Términos activos de la taxonomía.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(40)
  @IsUUID('all', { each: true })
  termIds?: string[];
}

class UploadInput {
  @ApiProperty({
    type: 'string',
    format: 'binary',
    description: `Archivo. Formatos: ${ALLOWED_EXTENSIONS.join(', ')}.`,
  })
  file: unknown;
}

function toData(input: ResourceInput): ResourceData {
  return {
    title: input.title.trim(),
    description: input.description.trim(),
    license: input.license.trim(),
    visibility: input.visibility,
    termIds: input.termIds ?? [],
  };
}

/** Entrega el archivo como descarga: nunca se interpreta en el navegador como pagina. */
function send(response: Response, download: Download): StreamableFile {
  const ascii = download.filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  response.set({
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, no-store',
  });
  return new StreamableFile(download.bytes, {
    type: download.mimeType,
    length: download.bytes.length,
    disposition: `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(download.filename)}`,
  });
}

const RESOURCE_ID = ApiParam({
  name: 'id',
  format: 'uuid',
  description: 'Id del recurso.',
});
const NOT_FOUND = applyDecorators(
  ApiValidation(),
  ApiDomainError(404, 'El recurso no existe o no tienes acceso a él (`recurso_no_encontrado`).'),
);
const NOT_EDITABLE = ApiDomainError(409, 'El recurso no está en DRAFT ni RETURNED (`no_editable`).');

/** Respuesta binaria de una descarga. */
const FILE_RESPONSE = applyDecorators(
  ApiProduces('application/octet-stream'),
  ApiOkResponse({
    description:
      'Bytes del archivo con su tipo MIME real y `Content-Disposition: attachment` (nunca se abre como página). ' +
      'Cabeceras: `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store`.',
    schema: { type: 'string', format: 'binary' },
  }),
);

@ApiTags('Recursos')
@Controller('resources')
export class ResourcesController {
  constructor(private readonly service: ResourcesService) {}

  @Post()
  @RequirePermissions(Permission.ResourceManage)
  @ApiSession(Permission.ResourceManage)
  @ApiOperation({
    summary: 'Crear recurso',
    description:
      'Crea los metadatos del recurso en borrador (DRAFT). El archivo se carga después con `POST /resources/{id}/versions`.',
  })
  @ApiBody({ type: ResourceInput })
  @ApiCreatedResponse({ description: 'Recurso creado.', type: CreatedIdDto })
  @ApiValidation()
  @ApiDomainError(422, 'Algún término no existe o está inactivo (`catalogo_invalido`).')
  create(@CurrentUser() actor: SessionUser, @Body() input: ResourceInput) {
    return this.service.create(actor, toData(input));
  }

  @Get('mine')
  @RequirePermissions(Permission.ResourceManage)
  @ApiSession(Permission.ResourceManage)
  @ApiOperation({
    summary: 'Mis recursos',
    description: 'Recursos creados por la persona, en cualquier estado.',
  })
  @ApiOkResponse({ type: [ResourceSummaryDto] })
  mine(@CurrentUser() actor: SessionUser) {
    return this.service.mine(actor);
  }

  /** Para asociar recursos a una iniciativa o a un curso: los propios y los publicados. */
  @Get('linkable')
  @ApiSession()
  @ApiOperation({
    summary: 'Recursos asociables',
    description: 'Recursos que se pueden asociar a una iniciativa o a un curso: los propios y los publicados.',
  })
  @ApiOkResponse({ type: [RelatedContentDto] })
  linkable(@CurrentUser() actor: SessionUser) {
    return this.service.linkable(actor);
  }

  @Put(':id')
  @HttpCode(204)
  @RequirePermissions(Permission.ResourceManage)
  @RESOURCE_ID
  @ApiSession(Permission.ResourceManage)
  @ApiOperation({
    summary: 'Editar recurso',
    description: 'Reemplaza los metadatos de un recurso propio en DRAFT o RETURNED.',
  })
  @ApiBody({ type: ResourceInput })
  @ApiNoContentResponse({ description: 'Recurso actualizado.' })
  @NOT_FOUND
  @NOT_EDITABLE
  @ApiDomainError(422, 'Algún término no existe o está inactivo (`catalogo_invalido`).')
  update(@CurrentUser() actor: SessionUser, @Param('id', ParseUUIDPipe) id: string, @Body() input: ResourceInput) {
    return this.service.update(actor, id, toData(input));
  }

  /** multipart/form-data con el archivo en el campo "file". El tamano maximo lo fija RESOURCE_MAX_MB. */
  @Post(':id/versions')
  @RequirePermissions(Permission.ResourceManage)
  @UseInterceptors(FileInterceptor('file'))
  @RESOURCE_ID
  @ApiSession(Permission.ResourceManage)
  @ApiOperation({
    summary: 'Cargar una versión del archivo',
    description:
      'Cada carga crea una versión nueva e inmutable; las anteriores se conservan. Se comprueban la extensión y la firma ' +
      'del contenido (un ejecutable renombrado a .pdf no pasa). El tamaño máximo lo fija `RESOURCE_MAX_MB` ' +
      '(ver `maxUploadBytes` en `GET /catalogs`).',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({ type: UploadInput })
  @ApiCreatedResponse({
    description: 'Recurso con la nueva versión.',
    type: ResourceDetailDto,
  })
  @NOT_FOUND
  @NOT_EDITABLE
  @ApiResponse({
    status: 413,
    description: 'El archivo supera el tamaño máximo (lo corta el lector multipart).',
  })
  @ApiDomainError(
    422,
    'Falta el campo `file` (`archivo_requerido`), archivo muy grande (`archivo_muy_grande`), vacío (`archivo_vacio`), ' +
      'extensión no admitida (`formato_no_permitido`) o contenido que no corresponde a la extensión (`formato_no_coincide`).',
  )
  upload(@CurrentUser() actor: SessionUser, @Param('id', ParseUUIDPipe) id: string, @UploadedFile() file: Upload) {
    return this.service.addVersion(actor, id, file);
  }

  @Get(':id/versions/:versionId/download')
  @RESOURCE_ID
  @ApiParam({
    name: 'versionId',
    format: 'uuid',
    description: 'Id de la versión.',
  })
  @ApiSession()
  @ApiOperation({
    summary: 'Descargar una versión (gestión)',
    description: 'Cualquier versión, publicada o no. Para el autor y para quien tiene `content:review`.',
  })
  @FILE_RESPONSE
  @NOT_FOUND
  async downloadVersion(
    @CurrentUser() actor: SessionUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('versionId', ParseUUIDPipe) versionId: string,
    @Res({ passthrough: true }) response: Response,
  ) {
    return send(response, await this.service.downloadVersion(actor, id, versionId));
  }

  @Get(':id')
  @RESOURCE_ID
  @ApiSession()
  @ApiOperation({
    summary: 'Ver recurso (gestión)',
    description:
      'Ficha completa con todas las versiones. La ve quien lo creó y quien tiene `content:review`; para el resto, 404.',
  })
  @ApiOkResponse({ type: ResourceDetailDto })
  @NOT_FOUND
  get(@CurrentUser() actor: SessionUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.getForUser(actor, id);
  }
}

@ApiTags('Recursos públicos')
@Public()
@Controller('public/resources')
export class PublicResourcesController {
  constructor(private readonly service: ResourcesService) {}

  @Get()
  @ApiOperation({
    summary: 'Buscar recursos publicados',
    description: 'Filtros inválidos se ignoran en lugar de responder 400.',
  })
  @ApiTextQuery()
  @ApiQuery({
    name: 'visibility',
    required: false,
    enum: VISIBILITIES,
    description: 'Visibilidad. Un valor desconocido se ignora.',
  })
  @ApiTermQuery()
  @ApiPageQuery()
  @ApiPageResponse(PublicResourceSummaryDto, 'Página de recursos publicados.')
  search(@Query() query: Record<string, unknown>) {
    return this.service.searchPublished(
      {
        q: textFrom(query.q),
        visibility: oneOf(query.visibility, VISIBILITIES),
        termIds: termIdsFrom(query),
      },
      pageRequest(query.page, query.pageSize),
    );
  }

  /** Publica, pero un recurso RESTRICTED exige sesion: la decision la toma el caso de uso. */
  @Get(':id/download')
  @RESOURCE_ID
  @ApiOperation({
    summary: 'Descargar recurso publicado',
    description: 'Descarga la última versión. Pública, salvo los recursos RESTRICTED, que exigen sesión.',
    security: [{}, { [SESSION_AUTH]: [] }],
  })
  @FILE_RESPONSE
  @ApiValidation()
  @ApiResponse({
    status: 401,
    description: 'Recurso RESTRICTED sin sesión (`sesion_requerida`).',
    type: ErrorResponse,
  })
  @ApiDomainError(404, 'El recurso no existe, no está publicado o no tiene archivo (`recurso_no_encontrado`).')
  async download(
    @CurrentUser() user: SessionUser | null,
    @Param('id', ParseUUIDPipe) id: string,
    @Res({ passthrough: true }) response: Response,
  ) {
    return send(response, await this.service.downloadPublished(user, id));
  }

  @Get(':id')
  @RESOURCE_ID
  @ApiOperation({
    summary: 'Ver recurso publicado',
    description: 'Ficha pública, sin datos de quién cargó el archivo ni dónde se guarda.',
  })
  @ApiOkResponse({ type: PublicResourceDto })
  @ApiValidation()
  @ApiDomainError(404, 'El recurso no existe o no está publicado (`recurso_no_encontrado`).')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.getPublished(id);
  }
}
