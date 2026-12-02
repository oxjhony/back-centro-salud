# Centro Virtual de Salud Pública — Backend

API del Centro Virtual de Salud Pública, plataforma de la Universidad de Caldas para encontrar y estudiar
el material de los cursos.

Proyecto Integrador II · Ingeniería de Sistemas · agosto–diciembre 2026

| | |
|---|---|
| **Frontend** | [front-centro-salud](https://github.com/oxjhony/front-centro-salud) |
| **Equipo** | Juan Pablo Pulgarín ([@JuanIIDX](https://github.com/JuanIIDX)) · Jhony Alejandro Pérez ([@Oxjhony](https://github.com/Oxjhony)) |
| **Empresa aliada** | Universidad de Caldas |

---

## Qué resuelve

A los estudiantes les cuesta encontrar el material de estudio en el Moodle de la Universidad. Los
elementos se nombran por fecha o por tipo de actividad («Taller - Viernes 27 de Marzo», «Parcial # 1»),
no dicen tema ni unidad, y el buscador de Moodle encuentra cursos, no el material que hay dentro.

La solución tiene dos componentes, montados sobre un portal con flujo editorial:

1. **Clasificación del material.** Se importan los elementos de un aula de Moodle; unas reglas resuelven
   lo evidente y un modelo de IA propone unidad, tema, tipo y palabras clave con la taxonomía del portal.
   Una persona aprueba, corrige o rechaza cada propuesta, y lo aprobado se puede buscar por facetas.
2. **Asistente de estudio.** Responde preguntas con el material de estudio cargado, cita cada afirmación
   con su documento, sección y página, y dice cuándo no encontró la información. La guía de estudio
   explica temas y genera preguntas de repaso.

**Moodle es un sistema externo de solo lectura.** La plataforma no escribe en él ni replica su esquema,
matrículas, progreso o calificaciones.

---

## Stack

| Capa | Tecnología |
|---|---|
| Framework | NestJS 10 · TypeScript · arquitectura hexagonal como monolito modular |
| Base de datos | PostgreSQL 16 con `unaccent` · TypeORM para las migraciones |
| Archivos | Disco del servidor, detrás de un puerto de almacenamiento |
| Identidad | Proveedor local detrás de un puerto; contraseñas en hash scrypt |
| IA | Amazon Bedrock: base de conocimiento con S3 Vectors, Titan Embeddings V2, Nova Lite, Nova Pro y Nova 2 Lite |
| Pruebas | Jest: unitarias, extremo a extremo y en vivo |
| Entrega | Docker · GitHub Actions |

---

## Requisitos previos

- Node.js 22 o superior
- PostgreSQL 16
- Para la IA: una cuenta de AWS con acceso a Bedrock y una base de conocimiento creada

---

## Instalación

```bash
git clone https://github.com/oxjhony/back-centro-salud.git
cd back-centro-salud
npm install
cp .env.example .env
```

### Variables de entorno

| Variable | Para qué |
|---|---|
| `PORT` | Puerto de la API (`3001`) |
| `FRONTEND_ORIGIN` | Origen del sitio web; varios, separados por coma |
| `DATABASE_URL` | Conexión con el rol de la aplicación, de privilegios reducidos |
| `DATABASE_MIGRATION_URL` | Conexión con el rol propietario, solo para migraciones y semilla |
| `DATABASE_APP_ROLE` | Nombre del rol de la aplicación (`cvsp_app`) |
| `DATABASE_TEST_URL` · `DATABASE_TEST_MIGRATION_URL` | Base de las pruebas de extremo a extremo, que se recrea en cada corrida |
| `SESSION_SECRET` | Firma de la cookie de sesión. Obligatoria |
| `SESSION_TTL_HOURS` | Duración de la sesión (`8`) |
| `IDENTITY_PROVIDER` | Proveedor de identidad. Hoy solo `local` |
| `LOCAL_IDENTITY_PASSWORD` | Contraseña compartida de las cuentas de desarrollo. Vacía: solo entran las cuentas con credencial propia |
| `MOODLE_BASE_URL` · `MOODLE_WS_TOKEN` · `MOODLE_TIMEOUT_MS` | Moodle y su token de servicio web, de solo lectura |
| `STORAGE_DIR` · `RESOURCE_MAX_MB` | Carpeta de los archivos y tamaño máximo de cada uno |
| `AI_GUIDE_MODEL_ID` · `AI_CLASSIFIER_MODEL_ID` · `AI_TIMEOUT_MS` | Modelos de la guía y del clasificador |
| `RAG_KNOWLEDGE_BASE_ID` | Base de conocimiento de Bedrock. Vacía: el asistente queda apagado |
| `RAG_AWS_REGION` · `RAG_AWS_PROFILE` | Región y perfil de AWS (perfil vacío: cadena normal de credenciales) |
| `RAG_MODEL_ID` · `RAG_MIN_SCORE` · `RAG_TIMEOUT_MS` | Modelo del asistente y parecido mínimo de un fragmento (`0.58`) |
| `RAG_LOCAL_DIR` | Carpeta local con los PDF del asistente |

> **El archivo `.env` nunca se versiona.** Los secretos van por variable de entorno; en la nube salen de
> AWS Systems Manager Parameter Store.

Sin las variables de IA, la plataforma sigue funcionando: la guía responde con extractos del material y
el clasificador aplica solo las reglas.

---

## Ejecución

```bash
npm run migration:run   # crea el esquema
npm run seed            # cuentas y contenidos de desarrollo
npm run start:dev       # API en http://localhost:3001, con recarga automática
```

| Comando | Para qué |
|---|---|
| `npm run build` · `npm run start:prod` | Compilar y ejecutar la versión compilada |
| `npm run seed:bulk` | Datos sintéticos de volumen para probar la búsqueda |
| `npm run migration:show` · `npm run migration:revert` | Ver o revertir migraciones |

### Con Docker

```bash
docker build -t cvsp-api .
```

La imagen compila el código, corre sin privilegios de root y comprueba su salud en `/health/ready`. En
el despliegue va junto con la base de datos, el sitio web y un proxy nginx, en Docker Compose detrás de
CloudFront.

### Salud del servicio

| Ruta | Qué responde |
|---|---|
| `/health/live` | Que el proceso está vivo |
| `/health/ready` | Que la base de datos responde |

`/health/ready` **no consulta Moodle**: si el LMS cae, la plataforma sigue operando en modo degradado en
lugar de reiniciarse por una dependencia externa.

### Cuentas con contraseña propia

```bash
node dist/infrastructure/identity/crear-usuarios.js < usuarios.json
```

Recibe `[{ email, displayName, role, password }]` y guarda solo el hash scrypt en `local_credentials`.
Quien tiene credencial propia entra únicamente con ella.

---

## Pruebas

```bash
npm test             # unitarias
npm run test:e2e     # extremo a extremo, contra una base propia que se recrea
npm run test:live    # en vivo, contra la API, el sitio y Moodle levantados
```

Las pruebas de extremo a extremo aplican todas las migraciones, las revierten y las vuelven a aplicar
antes de correr. Cubren la matriz de permisos rol por operación, el flujo editorial, los recursos, el
catálogo con Moodle, la taxonomía, la búsqueda y las reglas que hace cumplir la base de datos.

### Integración continua

`.github/workflows/ci.yml` corre en cada cambio a `main` y en cada solicitud de cambio: tipos, análisis
estático, pruebas unitarias, pruebas de extremo a extremo sobre PostgreSQL 16, revisión de dependencias y
construcción de la imagen Docker.

---

## Estructura

```
src/
├── modules/            # un módulo por dominio
├── shared/             # configuración y utilidades transversales
└── infrastructure/     # adaptadores
    ├── database/       # migraciones, repositorios y semillas
    ├── identity/       # proveedor de identidad local y credenciales
    ├── moodle/         # servicios web de Moodle y su doble de prueba
    ├── storage/        # archivos en disco
    └── ai/             # Amazon Bedrock
test/                   # extremo a extremo y en vivo
scripts/moodle/         # configuración del servicio web de Moodle
docs/backlog/           # backlog para cargar en GitHub Projects
```

| Módulo | Qué hace |
|---|---|
| `identity` | Sesión, perfil, usuarios, roles y permisos |
| `taxonomy` | Temas, territorios, poblaciones, tipos de recurso y etiquetas |
| `initiatives` · `resources` · `courses` | Contenidos publicables; los cursos se enlazan con Moodle por `idnumber` |
| `editorial` | Máquina de estados, bandeja de revisión e historia |
| `search` | Búsqueda en español, sin tildes y por raíces, sobre lo publicado |
| `notifications` | Avisos dentro de la plataforma |
| `operations` | Salud, bitácora de auditoría y registro de integraciones |
| `materials` | Clasificación del material de Moodle: reglas, propuesta y aprobación |
| `study-guide` | Guía de estudio: preguntar, explicar y preguntas de repaso |
| `document-chat` | Asistente con documentos: cita con sección y página calculadas por el servidor |

Cada dependencia externa —Moodle, identidad, archivos y modelos de IA— está detrás de un puerto. Cambiar
de Azure OpenAI a Bedrock tocó dos adaptadores y ningún caso de uso.

---

## Base de datos

El esquema se crea solo por migraciones versionadas y reversibles. Son nueve:

| Migración | Qué agrega |
|---|---|
| Identidad | Usuarios, perfiles, roles, permisos y asignaciones |
| Taxonomía | Términos de la taxonomía, con jerarquía |
| Contenidos | Iniciativas, recursos con versiones, cursos y sus relaciones |
| Incrementos | Agenda, actores, participación, notificaciones y métricas agregadas |
| Editorial | Transiciones válidas e historia de revisiones |
| Operación | Bitácora de auditoría y registro de integraciones |
| Guía de estudio | Rol de estudiante y su permiso |
| Clasificación del material | `moodle_materials`, con la propuesta y la decisión de cada elemento |
| Credenciales locales | `local_credentials`, con el hash de cada contraseña |

La base de datos hace cumplir varias reglas por sí misma:

- La aplicación se conecta con un rol que no puede modificar ni borrar la bitácora de auditoría.
- Las columnas de búsqueda se generan en español, sin tildes y por raíces.
- Un índice impide términos duplicados en la taxonomía, sin importar tildes ni mayúsculas.
- Cada fila de la historia editorial apunta exactamente a un contenido.
- Todo aporte de participación nace pendiente de moderación y exige consentimiento.

---

## Integración con Moodle

| Aspecto | Definición |
|---|---|
| Clave de unión | `mdl_course.idnumber`, no el identificador interno |
| Dirección | Solo lectura |
| Modo degradado | El catálogo se sirve siempre desde la base local; nunca consulta el LMS en vivo |
| Material para clasificar | Copia de un aula de referencia, importada con nombre, sección, tipo y formato de cada elemento |

Para conectar el Moodle institucional basta con cambiar `MOODLE_BASE_URL` y el token; el código no
cambia.

---

## Flujo de trabajo

Cada cambio entra en un commit con una sola frase en español que dice qué se hizo.

```
Agrega el aviso de uso educativo en la guía de estudio
Baja el umbral de relevancia del asistente de 0,6 a 0,58
```

| Rama | Para qué |
|---|---|
| `main` | Lo publicado |
| `cierre-mvp` | Trabajo de cierre del MVP |

---

## Documentación del proyecto

Los documentos del curso acompañan la entrega del proyecto:

| Documento | Semana |
|---|---|
| Especificación Ejecutable v1.1 | 2 |
| Product Backlog v1.1 | 2 |
| Documento de Arquitectura v1.1 y ADR-001 | 3 y 4 |
| Modelo de Datos y Playbook de Orquestación de IA | 4 |
| Análisis de la Problemática y Documento de Tecnología | 9 |
| Documentación Técnica del MVP, Modelo y Diccionario de Datos y Despliegue en AWS | 12 |

La Especificación Ejecutable es la fuente de verdad del proyecto. Cuando el código la contradice, se
corrige el código; si la equivocada es la especificación, se corrige allí primero.

---

## Alcance

**Incluye:** portal público, flujo editorial de iniciativas, recursos y cursos, catálogo educativo
enlazado a Moodle, búsqueda, administración, bitácora de auditoría, clasificación del material de Moodle
y asistente de estudio con IA.

**No incluye:** historias clínicas, datos de pacientes, diagnóstico, triaje o teleconsulta ·
construcción de un LMS · escritura en Moodle · certificación o pagos · aplicación móvil nativa ·
operación continua tras el cierre del curso.
