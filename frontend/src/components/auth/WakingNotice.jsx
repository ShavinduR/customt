import { Loader2 } from 'lucide-react';

/** Shown while a sign-in request is slow because the server is waking up. */
export default function WakingNotice({ show }) {
  if (!show) return null;
  return (
    <p className="flex items-center gap-2 rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-600" role="status">
      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
      Waking up the server. This can take up to a minute after a quiet period.
    </p>
  );
}
