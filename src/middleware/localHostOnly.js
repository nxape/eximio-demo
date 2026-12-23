const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const SAME_SITE_FETCH = new Set(['same-origin', 'none']);

function hostOf(value) {
  return String(value || '')
    .replace(/:\d+$/, '')
    .toLowerCase();
}

function isLocalOrigin(origin) {
  try {
    const url = new URL(origin);
    return LOCAL_HOSTS.has(hostOf(url.host));
  } catch {
    return false;
  }
}

// The demo has no login, so it only answers this machine:
// - the Host must be local (blocks DNS rebinding);
// - a request that changes data must come from the demo's own page
//   (blocks other sites from posting forms or uploads to it).
export function localHostOnly(req, res, next) {
  if (!LOCAL_HOSTS.has(hostOf(req.headers.host))) {
    return res.status(403).json({ error: 'host no permitido' });
  }
  if (SAFE_METHODS.has(req.method)) return next();

  const fetchSite = req.headers['sec-fetch-site'];
  if (fetchSite && !SAME_SITE_FETCH.has(String(fetchSite).toLowerCase())) {
    return res.status(403).json({ error: 'origen no permitido' });
  }
  const origin = req.headers.origin;
  if (origin !== undefined && !isLocalOrigin(origin)) {
    return res.status(403).json({ error: 'origen no permitido' });
  }
  return next();
}
