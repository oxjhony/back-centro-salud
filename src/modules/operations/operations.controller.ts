import { Controller, Get, Inject, Query, ServiceUnavailableException } from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiQuery,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import { DataSource } from 'typeorm';
import { pageRequest } from '../../shared/persistence';
import { ApiPageQuery, ApiPageResponse, ApiSession } from '../../shared/swagger';
import { Permission } from '../identity/domain/permissions';
import { Public, RequirePermissions } from '../identity/http/access';
import { AUDIT_LOG, AuditLog, INTEGRATION_LOG, INTEGRATION_STATUSES, IntegrationLog, IntegrationStatus } from './ports';

// ------------------------------------------------------------------------- Modelos de respuesta

class LiveDto {
  @ApiProperty({ example: 'ok' })
  status: string;
}

class ReadyDto {
  @ApiProperty({ example: 'ok' })
  status: string;

  @ApiProperty({ example: 'ok' })
  database: string;
}

class AuditRecordDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({
    format: 'uuid',
    nullable: true,
    description: 'null en acciones sin persona, como un inicio de sesión fallido.',
  })
  actorId: string | null;

  @ApiProperty({ nullable: true, example: 'Ana Autora' })
  actorName: string | null;

  @ApiProperty({ example: 'editorial.transition' })
  action: string;

  @ApiProperty({ nullable: true, example: 'resources' })
  objectType: string | null;

  @ApiProperty({ format: 'uuid', nullable: true })
  objectId: string | null;

  @ApiProperty({ format: 'date-time' })
  occurredAt: string;

  @ApiProperty({
    example: 'api',
    description: 'Origen de la acción: api, seed, job...',
  })
  source: string;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    nullable: true,
    example: { from: 'IN_REVIEW', to: 'APPROVED' },
    description: 'Datos mínimos del cambio, sin secretos ni datos personales innecesarios.',
  })
  minimalDetail: Record<string, unknown> | null;
}

class IntegrationLogRecordDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ format: 'date-time' })
  occurredAt: string;

  @ApiProperty({ enum: ['moodle', 'oidc', 'smtp', 'object_storage'] })
  integration: string;

  @ApiProperty({ example: 'core_course_get_courses_by_field' })
  operation: string;

  @ApiProperty({ enum: INTEGRATION_STATUSES })
  status: string;

  @ApiProperty({ nullable: true, required: false, example: 200 })
  httpStatus?: number | null;

  @ApiProperty({ nullable: true, required: false, example: 'lms_inalcanzable' })
  errorCode?: string | null;

  @ApiProperty({
    nullable: true,
    required: false,
    description: 'Mensaje saneado: nunca incluye tokens ni datos personales.',
  })
  message?: string | null;

  @ApiProperty({ nullable: true, required: false, example: 'courses' })
  entityType?: string | null;

  @ApiProperty({ nullable: true, required: false, format: 'uuid' })
  entityId?: string | null;

  @ApiProperty({
    nullable: true,
    required: false,
    format: 'uuid',
    description: 'Agrupa las llamadas de una misma operación.',
  })
  correlationId?: string | null;

  @ApiProperty({ nullable: true, required: false, example: 142 })
  durationMs?: number | null;
}

@ApiTags('Salud')
@Public()
@Controller('health')
export class HealthController {
  constructor(private readonly dataSource: DataSource) {}

  @Get('live')
  @ApiOperation({
    summary: 'Sonda de vida',
    description: 'Responde mientras el proceso está en pie. No consulta dependencias.',
  })
  @ApiOkResponse({ type: LiveDto })
  live() {
    return { status: 'ok' };
  }

  /**
   * No consulta Moodle a proposito: si el LMS cae, la plataforma sigue en modo degradado.
   * Marcarla como no lista provocaria reinicios en cadena por una dependencia externa.
   */
  @Get('ready')
  @ApiOperation({
    summary: 'Sonda de disponibilidad',
    description:
      'Comprueba la conexión con la base de datos. No consulta Moodle a propósito: si el LMS cae, la plataforma ' +
      'sigue en modo degradado en lugar de reiniciarse.',
  })
  @ApiOkResponse({ type: ReadyDto })
  @ApiServiceUnavailableResponse({
    description: 'Sin conexión con la base de datos.',
    schema: { example: { status: 'error', database: 'sin conexión' } },
  })
  async ready() {
    try {
      await this.dataSource.query('SELECT 1');
    } catch {
      throw new ServiceUnavailableException({
        status: 'error',
        database: 'sin conexión',
      });
    }
    return { status: 'ok', database: 'ok' };
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@ApiTags('Administración: operación')
@Controller('admin')
export class OperationsAdminController {
  constructor(
    @Inject(AUDIT_LOG) private readonly audit: AuditLog,
    @Inject(INTEGRATION_LOG) private readonly integrations: IntegrationLog,
  ) {}

  /** Solo consulta: la bitacora no tiene operaciones de edicion ni de borrado (RF-14). */
  @Get('audits')
  @RequirePermissions(Permission.AuditView)
  @ApiSession(Permission.AuditView)
  @ApiOperation({
    summary: 'Bitácora de auditoría',
    description:
      'Acciones de personas, de la más reciente a la más antigua. Solo lectura: la bitácora no se edita ni se borra.',
  })
  @ApiQuery({
    name: 'action',
    required: false,
    example: 'editorial.transition',
    description: 'Acción exacta.',
  })
  @ApiQuery({
    name: 'objectType',
    required: false,
    example: 'resources',
    description: 'Tipo de objeto afectado.',
  })
  @ApiQuery({
    name: 'objectId',
    required: false,
    description: 'Id del objeto afectado. Un valor que no es UUID se ignora.',
  })
  @ApiPageQuery()
  @ApiPageResponse(AuditRecordDto, 'Página de la bitácora.')
  audits(
    @Query('action') action?: string,
    @Query('objectType') objectType?: string,
    @Query('objectId') objectId?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    return this.audit.search(
      {
        action: action || undefined,
        objectType: objectType || undefined,
        // Un objectId que no es un UUID no puede existir: se ignora en lugar de romper la consulta.
        objectId: objectId && UUID.test(objectId) ? objectId : undefined,
      },
      pageRequest(page, pageSize),
    );
  }

  @Get('integration-logs')
  @RequirePermissions(Permission.IntegrationOperate)
  @ApiSession(Permission.IntegrationOperate)
  @ApiOperation({
    summary: 'Registro de integraciones',
    description:
      'Llamadas a sistemas externos (Moodle y otros) con su resultado y duración. Distinto de la bitácora de personas.',
  })
  @ApiQuery({
    name: 'status',
    required: false,
    enum: INTEGRATION_STATUSES,
    description: 'Un valor desconocido se ignora.',
  })
  @ApiPageQuery()
  @ApiPageResponse(IntegrationLogRecordDto, 'Página del registro de integraciones.')
  integrationLogs(
    @Query('status') status?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    const filter = INTEGRATION_STATUSES.includes(status as IntegrationStatus)
      ? (status as IntegrationStatus)
      : undefined;
    return this.integrations.search({ status: filter }, pageRequest(page, pageSize));
  }
}
