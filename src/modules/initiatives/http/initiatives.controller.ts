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
  ApiNoContentResponse,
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
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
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
  CreatedIdDto,
} from '../../../shared/swagger';
import { Permission, SessionUser } from '../../identity/domain/permissions';
import { CurrentUser, Public, RequirePermissions } from '../../identity/http/access';
import { InitiativesService } from '../application/initiatives.service';
import { INITIATIVE_TYPES, InitiativeData } from '../domain/initiative';
import { InitiativeDetailDto, InitiativeSummaryDto, PublicInitiativeDto } from './initiatives.docs';

class InitiativeInput {
  @ApiProperty({
    example: 'Red comunitaria de salud mental',
    minLength: 3,
    maxLength: 255,
  })
  @IsString()
  @MinLength(3)
  @MaxLength(255)
  title: string;

  @ApiProperty({
    example: 'Acompañamiento psicosocial en veredas del oriente antioqueño.',
    minLength: 1,
    maxLength: 5000,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(5000)
  summary: string;

  @ApiProperty({ enum: INITIATIVE_TYPES, example: 'PROJECT' })
  @IsIn(INITIATIVE_TYPES)
  type: string;

  @ApiPropertyOptional({
    nullable: true,
    format: 'date',
    example: '2026-01-15',
    description: 'Fecha ISO (AAAA-MM-DD).',
  })
  @IsOptional()
  @IsISO8601({ strict: true })
  @MaxLength(10)
  startDate?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    format: 'date',
    example: '2026-12-15',
    description: 'Fecha ISO (AAAA-MM-DD). No puede ser anterior a `startDate`.',
  })
  @IsOptional()
  @IsISO8601({ strict: true })
  @MaxLength(10)
  endDate?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: 5000,
    description: 'Resultados o logros.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(5000)
  results?: string | null;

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

  @ApiPropertyOptional({
    type: [String],
    format: 'uuid',
    maxItems: 40,
    description: 'Recursos asociados: propios o publicados (ver `GET /resources/linkable`).',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(40)
  @IsUUID('all', { each: true })
  resourceIds?: string[];
}

function toData(input: InitiativeInput): InitiativeData {
  return {
    title: input.title.trim(),
    summary: input.summary.trim(),
    type: input.type,
    startDate: input.startDate || null,
    endDate: input.endDate || null,
    results: input.results?.trim() || null,
    termIds: input.termIds ?? [],
    resourceIds: input.resourceIds ?? [],
  };
}

const INITIATIVE_ID = ApiParam({
  name: 'id',
  format: 'uuid',
  description: 'Id de la iniciativa.',
});
const INVALID_DATA = ApiDomainError(
  422,
  'Fechas incoherentes (`fechas_incoherentes`), término inexistente o inactivo (`catalogo_invalido`) o recurso que ' +
    'no se puede asociar (`contenido_invalido`).',
);
const NOT_FOUND = applyDecorators(
  ApiValidation(),
  ApiDomainError(404, 'La iniciativa no existe o no tienes acceso a ella (`iniciativa_no_encontrada`).'),
);

@ApiTags('Iniciativas')
@Controller('initiatives')
export class InitiativesController {
  constructor(private readonly service: InitiativesService) {}

  @Post()
  @RequirePermissions(Permission.InitiativeManage)
  @ApiSession(Permission.InitiativeManage)
  @ApiOperation({
    summary: 'Crear iniciativa',
    description: 'Crea la iniciativa en borrador (DRAFT) con la persona como autora.',
  })
  @ApiBody({ type: InitiativeInput })
  @ApiCreatedResponse({ description: 'Iniciativa creada.', type: CreatedIdDto })
  @ApiValidation()
  @INVALID_DATA
  create(@CurrentUser() actor: SessionUser, @Body() input: InitiativeInput) {
    return this.service.create(actor, toData(input));
  }

  @Get('mine')
  @RequirePermissions(Permission.InitiativeManage)
  @ApiSession(Permission.InitiativeManage)
  @ApiOperation({
    summary: 'Mis iniciativas',
    description: 'Iniciativas en las que la persona es autora, en cualquier estado.',
  })
  @ApiOkResponse({ type: [InitiativeSummaryDto] })
  mine(@CurrentUser() actor: SessionUser) {
    return this.service.mine(actor);
  }

  @Put(':id')
  @HttpCode(204)
  @RequirePermissions(Permission.InitiativeManage)
  @INITIATIVE_ID
  @ApiSession(Permission.InitiativeManage)
  @ApiOperation({
    summary: 'Editar iniciativa',
    description: 'Reemplaza los datos de una iniciativa de la que eres autor, siempre que esté en DRAFT o RETURNED.',
  })
  @ApiBody({ type: InitiativeInput })
  @ApiNoContentResponse({ description: 'Iniciativa actualizada.' })
  @NOT_FOUND
  @ApiDomainError(409, 'La iniciativa no está en DRAFT ni RETURNED (`no_editable`).')
  @INVALID_DATA
  update(@CurrentUser() actor: SessionUser, @Param('id', ParseUUIDPipe) id: string, @Body() input: InitiativeInput) {
    return this.service.update(actor, id, toData(input));
  }

  @Get(':id')
  @INITIATIVE_ID
  @ApiSession()
  @ApiOperation({
    summary: 'Ver iniciativa (gestión)',
    description: 'Ficha completa. La ven sus autores y quien tiene `content:review`; para el resto responde 404.',
  })
  @ApiOkResponse({ type: InitiativeDetailDto })
  @NOT_FOUND
  get(@CurrentUser() actor: SessionUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.getForUser(actor, id);
  }
}

@ApiTags('Iniciativas públicas')
@Public()
@Controller('public/initiatives')
export class PublicInitiativesController {
  constructor(private readonly service: InitiativesService) {}

  @Get()
  @ApiOperation({
    summary: 'Buscar iniciativas publicadas',
    description: 'Filtros inválidos se ignoran en lugar de responder 400.',
  })
  @ApiTextQuery()
  @ApiQuery({
    name: 'type',
    required: false,
    enum: INITIATIVE_TYPES,
    description: 'Tipo de iniciativa. Un valor desconocido se ignora.',
  })
  @ApiTermQuery()
  @ApiPageQuery()
  @ApiPageResponse(InitiativeSummaryDto, 'Página de iniciativas publicadas.')
  search(@Query() query: Record<string, unknown>) {
    return this.service.searchPublished(
      {
        q: textFrom(query.q),
        type: oneOf(query.type, INITIATIVE_TYPES),
        termIds: termIdsFrom(query),
      },
      pageRequest(query.page, query.pageSize),
    );
  }

  @Get(':id')
  @INITIATIVE_ID
  @ApiOperation({
    summary: 'Ver iniciativa publicada',
    description:
      'Ficha pública, sin identificadores de usuario. Un contenido no publicado responde igual que uno inexistente.',
  })
  @ApiOkResponse({ type: PublicInitiativeDto })
  @ApiValidation()
  @ApiDomainError(404, 'La iniciativa no existe o no está publicada (`iniciativa_no_encontrada`).')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.getPublished(id);
  }
}
