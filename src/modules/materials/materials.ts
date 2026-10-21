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
  @IsIn(['approve', 'reject'])
  decision!: 'approve' | 'reject';

  @IsOptional()
  @IsUUID()
  themeId?: string | null;

  @IsOptional()
  @IsString()
  materialType?: string | null;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(20)
  unitNumber?: number | null;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  unitName?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(8)
  @IsString({ each: true })
  @MaxLength(60, { each: true })
  keywords?: string[];
}

class SearchQuery {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  q?: string;

  @IsOptional()
  @IsUUID()
  theme?: string;

  @IsOptional()
  @IsIn(MATERIAL_TYPES)
  type?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(20)
  unit?: number;
}

/** Clasificación del material de Moodle (Documento de Tecnología, semana 9, sección 2.1). */
@Controller('materials')
export class MaterialsController {
  constructor(private readonly materials: MaterialsService) {}

  @Get('review')
  @RequirePermissions(Permission.MaterialClassify)
  overview() {
    return this.materials.overview();
  }

  @Post('import')
  @HttpCode(200)
  @RequirePermissions(Permission.MaterialClassify)
  importCourse(@CurrentUser() actor: SessionUser) {
    return this.materials.importCourse(actor);
  }

  @Post('classify')
  @HttpCode(200)
  @RequirePermissions(Permission.MaterialClassify)
  classify(@CurrentUser() actor: SessionUser) {
    return this.materials.classify(actor);
  }

  @Post('approve-confident')
  @HttpCode(200)
  @RequirePermissions(Permission.MaterialClassify)
  approveConfident(@CurrentUser() actor: SessionUser) {
    return this.materials.approveConfident(actor);
  }

  @Post('reset')
  @HttpCode(200)
  @RequirePermissions(Permission.MaterialClassify)
  reset(@CurrentUser() actor: SessionUser) {
    return this.materials.reset(actor);
  }

  @Patch(':id/review')
  @RequirePermissions(Permission.MaterialClassify)
  review(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: ReviewInput,
    @CurrentUser() actor: SessionUser,
  ) {
    return this.materials.review(id, input, actor);
  }

  @Get('search')
  @RequirePermissions(Permission.MaterialView)
  search(@Query() query: SearchQuery) {
    return this.materials.search(query);
  }
}
