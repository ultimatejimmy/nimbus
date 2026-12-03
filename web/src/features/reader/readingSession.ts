import { ReadingSession } from '../../cloud/types';

/** Reading stops counting this long after the last page turn or input. */
export const IDLE_TIMEOUT_MS = 5 * 60 * 1000;
/** A pause at least this long starts a new session, like the KOReader plugin's session gap. */
export const SESSION_GAP_MS = 5 * 60 * 1000;
export const MIN_SESSION_SEC = 10;

interface Segment {
  startTime: number;
  activeMs: number;
  pagesTurned: number;
  startPercent: number;
  endPercent: number;
}

/**
 * Counts the time a book is actively being read: the document is visible and there was a
 * page turn or input recently. All times are passed in as epoch milliseconds.
 *
 * A session keeps its start_time as it grows, so saving it again replaces the earlier save.
 */
export class ReadingSessionTracker {
  private readonly book: { book_id: string; partial_md5: string };
  private segment: Segment;
  private visible: boolean;
  private lastActivity: number;
  private countedUntil: number;
  private hiddenAt: number | null;

  constructor(opts: { bookId: string; partialMd5: string; percent: number; now: number; visible: boolean }) {
    this.book = { book_id: opts.bookId, partial_md5: opts.partialMd5 };
    this.segment = newSegment(opts.now, opts.percent);
    this.visible = opts.visible;
    this.lastActivity = opts.now;
    this.countedUntil = opts.now;
    this.hiddenAt = opts.visible ? null : opts.now;
  }

  /**
   * Registers input. Returns the previous session if the pause before this input was long
   * enough to end it, so the caller can save it.
   */
  activity(now: number): ReadingSession | null {
    if (!this.visible) return null;
    this.accrue(now);
    const finished = this.splitAfterPause(now, this.lastActivity + IDLE_TIMEOUT_MS);
    this.lastActivity = now;
    return finished;
  }

  pageTurn(now: number, percent: number): ReadingSession | null {
    const finished = this.activity(now);
    this.segment.pagesTurned += 1;
    this.segment.endPercent = percent;
    return finished;
  }

  hide(now: number): void {
    if (!this.visible) return;
    this.accrue(now);
    this.visible = false;
    this.hiddenAt = now;
  }

  show(now: number): ReadingSession | null {
    if (this.visible) return null;
    const pausedSince = Math.min(this.hiddenAt ?? now, this.lastActivity + IDLE_TIMEOUT_MS);
    this.visible = true;
    this.hiddenAt = null;
    this.countedUntil = now;
    this.lastActivity = now;
    return this.splitAfterPause(now, pausedSince);
  }

  /** The current session as of `now`, or null while it is too short to keep. */
  snapshot(now: number): ReadingSession | null {
    this.accrue(now);
    return this.toSession();
  }

  private accrue(now: number): void {
    if (this.visible) {
      const end = Math.min(now, this.lastActivity + IDLE_TIMEOUT_MS);
      if (end > this.countedUntil) this.segment.activeMs += end - this.countedUntil;
    }
    this.countedUntil = Math.max(this.countedUntil, now);
  }

  private splitAfterPause(now: number, pausedSince: number): ReadingSession | null {
    if (now - pausedSince < SESSION_GAP_MS) return null;
    const finished = this.toSession();
    this.segment = newSegment(now, this.segment.endPercent);
    return finished;
  }

  private toSession(): ReadingSession | null {
    const s = this.segment;
    const duration = Math.floor(s.activeMs / 1000);
    if (duration < MIN_SESSION_SEC) return null;
    return {
      ...this.book,
      start_time: s.startTime,
      duration_sec: duration,
      pages_read: Math.max(1, s.pagesTurned),
      start_percent: s.startPercent,
      end_percent: s.endPercent,
    };
  }
}

function newSegment(now: number, percent: number): Segment {
  return { startTime: Math.floor(now / 1000), activeMs: 0, pagesTurned: 0, startPercent: percent, endPercent: percent };
}
