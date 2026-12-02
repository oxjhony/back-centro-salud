import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, Post, Res, StreamableFile } from '@nestjs/common';
import { Response } from 'express';
import { createReadStream } from 'node:fs';
import { ApiBody, ApiOkResponse, ApiOperation, ApiParam, ApiProduces, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';
import { ApiDomainError, ApiSession, ApiValidation } from '../../shared/swagger';
import { DomainError } from '../../shared/errors';
import { Permission } from '../identity/domain/permissions';
import { RequirePermissions } from '../identity/http/access';
import { locateLoose, mergeRanges, Range, sectionAt, titleOf } from './text-locator';

export const DOCUMENT_SEARCH = Symbol('DOCUMENT_SEARCH');
export const DOCUMENT_ANSWERER = Symbol('DOCUMENT_ANSWERER');

/** Fragmento de un documento que la búsqueda semántica considera cercano a la pregunta. */
export interface RetrievedChunk {
  /** Identificador interno del documento (no sale hacia el navegador). */
  documentId: string;
  fileName: string;
  text: string;
  score: number;
}

/** Búsqueda semántica sobre los documentos cargados (base de conocimiento). */
export interface DocumentSearch {
  retrieve(question: string, limit: number): Promise<RetrievedChunk[]>;
  /** Texto completo del documento, o null si ya no está disponible. */
  load(documentId: string): Promise<string | null>;
  /** De dónde saldrá el texto: carpeta local, memoria o la nube. Solo sirve para el registro de depuración. */
  source?(documentId: string): 'local' | 'memoria' | 'S3';
  /** Página (la impresa en el libro) en la que cae una posición del texto; solo para PDF. */
  pageAt?(documentId: string, position: number): { label: number; num: number } | null;
  /** Ruta en disco de un PDF de la carpeta local, por su nombre; null si no existe. */
  pdfPath?(fileName: string): string | null;
}

export interface Fragment {
  number: number;
  fileName: string;
  text: string;
}

/** Lo que el modelo concluye al leer los fragmentos. */
export interface ModelAnswer {
  found: boolean;
  answer: string;
  /** Citas textuales que respaldan la respuesta, con el número del fragmento del que salen. */
  evidence: { fragment: number; quote: string }[];
}

/** Modelo de lenguaje que responde solo con los fragmentos dados. Devuelve null si no pudo. */
export interface DocumentAnswerer {
  answer(question: string, fragments: Fragment[]): Promise<ModelAnswer | null>;
}

/** Texto subrayado dentro de un documento, con la sección donde está. */
export interface Highlight extends Range {
  section: string | null;
}

export interface FoundDocument {
  name: string;
  title: string;
  text: string;
  score: number;
  highlights: Highlight[];
}

/** Dónde está la información: documento, sección y la cita exacta. */
export interface Location {
  document: string;
  title: string;
  section: string | null;
  /** Página impresa donde está la cita; solo en los PDF. */
  page?: number | null;
  /** Página del visor de PDF (para abrirlo con `#page=`); solo en los PDF. */
  pdfPage?: number;
  quote: string;
}

export interface DocumentChatAnswer {
  found: boolean;
  answer: string;
  /** true si la redactó el modelo; false si son extractos tal cual. */
  generated: boolean;
  locations: Location[];
  documents: FoundDocument[];
}

const MAX_CHUNKS = 5;
/** Se piden algunos de más para reponer los que se descartan por ser del índice del libro. */
const RETRIEVED_CHUNKS = 10;
const MAX_DOCUMENTS = 3;
const MAX_QUOTE = 280;

export const NOT_FOUND =
  'No encontré información sobre eso en los documentos cargados. Prueba con otras palabras o con el nombre de un tema.';

@Injectable()
export class DocumentChatService {
  constructor(
    @Inject(DOCUMENT_SEARCH) private readonly search: DocumentSearch,
    @Inject(DOCUMENT_ANSWERER) private readonly model: DocumentAnswerer,
    private readonly minScore: number,
  ) {}

  /** Ruta del PDF en disco, o null si no está en la carpeta local. */
  pdfPath(fileName: string): string | null {
    return this.search.pdfPath?.(fileName) ?? null;
  }

  async ask(question: string): Promise<DocumentChatAnswer> {
    const text = question.trim();
    const retrieved = await this.search.retrieve(text, RETRIEVED_CHUNKS);
    const content = retrieved.filter((chunk) => !isIndex(chunk.text));
    const chunks = content.filter((chunk) => chunk.score >= this.minScore).slice(0, MAX_CHUNKS);
    if (chunks.length === 0) return notFound();

    const fragments = chunks.map((chunk, i) => ({ number: i + 1, fileName: chunk.fileName, text: chunk.text }));
    const verdict = await this.model.answer(text, fragments);
    if (verdict && !verdict.found) return notFound();

    // Los textos completos se cargan una sola vez por documento.
    const texts = new Map<string, string>();
    for (const chunk of chunks) {
      if (texts.has(chunk.documentId) || texts.size >= MAX_DOCUMENTS) continue;
      const full = await this.search.load(chunk.documentId);
      if (full !== null) texts.set(chunk.documentId, full);
    }

    const marks = new Map<string, Highlight[]>();
    const locations: Location[] = [];
    /** Número de fragmento (el que el modelo cita) de cada ubicación, en el mismo orden. */
    const fragmentOf: number[] = [];
    const mark = (chunk: RetrievedChunk, range: Range, quote: string) => {
      const full = texts.get(chunk.documentId);
      if (full === undefined) return;
      const section = sectionAt(full, range.start);
      const page = this.search.pageAt?.(chunk.documentId, range.start) ?? null;
      marks.set(chunk.documentId, [...(marks.get(chunk.documentId) ?? []), { ...range, section }]);
      locations.push({ document: chunk.fileName, title: titleOf(full, chunk.fileName), section, ...(page ? { page: page.label, pdfPage: page.num } : {}), quote });
      fragmentOf.push(chunks.indexOf(chunk) + 1);
    };

    // Lo ideal: la cita exacta que el modelo usó. Si no aparece tal cual, se subraya el fragmento.
    for (const item of verdict?.evidence ?? []) {
      const chunk = chunks[item.fragment - 1];
      const full = chunk && texts.get(chunk.documentId);
      const range = full ? locateLoose(full, item.quote) : null;
      if (chunk && range) mark(chunk, range, clip(item.quote));
    }
    if (marks.size === 0) {
      for (const chunk of chunks) {
        const full = texts.get(chunk.documentId);
        const range = full ? locateLoose(full, chunk.text) : null;
        if (range) mark(chunk, range, clip(chunk.text));
      }
    }
    if (marks.size === 0) return notFound();

    const documents: FoundDocument[] = [];
    for (const [documentId, full] of texts) {
      const highlights = marks.get(documentId);
      if (!highlights) continue;
      // Un PDF no se envía entero al navegador: basta con decirle la sección y la página.
      if (isPdf(documentId)) continue;
      const top = chunks.find((chunk) => chunk.documentId === documentId)!;
      documents.push({
        name: top.fileName,
        title: titleOf(full, top.fileName),
        text: full,
        score: top.score,
        highlights: withSections(mergeRanges(highlights), full),
      });
    }
    documents.sort((a, b) => b.score - a.score);

    const where = uniqueLocations(locations);
    // Cada número que el modelo puso en su texto pasa a ser el de la ubicación real: el botón [2] lleva a where[1].
    const cites = new Map<number, number>();
    locations.forEach((location, i) => {
      if (!cites.has(fragmentOf[i])) cites.set(fragmentOf[i], where.findIndex((w) => sameSpot(w, location)) + 1);
    });
    return {
      found: true,
      answer: verdict?.answer ? renumber(verdict.answer, cites) : fromExcerpts(locations),
      generated: Boolean(verdict?.answer),
      locations: where,
      documents,
    };
  }
}

function notFound(): DocumentChatAnswer {
  return { found: false, answer: NOT_FOUND, generated: false, locations: [], documents: [] };
}

/**
 * El modelo cita los fragmentos por número ([1]). Aquí cada cita se cambia por el número de la
 * ubicación que el lector verá («Dónde está»), y se quitan las que no se pudieron ubicar.
 */
export function renumber(answer: string, cites: Map<number, number>): string {
  return answer
    .replace(/\]\s*\[/g, ', ') // «[1][2]» se trata como «[1, 2]»: un solo grupo de números
    .replace(/\s*\[(\d+(?:\s*[,;y]\s*\d+)*)\]/g, (_all, list: string) => {
      const numbers = list
        .split(/\D+/)
        .filter(Boolean)
        .map((n) => cites.get(Number(n)))
        .filter((n): n is number => n !== undefined && n > 0);
      return numbers.length > 0 ? ` ${[...new Set(numbers)].map((n) => `[${n}]`).join('')}` : '';
    })
    .trim();
}

function clip(quote: string): string {
  const one = quote.replace(/\s+/g, ' ').trim();
  return one.length > MAX_QUOTE ? `${one.slice(0, MAX_QUOTE).trimEnd()}…` : one;
}

function withSections(ranges: Range[], text: string): Highlight[] {
  return ranges.map((range) => ({ ...range, section: sectionAt(text, range.start) }));
}

function spotKey(l: Location): string {
  return `${l.document}|${l.section}|${l.page ?? ''}`;
}

function sameSpot(a: Location, b: Location): boolean {
  return spotKey(a) === spotKey(b);
}

function uniqueLocations(locations: Location[]): Location[] {
  const seen = new Set<string>();
  return locations.filter((l) => {
    // Varios pasajes de la misma sección se muestran como una sola ubicación.
    const key = spotKey(l);
    return seen.has(key) ? false : (seen.add(key), true);
  });
}

/** Página del índice de un libro («Diagnóstico ........ 78»): nombra los temas pero no los explica. */
export function isIndex(text: string): boolean {
  return (text.match(/\.{4,}/g) ?? []).length >= 3;
}

function isPdf(documentId: string): boolean {
  return /\.pdf$/i.test(documentId);
}

/** Respuesta sin modelo: solo señala dónde está lo que se encontró, sin agregar nada. */
function fromExcerpts(locations: Location[]): string {
  const [first] = locations;
  const section = first.section ? `«${first.title}», en «${first.section}»` : `«${first.title}»`;
  const where = first.page ? `${section} (página ${first.page})` : section;
  return `Encontré información relacionada en ${where}: ${first.quote}`;
}

class AskInput {
  @ApiProperty({ example: '¿Cuáles son los criterios diagnósticos de la depresión mayor?', minLength: 3, maxLength: 500 })
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  question!: string;
}

// ------------------------------------------------------------------------- Modelos de respuesta

class HighlightDto {
  @ApiProperty({ example: 1520, description: 'Posición inicial (carácter) dentro de `text`.' })
  start: number;

  @ApiProperty({ example: 1785, description: 'Posición final (exclusiva) dentro de `text`.' })
  end: number;

  @ApiProperty({ nullable: true, example: 'Diagnóstico', description: 'Sección del documento donde cae el subrayado.' })
  section: string | null;
}

class FoundDocumentDto {
  @ApiProperty({ example: 'guia-depresion.md', description: 'Nombre del archivo.' })
  name: string;

  @ApiProperty({ example: 'Guía de práctica clínica: depresión' })
  title: string;

  @ApiProperty({ description: 'Texto completo del documento, para mostrarlo con los subrayados.' })
  text: string;

  @ApiProperty({ example: 0.71, description: 'Puntaje de similitud (0 a 1) del mejor fragmento.' })
  score: number;

  @ApiProperty({ type: [HighlightDto] })
  highlights: HighlightDto[];
}

class LocationDto {
  @ApiProperty({ example: 'guia-depresion.pdf', description: 'Nombre del archivo (sirve para `GET /document-chat/files/{name}`).' })
  document: string;

  @ApiProperty({ example: 'Guía de práctica clínica: depresión' })
  title: string;

  @ApiProperty({ nullable: true, example: 'Diagnóstico' })
  section: string | null;

  @ApiPropertyOptional({ nullable: true, example: 78, description: 'Página impresa donde está la cita. Solo PDF.' })
  page?: number | null;

  @ApiPropertyOptional({ example: 92, description: 'Página del visor (para abrir el PDF con `#page=`). Solo PDF.' })
  pdfPage?: number;

  @ApiProperty({ description: 'Cita textual (hasta 280 caracteres).' })
  quote: string;
}

class DocumentChatAnswerDto {
  @ApiProperty({ description: 'false si no se encontró información pertinente en los documentos.' })
  found: boolean;

  @ApiProperty({
    description: 'Respuesta. Las citas `[n]` remiten a `locations[n-1]`.',
    example: 'Se requieren al menos cinco síntomas durante dos semanas [1].',
  })
  answer: string;

  @ApiProperty({ description: 'true si la redactó el modelo; false si son extractos tal cual.' })
  generated: boolean;

  @ApiProperty({ type: [LocationDto], description: 'Dónde está la información: documento, sección, página y cita.' })
  locations: LocationDto[];

  @ApiProperty({
    type: [FoundDocumentDto],
    description: 'Hasta 3 documentos de texto completos con los pasajes subrayados. Los PDF no se incluyen: se abren con su página.',
  })
  documents: FoundDocumentDto[];
}

/** Chat con los documentos cargados: responde, dice dónde está la información y la subraya. */
@ApiTags('Chat con documentos')
@ApiSession(Permission.StudyGuide)
@Controller('document-chat')
export class DocumentChatController {
  constructor(private readonly chat: DocumentChatService) {}

  @Post('ask')
  @HttpCode(200)
  @RequirePermissions(Permission.StudyGuide)
  @ApiOperation({
    summary: 'Preguntar a los documentos',
    description:
      'Búsqueda semántica en la base de conocimiento (Amazon Bedrock) y respuesta redactada solo con los fragmentos ' +
      'encontrados. Indica dónde está la información y la subraya. Si nada supera el puntaje mínimo (`RAG_MIN_SCORE`), ' +
      'responde `found: false`.',
  })
  @ApiBody({ type: AskInput })
  @ApiOkResponse({ type: DocumentChatAnswerDto })
  @ApiValidation()
  @ApiDomainError(503, 'El asistente no está configurado o Bedrock no respondió (`document_chat_unavailable`).')
  async ask(@Body() input: AskInput) {
    try {
      return await this.chat.ask(input.question);
    } catch (error) {
      if (error instanceof DomainError) throw error;
      throw DomainError.unavailable('document_chat_unavailable', 'El asistente de documentos no está disponible en este momento.');
    }
  }

  /** Entrega un PDF de la carpeta local para abrirlo en otra pestaña (la sesión viaja en la cookie). */
  @Get('files/:name')
  @RequirePermissions(Permission.StudyGuide)
  @ApiParam({ name: 'name', example: 'guia-depresion.pdf', description: 'Nombre del PDF, tal como aparece en `locations[].document`.' })
  @ApiOperation({
    summary: 'Abrir un PDF de la base de conocimiento',
    description:
      'Entrega el PDF de la carpeta local (`RAG_LOCAL_DIR`) para verlo en el navegador (`Content-Disposition: inline`). ' +
      'Se puede abrir en otra pestaña con `#page=<pdfPage>`.',
  })
  @ApiProduces('application/pdf')
  @ApiOkResponse({ description: 'El PDF.', schema: { type: 'string', format: 'binary' } })
  @ApiDomainError(404, 'Ese documento no está disponible (`documento_no_encontrado`).')
  file(@Param('name') name: string, @Res({ passthrough: true }) response: Response): StreamableFile {
    const path = this.chat.pdfPath(name);
    if (!path) throw DomainError.notFound('documento_no_encontrado', 'Ese documento no está disponible.');
    response.set({
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, max-age=300',
      'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(name)}`,
    });
    return new StreamableFile(createReadStream(path), { type: 'application/pdf' });
  }
}
