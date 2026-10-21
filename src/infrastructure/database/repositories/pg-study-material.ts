import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { GuideSource, StudyMaterial } from '../../../modules/study-guide/study-guide';
import { PgRepository } from '../database.module';

/** Una rama por entidad publicable, con el texto que sirve de extracto. */
const BRANCHES = [
  { type: 'resources', table: 'resources', text: 'description' },
  { type: 'initiatives', table: 'initiatives', text: 'summary' },
  { type: 'courses', table: 'courses', text: 'summary' },
] as const;

/**
 * Recupera material publicado para la guia. A diferencia del buscador del portal, que exige todas
 * las palabras, aqui basta con cualquiera: una pregunta completa rara vez coincide palabra por palabra.
 */
@Injectable()
export class PgStudyMaterial extends PgRepository implements StudyMaterial {
  constructor(dataSource: DataSource) {
    super(dataSource);
  }

  async find(question: string, limit: number): Promise<GuideSource[]> {
    const union = BRANCHES.map(
      ({ type, table, text }) => `
        SELECT '${type}' AS type, e.id, e.title, left(coalesce(e.${text}, ''), 600) AS excerpt, e.search_vector
          FROM ${table} e
         WHERE e.editorial_status = 'PUBLISHED'`,
    ).join(' UNION ALL ');

    // Las palabras de la pregunta, ya sin tildes ni palabras vacias, unidas con O.
    return this.query<GuideSource>(
      `WITH query AS (
         SELECT replace(plainto_tsquery('spanish', immutable_unaccent($1))::text, '&', '|')::tsquery AS q),
            hits AS (${union})
       SELECT h.type, h.id, h.title, h.excerpt
         FROM hits h, query
        WHERE numnode(query.q) > 0 AND h.search_vector @@ query.q
        ORDER BY ts_rank_cd(h.search_vector, query.q) DESC, h.title
        LIMIT $2`,
      [question, limit],
    );
  }
}
