import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RootPrefixedCloudFS } from '../src/cloud';
import { CloudNotFoundError, ReadingSession } from '../src/cloud/types';
import { clearOutbox, readOutbox, upsertSession } from '../src/sync/sessionOutbox';
import { flushSessionOutbox, pushDeviceSession } from '../src/sync/syncEngine';

const DEV = 'Web_1234';
const PATH = `_sync/devices/${DEV}/sessions/2026-03.json`;
const START = Date.UTC(2026, 2, 5) / 1000;

const session = (duration_sec: number, start_time = START): ReadingSession => ({
  book_id: 'b1',
  start_time,
  duration_sec,
  device_id: DEV,
});

function fakeCloud() {
  const files = new Map<string, string>();
  const state = { downError: null as Error | null, upError: null as Error | null };
  const fs = {
    async downloadJson(path: string) {
      if (state.downError) throw state.downError;
      const text = files.get(path);
      if (!text) throw new CloudNotFoundError(path);
      return JSON.parse(text);
    },
    async uploadJson(path: string, obj: unknown) {
      if (state.upError) throw state.upError;
      files.set(path, JSON.stringify(obj));
    },
  } as unknown as RootPrefixedCloudFS;
  const sessions = () => JSON.parse(files.get(PATH) || '{"sessions":[]}').sessions as ReadingSession[];
  return { fs, state, sessions };
}

beforeEach(() => {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  clearOutbox();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('pushDeviceSession', () => {
  it('updates the record when the same session is saved again', async () => {
    const cloud = fakeCloud();
    await pushDeviceSession(cloud.fs, DEV, session(60));
    await pushDeviceSession(cloud.fs, DEV, session(90));
    await pushDeviceSession(cloud.fs, DEV, session(90));
    expect(cloud.sessions()).toEqual([session(90)]);
    expect(readOutbox()).toEqual([]);
  });

  it('does not duplicate or lose sessions when saves overlap', async () => {
    const cloud = fakeCloud();
    await Promise.all([
      pushDeviceSession(cloud.fs, DEV, session(60)),
      pushDeviceSession(cloud.fs, DEV, session(75)),
      pushDeviceSession(cloud.fs, DEV, session(30, START + 1000)),
    ]);
    expect(cloud.sessions()).toEqual([session(75), session(30, START + 1000)]);
  });

  it('stores the session locally before returning, so closing the tab keeps it', () => {
    void pushDeviceSession(null, DEV, session(60));
    expect(readOutbox()).toEqual([{ deviceId: DEV, session: session(60) }]);
  });

  it('keeps sessions queued while offline and uploads them later', async () => {
    const cloud = fakeCloud();
    await pushDeviceSession(null, DEV, session(60));
    cloud.state.upError = new Error('offline');
    await pushDeviceSession(cloud.fs, DEV, session(30, START + 1000));
    expect(readOutbox()).toHaveLength(2);
    cloud.state.upError = null;
    await flushSessionOutbox(cloud.fs);
    expect(cloud.sessions()).toEqual([session(60), session(30, START + 1000)]);
    expect(readOutbox()).toEqual([]);
  });

  it('does not overwrite the month when it cannot be downloaded', async () => {
    const cloud = fakeCloud();
    await pushDeviceSession(cloud.fs, DEV, session(60));
    cloud.state.downError = new Error('server error');
    await pushDeviceSession(cloud.fs, DEV, session(30, START + 1000));
    expect(cloud.sessions()).toEqual([session(60)]);
    expect(readOutbox()).toHaveLength(1);
  });
});

describe('upsertSession', () => {
  it('never replaces a longer save with a shorter one, and keeps devices apart', () => {
    expect(upsertSession([session(90)], session(60))).toEqual([session(90)]);
    expect(upsertSession([session(90)], { ...session(60), device_id: 'Kindle' })).toHaveLength(2);
  });
});
