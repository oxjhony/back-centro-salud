import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Put } from '@nestjs/common';
import {
  ApiBody,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiProperty,
  ApiTags,
} from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsIn, IsString } from 'class-validator';
import { ApiDomainError, ApiSession, ApiValidation } from '../../../shared/swagger';
import { UsersAdminService } from '../application/users-admin.service';
import { Permission, RoleName, SessionUser, USER_STATUSES, UserStatus } from '../domain/permissions';
import { CurrentUser, RequirePermissions } from './access';
import { RoleSummaryDto, UserSummaryDto } from './identity.docs';

class AssignRolesInput {
  @ApiProperty({
    type: [String],
    enum: Object.values(RoleName).filter((r) => r !== RoleName.Visitor),
    maxItems: 10,
    example: ['REGISTERED', 'AUTHOR'],
    description: 'Lista completa de roles: reemplaza los actuales. Duplicados se ignoran.',
  })
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  roles: string[];
}

class StatusInput {
  @ApiProperty({ enum: USER_STATUSES, example: 'SUSPENDED' })
  @IsIn(USER_STATUSES)
  status: UserStatus;
}

const USER_ID = ApiParam({
  name: 'id',
  format: 'uuid',
  description: 'Id del usuario.',
});

@ApiTags('Administración: usuarios')
@ApiSession(Permission.UserManage)
@Controller('admin')
@RequirePermissions(Permission.UserManage)
export class UsersAdminController {
  constructor(private readonly service: UsersAdminService) {}

  @Get('users')
  @ApiOperation({
    summary: 'Listar usuarios',
    description: 'Todas las cuentas con su estado y roles.',
  })
  @ApiOkResponse({ type: [UserSummaryDto] })
  users() {
    return this.service.list();
  }

  @Get('roles')
  @ApiOperation({
    summary: 'Listar roles',
    description: 'Roles con sus permisos e indicación de si se pueden asignar.',
  })
  @ApiOkResponse({ type: [RoleSummaryDto] })
  roles() {
    return this.service.roles();
  }

  @Put('users/:id/roles')
  @HttpCode(204)
  @USER_ID
  @ApiOperation({
    summary: 'Asignar roles a un usuario',
    description:
      'Reemplaza todos los roles del usuario y lo deja en la bitácora. Surte efecto en la siguiente petición del usuario.',
  })
  @ApiBody({ type: AssignRolesInput })
  @ApiNoContentResponse({ description: 'Roles reemplazados.' })
  @ApiValidation()
  @ApiDomainError(403, 'Sin el permiso, o intento de cambiar los roles propios (`autoasignacion`).')
  @ApiDomainError(404, 'El usuario no existe (`usuario_no_encontrado`).')
  @ApiDomainError(422, 'Algún rol no existe o no es asignable, como VISITOR (`rol_invalido`).')
  assignRoles(
    @CurrentUser() actor: SessionUser,
    @Param('id', ParseUUIDPipe) userId: string,
    @Body() input: AssignRolesInput,
  ) {
    return this.service.assignRoles(actor, userId, input.roles);
  }

  @Put('users/:id/status')
  @HttpCode(204)
  @USER_ID
  @ApiOperation({
    summary: 'Cambiar el estado de una cuenta',
    description:
      'Suspender o desactivar corta la sesión abierta del usuario en su siguiente petición. Repetir el estado actual no hace nada.',
  })
  @ApiBody({ type: StatusInput })
  @ApiNoContentResponse({ description: 'Estado actualizado.' })
  @ApiValidation()
  @ApiDomainError(403, 'Sin el permiso, o intento de cambiar el estado de la cuenta propia (`autoasignacion`).')
  @ApiDomainError(404, 'El usuario no existe (`usuario_no_encontrado`).')
  setStatus(@CurrentUser() actor: SessionUser, @Param('id', ParseUUIDPipe) userId: string, @Body() input: StatusInput) {
    return this.service.setStatus(actor, userId, input.status);
  }
}
