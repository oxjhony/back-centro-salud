import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  Decision,
  Material,
  MaterialRepository,
  MoodleElement,
  Proposal,
  SearchFilter,
  SearchResult,
  ThemeOption,
} from '../../../modules/materials/materials';
import { Tx } from '../../../shared/persistence';
import { PgRepository } from '../database.module';

const SELECT = `
  SELECT m.id, m.cmid, m.section_number, m.section_name, m.position, m.module_type, m.file_format, m.name,
         m.moodle_url, m.status, m.material_type, m.unit_number, m.unit_name, m.keywords, m.confidence,
         m.rationale, m.origins, m.reviewed_at,
         t.id AS theme_id, t.name AS theme_name, p.name AS theme_parent
    FROM moodle_materials m
    LEFT JOIN taxonomy_terms t ON t.id = m.theme_id
    LEFT JOIN taxonomy_terms p ON p.id = t.parent_id`;

/** Texto en el que busca el estudiante: nombre, tema, unidad y palabras clave, sin tildes. */
const DOCUMENT = `to_tsvector('spanish', immutable_unaccent(
  m.name || ' ' || coalesce(t.name, '') || ' ' || coalesce(p.name, '') || ' ' ||
  coalesce(m.unit_name, '') || ' ' || coalesce(m.material_type, '') || ' ' || array_to_string(m.keywords, ' ')))`;

function toMaterial(row: any): Material {
  return {
    id: row.id,
    cmid: row.cmid,
    section: row.section_number,
    sectionName: row.section_name,
    position: row.position,
    moduleType: row.module_type,
    format: row.file_format,
    name: row.name,
    url: row.moodle_url,
    status: row.status,
    theme: row.theme_id
      ? { id: row.theme_id, name: row.theme_name, parent: row.theme_parent }
      : null,
    materialType: row.material_type,
    unit: row.unit_number
      ? { number: row.unit_number, name: row.unit_name }
      : null,
    keywords: row.keywords ?? [],
    confidence: row.confidence === null ? null : Number(row.confidence),
    rationale: row.rationale,
    origins: row.origins ?? {},
    reviewedAt: row.reviewed_at
      ? new Date(row.reviewed_at).toISOString()
      : null,
  };
}

@Injectable()
export class PgMaterialRepository
  extends PgRepository
  implements MaterialRepository
{
  constructor(dataSource: DataSource) {
    super(dataSource);
  }

  async importCourse(
    courseRef: string,
    courseName: string,
    elements: MoodleElement[],
  ): Promise<number> {
    const rows = await this.query(
      `INSERT INTO moodle_materials
         (course_ref, course_name, cmid, section_number, section_name, position, module_type, file_format, name, moodle_url)
       SELECT $1, $2, e.cmid, e.section, e.section_name, e.position, e.module_type, e.format, e.name, e.url
         FROM jsonb_to_recordset($3::jsonb) AS e
              (cmid int, section int, section_name text, position int, module_type text, format text, name text, url text)
       ON CONFLICT (course_ref, cmid) DO NOTHING
       RETURNING id`,
      [
        courseRef,
        courseName,
        JSON.stringify(
          elements.map((e) => ({
            ...e,
            section_name: e.sectionName,
            module_type: e.moduleType,
          })),
        ),
      ],
    );
    return rows.length;
  }

  async deleteCourse(courseRef: string): Promise<void> {
    await this.query(`DELETE FROM moodle_materials WHERE course_ref = $1`, [
      courseRef,
    ]);
  }

  async list(courseRef: string): Promise<Material[]> {
    return (
      await this.query(
        `${SELECT} WHERE m.course_ref = $1 ORDER BY m.position`,
        [courseRef],
      )
    ).map(toMaterial);
  }

  async get(id: string): Promise<Material | null> {
    const row = await this.one(`${SELECT} WHERE m.id = $1`, [id]);
    return row ? toMaterial(row) : null;
  }

  async themes(): Promise<ThemeOption[]> {
    return this.query<ThemeOption>(
      `SELECT t.id, t.name, p.name AS parent
         FROM taxonomy_terms t LEFT JOIN taxonomy_terms p ON p.id = t.parent_id
        WHERE t.type = 'THEME' AND t.active
        ORDER BY coalesce(p.name, t.name), p.name NULLS FIRST, t.name`,
    );
  }

  async saveProposals(proposals: Proposal[]): Promise<void> {
    if (proposals.length === 0) return;
    // La propuesta original se guarda aparte: así se mide cuánto corrigen las personas a la IA.
    await this.query(
      `UPDATE moodle_materials m
          SET status = 'PROPOSED', theme_id = p.theme_id, material_type = p.material_type,
              unit_number = p.unit_number, unit_name = p.unit_name, keywords = p.keywords,
              confidence = p.confidence, rationale = p.rationale, origins = p.origins,
              proposal = to_jsonb(p) - 'id', updated_at = now()
         FROM jsonb_to_recordset($1::jsonb) AS p
              (id uuid, theme_id uuid, material_type text, unit_number int, unit_name text, keywords text[],
               confidence numeric, rationale text, origins jsonb)
        WHERE m.id = p.id AND m.status IN ('PENDING', 'PROPOSED')`,
      [
        JSON.stringify(
          proposals.map((p) => ({
            id: p.id,
            theme_id: p.themeId,
            material_type: p.materialType,
            unit_number: p.unitNumber,
            unit_name: p.unitName,
            keywords: p.keywords,
            confidence: p.confidence,
            rationale: p.rationale,
            origins: p.origins,
          })),
        ),
      ],
    );
  }

  async decide(
    id: string,
    decision: Decision,
    reviewerId: string,
    tx: Tx,
  ): Promise<void> {
    await this.query(
      `UPDATE moodle_materials
          SET status = $2, theme_id = $3, material_type = $4, unit_number = $5, unit_name = $6, keywords = $7,
              origins = $8, reviewed_by = $9, reviewed_at = now(), updated_at = now()
        WHERE id = $1`,
      [
        id,
        decision.status,
        decision.themeId,
        decision.materialType,
        decision.unitNumber,
        decision.unitName,
        decision.keywords,
        JSON.stringify(decision.origins),
        reviewerId,
      ],
      tx,
    );
  }

  async search(courseRef: string, filter: SearchFilter): Promise<SearchResult> {
    // Primero lo que coincide con el texto; las facetas cuentan sobre eso y luego se filtran.
    const base = `${SELECT}
       WHERE m.course_ref = $1 AND m.status = 'APPROVED'
         AND ($2 = '' OR ${DOCUMENT} @@ plainto_tsquery('spanish', immutable_unaccent($2)))`;
    const matched = (
      await this.query(
        `${base} ORDER BY m.unit_number NULLS LAST, m.position`,
        [courseRef, filter.text],
      )
    ).map(toMaterial);

    const count = <T>(
      pick: (m: Material) => { value: T; label: string } | null,
    ) => {
      const counts = new Map<T, { value: T; label: string; count: number }>();
      for (const m of matched) {
        const key = pick(m);
        if (!key) continue;
        const entry = counts.get(key.value) ?? { ...key, count: 0 };
        entry.count++;
        counts.set(key.value, entry);
      }
      return [...counts.values()];
    };

    const items = matched.filter(
      (m) =>
        (!filter.themeId || m.theme?.id === filter.themeId) &&
        (!filter.type || m.materialType === filter.type) &&
        (!filter.unit || m.unit?.number === filter.unit),
    );
    const [{ n }] = await this.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM moodle_materials WHERE course_ref = $1 AND status = 'APPROVED'`,
      [courseRef],
    );
    return {
      available: n,
      items,
      facets: {
        themes: count((m) =>
          m.theme ? { value: m.theme.id, label: m.theme.name } : null,
        ).sort((a, b) => a.label.localeCompare(b.label, 'es')),
        types: count((m) =>
          m.materialType
            ? { value: m.materialType, label: m.materialType }
            : null,
        ).sort((a, b) => b.count - a.count),
        units: count((m) =>
          m.unit ? { value: m.unit.number, label: m.unit.name } : null,
        ).sort((a, b) => a.value - b.value),
      },
    };
  }
}
