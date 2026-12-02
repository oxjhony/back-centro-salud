import { DataSource } from 'typeorm';
import { ExternalIdentity, IdentityProvider } from '../../modules/identity/application/ports';
import { hashPassword, verifyPassword } from './password-hash';

interface CredentialRow {
  subject: string;
  email: string;
  displayName: string;
  passwordHash: string;
}

/**
 * Cuentas con contrasena propia, guardada solo como hash en `local_credentials`. Quien tiene
 * credencial entra unicamente con ella; las demas cuentas siguen con el proveedor de respaldo.
 */
export class CredentialIdentityProvider implements IdentityProvider {
  private readonly decoy = hashPassword('cuenta-inexistente');

  constructor(
    private readonly dataSource: DataSource,
    private readonly fallback: IdentityProvider,
  ) {}

  async authenticate(email: string, password: string): Promise<ExternalIdentity | null> {
    const [row]: CredentialRow[] = await this.dataSource.query(
      `SELECT u.external_subject_id AS subject, u.email, u.display_name AS "displayName", c.password_hash AS "passwordHash"
         FROM local_credentials c JOIN users u ON u.id = c.user_id
        WHERE u.email = $1 AND u.external_subject_id IS NOT NULL`,
      [email.toLowerCase()],
    );
    if (!row) {
      // Mismo trabajo que con una cuenta real: el tiempo de respuesta no revela que correos existen.
      await verifyPassword(password, await this.decoy);
      return this.fallback.authenticate(email, password);
    }
    if (!(await verifyPassword(password, row.passwordHash))) return null;
    return { subject: row.subject, email: row.email, displayName: row.displayName };
  }
}
