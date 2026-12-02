import { ApiProperty } from '@nestjs/swagger';
import { Permission, RoleName, USER_STATUSES } from '../domain/permissions';

const PERMISSIONS = Object.values(Permission);
const ROLES = Object.values(RoleName);

/** Modelos de respuesta de identidad para la documentacion OpenAPI. */

export class SessionUserDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: 'autora@cvsp.test' })
  email: string;

  @ApiProperty({ example: 'Ana Autora' })
  displayName: string;

  @ApiProperty({
    isArray: true,
    enum: ROLES,
    example: ['REGISTERED', 'AUTHOR'],
  })
  roles: string[];

  @ApiProperty({
    isArray: true,
    enum: PERMISSIONS,
    example: ['initiative:manage', 'content:submit'],
    description: 'Permisos efectivos: la unión de los permisos de todos sus roles.',
  })
  permissions: string[];
}

export class LoginResponseDto {
  @ApiProperty({ type: SessionUserDto })
  user: SessionUserDto;
}

export class CurrentSessionDto {
  @ApiProperty({
    type: SessionUserDto,
    nullable: true,
    description: '`null` si no hay sesión o expiró.',
  })
  user: SessionUserDto | null;
}

export class ProfileDto {
  @ApiProperty({
    example: 'autora@cvsp.test',
    description: 'Lo administra el proveedor de identidad: no se edita aquí.',
  })
  email: string;

  @ApiProperty({ example: 'Ana Autora' })
  displayName: string;

  @ApiProperty({ nullable: true, example: 'Secretaría de Salud de Antioquia' })
  affiliation: string | null;

  @ApiProperty({ nullable: true, example: 'Antioquia' })
  generalTerritory: string | null;

  @ApiProperty({
    type: [String],
    example: ['salud mental', 'atención primaria'],
  })
  interests: string[];

  @ApiProperty({ description: 'Acepta recibir notificaciones.' })
  notificationOptIn: boolean;

  @ApiProperty({ format: 'date-time' })
  updatedAt: string;
}

export class UserSummaryDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty()
  email: string;

  @ApiProperty()
  displayName: string;

  @ApiProperty({ enum: USER_STATUSES })
  status: string;

  @ApiProperty({ isArray: true, enum: ROLES })
  roles: string[];

  @ApiProperty({ format: 'date-time' })
  createdAt: string;

  @ApiProperty({ format: 'date-time', nullable: true })
  lastLoginAt: string | null;
}

export class RoleSummaryDto {
  @ApiProperty({ enum: ROLES })
  name: string;

  @ApiProperty({ example: 'Crea y edita iniciativas y recursos propios.' })
  description: string;

  @ApiProperty({
    description: 'false para VISITOR: representa a quien navega sin sesión y no se asigna.',
  })
  assignable: boolean;

  @ApiProperty({ isArray: true, enum: PERMISSIONS })
  permissions: string[];
}
