import { applyDecorators, INestApplication, Type } from '@nestjs/common';
import {
  ApiCookieAuth,
  ApiExtraModels,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiProperty,
  ApiQuery,
  ApiResponse,
  ApiUnauthorizedResponse,
  DocumentBuilder,
  getSchemaPath,
  SwaggerModule,
} from '@nestjs/swagger';
import { TAXONOMY_TYPES } from '../modules/taxonomy/domain/taxonomy';

/** Nombre del esquema de seguridad: la sesion viaja en la cookie httpOnly `cvsp_session`. */
export const SESSION_AUTH = 'session';
export const DOCS_PATH = 'docs';

// ------------------------------------------------------------------------------ Modelos comunes

/** Cuerpo de todo error de negocio (DomainErrorFilter). */
export class ErrorResponse {
  @ApiProperty({
    example: 404,
    description: 'Código HTTP repetido en el cuerpo.',
  })
  statusCode: number;

  @ApiProperty({
    example: 'recurso_no_encontrado',
    description: 'Código estable del error, pensado para el cliente.',
  })
  code: string;

  @ApiProperty({
    example: 'El recurso no existe.',
    description: 'Mensaje legible para mostrar a la persona.',
  })
  message: string;
}

/** Cuerpo de un 400 producido por el ValidationPipe global (whitelist + forbidNonWhitelisted). */
export class ValidationErrorResponse {
  @ApiProperty({ example: 400 })
  statusCode: number;

  @ApiProperty({
    type: [String],
    example: ['title must be longer than or equal to 3 characters', 'property foo should not exist'],
    description: 'Una entrada por cada regla incumplida o campo no declarado.',
  })
  message: string[];

  @ApiProperty({ example: 'Bad Request' })
  error: string;
}

export class TermRefDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: 'Salud mental' })
  name: string;

  @ApiProperty({ enum: TAXONOMY_TYPES })
  type: string;
}

/** Contenido asociado (iniciativa, recurso o curso) con su estado editorial. */
export class RelatedContentDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty()
  title: string;

  @ApiProperty({
    example: 'PUBLISHED',
    description: 'Estado editorial del contenido asociado.',
  })
  state: string;
}

/** Contenido asociado tal como lo ve el visitante: solo lo publicado. */
export class PublicRefDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty()
  title: string;
}

export class CreatedIdDto {
  @ApiProperty({
    format: 'uuid',
    description: 'Identificador del contenido creado.',
  })
  id: string;
}

class PageMeta {
  @ApiProperty({
    example: 37,
    description: 'Total de elementos que cumplen el filtro.',
  })
  total: number;

  @ApiProperty({ example: 1, description: 'Página devuelta (empieza en 1).' })
  page: number;

  @ApiProperty({
    example: 12,
    description: 'Tamaño de página aplicado (máximo 50).',
  })
  pageSize: number;
}

// ------------------------------------------------------------------------------ Decoradores

/** Respuesta paginada `{ items, total, page, pageSize }` con elementos de tipo `model`. */
export function ApiPageResponse(model: Type<unknown>, description = 'Página de resultados.') {
  return applyDecorators(
    ApiExtraModels(PageMeta, model),
    ApiOkResponse({
      description,
      schema: {
        allOf: [
          { $ref: getSchemaPath(PageMeta) },
          {
            properties: {
              items: { type: 'array', items: { $ref: getSchemaPath(model) } },
            },
            required: ['items'],
          },
        ],
      },
    }),
  );
}

/** Parametros `page` y `pageSize`. Un valor invalido se reemplaza por el de defecto, no responde 400. */
export function ApiPageQuery() {
  return applyDecorators(
    ApiQuery({
      name: 'page',
      required: false,
      type: Number,
      description: 'Página (desde 1). Por defecto 1.',
      example: 1,
    }),
    ApiQuery({
      name: 'pageSize',
      required: false,
      type: Number,
      description: 'Elementos por página (1 a 50). Por defecto 12.',
      example: 12,
    }),
  );
}

/** Texto libre `q` de los buscadores (se recorta a 200 caracteres). */
export function ApiTextQuery(description = 'Texto a buscar en título y descripción. Se recorta a 200 caracteres.') {
  return ApiQuery({ name: 'q', required: false, type: String, description });
}

/** Filtros por termino de la taxonomia (shared/query.ts). Un valor que no es UUID se ignora. */
export function ApiTermQuery() {
  const filters: [string, string][] = [
    ['themeId', 'tema'],
    ['territoryId', 'territorio'],
    ['populationId', 'población'],
    ['resourceTypeId', 'tipo de recurso'],
    ['tagId', 'etiqueta'],
  ];
  return applyDecorators(
    ...filters.map(([name, label]) =>
      ApiQuery({
        name,
        required: false,
        type: String,
        description: `Id de un término de ${label}. Si se combinan varios filtros deben cumplirse todos; un valor que no es UUID se ignora.`,
      }),
    ),
  );
}

/** Ruta que exige sesion. Si se indican permisos, la persona debe tenerlos todos. */
export function ApiSession(...permissions: string[]) {
  const decorators = [
    ApiCookieAuth(SESSION_AUTH),
    ApiUnauthorizedResponse({
      description: 'Sin sesión (`sesion_requerida`).',
      type: ErrorResponse,
    }),
  ];
  if (permissions.length > 0) {
    decorators.push(
      ApiForbiddenResponse({
        description: `Falta el permiso ${permissions.map((p) => `\`${p}\``).join(' y ')} (\`permiso_insuficiente\`).`,
        type: ErrorResponse,
      }),
    );
  }
  return applyDecorators(...decorators);
}

/** 400 por cuerpo o parametros que no cumplen el DTO o por un `:id` que no es UUID. */
export function ApiValidation() {
  return ApiResponse({
    status: 400,
    description: 'Datos inválidos: el cuerpo no cumple las reglas, trae campos no declarados o el `:id` no es UUID.',
    type: ValidationErrorResponse,
  });
}

/** Errores de negocio documentados con su descripcion. */
export function ApiDomainError(status: 401 | 403 | 404 | 409 | 422 | 503, description: string) {
  return ApiResponse({ status, description, type: ErrorResponse });
}

// ------------------------------------------------------------------------------ Documento

const DESCRIPTION = `
API del portal del Centro Virtual de Salud Pública: iniciativas, recursos, cursos, flujo editorial,
taxonomía, búsqueda, guía de estudio con IA y clasificación del material de Moodle.

**Autenticación.** \`POST /auth/login\` deja la sesión en la cookie httpOnly \`cvsp_session\`; el navegador
la envía sola en las siguientes llamadas (en esta página también: inicia sesión con *Try it out* y
listo). Toda ruta exige sesión salvo las marcadas como públicas. Cada operación indica el permiso que
requiere; los permisos se agrupan en roles y se asignan desde \`/admin/users/{id}/roles\`.

**Errores.** Los errores de negocio responden \`{ statusCode, code, message }\`, donde \`code\` es estable
y pensado para el cliente. Los 400 de validación responden \`{ statusCode, message: string[], error }\`.

**Paginación.** Los listados públicos aceptan \`page\` y \`pageSize\` (máximo 50) y responden
\`{ items, total, page, pageSize }\`.
`.trim();

const TAGS: { name: string; description: string }[] = [
  {
    name: 'Autenticación',
    description: 'Inicio y cierre de sesión, sesión actual.',
  },
  { name: 'Perfil', description: 'Datos propios de la persona con sesión.' },
  {
    name: 'Notificaciones',
    description: 'Avisos dentro de la plataforma, cada persona ve solo los suyos.',
  },
  {
    name: 'Catálogos',
    description: 'Términos de la taxonomía y enumeraciones para formularios y filtros.',
  },
  {
    name: 'Búsqueda',
    description: 'Búsqueda unificada sobre todo lo publicado.',
  },
  { name: 'Iniciativas', description: 'Gestión de iniciativas (autores).' },
  {
    name: 'Iniciativas públicas',
    description: 'Iniciativas publicadas, sin sesión.',
  },
  {
    name: 'Recursos',
    description: 'Gestión de recursos y sus versiones de archivo.',
  },
  {
    name: 'Recursos públicos',
    description: 'Recursos publicados y su descarga.',
  },
  { name: 'Cursos', description: 'Fichas de curso y su enlace con Moodle.' },
  { name: 'Cursos públicos', description: 'Cursos publicados, sin sesión.' },
  {
    name: 'Editorial',
    description: 'Flujo de revisión y publicación común a iniciativas, recursos y cursos.',
  },
  {
    name: 'Guía de estudio',
    description: 'Preguntas sobre el material publicado, respondidas con IA.',
  },
  {
    name: 'Chat con documentos',
    description: 'Preguntas sobre los documentos de la base de conocimiento.',
  },
  {
    name: 'Material de Moodle',
    description: 'Importación, clasificación con IA, revisión y búsqueda del material del aula.',
  },
  {
    name: 'Administración: usuarios',
    description: 'Usuarios, roles y estados de cuenta.',
  },
  {
    name: 'Administración: taxonomía',
    description: 'Términos de la taxonomía.',
  },
  {
    name: 'Administración: operación',
    description: 'Bitácora de auditoría, registro de integraciones y Moodle.',
  },
  {
    name: 'Salud',
    description: 'Sondas de vida y disponibilidad para el orquestador.',
  },
];

/** Publica la especificacion OpenAPI en /docs (interfaz) y /docs-json (JSON). */
export function setupSwagger(app: INestApplication): void {
  const builder = new DocumentBuilder()
    .setTitle('Centro Virtual de Salud Pública — API')
    .setDescription(DESCRIPTION)
    .setVersion(process.env.npm_package_version ?? '0.0.1')
    .addCookieAuth('cvsp_session', { type: 'apiKey', in: 'cookie', name: 'cvsp_session' }, SESSION_AUTH);
  for (const tag of TAGS) builder.addTag(tag.name, tag.description);

  const document = SwaggerModule.createDocument(app, builder.build(), {
    extraModels: [ErrorResponse, ValidationErrorResponse],
  });
  SwaggerModule.setup(DOCS_PATH, app, document, {
    customSiteTitle: 'API — Centro Virtual de Salud Pública',
    swaggerOptions: {
      // La cookie de sesion se envia en las llamadas de "Try it out".
      withCredentials: true,
      persistAuthorization: true,
      docExpansion: 'none',
    },
  });
}
