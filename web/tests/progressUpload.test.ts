import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { RootPrefixedCloudFS } from '../src/cloud';
import { ProgressRecord } from '../src/cloud/types';
import { db } from '../src/sync/db';
import { flushPendingQueue, pushDeviceProgress } from '../src/sync/syncEngine';

const at = (percent: number): Record<string, ProgressRecord> => ({
  b1: { book_id: 'b1', percent, status: 'reading', updated_at: 1 },
});

// A cloud whose uploads take less time the later they start, and can be switched off.
function fakeCloud() {
  const cloud = { online: true, stored: 0, running: 0, overlapped: false, delay: 20 };
  const fs = {
    uploadBytes: async (_path: string, data: Uint8Array) => {
      if (!cloud.online) throw new Error('offline');
      if (cloud.running++ > 0) cloud.overlapped = true;
      cloud.delay = Math.max(1, cloud.delay - 8);
      await new Promise((r) => setTimeout(r, cloud.delay));
      cloud.stored = JSON.parse(new TextDecoder().decode(data)).books.b1.percent;
      cloud.running--;
    },
  } as unknown as RootPrefixedCloudFS;
  return { cloud, fs };
}

describe('web progress upload', () => {
  beforeEach(() => db.pendingQueue.clear());

  it('leaves the newest position in the cloud after quick page turns', async () => {
    const { cloud, fs } = fakeCloud();
    await Promise.all([0.1, 0.2, 0.3].map((p) => pushDeviceProgress(fs, 'Web_1', at(p))));
    await flushPendingQueue(fs);
    expect(cloud.overlapped).toBe(false);
    expect(cloud.stored).toBe(0.3);
    expect(await db.pendingQueue.count()).toBe(0);
  });

  it('does not replay an older failed upload over a newer one', async () => {
    const { cloud, fs } = fakeCloud();
    cloud.online = false;
    await pushDeviceProgress(fs, 'Web_1', at(0.1));
    cloud.online = true;
    await pushDeviceProgress(fs, 'Web_1', at(0.2));
    await flushPendingQueue(fs);
    expect(cloud.stored).toBe(0.2);
    expect(await db.pendingQueue.count()).toBe(0);
  });
});
