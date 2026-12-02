import { DataSource } from 'typeorm';
import { CredentialIdentityProvider } from './credential-identity.provider';
import { LocalIdentityProvider } from './local-identity.provider';
import { hashPassword, verifyPassword } from './password-hash';

describe('hash de contraseñas', () => {
  it('no guarda la contraseña y usa una sal distinta cada vez', async () => {
    const [a, b] = await Promise.all([hashPassword('clave-larga'), hashPassword('clave-larga')]);
    expect(a).toMatch(/^scrypt\$32768\$8\$3\$/);
    expect(a).not.toContain('clave-larga');
    expect(a).not.toBe(b);
    expect(await verifyPassword('clave-larga', a)).toBe(true);
    expect(await verifyPassword('otra', a)).toBe(false);
  });

  it.each(['', 'clave-larga', 'scrypt$32768$8$3$$', 'scrypt$0$0$0$AAAA$AAAA', 'md5$1$1$1$AAAA$AAAA'])(
    'un hash mal formado no deja entrar (%s)',
    async (stored) => expect(await verifyPassword('clave-larga', stored)).toBe(false),
  );
});

describe('proveedor con credencial propia', () => {
  const account = { subject: 'demo-1', email: 'estudiante.prueba@cvsp.local', displayName: 'Estudiante de Prueba' };
  const other = { subject: 'dev-1', email: 'autor@cvsp.local', displayName: 'Autora', role: 'AUTHOR' };
  let provider: CredentialIdentityProvider;

  beforeAll(async () => {
    const passwordHash = await hashPassword('clave-propia');
    const query = async (_sql: string, [email]: string[]) => (email === account.email ? [{ ...account, passwordHash }] : []);
    provider = new CredentialIdentityProvider(
      { query } as unknown as DataSource,
      new LocalIdentityProvider([{ ...account, role: 'STUDENT' }, other], 'clave-compartida'),
    );
  });

  it('entra con su contraseña, sin distinguir mayúsculas en el correo', async () => {
    expect(await provider.authenticate('Estudiante.Prueba@cvsp.local', 'clave-propia')).toEqual(account);
  });

  it('con credencial propia, la contraseña compartida deja de servir', async () => {
    expect(await provider.authenticate(account.email, 'clave-compartida')).toBeNull();
  });

  it('sin credencial propia decide el proveedor de respaldo', async () => {
    expect((await provider.authenticate(other.email, 'clave-compartida'))?.subject).toBe('dev-1');
    expect(await provider.authenticate(other.email, 'clave-propia')).toBeNull();
    expect(await provider.authenticate('nadie@cvsp.local', 'clave-compartida')).toBeNull();
  });
});
