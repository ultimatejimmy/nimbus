import { useEffect, useRef } from 'react';

/** Long enough for a slow page, short enough not to drain a phone left lying open. */
const HOLD_MS = 10 * 60 * 1000;

/** Keeps the screen on while the book is being read. Call the result on every sign of reading. */
export function useWakeLock(enabled: boolean): () => void {
  const touch = useRef<() => void>(() => {});

  useEffect(() => {
    if (!enabled || !('wakeLock' in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let pending = false;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const release = () => {
      void lock?.release().catch(() => {});
      lock = null;
    };
    const hold = async () => {
      clearTimeout(timer);
      timer = setTimeout(release, HOLD_MS);
      // The browser drops the lock itself when the page is hidden.
      if ((lock && !lock.released) || pending || document.visibilityState !== 'visible') return;
      pending = true;
      try {
        const next = await navigator.wakeLock.request('screen');
        if (stopped) void next.release().catch(() => {});
        else lock = next;
      } catch {
        // Refused, for example in battery saver mode.
      } finally {
        pending = false;
      }
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') void hold();
    };

    touch.current = () => void hold();
    document.addEventListener('visibilitychange', onVisible);
    void hold();
    return () => {
      stopped = true;
      touch.current = () => {};
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
      release();
    };
  }, [enabled]);

  return useRef(() => touch.current()).current;
}
