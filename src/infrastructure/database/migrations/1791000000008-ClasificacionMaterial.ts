import { MigrationInterface, QueryRunner } from 'typeorm';
import { APP_ROLE } from './app-role';

/**
 * Vocabulario de temas para el material de las aulas: los temas de salud pública que ya existen
 * no describen un curso de ciencias básicas. Cada grupo es un tema padre con sus hijos.
 */
const THEMES: [string, string[]][] = [
  [
    'Ciencias básicas biomédicas',
    [
      'Anatomía y fisiología',
      'Sistema nervioso',
      'Sistema óseo',
      'Sistema muscular',
      'Sistema respiratorio',
      'Sistema digestivo',
      'Sistema linfático',
      'Sistema cardiovascular',
      'Sistema endocrino',
      'Sistema urinario',
      'Sistema tegumentario',
      'Sistema reproductor',
      'Composición corporal',
      'Microbiología',
    ],
  ],
  [
    'Ingeniería clínica',
    [
      'Fundamentos de ingeniería biomédica',
      'Infraestructura hospitalaria',
      'Gestión de residuos hospitalarios',
      'Simulación clínica',
      'Sistemas de información en salud',
      'Innovación en salud',
    ],
  ],
  ['Atención en salud', ['Primeros auxilios', 'Bioseguridad']],
  ['Formación académica', ['Comunicación científica']],
];

/**
 * Clasificación del material de Moodle (Documento de Tecnología, semana 9, secciones 2.1 y 6).
 * Cada elemento de un aula guarda cómo está en Moodle, la propuesta de clasificación y lo que
 * decidió la persona que la revisó. La propuesta original se conserva para medir a la IA.
 */
export class ClasificacionMaterial1791000000008 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE moodle_materials (
        id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        course_ref     varchar(40)  NOT NULL,
        course_name    varchar(200) NOT NULL,
        cmid           integer      NOT NULL,
        section_number integer      NOT NULL,
        section_name   varchar(200) NOT NULL,
        position       integer      NOT NULL,
        module_type    varchar(20)  NOT NULL,
        file_format    varchar(20),
        name           varchar(300) NOT NULL,
        moodle_url     text         NOT NULL,
        status         varchar(12)  NOT NULL DEFAULT 'PENDING',
        theme_id       uuid REFERENCES taxonomy_terms (id),
        material_type  varchar(40),
        unit_number    integer,
        unit_name      varchar(150),
        keywords       text[]       NOT NULL DEFAULT '{}',
        confidence     numeric(3, 2),
        rationale      text,
        origins        jsonb        NOT NULL DEFAULT '{}',
        proposal       jsonb,
        reviewed_by    uuid REFERENCES users (id) ON DELETE SET NULL,
        reviewed_at    timestamptz,
        created_at     timestamptz  NOT NULL DEFAULT now(),
        updated_at     timestamptz  NOT NULL DEFAULT now(),
        CONSTRAINT uq_moodle_materials UNIQUE (course_ref, cmid),
        CONSTRAINT ck_moodle_materials_status CHECK (status IN ('PENDING', 'PROPOSED', 'APPROVED', 'REJECTED')),
        CONSTRAINT ck_moodle_materials_confidence CHECK (confidence IS NULL OR confidence BETWEEN 0 AND 1)
      )`);
    await q.query(
      `CREATE INDEX ix_moodle_materials_course ON moodle_materials (course_ref, status)`,
    );
    await q.query(
      `GRANT SELECT, INSERT, UPDATE, DELETE ON moodle_materials TO ${APP_ROLE}`,
    );

    await q.query(`
      INSERT INTO permissions (code, description) VALUES
        ('material:classify', 'Revisar y aprobar la clasificación del material de Moodle'),
        ('material:view', 'Buscar en el material clasificado de los cursos')`);
    await q.query(`
      INSERT INTO role_permissions (role_id, permission_id)
      SELECT r.id, p.id
        FROM (VALUES ('ACADEMIC_MANAGER', 'material:classify'),
                     ('ACADEMIC_MANAGER', 'material:view'),
                     ('STUDENT', 'material:view')) AS grant_list (role_name, permission_code)
        JOIN roles r ON r.name = grant_list.role_name
        JOIN permissions p ON p.code = grant_list.permission_code`);

    for (const [parent, children] of THEMES) {
      await q.query(
        `INSERT INTO taxonomy_terms (type, name) VALUES ('THEME', $1) ON CONFLICT DO NOTHING`,
        [parent],
      );
      await q.query(
        `INSERT INTO taxonomy_terms (type, name, parent_id)
         SELECT 'THEME', child, p.id
           FROM unnest($2::varchar[]) AS child,
                (SELECT id FROM taxonomy_terms WHERE type = 'THEME' AND name = $1 AND parent_id IS NULL) p
         ON CONFLICT DO NOTHING`,
        [parent, children],
      );
    }
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE moodle_materials`);
    await q.query(`
      DELETE FROM role_permissions
       WHERE permission_id IN (SELECT id FROM permissions WHERE code IN ('material:classify', 'material:view'))`);
    await q.query(
      `DELETE FROM permissions WHERE code IN ('material:classify', 'material:view')`,
    );
    // Los temas se quitan solo si ningún contenido los usa.
    for (const [parent, children] of [...THEMES].reverse()) {
      await q.query(
        `DELETE FROM taxonomy_terms t
          WHERE t.type = 'THEME' AND t.name = ANY($1::varchar[]) AND t.parent_id IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM initiative_terms x WHERE x.term_id = t.id)
            AND NOT EXISTS (SELECT 1 FROM resource_terms x WHERE x.term_id = t.id)
            AND NOT EXISTS (SELECT 1 FROM course_terms x WHERE x.term_id = t.id)`,
        [children],
      );
      await q.query(
        `DELETE FROM taxonomy_terms t
          WHERE t.type = 'THEME' AND t.name = $1 AND t.parent_id IS NULL
            AND NOT EXISTS (SELECT 1 FROM taxonomy_terms c WHERE c.parent_id = t.id)`,
        [parent],
      );
    }
  }
}
