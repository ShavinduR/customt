import { Component } from 'react';
import { AlertTriangle, Home, RefreshCw } from 'lucide-react';

/**
 * Error boundaries, so one broken screen never turns the whole app into a blank white page.
 *
 *  variant "root":  last resort around the whole app (outside the router, so it uses plain links).
 *  variant "page":  around the routed page inside the layout; the menu stays usable, and moving to another
 *                   page (resetKey = pathname) clears the error.
 *  variant "panel": around a heavy widget (3D viewer, photo preview); the rest of the page keeps working.
 *
 * A failed download of a lazily loaded part (typical right after a new deploy, when an open tab still
 * asks for the old file names) reloads the page once instead of showing an error.
 */

const RELOAD_KEY = 'customt_chunk_reload_at';

export function isChunkLoadError(error) {
  const text = `${error?.name || ''} ${error?.message || ''}`;
  return /ChunkLoadError|Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Unable to preload CSS/i.test(text);
}

/** Reloads the page once per minute at most (so a real outage can't cause a reload loop). Returns true if it reloads. */
export function reloadOnceForNewVersion() {
  try {
    const last = Number(sessionStorage.getItem(RELOAD_KEY) || 0);
    if (Date.now() - last < 60 * 1000) return false;
    sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
  } catch {
    return false;
  }
  window.location.reload();
  return true;
}

function PageFallback({ chunk, onRetry, root }) {
  return (
    <div className={root ? 'flex min-h-screen items-center justify-center bg-slate-50 px-4' : 'flex min-h-[50vh] items-center justify-center px-4 py-12'}>
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-sm" role="alert">
        <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-amber-50 text-amber-600">
          <AlertTriangle className="h-6 w-6" />
        </span>
        <h1 className="mt-4 text-lg font-semibold text-slate-900">{chunk ? 'CustomT was updated' : 'Something went wrong on this page'}</h1>
        <p className="mt-2 text-sm text-slate-600">
          {chunk
            ? 'A new version is available. Reload the page to continue. Your saved designs are kept.'
            : 'Sorry, this screen ran into a problem. Reload the page to try again. Your designs, orders and payments are safe.'}
        </p>
        <div className="mt-5 flex flex-col gap-2 sm:flex-row sm:justify-center">
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-brand-600 px-4 text-sm font-medium text-white shadow-sm hover:bg-brand-700"
          >
            <RefreshCw className="h-4 w-4" /> Reload page
          </button>
          {!root && onRetry && !chunk && (
            <button type="button" onClick={onRetry} className="inline-flex h-10 items-center justify-center rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-700 hover:bg-slate-50">
              Try again
            </button>
          )}
          <a href="/" className="inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-700 hover:bg-slate-50">
            <Home className="h-4 w-4" /> Home
          </a>
        </div>
      </div>
    </div>
  );
}

function PanelFallback({ chunk, onRetry, dark, label }) {
  return (
    <div className={`flex h-full min-h-[10rem] flex-col items-center justify-center gap-2 p-4 text-center text-sm ${dark ? 'text-zinc-400' : 'text-slate-500'}`} role="alert">
      <AlertTriangle className="h-5 w-5 text-amber-500" />
      <p>{chunk ? `${label} needs a page reload (CustomT was updated).` : `${label} could not be shown.`}</p>
      <button
        type="button"
        onClick={chunk ? () => window.location.reload() : onRetry}
        className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold ${dark ? 'bg-white/10 text-white hover:bg-white/15' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'}`}
      >
        <RefreshCw className="h-3.5 w-3.5" /> {chunk ? 'Reload page' : 'Try again'}
      </button>
    </div>
  );
}

export default class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
    this.reset = () => this.setState({ error: null });
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    // A stale chunk after a deploy: reload once to get the new version.
    if (isChunkLoadError(error) && reloadOnceForNewVersion()) return;
    // eslint-disable-next-line no-console
    console.error('[CustomT] screen error:', error, info?.componentStack);
  }

  componentDidUpdate(prevProps) {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) this.reset();
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const chunk = isChunkLoadError(error);
    const { variant = 'page', dark, label = 'This part' } = this.props;
    if (variant === 'panel') return <PanelFallback chunk={chunk} onRetry={this.reset} dark={dark} label={label} />;
    return <PageFallback chunk={chunk} onRetry={this.reset} root={variant === 'root'} />;
  }
}
