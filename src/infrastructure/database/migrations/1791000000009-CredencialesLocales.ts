import { MigrationInterface, QueryRunner } from 'typeorm';
import { APP_ROLE } from './app-role';

/**
 * Contrasenas de las cuentas locales, mientras no haya proveedor institucional. Van en una tabla
 * aparte de `users` y solo como hash scrypt. La aplicacion las lee para verificar el ingreso, pero no
 * puede crearlas ni cambiarlas: eso lo hace el rol propietario (crear-usuarios.ts).
 */
export class CredencialesLocales1791000000009 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE local_credentials (
        user_id       uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
        password_hash varchar(255) NOT NULL,
        updated_at    timestamptz  NOT NULL DEFAULT now(),
        CONSTRAINT ck_local_credentials_hash CHECK (password_hash LIKE 'scrypt$%')
      )`);
    await q.query(`GRANT SELECT ON local_credentials TO ${APP_ROLE}`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE local_credentials`);
  }
}
