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

/** Una opcion de una pregunta de repaso, con la razon por la que es correcta o no. */
export interface QuizOption {
  text: string;
  why: string;
}

/** Pregunta de opcion multiple del modo «Ponme a prueba». */
export interface QuizQuestion {
  question: string;
  options: QuizOption[];
  /** Posicion (desde 0) de la opcion correcta dentro de `options`. */
  correct: number;
  /** Numero (desde 1) de la fuente que respalda la respuesta, si el modelo la indico. */
  source: number | null;
}

export interface GuideAnswer {
  mode: GuideMode;
  answer: string;
  /** true si la redacto el modelo de lenguaje; false si es un texto armado con los extractos. */
  generated: boolean;
  sources: GuideSource[];
  /** Preguntas de repaso para responder en pantalla; solo en el modo «Ponme a prueba». */
  quiz?: QuizQuestion[];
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
  answer(input: { question: string; mode: Exclude<GuideMode, 'quiz'>; sources: GuideSource[] }): Promise<string | null>;
  /** Prepara preguntas de repaso con las fuentes dadas. Devuelve null si no pudo armar ninguna valida. */
  quiz(input: { topic: string; sources: GuideSource[] }): Promise<QuizQuestion[] | null>;
}

/** Adaptador para cuando no hay modelo configurado. */
export class NoLanguageModel implements LanguageModel {
  async answer(): Promise<string | null> {
    return null;
  }

  async quiz(): Promise<QuizQuestion[] | null> {
    return null;
  }
}

const QUIZ_SIZE = 3;
const MIN_OPTIONS = 3;
const MAX_OPTIONS = 4;

const clean = (value: unknown, max: number): string | null => {
  if (typeof value !== 'string') return null;
  const text = value
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > 0 && text.length <= max ? text : null;
};

/**
 * Lee las preguntas que devuelve el modelo y descarta las que no sirven: el modelo puede salirse del
 * esquema, repetir opciones o marcar una respuesta que no existe. Una pregunta dudosa no se corrige: se omite.
 */
export function readQuiz(raw: unknown, sourceCount: number): QuizQuestion[] {
  const list = (raw as { questions?: unknown } | null)?.questions;
  if (!Array.isArray(list)) return [];
  const result: QuizQuestion[] = [];
  for (const item of list) {
    const question = clean(item?.question, 400);
    const options = Array.isArray(item?.options) ? item.options : [];
    if (!question || options.length < MIN_OPTIONS || options.length > MAX_OPTIONS) continue;
    const parsed = options.map((o: { text?: unknown; why?: unknown }) => ({ text: clean(o?.text, 260), why: clean(o?.why, 500) }));
    if (parsed.some((o: { text: string | null; why: string | null }) => !o.text || !o.why)) continue;
    const texts = new Set(parsed.map((o: { text: string | null }) => o.text!.toLowerCase()));
    if (texts.size !== parsed.length) continue;
    if (!Number.isInteger(item.correct) || item.correct < 0 || item.correct >= parsed.length) continue;
    const source = Number.isInteger(item.source) && item.source >= 1 && item.source <= sourceCount ? item.source : null;
    result.push({ question, options: parsed as QuizOption[], correct: item.correct, source });
    if (result.length === QUIZ_SIZE) break;
  }
  return result;
}

/** Baraja las opciones: los modelos tienden a poner la correcta siempre en la misma posicion. */
export function shuffleOptions(question: QuizQuestion, random: () => number = Math.random): QuizQuestion {
  const order = question.options.map((_, index) => index);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return {
    ...question,
    options: order.map((index) => question.options[index]),
    correct: order.indexOf(question.correct),
  };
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

    // El repaso se responde en pantalla: el modelo entrega preguntas con opciones, no un texto con las respuestas.
    if (mode === 'quiz') {
      if (sources.length === 0) return { mode, answer: NOT_FOUND, generated: false, sources };
      const quiz = (await this.model.quiz({ topic: text, sources }))?.map((q) => shuffleOptions(q));
      if (quiz && quiz.length > 0) {
        return { mode, answer: quizIntro(text, quiz.length), generated: true, sources, quiz };
      }
      return { mode, answer: fromExcerpts(text, mode, sources), generated: false, sources };
    }

    const generated = await this.model.answer({ question: text, mode, sources });

    // Sin fuentes el modelo solo conversa (saludos, dudas de uso) o avisa que no hay material: no inventa temas.
    if (sources.length === 0) {
      return { mode, answer: generated ?? NOT_FOUND, generated: generated !== null, sources };
    }
    return { mode, answer: generated ?? fromExcerpts(text, mode, sources), generated: generated !== null, sources };
  }
}

function quizIntro(topic: string, count: number): string {
  return `Preparé ${count === 1 ? 'una pregunta' : count + ' preguntas'} para repasar «${topic}». Elige una opción en cada una y te explico por qué es correcta o no.`;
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
