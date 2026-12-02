import { Body, Controller, Delete, Get, HttpCode, Inject, Post, Put, Res } from '@nestjs/common';
import {
  ApiBody,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsBoolean, IsEmail, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { Response } from 'express';
import { APP_CONFIG, AppConfig } from '../../../shared/config';
import { ApiDomainError, ApiSession, ApiValidation } from '../../../shared/swagger';
import { AuthService } from '../application/auth.service';
import { ProfileService } from '../application/profile.service';
import { SessionUser } from '../domain/permissions';
import { CurrentUser, Public, SESSION_COOKIE } from './access';
import { CurrentSessionDto, LoginResponseDto, ProfileDto } from './identity.docs';

class LoginInput {
  @ApiProperty({ example: 'autora@cvsp.test', maxLength: 255 })
  @IsEmail()
  @MaxLength(255)
  email: string;

  @ApiProperty({
    example: 'contraseña-de-desarrollo',
    minLength: 1,
    maxLength: 200,
    format: 'password',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  password: string;
}

class ProfileInput {
  @ApiProperty({ example: 'Ana Autora', minLength: 2, maxLength: 150 })
  @IsString()
  @MinLength(2)
  @MaxLength(150)
  displayName: string;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: 255,
    example: 'Secretaría de Salud de Antioquia',
    description: 'Institución u organización. Vacío o null la borra.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  affiliation?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: 150,
    example: 'Antioquia',
    description: 'Territorio general (sin dirección exacta).',
  })
  @IsOptional()
  @IsString()
  @MaxLength(150)
  generalTerritory?: string | null;

  @ApiProperty({
    type: [String],
    maxItems: 20,
    example: ['salud mental'],
    description: 'Hasta 20 intereses de 60 caracteres.',
  })
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(60, { each: true })
  interests: string[];

  @ApiProperty({ example: true, description: 'Acepta recibir notificaciones.' })
  @IsBoolean()
  notificationOptIn: boolean;
}

@ApiTags('Autenticación')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Public()
  @Post('login')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Iniciar sesión',
    description:
      'Valida las credenciales (el correo no distingue mayúsculas) y deja la sesión en la cookie httpOnly `cvsp_session` (SameSite=Lax; Secure en producción). ' +
      'La cookie vence según `SESSION_TTL_HOURS`. La primera vez que una cuenta entra se crea con el rol REGISTERED.',
  })
  @ApiBody({ type: LoginInput })
  @ApiOkResponse({
    description: 'Sesión iniciada. La respuesta trae `Set-Cookie: cvsp_session=...`.',
    type: LoginResponseDto,
  })
  @ApiValidation()
  @ApiDomainError(401, 'Correo o contraseña incorrectos (`credenciales_invalidas`).')
  @ApiDomainError(403, 'La cuenta está inactiva o suspendida (`cuenta_inactiva`).')
  async login(@Body() input: LoginInput, @Res({ passthrough: true }) response: Response) {
    const { user, token } = await this.auth.login(input.email, input.password);
    // httpOnly: el token no es legible desde JavaScript. secure: solo viaja por HTTPS en produccion.
    response.cookie(SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: this.config.production,
      maxAge: this.config.session.ttlSeconds * 1000,
      path: '/',
    });
    return { user };
  }

  @Public()
  @Post('logout')
  @HttpCode(204)
  @ApiOperation({
    summary: 'Cerrar sesión',
    description: 'Borra la cookie de sesión. Responde 204 aunque no hubiera sesión.',
  })
  @ApiNoContentResponse({ description: 'Cookie borrada.' })
  logout(@Res({ passthrough: true }) response: Response) {
    response.clearCookie(SESSION_COOKIE, { path: '/' });
  }

  /** Publica a proposito: sin sesion responde `user: null` en lugar de un error. */
  @Public()
  @Get('me')
  @ApiOperation({
    summary: 'Sesión actual',
    description:
      'Pública a propósito: sin sesión responde `{ user: null }` en lugar de 401, para que el cliente decida qué mostrar.',
  })
  @ApiOkResponse({ type: CurrentSessionDto })
  me(@CurrentUser() user: SessionUser | null) {
    return { user };
  }
}

/** Perfil propio: basta con tener sesion, como el "editar mi perfil" de cualquier usuario de Moodle. */
@ApiTags('Perfil')
@ApiSession()
@Controller('me/profile')
export class ProfileController {
  constructor(private readonly profiles: ProfileService) {}

  @Get()
  @ApiOperation({
    summary: 'Ver mi perfil',
    description: 'Basta con tener sesión.',
  })
  @ApiOkResponse({ type: ProfileDto })
  get(@CurrentUser() user: SessionUser) {
    return this.profiles.get(user);
  }

  @Put()
  @ApiOperation({
    summary: 'Actualizar mi perfil',
    description:
      'Reemplaza los datos editables del perfil. Los textos se recortan; un opcional vacío se guarda como null.',
  })
  @ApiBody({ type: ProfileInput })
  @ApiOkResponse({ description: 'Perfil actualizado.', type: ProfileDto })
  @ApiValidation()
  update(@CurrentUser() user: SessionUser, @Body() input: ProfileInput) {
    return this.profiles.update(user, {
      displayName: input.displayName.trim(),
      affiliation: input.affiliation?.trim() || null,
      generalTerritory: input.generalTerritory?.trim() || null,
      interests: input.interests,
      notificationOptIn: input.notificationOptIn,
    });
  }

  @Delete('optional-data')
  @ApiOperation({
    summary: 'Borrar mis datos opcionales',
    description:
      'Deja en blanco afiliación, territorio e intereses y desactiva las notificaciones. Conserva nombre y correo.',
  })
  @ApiOkResponse({ description: 'Perfil tras el borrado.', type: ProfileDto })
  clearOptional(@CurrentUser() user: SessionUser) {
    return this.profiles.clearOptionalData(user);
  }
}
