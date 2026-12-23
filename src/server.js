import 'dotenv/config';
import { createProcessHandlers, installProcessHandlers } from './boot/processHandlers.js';

const processHandlers = createProcessHandlers();
installProcessHandlers(processHandlers);

if (!String(process.env.ANTHROPIC_API_KEY || '').trim()) {
  console.warn(
    '⚠️  ANTHROPIC_API_KEY no está seteada: la app arranca, pero la lectura de resúmenes y las sugerencias con IA no van a responder.',
  );
}

let startApp;
try {
  ({ startApp } = await import('./app.js'));
} catch (e) {
  processHandlers.fatal('carga de la app', e);
}
startApp().then(
  () => {
    processHandlers.markBooted();
    console.log('✓ Arranque completo');
  },
  (e) => processHandlers.fatal('esquema, seed o listen', e),
);
process.on('SIGTERM', () => process.exit(0));
process.on('SIGINT', () => process.exit(0));
