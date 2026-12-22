import React, { useEffect, useRef } from 'react';

const HOLD_MS = 500;
const SLOP = 10;

/** Press and hold, by finger or mouse. Moving or scrolling cancels it, and letting go after it does not also click. */
export function useHold(onHold: (id: string) => void) {
  const stop = useRef<(() => void) | null>(null);
  const touch = useRef(false);
  const latest = useRef(onHold);
  latest.current = onHold;
  useEffect(() => () => stop.current?.(), []);

  return (id: string) => ({
    onPointerDown: (e: React.PointerEvent) => {
      stop.current?.();
      touch.current = e.pointerType !== 'mouse';
      if (e.button !== 0 || !e.isPrimary) return;
      const { clientX, clientY } = e;
      const move = (ev: PointerEvent) => {
        if (Math.hypot(ev.clientX - clientX, ev.clientY - clientY) > SLOP) stop.current?.();
      };
      const end = () => stop.current?.();
      const timer = window.setTimeout(() => {
        stop.current?.();
        swallowNextClick();
        navigator.vibrate?.(12);
        latest.current(id);
      }, HOLD_MS);
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', end);
      window.addEventListener('pointercancel', end);
      stop.current = () => {
        stop.current = null;
        window.clearTimeout(timer);
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', end);
        window.removeEventListener('pointercancel', end);
      };
    },
    // A long press would otherwise bring up the browser's own menu for a cover.
    onContextMenu: (e: React.MouseEvent) => {
      if (touch.current) e.preventDefault();
    },
  });
}

function swallowNextClick() {
  const swallow = (e: Event) => {
    e.stopPropagation();
    e.preventDefault();
  };
  const done = () =>
    window.setTimeout(() => {
      window.removeEventListener('click', swallow, true);
      window.removeEventListener('pointerup', done);
      window.removeEventListener('pointercancel', done);
    }, 60);
  window.addEventListener('click', swallow, true);
  window.addEventListener('pointerup', done);
  window.addEventListener('pointercancel', done);
}
