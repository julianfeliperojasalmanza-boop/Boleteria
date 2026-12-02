/**
 * Arranque en un hosting (Render u otro): si la base no existe la crea con los datos de ejemplo
 * (mismas cuentas que en local) y luego enciende el servidor.
 *   npm run start:hosted
 */
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const { config } = await import('../src/config.js');
if (!fs.existsSync(config.dbPath)) {
  console.log('Base de datos nueva: cargando los datos de ejemplo...');
  try {
    execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', fileURLToPath(new URL('./seed.js', import.meta.url))], {
      stdio: 'inherit',
      env: { ...process.env, NODE_ENV: 'development' },   // el seed acepta las invitaciones del equipo con su token
    });
  } catch (err) {
    // Una base a medio cargar no debe quedar: el próximo arranque lo intenta de nuevo desde cero.
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(config.dbPath + suffix, { force: true });
    throw err;
  }
}
await import('../src/index.js');
