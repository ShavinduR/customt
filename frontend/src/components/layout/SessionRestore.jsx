import { useEffect, useState } from 'react';
import { CloudOff, Loader2, LogOut, RefreshCw, Server } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { Button, PageLoader } from '../ui';

/**
 * Shown while a saved session is being restored. The API runs on a free host that sleeps when idle, so the
 * first request can take up to about a minute. The user stays signed in the whole time: they see a
 * "waking up" message, then (if the server still doesn't answer) a "try again" screen. They are never
 * logged out just because the server was slow.
 */
export default function SessionRestore() {
  const { restore, retryRestore, logout } = useAuth();
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (restore.phase !== 'waking') return undefined;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [restore.phase]);

  if (restore.phase === 'checking') return <PageLoader label="Restoring your session…" />;

  const seconds = Math.max(0, Math.round((now - restore.startedAt) / 1000));
  const failed = restore.phase === 'failed';

  return (
    <div className="flex min-h-[60vh] items-center justify-center px-4 py-16" role="status" aria-live="polite">
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-sm">
        <span className={`mx-auto flex h-12 w-12 items-center justify-center rounded-full ${failed ? 'bg-amber-50 text-amber-600' : 'bg-brand-50 text-brand-600'}`}>
          {failed ? <CloudOff className="h-6 w-6" /> : <Server className="h-6 w-6" />}
        </span>
        <h1 className="mt-4 text-lg font-semibold text-slate-900">{failed ? 'Can’t reach CustomT right now' : 'Waking up the CustomT server…'}</h1>
        <p className="mt-2 text-sm text-slate-600">
          {failed
            ? 'The server did not answer. Check your internet connection and try again. You are still signed in.'
            : 'The server sleeps when nobody is using it, and it can take up to a minute to start. You stay signed in.'}
        </p>
        {!failed && (
          <div className="mt-5">
            <div className="h-1.5 overflow-hidden rounded-full bg-slate-100">
              <div className="h-full rounded-full bg-brand-500 transition-all duration-1000" style={{ width: `${Math.min(95, (seconds / 60) * 100)}%` }} />
            </div>
            <p className="mt-2 inline-flex items-center gap-1.5 text-xs text-slate-500">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> {seconds}s · trying again automatically
            </p>
          </div>
        )}
        {failed && (
          <div className="mt-5 flex flex-col gap-2 sm:flex-row sm:justify-center">
            <Button icon={RefreshCw} onClick={retryRestore}>
              Try again
            </Button>
            <Button variant="secondary" icon={LogOut} onClick={logout}>
              Sign out
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
