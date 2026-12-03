/**
 * Cria (ou redefine a senha de) um administrador do painel master.
 *   npm run admin:create -- email@exemplo.com "Nome"
 * A senha é gerada e mostrada uma única vez.
 */
import { migrate, sql } from '../db/client.js';
import { createUser, findUserForLogin, setPassword } from '../db/repos/users.js';
import { generatePassword, hashPassword } from '../web/auth.js';

const [email, name = ''] = process.argv.slice(2);
if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
  console.error('Uso: npm run admin:create -- email@exemplo.com "Nome"');
  process.exit(2);
}
try {
  await migrate();
  const password = generatePassword();
  const hash = await hashPassword(password);
  const existing = await findUserForLogin(email);
  if (existing) {
    if (existing.role !== 'admin') throw new Error('Esse e-mail pertence a um usuário de cliente.');
    await setPassword(existing.id, hash);
    console.log(`Senha do admin ${email} redefinida.`);
  } else {
    await createUser({ email, name, role: 'admin', clientId: null, passwordHash: hash });
    console.log(`Admin ${email} criado.`);
  }
  console.log(`Senha: ${password}`);
} finally {
  await sql.end();
}
