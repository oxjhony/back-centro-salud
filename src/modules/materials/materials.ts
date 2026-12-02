import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Injectable,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBody,
  ApiExtraModels,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { SessionUser, Permission } from '../identity/domain/permissions';
import { CurrentUser, RequirePermissions } from '../identity/http/access';
import { AUDIT_LOG, AuditLog } from '../operations/ports';
import { DomainError } from '../../shared/errors';
import { Tx, UNIT_OF_WORK, UnitOfWork } from '../../shared/persistence';
import {
  ApiDomainError,
  ApiSession,
  ApiValidation,
} from '../../shared/swagger';

export const MATERIAL_SOURCE = Symbol('MATERIAL_SOURCE');
export const MATERIAL_REPOSITORY = Symbol('MATERIAL_REPOSITORY');
export const MATERIAL_CLASSIFIER = Symbol('MATERIAL_CLASSIFIER');

// ------------------------------------------------------------------------------------ Dominio

export type ModuleType =
  'resource' | 'assign' | 'forum' | 'url' | 'page' | 'quiz' | 'folder';
export type MaterialStatus = 'PENDING' | 'PROPOSED' | 'APPROVED' | 'REJECTED';
/** Quién puso cada faceta: una regla, la IA o la persona que revisó. */
export type Origin = 'regla' | 'ia' | 'persona';
export type Facet = 'theme' | 'type' | 'unit' | 'keywords';

/** Tipos de material: lista cerrada, como pide la clasificación por facetas (informe de la semana 7). */
export const MATERIAL_TYPES = [
  'Presentación',
  'Lectura',
  'Guía',
  'Programa del curso',
  'Taller',
  'Tarea',
  'Evaluación',
  'Foro',
  'Enlace externo',
] as const;

/** Un elemento del aula tal como lo entrega Moodle. */
export interface MoodleElement {
  cmid: number;
  section: number;
  sectionName: string;
  position: number;
  moduleType: ModuleType;
  format: string | null;
  name: string;
  url: string;
}

export interface Material extends Omit<MoodleElement, 'section'> {
  id: string;
  section: number;
  status: MaterialStatus;
  theme: { id: string; name: string; parent: string | null } | null;
  materialType: string | null;
  unit: { number: number; name: string } | null;
  keywords: string[];
  confidence: number | null;
  rationale: string | null;
  origins: Partial<Record<Facet, Origin>>;
  reviewedAt: string | null;
}

export interface ThemeOption {
  id: string;
  name: string;
  parent: string | null;
}

/** Lo que se guarda al proponer una clasificación. */
export interface Proposal {
  id: string;
  themeId: string | null;
  materialType: string | null;
  unitNumber: number | null;
  unitName: string | null;
  keywords: string[];
  confidence: number;
  rationale: string;
  origins: Partial<Record<Facet, Origin>>;
}

export interface Decision {
  status: 'APPROVED' | 'REJECTED';
  themeId: string | null;
  materialType: string | null;
  unitNumber: number | null;
  unitName: string | null;
  keywords: string[];
  origins: Partial<Record<Facet, Origin>>;
}

export interface SearchFilter {
  text: string;
  themeId?: string;
  type?: string;
  unit?: number;
}

export interface FacetCount<T> {
  value: T;
  label: string;
  count: number;
}

export interface SearchResult {
  /** Material aprobado del curso, haya o no coincidencias: 0 quiere decir que aún no se clasificó. */
  available: number;
  items: Material[];
  facets: {
    themes: FacetCount<string>[];
    types: FacetCount<string>[];
    units: FacetCount<number>[];
  };
}

// -------------------------------------------------------------------------------------- Puertos

/** De dónde sale el material: hoy, una copia del aula; después, los servicios web de Moodle. */
export interface MaterialSource {
  read(): Promise<{
    courseRef: string;
    courseName: string;
    elements: MoodleElement[];
  }>;
}

export interface MaterialRepository {
  importCourse(
    courseRef: string,
    courseName: string,
    elements: MoodleElement[],
  ): Promise<number>;
  deleteCourse(courseRef: string): Promise<void>;
  list(courseRef: string): Promise<Material[]>;
  get(id: string): Promise<Material | null>;
  themes(): Promise<ThemeOption[]>;
  saveProposals(proposals: Proposal[]): Promise<void>;
  decide(
    id: string,
    decision: Decision,
    reviewerId: string,
    tx: Tx,
  ): Promise<void>;
  search(courseRef: string, filter: SearchFilter): Promise<SearchResult>;
}

export interface ClassifierInput {
  courseName: string;
  elements: (Pick<
    MoodleElement,
    'cmid' | 'sectionName' | 'moduleType' | 'format' | 'name'
  > & { ruleType: string | null })[];
  themes: string[];
  types: readonly string[];
}

export interface ClassifierOutput {
  units: { number: number; name: string }[];
  items: {
    cmid: number;
    theme: string;
    type: string;
    unit: number;
    keywords: string[];
    confidence: number;
    reason: string;
  }[];
}

/** Modelo de lenguaje que elige términos de las listas dadas. null si no hay modelo o si falla. */
export interface MaterialClassifier {
  classify(input: ClassifierInput): Promise<ClassifierOutput | null>;
}

export class NoMaterialClassifier implements MaterialClassifier {
  async classify(): Promise<ClassifierOutput | null> {
    return null;
  }
}

/** Valor del tema cuando el elemento es del curso en general (foros de avisos, por ejemplo). */
export const NO_THEME = 'General del curso';

// --------------------------------------------------------------------------------------- Reglas

/**
 * Paso 3 del Documento de Tecnología: las reglas resuelven lo evidente. Una tarea es una tarea, un
 * foro es un foro y un archivo de PowerPoint es una presentación. Lo demás queda para la IA.
 */
export function ruleType(
  element: Pick<MoodleElement, 'moduleType' | 'format' | 'name'>,
): string | null {
  const name = element.name.toLowerCase();
  switch (element.moduleType) {
    case 'forum':
      return 'Foro';
    case 'url':
      return 'Enlace externo';
    case 'quiz':
      return 'Evaluación';
    case 'assign':
      if (/parcial|examen|evaluaci/.test(name)) return 'Evaluación';
      if (/taller/.test(name)) return 'Taller';
      return 'Tarea';
    default:
      if (/^programa\b/.test(name)) return 'Programa del curso';
      if (element.format === 'pptx') return 'Presentación';
      return null;
  }
}

// -------------------------------------------------------------------------- Lectura de la consulta

const TYPE_WORDS: [RegExp, string][] = [
  [/\bpresentaci(?:o|ó)n(?:es)?\b|\bdiapositivas?\b/, 'Presentación'],
  [/\btaller(?:es)?\b/, 'Taller'],
  [/\btareas?\b|\bactividad(?:es)?\b/, 'Tarea'],
  [/\blecturas?\b/, 'Lectura'],
  [/\bgu(?:i|í)as?\b/, 'Guía'],
  [
    /\bevaluaci(?:o|ó)n(?:es)?\b|\bparcial(?:es)?\b|\bex(?:a|á)men(?:es)?\b/,
    'Evaluación',
  ],
  [/\bforos?\b/, 'Foro'],
  [/\benlaces?\b/, 'Enlace externo'],
];

const STOPWORDS = new Set(
  'de del la las el los lo un una unos unas sobre en y o que para con a al mi mis su sus por material materiales quiero busco necesito ver'.split(
    ' ',
  ),
);

/**
 * «presentaciones de la unidad 2 sobre sistema nervioso» → tipo Presentación, unidad 2 y el texto
 * «sistema nervioso». Así el estudiante escribe como habla y la búsqueda usa las facetas.
 */
export function interpret(query: string): {
  text: string;
  type?: string;
  unit?: number;
} {
  let rest = query.toLowerCase();
  let type: string | undefined;
  for (const [pattern, value] of TYPE_WORDS) {
    if (pattern.test(rest)) {
      type = value;
      rest = rest.replace(pattern, ' ');
      break;
    }
  }
  let unit: number | undefined;
  const unitMatch = rest.match(/\bunidad\s+(\d{1,2})\b/);
  if (unitMatch) {
    unit = Number(unitMatch[1]);
    rest = rest.replace(unitMatch[0], ' ');
  }
  const text = rest
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word && !STOPWORDS.has(word))
    .join(' ');
  return { text, type, unit };
}

// -------------------------------------------------------------------------------- Caso de uso

/** Confianza desde la que el gestor puede aceptar en bloque. */
const CONFIDENT = 0.85;

@Injectable()
export class MaterialsService {
  constructor(
    @Inject(MATERIAL_SOURCE) private readonly source: MaterialSource,
    @Inject(MATERIAL_REPOSITORY)
    private readonly repository: MaterialRepository,
    @Inject(MATERIAL_CLASSIFIER)
    private readonly classifier: MaterialClassifier,
    @Inject(AUDIT_LOG) private readonly audit: AuditLog,
    @Inject(UNIT_OF_WORK) private readonly unitOfWork: UnitOfWork,
  ) {}

  private async course() {
    const { courseRef, courseName } = await this.source.read();
    return { ref: courseRef, name: courseName };
  }

  async overview() {
    const course = await this.course();
    const [materials, themes] = await Promise.all([
      this.repository.list(course.ref),
      this.repository.themes(),
    ]);
    const reviewed = materials.filter(
      (m) => m.status === 'APPROVED' || m.status === 'REJECTED',
    );
    const unchanged = materials.filter(
      (m) =>
        m.status === 'APPROVED' &&
        !Object.values(m.origins).includes('persona'),
    );
    const units = new Map<number, string>();
    for (const m of materials)
      if (m.unit) units.set(m.unit.number, m.unit.name);

    return {
      course,
      materials,
      units: [...units]
        .sort(([a], [b]) => a - b)
        .map(([number, name]) => ({ number, name })),
      sections: new Set(materials.map((m) => m.section)).size,
      stats: {
        total: materials.length,
        pending: materials.filter((m) => m.status === 'PENDING').length,
        proposed: materials.filter((m) => m.status === 'PROPOSED').length,
        approved: materials.filter((m) => m.status === 'APPROVED').length,
        rejected: materials.filter((m) => m.status === 'REJECTED').length,
        confident: materials.filter(
          (m) => m.status === 'PROPOSED' && (m.confidence ?? 0) >= CONFIDENT,
        ).length,
        reviewed: reviewed.length,
        unchanged: unchanged.length,
      },
      vocabulary: { themes, types: MATERIAL_TYPES },
    };
  }

  /** Paso 1: leer el aula. Lo que ya estaba se deja como está. */
  async importCourse(actor: SessionUser) {
    const { courseRef, courseName, elements } = await this.source.read();
    const inserted = await this.repository.importCourse(
      courseRef,
      courseName,
      elements,
    );
    await this.audit.record({
      actorId: actor.id,
      action: 'material.imported',
      objectType: 'moodle_course',
      minimalDetail: { courseRef, elements: elements.length, inserted },
    });
    return this.overview();
  }

  /** Vuelve a dejar el aula como llegó de Moodle, para repetir la demostración. */
  async reset(actor: SessionUser) {
    const course = await this.course();
    await this.repository.deleteCourse(course.ref);
    await this.audit.record({
      actorId: actor.id,
      action: 'material.reset',
      objectType: 'moodle_course',
      minimalDetail: { courseRef: course.ref },
    });
    return this.importCourse(actor);
  }

  /** Pasos 2 y 3: reglas para lo evidente y la IA para el resto. Lo ya revisado no se toca. */
  async classify(actor: SessionUser) {
    const course = await this.course();
    const [materials, themes] = await Promise.all([
      this.repository.list(course.ref),
      this.repository.themes(),
    ]);
    const open = materials.filter(
      (m) => m.status === 'PENDING' || m.status === 'PROPOSED',
    );
    if (open.length === 0)
      throw DomainError.conflict(
        'nada_por_clasificar',
        'No hay material pendiente de clasificar.',
      );

    // Solo temas hoja: un padre como «Ciencias básicas biomédicas» no describe un material.
    const parents = new Set(themes.map((t) => t.parent).filter(Boolean));
    const leaves = themes.filter((t) => !parents.has(t.name));
    const themeByName = new Map(
      leaves.map((t) => [t.name.toLowerCase(), t.id]),
    );

    const elements = open.map((m) => ({
      cmid: m.cmid,
      sectionName: m.sectionName,
      moduleType: m.moduleType,
      format: m.format,
      name: m.name,
      ruleType: ruleType(m),
    }));
    const output = await this.classifier.classify({
      courseName: course.name,
      elements,
      themes: [...leaves.map((t) => t.name), NO_THEME],
      types: MATERIAL_TYPES,
    });

    const units = new Map((output?.units ?? []).map((u) => [u.number, u.name]));
    const byCmid = new Map(
      (output?.items ?? []).map((item) => [item.cmid, item]),
    );
    const proposals: Proposal[] = open.map((material, i) => {
      const rule = elements[i].ruleType;
      const ai = byCmid.get(material.cmid);
      const type =
        rule ??
        (ai && (MATERIAL_TYPES as readonly string[]).includes(ai.type)
          ? ai.type
          : null);
      const unitName = ai ? (units.get(ai.unit) ?? null) : null;
      const origins: Partial<Record<Facet, Origin>> = {};
      if (rule) origins.type = 'regla';
      else if (type) origins.type = 'ia';
      if (ai) {
        origins.theme = 'ia';
        if (unitName) origins.unit = 'ia';
        if (ai.keywords.length) origins.keywords = 'ia';
      }
      return {
        id: material.id,
        themeId: ai ? (themeByName.get(ai.theme.toLowerCase()) ?? null) : null,
        materialType: type,
        unitNumber: unitName ? ai!.unit : null,
        unitName,
        keywords: ai
          ? [
              ...new Set(
                ai.keywords.map((k) => k.trim().toLowerCase()).filter(Boolean),
              ),
            ].slice(0, 6)
          : [],
        // Sin IA, solo la regla dice algo: su certeza es total en lo que cubre, y nada en lo demás.
        confidence: ai
          ? Math.max(0, Math.min(1, ai.confidence))
          : rule
            ? 0.3
            : 0,
        rationale:
          ai?.reason ??
          (rule
            ? 'Solo se aplicó la regla del tipo de actividad: no hay un modelo de lenguaje configurado.'
            : 'Sin propuesta.'),
        origins,
      };
    });

    await this.repository.saveProposals(proposals);
    await this.audit.record({
      actorId: actor.id,
      action: 'material.classified',
      objectType: 'moodle_course',
      minimalDetail: {
        courseRef: course.ref,
        elements: proposals.length,
        ai: output !== null,
      },
    });
    return { ...(await this.overview()), usedAi: output !== null };
  }

  /** Paso 4: la persona acepta, corrige o rechaza. Lo que cambia queda como suyo. */
  async review(id: string, input: ReviewInput, actor: SessionUser) {
    const material = await this.repository.get(id);
    if (!material)
      throw DomainError.notFound(
        'material_no_encontrado',
        'El material no existe.',
      );
    if (material.status === 'PENDING') {
      throw DomainError.conflict(
        'sin_propuesta',
        'Primero hay que clasificar este material.',
      );
    }

    const themes = await this.repository.themes();
    if (input.themeId && !themes.some((t) => t.id === input.themeId)) {
      throw DomainError.invalid(
        'tema_invalido',
        'El tema no existe en la taxonomía.',
      );
    }
    if (
      input.materialType &&
      !(MATERIAL_TYPES as readonly string[]).includes(input.materialType)
    ) {
      throw DomainError.invalid(
        'tipo_invalido',
        'El tipo de material no está en la lista.',
      );
    }

    const next = {
      themeId:
        input.themeId === undefined
          ? (material.theme?.id ?? null)
          : input.themeId,
      materialType:
        input.materialType === undefined
          ? material.materialType
          : input.materialType,
      unitNumber:
        input.unitNumber === undefined
          ? (material.unit?.number ?? null)
          : input.unitNumber,
      unitName:
        input.unitName === undefined
          ? (material.unit?.name ?? null)
          : input.unitName.trim() || null,
      keywords:
        input.keywords === undefined
          ? material.keywords
          : [
              ...new Set(
                input.keywords
                  .map((k) => k.trim().toLowerCase())
                  .filter(Boolean),
              ),
            ],
    };
    const origins = { ...material.origins };
    const changed: Facet[] = [];
    if (next.themeId !== (material.theme?.id ?? null)) changed.push('theme');
    if (next.materialType !== material.materialType) changed.push('type');
    if (
      next.unitNumber !== (material.unit?.number ?? null) ||
      next.unitName !== (material.unit?.name ?? null)
    )
      changed.push('unit');
    if (next.keywords.join('|') !== material.keywords.join('|'))
      changed.push('keywords');
    for (const facet of changed) origins[facet] = 'persona';

    const status = input.decision === 'approve' ? 'APPROVED' : 'REJECTED';
    await this.unitOfWork.run(async (tx) => {
      await this.repository.decide(
        id,
        { status, ...next, origins },
        actor.id,
        tx,
      );
      await this.audit.record(
        {
          actorId: actor.id,
          action:
            status === 'APPROVED'
              ? 'material.classification.approved'
              : 'material.classification.rejected',
          objectType: 'moodle_materials',
          objectId: id,
          minimalDetail: { cmid: material.cmid, changed },
        },
        tx,
      );
    });
    return this.repository.get(id);
  }

  /** Acepta sin cambios lo que la IA propuso con confianza alta. */
  async approveConfident(actor: SessionUser) {
    const course = await this.course();
    const confident = (await this.repository.list(course.ref)).filter(
      (m) => m.status === 'PROPOSED' && (m.confidence ?? 0) >= CONFIDENT,
    );
    await this.unitOfWork.run(async (tx) => {
      for (const m of confident) {
        await this.repository.decide(
          m.id,
          {
            status: 'APPROVED',
            themeId: m.theme?.id ?? null,
            materialType: m.materialType,
            unitNumber: m.unit?.number ?? null,
            unitName: m.unit?.name ?? null,
            keywords: m.keywords,
            origins: m.origins,
          },
          actor.id,
          tx,
        );
      }
      await this.audit.record(
        {
          actorId: actor.id,
          action: 'material.classification.approved',
          objectType: 'moodle_course',
          minimalDetail: {
            courseRef: course.ref,
            elements: confident.length,
            threshold: CONFIDENT,
          },
        },
        tx,
      );
    });
    return this.overview();
  }

  /** Paso 5: el estudiante busca en lo aprobado, escribiendo como habla. */
  async search(query: SearchQuery) {
    const course = await this.course();
    const reading = interpret(query.q ?? '');
    const filter: SearchFilter = {
      text: reading.text,
      themeId: query.theme,
      type: query.type ?? reading.type,
      unit: query.unit ?? reading.unit,
    };
    const result = await this.repository.search(course.ref, filter);
    return {
      course,
      interpretation: {
        text: reading.text,
        type: filter.type ?? null,
        unit: filter.unit ?? null,
      },
      ...result,
    };
  }
}

// ------------------------------------------------------------------------------------------ HTTP

class ReviewInput {
  @ApiProperty({
    enum: ['approve', 'reject'],
    description:
      'Aprobar (con o sin correcciones) o rechazar la clasificación.',
  })
  @IsIn(['approve', 'reject'])
  decision!: 'approve' | 'reject';

  @ApiPropertyOptional({
    format: 'uuid',
    nullable: true,
    description: 'Tema de la taxonomía. Omitido = se conserva la propuesta.',
  })
  @IsOptional()
  @IsUUID()
  themeId?: string | null;

  @ApiPropertyOptional({
    enum: MATERIAL_TYPES,
    nullable: true,
    description: 'Omitido = se conserva la propuesta.',
  })
  @IsOptional()
  @IsString()
  materialType?: string | null;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 20,
    nullable: true,
    example: 2,
    description: 'Número de unidad del curso.',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(20)
  unitNumber?: number | null;

  @ApiPropertyOptional({
    maxLength: 150,
    example: 'Sistema nervioso',
    description: 'Nombre de la unidad. Vacío = sin nombre.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(150)
  unitName?: string;

  @ApiPropertyOptional({
    type: [String],
    maxItems: 8,
    example: ['neurona', 'sinapsis'],
    description: 'Palabras clave (se pasan a minúsculas y sin duplicados).',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(8)
  @IsString({ each: true })
  @MaxLength(60, { each: true })
  keywords?: string[];
}

class SearchQuery {
  @ApiPropertyOptional({
    maxLength: 200,
    example: 'presentaciones de la unidad 2 sobre sistema nervioso',
    description:
      'Texto libre. Se interpreta: «presentaciones» fija el tipo y «unidad 2» la unidad; el resto se busca como texto.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  q?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Id del tema.' })
  @IsOptional()
  @IsUUID()
  theme?: string;

  @ApiPropertyOptional({
    enum: MATERIAL_TYPES,
    description: 'Tipo de material. Tiene prioridad sobre el deducido de `q`.',
  })
  @IsOptional()
  @IsIn(MATERIAL_TYPES)
  type?: string;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 20,
    description: 'Unidad. Tiene prioridad sobre la deducida de `q`.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(20)
  unit?: number;
}

// ------------------------------------------------------------------------- Modelos de respuesta

class ThemeOptionDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: 'Neuroanatomía' })
  name: string;

  @ApiProperty({
    nullable: true,
    example: 'Ciencias básicas biomédicas',
    description: 'Nombre del tema padre.',
  })
  parent: string | null;
}

class UnitDto {
  @ApiProperty({ example: 2 })
  number: number;

  @ApiProperty({ example: 'Sistema nervioso' })
  name: string;
}

const ORIGIN = {
  enum: ['regla', 'ia', 'persona'],
  required: false,
};

class OriginsDto {
  @ApiProperty(ORIGIN)
  theme?: string;

  @ApiProperty(ORIGIN)
  type?: string;

  @ApiProperty(ORIGIN)
  unit?: string;

  @ApiProperty(ORIGIN)
  keywords?: string;
}

class MaterialDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({
    example: 431,
    description: 'Id del módulo del curso en Moodle.',
  })
  cmid: number;

  @ApiProperty({ example: 2, description: 'Número de sección en el aula.' })
  section: number;

  @ApiProperty({ example: 'Unidad 2' })
  sectionName: string;

  @ApiProperty({ example: 3, description: 'Orden dentro de la sección.' })
  position: number;

  @ApiProperty({
    enum: ['resource', 'assign', 'forum', 'url', 'page', 'quiz', 'folder'],
  })
  moduleType: string;

  @ApiProperty({
    nullable: true,
    example: 'pdf',
    description: 'Formato del archivo, si es un recurso.',
  })
  format: string | null;

  @ApiProperty({ example: 'Presentación: la neurona' })
  name: string;

  @ApiProperty({
    example: 'http://127.0.0.1:8090/mod/resource/view.php?id=431',
  })
  url: string;

  @ApiProperty({
    enum: ['PENDING', 'PROPOSED', 'APPROVED', 'REJECTED'],
    description:
      'PENDING: sin clasificar. PROPOSED: con propuesta. APPROVED/REJECTED: revisado por una persona.',
  })
  status: string;

  @ApiProperty({ type: ThemeOptionDto, nullable: true })
  theme: ThemeOptionDto | null;

  @ApiProperty({ enum: MATERIAL_TYPES, nullable: true })
  materialType: string | null;

  @ApiProperty({ type: UnitDto, nullable: true })
  unit: UnitDto | null;

  @ApiProperty({ type: [String] })
  keywords: string[];

  @ApiProperty({
    nullable: true,
    example: 0.92,
    description: 'Confianza de la propuesta (0 a 1).',
  })
  confidence: number | null;

  @ApiProperty({
    nullable: true,
    description: 'Por qué se propuso esta clasificación.',
  })
  rationale: string | null;

  @ApiProperty({
    type: OriginsDto,
    description:
      'Quién puso cada faceta: una regla, la IA o la persona que revisó.',
  })
  origins: OriginsDto;

  @ApiProperty({ format: 'date-time', nullable: true })
  reviewedAt: string | null;
}

class CourseRefDto {
  @ApiProperty({
    example: 'cvsp-neuro-2026',
    description: 'Referencia del curso en Moodle.',
  })
  ref: string;

  @ApiProperty({ example: 'Neurociencias básicas' })
  name: string;
}

class MaterialStatsDto {
  @ApiProperty() total: number;
  @ApiProperty() pending: number;
  @ApiProperty() proposed: number;
  @ApiProperty() approved: number;
  @ApiProperty() rejected: number;
  @ApiProperty({
    description:
      'Propuestas con confianza ≥ 0,85 (las que acepta `approve-confident`).',
  })
  confident: number;
  @ApiProperty({ description: 'Aprobados más rechazados.' }) reviewed: number;
  @ApiProperty({
    description: 'Aprobados sin ninguna corrección de una persona.',
  })
  unchanged: number;
}

class VocabularyDto {
  @ApiProperty({ type: [ThemeOptionDto] })
  themes: ThemeOptionDto[];

  @ApiProperty({ enum: MATERIAL_TYPES, isArray: true })
  types: string[];
}

class MaterialsOverviewDto {
  @ApiProperty({ type: CourseRefDto })
  course: CourseRefDto;

  @ApiProperty({ type: [MaterialDto] })
  materials: MaterialDto[];

  @ApiProperty({
    type: [UnitDto],
    description: 'Unidades detectadas, ordenadas por número.',
  })
  units: UnitDto[];

  @ApiProperty({
    example: 6,
    description: 'Número de secciones distintas del aula.',
  })
  sections: number;

  @ApiProperty({ type: MaterialStatsDto })
  stats: MaterialStatsDto;

  @ApiProperty({
    type: VocabularyDto,
    description: 'Listas cerradas con las que se clasifica.',
  })
  vocabulary: VocabularyDto;
}

class ClassifyResultDto extends MaterialsOverviewDto {
  @ApiProperty({
    description:
      'false si la IA no estaba configurada o falló y solo se aplicaron reglas.',
  })
  usedAi: boolean;
}

class FacetCountDto {
  @ApiProperty({
    oneOf: [{ type: 'string' }, { type: 'number' }],
    description: 'Id del tema, nombre del tipo o número de unidad.',
  })
  value: string | number;

  @ApiProperty()
  label: string;

  @ApiProperty()
  count: number;
}

class SearchFacetsDto {
  @ApiProperty({ type: [FacetCountDto] })
  themes: FacetCountDto[];

  @ApiProperty({ type: [FacetCountDto] })
  types: FacetCountDto[];

  @ApiProperty({ type: [FacetCountDto] })
  units: FacetCountDto[];
}

class InterpretationDto {
  @ApiProperty({
    example: 'sistema nervioso',
    description: 'Texto que queda tras quitar tipo y unidad.',
  })
  text: string;

  @ApiProperty({ enum: MATERIAL_TYPES, nullable: true })
  type: string | null;

  @ApiProperty({ nullable: true, example: 2 })
  unit: number | null;
}

class MaterialSearchDto {
  @ApiProperty({ type: CourseRefDto })
  course: CourseRefDto;

  @ApiProperty({
    type: InterpretationDto,
    description: 'Cómo se entendió la búsqueda.',
  })
  interpretation: InterpretationDto;

  @ApiProperty({
    description:
      'Material aprobado del curso, haya o no coincidencias: 0 significa que aún no se clasificó.',
  })
  available: number;

  @ApiProperty({ type: [MaterialDto], description: 'Solo material aprobado.' })
  items: MaterialDto[];

  @ApiProperty({
    type: SearchFacetsDto,
    description: 'Conteos por faceta para refinar la búsqueda.',
  })
  facets: SearchFacetsDto;
}

/** Clasificación del material de Moodle (Documento de Tecnología, semana 9, sección 2.1). */
@ApiTags('Material de Moodle')
@ApiExtraModels(MaterialDto)
@Controller('materials')
export class MaterialsController {
  constructor(private readonly materials: MaterialsService) {}

  @Get('review')
  @RequirePermissions(Permission.MaterialClassify)
  @ApiSession(Permission.MaterialClassify)
  @ApiOperation({
    summary: 'Panel de clasificación',
    description:
      'Material del aula con su clasificación, estadísticas y las listas cerradas para corregir.',
  })
  @ApiOkResponse({ type: MaterialsOverviewDto })
  overview() {
    return this.materials.overview();
  }

  @Post('import')
  @HttpCode(200)
  @RequirePermissions(Permission.MaterialClassify)
  @ApiSession(Permission.MaterialClassify)
  @ApiOperation({
    summary: 'Paso 1: importar el aula',
    description:
      'Lee los elementos del aula de Moodle y agrega los nuevos como PENDING. Lo ya importado se deja como está.',
  })
  @ApiOkResponse({
    description: 'Panel actualizado.',
    type: MaterialsOverviewDto,
  })
  importCourse(@CurrentUser() actor: SessionUser) {
    return this.materials.importCourse(actor);
  }

  @Post('classify')
  @HttpCode(200)
  @RequirePermissions(Permission.MaterialClassify)
  @ApiSession(Permission.MaterialClassify)
  @ApiOperation({
    summary: 'Pasos 2 y 3: proponer clasificación',
    description:
      'Clasifica lo PENDING y PROPOSED por facetas (tema, tipo, unidad, palabras clave): reglas para lo evidente y ' +
      'IA (Amazon Bedrock) para el resto. Lo ya revisado por una persona no se toca.',
  })
  @ApiOkResponse({
    description: 'Panel con las propuestas.',
    type: ClassifyResultDto,
  })
  @ApiDomainError(
    409,
    'No hay material pendiente de clasificar (`nada_por_clasificar`).',
  )
  classify(@CurrentUser() actor: SessionUser) {
    return this.materials.classify(actor);
  }

  @Post('approve-confident')
  @HttpCode(200)
  @RequirePermissions(Permission.MaterialClassify)
  @ApiSession(Permission.MaterialClassify)
  @ApiOperation({
    summary: 'Aprobar propuestas con confianza alta',
    description: 'Acepta sin cambios las propuestas con confianza ≥ 0,85.',
  })
  @ApiOkResponse({
    description: 'Panel actualizado.',
    type: MaterialsOverviewDto,
  })
  approveConfident(@CurrentUser() actor: SessionUser) {
    return this.materials.approveConfident(actor);
  }

  @Post('reset')
  @HttpCode(200)
  @RequirePermissions(Permission.MaterialClassify)
  @ApiSession(Permission.MaterialClassify)
  @ApiOperation({
    summary: 'Reiniciar la demostración',
    description:
      'Borra el material del curso y la clasificación, y vuelve a importar el aula como llegó de Moodle.',
  })
  @ApiOkResponse({
    description: 'Panel recién importado.',
    type: MaterialsOverviewDto,
  })
  reset(@CurrentUser() actor: SessionUser) {
    return this.materials.reset(actor);
  }

  @Patch(':id/review')
  @RequirePermissions(Permission.MaterialClassify)
  @ApiSession(Permission.MaterialClassify)
  @ApiParam({ name: 'id', format: 'uuid', description: 'Id del material.' })
  @ApiOperation({
    summary: 'Paso 4: revisar un material',
    description:
      'Aprueba (con o sin correcciones) o rechaza la propuesta. Los campos omitidos conservan la propuesta; ' +
      'las facetas que cambian quedan con origen `persona`.',
  })
  @ApiBody({ type: ReviewInput })
  @ApiOkResponse({ description: 'Material revisado.', type: MaterialDto })
  @ApiValidation()
  @ApiDomainError(404, 'El material no existe (`material_no_encontrado`).')
  @ApiDomainError(409, 'El material aún no tiene propuesta (`sin_propuesta`).')
  @ApiDomainError(
    422,
    'El tema no existe (`tema_invalido`) o el tipo no está en la lista (`tipo_invalido`).',
  )
  review(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: ReviewInput,
    @CurrentUser() actor: SessionUser,
  ) {
    return this.materials.review(id, input, actor);
  }

  @Get('search')
  @RequirePermissions(Permission.MaterialView)
  @ApiSession(Permission.MaterialView)
  @ApiOperation({
    summary: 'Paso 5: buscar en el material aprobado',
    description:
      'El estudiante escribe como habla; la búsqueda deduce tipo y unidad del texto y devuelve facetas para refinar.',
  })
  @ApiOkResponse({ type: MaterialSearchDto })
  @ApiValidation()
  search(@Query() query: SearchQuery) {
    return this.materials.search(query);
  }
}
