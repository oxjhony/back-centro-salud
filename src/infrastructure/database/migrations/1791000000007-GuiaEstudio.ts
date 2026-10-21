import { MigrationInterface, QueryRunner } from 'typeorm';

/** Roles anteriores a esta migracion: foto del esquema, no se toma de ENUMS para no alterar las ya aplicadas. */
const PREVIOUS_ROLES = `'VISITOR', 'REGISTERED', 'AUTHOR', 'REVIEWER', 'ACADEMIC_MANAGER', 'FUNCTIONAL_ADMIN', 'TECHNICAL_ADMIN'`;

/**
 * Guia de estudio con IA (Especificacion Ejecutable v1.1, seccion 11): el rol de estudiante y el
 * permiso para usar la guia sobre el material publicado.
 */
export class GuiaEstudio1791000000007 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE roles DROP CONSTRAINT ck_roles_name`);
    await q.query(`ALTER TABLE roles ADD CONSTRAINT ck_roles_name CHECK (name IN (${PREVIOUS_ROLES}, 'STUDENT'))`);

    await q.query(`
      INSERT INTO roles (name, description)
      VALUES ('STUDENT', 'Consulta el material de sus cursos y estudia con la guía de IA')`);
    await q.query(`
      INSERT INTO permissions (code, description)
      VALUES ('study:guide', 'Usar la guía de estudio con IA sobre el material publicado')`);
    await q.query(`
      INSERT INTO role_permissions (role_id, permission_id)
      SELECT r.id, p.id FROM roles r, permissions p
       WHERE r.name = 'STUDENT' AND p.code = 'study:guide'`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`
      DELETE FROM role_permissions
       WHERE permission_id IN (SELECT id FROM permissions WHERE code = 'study:guide')`);
    await q.query(`DELETE FROM role_assignments WHERE role_id IN (SELECT id FROM roles WHERE name = 'STUDENT')`);
    await q.query(`DELETE FROM permissions WHERE code = 'study:guide'`);
    await q.query(`DELETE FROM roles WHERE name = 'STUDENT'`);
    await q.query(`ALTER TABLE roles DROP CONSTRAINT ck_roles_name`);
    await q.query(`ALTER TABLE roles ADD CONSTRAINT ck_roles_name CHECK (name IN (${PREVIOUS_ROLES}))`);
  }
}
