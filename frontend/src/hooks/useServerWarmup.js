import { useEffect, useState } from 'react';
import { pingServer } from '../api/client';

/** How long a request may take before the "waking up" message appears. */
export const SLOW_REQUEST_MS = 4000;

/**
 * The API runs on a free host that sleeps when idle and can take up to a minute to wake. Auth pages
 * ping it as soon as they open, so it is usually awake by the time the form is sent.
 */
export function useServerWarmup() {
  useEffect(() => {
    pingServer();
  }, []);
}

/** True once `busy` has lasted longer than SLOW_REQUEST_MS. */
export function useSlowRequest(busy, delayMs = SLOW_REQUEST_MS) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!busy) {
      setSlow(false);
      return undefined;
    }
    const timer = setTimeout(() => setSlow(true), delayMs);
    return () => clearTimeout(timer);
  }, [busy, delayMs]);
  return slow;
}
