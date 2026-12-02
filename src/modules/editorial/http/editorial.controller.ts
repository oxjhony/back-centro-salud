import { applyDecorators, Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import {
  ApiBody,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { ApiDomainError, ApiSession, ApiValidation } from '../../../shared/swagger';
import { Permission, SessionUser } from '../../identity/domain/permissions';
import { CurrentUser, RequirePermissions } from '../../identity/http/access';
import { EditorialService } from '../application/editorial.service';
import { EDITORIAL_STATUSES, PUBLISHABLE_ENTITIES } from '../domain/state-machine';

class TransitionInput {
  @ApiProperty({
    enum: EDITORIAL_STATUSES,
    example: 'SUBMITTED',
    description: 'Estado editorial de destino.',
  })
  @IsString()
  @MaxLength(20)
  to: string;

  @ApiPropertyOptional({
    maxLength: 2000,
    example: 'Falta citar la fuente de la tabla 2.',
    description:
      'Observación para los autores. Obligatoria al devolver, rechazar (archivar desde revisión) y archivar.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  comment?: string;
}

// ------------------------------------------------------------------------- Modelos de respuesta

class QueueItemDto {
  @ApiProperty({ enum: PUBLISHABLE_ENTITIES })
  entityType: string;

  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty()
  title: string;

  @ApiProperty({ enum: ['SUBMITTED', 'IN_REVIEW', 'APPROVED'] })
  state: string;

  @ApiProperty({ example: 'Ana Autora' })
  authorName: string;

  @ApiProperty({
    format: 'date-time',
    description: 'Momento en que el contenido llegó a su estado actual.',
  })
  since: string;
}

class TransitionResultDto {
  @ApiProperty({
    enum: EDITORIAL_STATUSES,
    description: 'Nuevo estado del contenido.',
  })
  state: string;
}

class AvailableTransitionDto {
  @ApiProperty({ enum: EDITORIAL_STATUSES })
  to: string;

  @ApiProperty({ description: 'Si es true, `comment` es obligatorio.' })
  requiresComment: boolean;
}

class ReviewEntryDto {
  @ApiProperty({ enum: EDITORIAL_STATUSES })
  from: string;

  @ApiProperty({ enum: EDITORIAL_STATUSES })
  to: string;

  @ApiProperty({ example: 'Rita Revisora' })
  actorName: string;

  @ApiProperty({ nullable: true })
  comment: string | null;

  @ApiProperty({ format: 'date-time' })
  createdAt: string;
}

// ---------------------------------------------------------------------------------- Parametros

const CONTENT_PARAMS = applyDecorators(
  ApiParam({
    name: 'entityType',
    enum: PUBLISHABLE_ENTITIES,
    description: 'Tipo de contenido publicable.',
  }),
  ApiParam({ name: 'id', format: 'uuid', description: 'Id del contenido.' }),
  ApiDomainError(
    404,
    'Tipo de contenido desconocido (`entidad_desconocida`) o contenido inexistente o no visible para ti (`contenido_no_encontrado`).',
  ),
);

const FLOW = `
| Desde | Hacia | Permiso | Comentario | Autor puede |
|---|---|---|---|---|
| DRAFT | SUBMITTED | content:submit | no | solo autores |
| SUBMITTED | IN_REVIEW | content:review | no | no |
| IN_REVIEW | RETURNED | content:review | sí | no |
| IN_REVIEW | APPROVED | content:approve | no | no |
| IN_REVIEW | ARCHIVED (rechazo) | content:approve | sí | no |
| RETURNED | SUBMITTED | content:submit | no | solo autores |
| APPROVED | PUBLISHED | content:publish | no | no |
| PUBLISHED | ARCHIVED | content:archive | sí | sí |
| ARCHIVED | DRAFT | content:archive | sí | sí |

Las reglas se leen de la tabla \`editorial_transitions\`; esta es la configuración inicial.`;

@ApiTags('Editorial')
@ApiSession()
@Controller('editorial')
export class EditorialController {
  constructor(private readonly editorial: EditorialService) {}

  @Get('queue')
  @RequirePermissions(Permission.ContentReview)
  @ApiSession(Permission.ContentReview)
  @ApiOperation({
    summary: 'Bandeja de revisión',
    description: 'Contenidos de los tres tipos en SUBMITTED, IN_REVIEW o APPROVED, esperando una acción editorial.',
  })
  @ApiOkResponse({ type: [QueueItemDto] })
  queue() {
    return this.editorial.queue();
  }

  /**
   * No declara un permiso fijo: el que se exige depende de la transicion y se lee de
   * `editorial_transitions`. La validacion ocurre en el dominio, no aqui.
   */
  @Post(':entityType/:id/transitions')
  @HttpCode(200)
  @CONTENT_PARAMS
  @ApiOperation({
    summary: 'Cambiar el estado editorial',
    description:
      'Ejecuta una transición del flujo editorial. El permiso exigido depende de la transición. Estado, historial, ' +
      'bitácora y aviso a los autores se guardan en una sola transacción.\n' +
      FLOW,
  })
  @ApiBody({ type: TransitionInput })
  @ApiOkResponse({ type: TransitionResultDto })
  @ApiValidation()
  @ApiDomainError(
    403,
    'Falta el permiso de la transición (`permiso_insuficiente`), un borrador movido por quien no es autor (`no_es_autor`) ' +
      'o un autor revisando su propio contenido (`contenido_propio`).',
  )
  @ApiDomainError(
    409,
    'La transición no existe desde el estado actual (`transicion_no_permitida`), otro cambió el estado antes ' +
      '(`estado_cambiado`), un recurso sin archivo enviado a revisión (`recurso_sin_archivo`) o un curso sin enlace ' +
      'verificado ni instrucción de acceso al publicar (`curso_sin_acceso`).',
  )
  @ApiDomainError(422, 'La transición exige un comentario (`comentario_obligatorio`).')
  transition(
    @CurrentUser() actor: SessionUser,
    @Param('entityType') entityType: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: TransitionInput,
  ) {
    return this.editorial.transition(actor, entityType, id, input.to, input.comment);
  }

  @Get(':entityType/:id/transitions')
  @CONTENT_PARAMS
  @ApiOperation({
    summary: 'Transiciones disponibles',
    description:
      'Transiciones que la persona puede ejecutar ahora sobre el contenido, según su estado y sus permisos. ' +
      'Solo para autores del contenido y quien tiene `content:review`.',
  })
  @ApiOkResponse({ type: [AvailableTransitionDto] })
  @ApiValidation()
  available(
    @CurrentUser() actor: SessionUser,
    @Param('entityType') entityType: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.editorial.availableFor(actor, entityType, id);
  }

  @Get(':entityType/:id/history')
  @CONTENT_PARAMS
  @ApiOperation({
    summary: 'Historial editorial',
    description:
      'Cambios de estado del contenido con sus comentarios. Solo para autores y quien tiene `content:review`.',
  })
  @ApiOkResponse({ type: [ReviewEntryDto] })
  @ApiValidation()
  history(
    @CurrentUser() actor: SessionUser,
    @Param('entityType') entityType: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.editorial.history(actor, entityType, id);
  }
}
