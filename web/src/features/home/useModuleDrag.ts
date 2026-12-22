import React, { useEffect, useRef, useState } from 'react';
import { moveModule } from './layout';

const EDGE = 90;

/**
 * Dragging modules into a new order by their handle, with a mouse or a finger. While dragging, only
 * the visual order changes; the page's own order follows on release, so the handle keeps the pointer.
 */
export function useModuleDrag(ids: string[], onReorder: (ids: string[]) => void) {
  const [drag, setDrag] = useState<{ id: string; order: string[] } | null>(null);
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);

  const start = (id: string) => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    stop.current?.();
    let order = ids;
    let over = id;
    let point = { x: e.clientX, y: e.clientY };
    const pointer = e.pointerId;
    setDrag({ id, order });

    const place = () => {
      const target = document
        .elementsFromPoint(point.x, point.y)
        .map((el) => el.closest<HTMLElement>('[data-module]')?.dataset.module)
        .find(Boolean);
      // After a swap the pointer may still be over the other module, which must not swap them back.
      if (!target || target === over) return;
      over = target;
      if (target === id) return;
      order = moveModule(order, id, target);
      setDrag({ id, order });
    };
    // The page scrolls while the pointer rests near its top or bottom.
    const timer = window.setInterval(() => {
      const speed = point.y < EDGE ? point.y - EDGE : Math.max(0, point.y - (window.innerHeight - EDGE));
      if (speed === 0) return;
      window.scrollBy(0, speed / 5);
      place();
    }, 16);

    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pointer) return;
      point = { x: ev.clientX, y: ev.clientY };
      place();
    };
    const finish = (keep: boolean) => {
      stop.current?.();
      if (keep && order !== ids) onReorder(order);
    };
    const up = (ev: PointerEvent) => ev.pointerId === pointer && finish(true);
    const cancel = (ev: PointerEvent) => ev.pointerId === pointer && finish(false);
    const key = (ev: KeyboardEvent) => ev.key === 'Escape' && finish(false);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('keydown', key);
    stop.current = () => {
      stop.current = null;
      window.clearInterval(timer);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('keydown', key);
      setDrag(null);
    };
  };

  return { dragging: drag?.id ?? null, order: drag?.order ?? ids, start };
}
