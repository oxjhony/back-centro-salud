import { Body, Controller, HttpCode, Inject, Injectable, Post } from '@nestjs/common';
import { IsIn, IsString, MaxLength, MinLength } from 'class-validator';
import { Permission } from '../identity/domain/permissions';
import { RequirePermissions } from '../identity/http/access';

export const STUDY_MATERIAL = Symbol('STUDY_MATERIAL');
export const LANGUAGE_MODEL = Symbol('LANGUAGE_MODEL');

/** Preguntar, explicar un fragmento o practicar con preguntas de repaso. */
export const GUIDE_MODES = ['ask', 'explain', 'quiz'] as const;
export type GuideMode = (typeof GUIDE_MODES)[number];

/** Fragmento del material publicado que respalda una respuesta. */
export interface GuideSource {
  type: 'initiatives' | 'resources' | 'courses';
  id: string;
  title: string;
  excerpt: string;
}

export interface GuideAnswer {
  mode: GuideMode;
  answer: string;
  /** true si la redacto el modelo de lenguaje; false si es un texto armado con los extractos. */
  generated: boolean;
  sources: GuideSource[];
}

/** Recuperacion: solo material publicado, ordenado por pertinencia. */
export interface StudyMaterial {
  find(question: string, limit: number): Promise<GuideSource[]>;
}

/**
 * Modelo de lenguaje que redacta la respuesta solo con las fuentes dadas. Devuelve null cuando no
 * hay un modelo configurado: la guia sigue funcionando con los extractos del material.
 */
export interface LanguageModel {
  answer(input: { question: string; mode: GuideMode; sources: GuideSource[] }): Promise<string | null>;
}

/** Adaptador para cuando no hay modelo configurado. */
export class NoLanguageModel implements LanguageModel {
  async answer(): Promise<string | null> {
    return null;
  }
}

const MAX_SOURCES = 4;

@Injectable()
export class StudyGuideService {
  constructor(
    @Inject(STUDY_MATERIAL) private readonly material: StudyMaterial,
    @Inject(LANGUAGE_MODEL) private readonly model: LanguageModel,
  ) {}

  async ask(question: string, mode: GuideMode): Promise<GuideAnswer> {
    const text = question.trim();
    const sources = await this.material.find(text, MAX_SOURCES);

    const generated = await this.model.answer({ question: text, mode, sources });

    // Sin fuentes el modelo solo conversa (saludos, dudas de uso) o avisa que no hay material: no inventa temas.
    if (sources.length === 0) {
      return { mode, answer: generated ?? NOT_FOUND, generated: generated !== null, sources };
    }
    return { mode, answer: generated ?? fromExcerpts(text, mode, sources), generated: generated !== null, sources };
  }
}

const NOT_FOUND =
  'No encontré ese tema en el material publicado. Prueba con otras palabras o con el nombre de un tema del curso.';

/** Respuesta sin modelo: solo reordena lo que dice el material, sin agregar nada. */
function fromExcerpts(question: string, mode: GuideMode, [first, ...rest]: GuideSource[]): string {
  const others = rest.length > 0 ? ` También hay ${rest.length} material${rest.length > 1 ? 'es' : ''} relacionado${rest.length > 1 ? 's' : ''} abajo.` : '';
  switch (mode) {
    case 'explain':
      return `Este es el fragmento más cercano a lo que buscas, en «${first.title}»: ${first.excerpt}${others}`;
    case 'quiz':
      return `Para repasar «${question}», lee «${first.title}» y responde con tus palabras: ¿cuál es la idea principal y cómo la aplicarías en un caso real? Después compara tu respuesta con el material.${others}`;
    default:
      return `Según «${first.title}»: ${first.excerpt}${others}`;
  }
}

class AskInput {
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  question!: string;

  @IsIn(GUIDE_MODES)
  mode!: GuideMode;
}

/** Guia de estudio con IA (Especificacion v1.1, seccion 11): solo para quien tiene el permiso. */
@Controller('study-guide')
export class StudyGuideController {
  constructor(private readonly guide: StudyGuideService) {}

  @Post('ask')
  @HttpCode(200)
  @RequirePermissions(Permission.StudyGuide)
  ask(@Body() input: AskInput) {
    return this.guide.ask(input.question, input.mode);
  }
}
