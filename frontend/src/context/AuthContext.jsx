import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { authApi, isRetryableError, setUnauthorizedHandler, tokenStore } from '../api/client';

const AuthContext = createContext(null);

// Restoring a saved session while the API wakes up from sleep (free hosting can take about a minute).
const RESTORE_DEADLINE_MS = 120 * 1000;
const RESTORE_DELAYS_MS = [2000, 3000, 5000, 8000, 10000];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Landing page for each role after login. */
export function roleHome(role) {
  switch (role) {
    case 'buyer':
      return '/feed'; // buyers land on the Global Feed (Phase 5)
    case 'vendor':
      return '/vendor';
    case 'admin':
      return '/admin';
    default:
      return '/account';
  }
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [token, setToken] = useState(() => tokenStore.get());
  const [initialising, setInitialising] = useState(Boolean(tokenStore.get()));
  // phase: 'checking' (first try) | 'waking' (server not answering yet, retrying) | 'failed' (gave up, can retry)
  const [restore, setRestore] = useState({ phase: 'checking', startedAt: Date.now() });
  const [restoreRun, setRestoreRun] = useState(0);
  const restoreRunRef = useRef(0);

  // Why the last session ended (expired, signed out elsewhere, password changed); shown on the sign-in page.
  const [sessionNotice, setSessionNotice] = useState(null);

  const logout = useCallback(() => {
    tokenStore.clear();
    setToken(null);
    setUser(null);
  }, []);

  /** The server refused the saved session: sign out here and say why on the sign-in page. */
  const endSession = useCallback(
    (err) => {
      if (tokenStore.get()) setSessionNotice(err?.message || 'Your session has ended. Please sign in again.');
      logout();
    },
    [logout]
  );

  /** "Sign out": ends the session on the server too (every device), then here. Never waits on a slow server. */
  const signOut = useCallback(() => {
    const current = tokenStore.get();
    if (current) authApi.logout(current).catch(() => {});
    setSessionNotice(null);
    logout();
  }, [logout]);

  const clearSessionNotice = useCallback(() => setSessionNotice(null), []);

  useEffect(() => {
    setUnauthorizedHandler(endSession);
    return () => setUnauthorizedHandler(null);
  }, [endSession]);

  /**
   * Restores the saved session. Only a real "no" from the server (401 / 403) signs the user out. While the
   * server is unreachable or waking up, the token is kept and the request is retried with back-off; after
   * RESTORE_DEADLINE_MS the user gets a "try again" screen instead of being logged out.
   */
  useEffect(() => {
    if (!token) {
      setInitialising(false);
      return undefined;
    }
    if (user) return undefined; // already signed in (login, register, token swap)
    const run = ++restoreRunRef.current;
    const live = () => restoreRunRef.current === run;
    const startedAt = Date.now();
    setInitialising(true);
    setRestore({ phase: 'checking', startedAt });
    (async () => {
      for (let attempt = 0; live(); attempt += 1) {
        try {
          // eslint-disable-next-line no-await-in-loop
          const res = await authApi.me({ retry: false });
          if (!live()) return;
          setUser(res.user);
          setInitialising(false);
          return;
        } catch (err) {
          if (!live()) return;
          if (!isRetryableError(err) && !(err.status >= 500)) {
            endSession(err); // 401 expired or signed out / 403 suspended: the session really is over
            setInitialising(false);
            return;
          }
          if (Date.now() - startedAt > RESTORE_DEADLINE_MS) {
            setRestore({ phase: 'failed', startedAt, error: err.message });
            return;
          }
          setRestore({ phase: 'waking', startedAt, attempt: attempt + 1 });
          // eslint-disable-next-line no-await-in-loop
          await sleep(RESTORE_DELAYS_MS[Math.min(attempt, RESTORE_DELAYS_MS.length - 1)]);
        }
      }
    })();
    return () => {
      restoreRunRef.current += 1; // stops this run
    };
    // Re-validate when the token changes, or when the user asks to try again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, restoreRun]);

  const retryRestore = useCallback(() => setRestoreRun((n) => n + 1), []);

  const applySession = useCallback((res) => {
    setSessionNotice(null);
    tokenStore.set(res.token);
    setUser(res.user);
    setToken(res.token);
    return res;
  }, []);

  const login = useCallback((email, password) => authApi.login({ email, password }).then(applySession), [applySession]);
  const register = useCallback((payload) => authApi.register(payload).then(applySession), [applySession]);
  /** Facebook Login: exchange the one-time code from the redirect, or finish a Facebook sign-up. */
  const exchangeLoginCode = useCallback((code) => authApi.exchange(code).then(applySession), [applySession]);
  const completeFacebookSignup = useCallback((payload) => authApi.facebookComplete(payload).then(applySession), [applySession]);

  /** Swap in a new token for the current user (e.g. after a password change), keeping them signed in. */
  const replaceToken = useCallback((nextToken) => {
    tokenStore.set(nextToken);
    setToken(nextToken);
  }, []);

  const refreshUser = useCallback(async () => {
    const res = await authApi.me();
    setUser(res.user);
    return res.user;
  }, []);

  const value = useMemo(
    () => ({
      user,
      token,
      initialising,
      restore,
      retryRestore,
      isAuthenticated: Boolean(user),
      login,
      register,
      exchangeLoginCode,
      completeFacebookSignup,
      logout,
      signOut,
      sessionNotice,
      clearSessionNotice,
      refreshUser,
      setUser,
      replaceToken,
    }),
    [user, token, initialising, restore, retryRestore, login, register, exchangeLoginCode, completeFacebookSignup, logout, signOut, sessionNotice, clearSessionNotice, refreshUser, replaceToken]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
