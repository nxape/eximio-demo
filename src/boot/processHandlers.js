function describe(err) {
  if (err instanceof Error) return err.stack || err.message;
  return `valor no-Error: ${String(err)}`;
}
export function createProcessHandlers({
  log = (line) => process.stderr.write(line),
  exit = (code) => process.exit(code),
} = {}) {
  let booted = false;
  function fatal(phase, err) {
    log(`\n FATAL  Falló el arranque (${phase}): ${describe(err)}\n\n`);
    exit(1);
  }
  function onUnhandledRejection(reason) {
    if (!booted) return fatal('promesa rechazada sin manejar', reason);
    log(`[unhandledRejection] ${describe(reason)}\n`);
  }
  return {
    fatal,
    onUnhandledRejection,
    markBooted() {
      booted = true;
    },
    isBooted() {
      return booted;
    },
  };
}
export function installProcessHandlers(handlers, proc = process) {
  proc.on('unhandledRejection', handlers.onUnhandledRejection);
}
