import { isAiProviderError } from '../services/aiErrors.js';
const GENERIC_5XX = 'Algo falló de nuestro lado. Prueba de nuevo en un momento.';
function statusOf(err) {
  if (isAiProviderError(err)) return 502;
  const s = Number(err?.status);
  if (Number.isInteger(s) && s >= 400 && s <= 599) return s;
  if (err?.name === 'MulterError') return err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
  return 500;
}
export function errorHandler(err, req, res, next) {
  console.error(err);
  if (res.headersSent) return next(err);
  const status = statusOf(err);
  const message = status < 500 && err?.message ? err.message : GENERIC_5XX;
  res.status(status).json({
    error: message,
  });
}
