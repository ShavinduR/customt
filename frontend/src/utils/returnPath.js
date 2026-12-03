/**
 * Where to go after signing in. Only paths inside this app are accepted ("/orders?tab=open#x"), never
 * another site ("//evil.example", "https://…") or the sign-in pages themselves.
 */
const AUTH_PAGES = ['/login', '/register', '/forgot-password', '/reset-password', '/auth/callback', '/auth/facebook/complete'];
const RETURN_KEY = 'customt_return_to';

export function safeReturnPath(path) {
  if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//') || path.includes('\\')) return null;
  const pathname = path.split(/[?#]/)[0];
  if (AUTH_PAGES.includes(pathname)) return null;
  return path;
}

/** The full in-app address of a location: path, query and hash. */
export const locationPath = (location) => `${location.pathname}${location.search || ''}${location.hash || ''}`;

/** Facebook Login leaves the app; remember where to come back to (this tab only). */
export function rememberReturnPath(path) {
  try {
    const safe = safeReturnPath(path);
    if (safe) sessionStorage.setItem(RETURN_KEY, safe);
    else sessionStorage.removeItem(RETURN_KEY);
  } catch {
    /* storage unavailable */
  }
}

export function takeReturnPath() {
  try {
    const path = sessionStorage.getItem(RETURN_KEY);
    sessionStorage.removeItem(RETURN_KEY);
    return safeReturnPath(path);
  } catch {
    return null;
  }
}
