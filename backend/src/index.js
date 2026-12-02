import { config } from './config.js';
import { createApp } from './app.js';
import { startWorker, stopWorker } from './services/jobs.js';
import { closeDb } from './db.js';

const server = createApp();
// Si ya hay un servidor en el puerto (p. ej. el que se enciende solo al iniciar Windows), este se cierra sin tocar nada.
server.on('error', err => {
  if (err.code === 'EADDRINUSE') { console.log(`El puerto ${config.port} ya está en uso: Puerta ya está encendido.`); process.exit(0); }
  throw err;
});
server.listen(config.port, () => {
  console.log(`Puerta API en ${config.publicBaseUrl} (pasarela: ${config.payments.provider}, correo: ${config.email.transport})`);
  console.log(`Panel: ${config.publicBaseUrl}/   API: ${config.publicBaseUrl}/api/health`);
  if (config.worker) startWorker();   // el worker arranca solo cuando el puerto quedó tomado
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    stopWorker();
    server.close(() => { closeDb(); process.exit(0); });
    setTimeout(() => process.exit(0), 3000).unref();
  });
}
