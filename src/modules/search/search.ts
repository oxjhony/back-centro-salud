import { Controller, Get, Inject, Query } from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiQuery, ApiTags } from '@nestjs/swagger';
import { Page, PageRequest, pageRequest } from '../../shared/persistence';
import { oneOf, termIdsFrom, textFrom } from '../../shared/query';
import { ApiPageQuery, ApiPageResponse, ApiTermQuery, ApiTextQuery, TermRefDto } from '../../shared/swagger';
import { Public } from '../identity/http/access';
import { TermRef } from '../taxonomy/domain/taxonomy';

export const SEARCH_INDEX = Symbol('SEARCH_INDEX');

export const SEARCHABLE_TYPES = ['initiatives', 'resources', 'courses'] as const;
export type SearchableType = (typeof SEARCHABLE_TYPES)[number];

export interface SearchHit {
  type: SearchableType;
  id: string;
  title: string;
  excerpt: string;
  terms: TermRef[];
  publishedAt: string;
}

export interface SearchFilter {
  q?: string;
  type?: SearchableType;
  termIds: string[];
}

/** La busqueda es una operacion sobre lo publicado (RF-10): no tiene tabla propia. */
export interface SearchIndex {
  search(filter: SearchFilter, page: PageRequest): Promise<Page<SearchHit>>;
}

class SearchHitDto {
  @ApiProperty({ enum: SEARCHABLE_TYPES, description: 'Tipo de contenido: indica a qué ficha pública lleva el resultado.' })
  type: string;

  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: 'Guía de tamizaje de depresión' })
  title: string;

  @ApiProperty({ description: 'Fragmento del resumen o la descripción.' })
  excerpt: string;

  @ApiProperty({ type: [TermRefDto] })
  terms: TermRefDto[];

  @ApiProperty({ format: 'date-time' })
  publishedAt: string;
}

/** Busqueda unica del portal: iniciativas, recursos y cursos, ordenados por pertinencia. */
@ApiTags('Búsqueda')
@Public()
@Controller('public/search')
export class SearchController {
  constructor(@Inject(SEARCH_INDEX) private readonly index: SearchIndex) {}

  @Get()
  @ApiOperation({
    summary: 'Buscar en todo lo publicado',
    description:
      'Búsqueda única del portal sobre iniciativas, recursos y cursos publicados, ordenados por pertinencia. ' +
      'Filtros inválidos se ignoran en lugar de responder 400.',
  })
  @ApiTextQuery()
  @ApiQuery({ name: 'type', required: false, enum: SEARCHABLE_TYPES, description: 'Limita a un tipo de contenido.' })
  @ApiTermQuery()
  @ApiPageQuery()
  @ApiPageResponse(SearchHitDto, 'Página de resultados de todos los tipos.')
  search(@Query() query: Record<string, unknown>) {
    return this.index.search(
      { q: textFrom(query.q), type: oneOf(query.type, SEARCHABLE_TYPES), termIds: termIdsFrom(query) },
      pageRequest(query.page, query.pageSize),
    );
  }
}
