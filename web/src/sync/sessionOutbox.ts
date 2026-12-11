import { scopedName } from '../cloud/accounts';
import { ReadingSession } from '../cloud/types';

/**
 * Sessions waiting to be uploaded. localStorage is written synchronously, so a session saved
 * while the tab is closing survives even though the upload is cut off.
 */
export const OUTBOX_KEY = 'nimbus_session_outbox_v1';

export interface OutboxEntry {
  deviceId: string;
  session: ReadingSession;
}

// Used when localStorage is missing or full.
let memory: OutboxEntry[] | null = null;

// The same key mergeSessions deduplicates on.
const sameSession = (a: ReadingSession, b: ReadingSession) =>
  a.book_id === b.book_id && a.start_time === b.start_time && a.device_id === b.device_id;

/** Adds the session, or replaces an earlier and shorter save of it. */
export function upsertSession(list: ReadingSession[], session: ReadingSession): ReadingSession[] {
  const idx = list.findIndex((s) => sameSession(s, session));
  if (idx < 0) return [...list, session];
  if (list[idx].duration_sec > session.duration_sec) return list;
  return list.map((s, i) => (i === idx ? session : s));
}

export function readOutbox(): OutboxEntry[] {
  if (memory) return memory;
  try {
    const parsed = JSON.parse(localStorage.getItem(scopedName(OUTBOX_KEY)) || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeOutbox(entries: OutboxEntry[]): void {
  try {
    localStorage.setItem(scopedName(OUTBOX_KEY), JSON.stringify(entries));
    memory = null;
  } catch {
    memory = entries;
  }
}

export function putInOutbox(deviceId: string, session: ReadingSession): void {
  const entries = readOutbox();
  const cur = entries.find((e) => e.deviceId === deviceId && sameSession(e.session, session));
  if (cur && cur.session.duration_sec > session.duration_sec) return;
  writeOutbox([...entries.filter((e) => e !== cur), { deviceId, session }]);
}

/** Drops uploaded entries, keeping any that were saved again with new data in the meantime. */
export function removeFromOutbox(uploaded: OutboxEntry[]): void {
  const done = new Set(uploaded.map((e) => JSON.stringify(e)));
  writeOutbox(readOutbox().filter((e) => !done.has(JSON.stringify(e))));
}

export function clearOutbox(): void {
  writeOutbox([]);
}
