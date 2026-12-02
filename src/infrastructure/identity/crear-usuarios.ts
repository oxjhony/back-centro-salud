import { readFileSync } from 'node:fs';
import { createMigrationDataSource } from '../database/data-source';
import { hashPassword } from './password-hash';

/**
 * Crea o actualiza cuentas locales con contrasena propia. Lee por la entrada estandar un arreglo JSON
 * [{ email, displayName, role, password | passwordHash }] y guarda solo el hash. Se puede repetir.
 *
 *   node dist/infrastructure/identity/crear-usuarios.js < usuarios.json
 */
interface NewAccount {
  email: string;
  displayName: string;
  role: string;
  password?: string;
  passwordHash?: string;
}

const MIN_LENGTH = 10;

async function main(): Promise<void> {
  const accounts = JSON.parse(readFileSync(0, 'utf8')) as NewAccount[];
  const owner = await createMigrationDataSource().initialize();
  try {
    await owner.transaction(async (tx) => {
      for (const account of accounts) {
        const email = account.email.trim().toLowerCase();
        if (!account.passwordHash && (account.password ?? '').length < MIN_LENGTH) {
          throw new Error(`${email}: la contraseña necesita al menos ${MIN_LENGTH} caracteres.`);
        }
        const hash = account.passwordHash ?? (await hashPassword(account.password!));

        const [role] = await tx.query(`SELECT id FROM roles WHERE name = $1 AND name <> 'VISITOR'`, [account.role]);
        if (!role) throw new Error(`${email}: el rol ${account.role} no existe o no se asigna.`);

        await tx.query(
          `INSERT INTO users (external_subject_id, email, display_name) VALUES ($1, $2, $3) ON CONFLICT (email) DO NOTHING`,
          [`local-${email.split('@')[0]}`, email, account.displayName],
        );
        const [{ id }] = await tx.query(`SELECT id FROM users WHERE email = $1`, [email]);
        await tx.query(`INSERT INTO user_profiles (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING`, [id]);
        await tx.query(
          `INSERT INTO role_assignments (user_id, role_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
          [id, role.id],
        );
        await tx.query(
          `INSERT INTO local_credentials (user_id, password_hash) VALUES ($1, $2)
           ON CONFLICT (user_id) DO UPDATE SET password_hash = excluded.password_hash, updated_at = now()`,
          [id, hash],
        );
        console.log(`${email} · ${account.role}`);
      }
    });
  } finally {
    await owner.destroy();
  }
}

main().catch((error: Error) => {
  console.error(error.message);
  process.exit(1);
});
