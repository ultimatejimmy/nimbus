import { describe, expect, it } from 'vitest';
import { IDLE_TIMEOUT_MS, ReadingSessionTracker } from '../src/features/reader/readingSession';

const T0 = 1_700_000_000_000;
const at = (sec: number) => T0 + sec * 1000;
const IDLE = IDLE_TIMEOUT_MS / 1000;

const open = (visible = true) =>
  new ReadingSessionTracker({ bookId: 'b1', partialMd5: 'md5', percent: 0.1, now: T0, visible });

describe('ReadingSessionTracker', () => {
  it('counts time with page turns', () => {
    const t = open();
    t.pageTurn(at(60), 0.2);
    t.pageTurn(at(120), 0.3);
    expect(t.snapshot(at(150))).toEqual({
      book_id: 'b1',
      partial_md5: 'md5',
      start_time: T0 / 1000,
      duration_sec: 150,
      pages_read: 2,
      start_percent: 0.1,
      end_percent: 0.3,
    });
  });

  it('drops sessions under ten seconds', () => {
    expect(open().snapshot(at(9))).toBeNull();
  });

  it('stops counting once idle', () => {
    expect(open().snapshot(at(3 * 3600))?.duration_sec).toBe(IDLE);
  });

  it('does not count hidden time, and resumes the same session after a short absence', () => {
    const t = open();
    t.hide(at(100));
    expect(t.snapshot(at(200))?.duration_sec).toBe(100);
    expect(t.activity(at(150))).toBeNull();
    expect(t.show(at(220))).toBeNull();
    const s = t.snapshot(at(250));
    expect(s?.duration_sec).toBe(130);
    expect(s?.start_time).toBe(T0 / 1000);
  });

  it('starts a new session after a long absence', () => {
    const t = open();
    t.pageTurn(at(50), 0.4);
    t.hide(at(100));
    const finished = t.show(at(4000));
    expect(finished).toMatchObject({ start_time: T0 / 1000, duration_sec: 100, end_percent: 0.4 });
    expect(t.snapshot(at(4030))).toMatchObject({
      start_time: at(4000) / 1000,
      duration_sec: 30,
      start_percent: 0.4,
    });
  });

  it('starts a new session when input returns after a long idle spell', () => {
    const t = open();
    t.pageTurn(at(60), 0.2);
    const finished = t.pageTurn(at(5000), 0.25);
    expect(finished).toMatchObject({ duration_sec: 60 + IDLE, end_percent: 0.2 });
    expect(t.snapshot(at(5040))).toMatchObject({
      duration_sec: 40,
      pages_read: 1,
      start_percent: 0.2,
      end_percent: 0.25,
    });
  });

  it('keeps one session across a short idle spell, without counting it', () => {
    const t = open();
    expect(t.activity(at(IDLE + 100))).toBeNull();
    expect(t.snapshot(at(IDLE + 130))?.duration_sec).toBe(IDLE + 30);
  });

  it('counts nothing while opened in a background tab', () => {
    const t = open(false);
    expect(t.snapshot(at(600))).toBeNull();
    t.show(at(600));
    expect(t.snapshot(at(620))).toMatchObject({ start_time: at(600) / 1000, duration_sec: 20 });
  });
});
