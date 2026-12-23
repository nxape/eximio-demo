import os from 'node:os';
import path from 'node:path';

export function isTestRuntime() {
  if ((process.env.EXIMIO_ENV || '').toLowerCase() === 'test') return true;
  if (process.env.NODE_ENV === 'test') return true;
  if (process.env.NODE_TEST_CONTEXT) return true;
  if (process.execArgv.some((a) => a === '--test' || a.startsWith('--test'))) return true;
  return false;
}

export function activeEnv() {
  if (isTestRuntime()) return 'test';
  return process.env.NODE_ENV || 'development';
}

// Under the test runner the database must be in-memory or live inside the OS temp dir,
// so a test can never write over a real database file.
export function assertNotProdInTests(resolvedDbPath) {
  if (!isTestRuntime() || resolvedDbPath === ':memory:') return;
  const tmp = path.resolve(os.tmpdir());
  const abs = path.resolve(resolvedDbPath);
  if (abs.startsWith(tmp + path.sep)) return;
  process.stderr.write(
    `\n FATAL  Un test intentó abrir una base fuera del directorio temporal: ${abs}\n` +
      '        Los tests deben usar :memory: o un archivo dentro de os.tmpdir().\n\n',
  );
  process.exit(1);
}
