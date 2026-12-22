import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { RootPrefixedCloudFS } from '../src/cloud';
import { CloudDriver, CloudNotFoundError } from '../src/cloud/types';
import { db } from '../src/sync/db';
import { fetchGoals } from '../src/sync/goals';
import { syncAllFromCloud } from '../src/sync/syncEngine';

const cfg = { provider: 'dropbox' as const, remoteRoot: 'N', deviceId: 'Web_1' };

class Cloud {
  files = new Map<string, { text: string; rev: number }>();
  downloads: string[] = [];
  requests = 0;
  delay = 1;
  busy = 0;
  mostBusy = 0;
  broken: string | null = null;
  versions: 'rev' | 'mtime' | 'none' = 'rev';
  private rev = 0;

  put(path: string, value: unknown) {
    this.files.set(`N/_sync/${path}`, { text: JSON.stringify(value), rev: ++this.rev });
  }
  private async request<T>(path: string, answer: () => T): Promise<T> {
    this.requests++;
    this.mostBusy = Math.max(this.mostBusy, ++this.busy);
    await new Promise((r) => setTimeout(r, this.delay));
    this.busy--;
    if (this.broken && path.endsWith(this.broken)) throw new Error('offline');
    return answer();
  }
  driver = {
    downloadBytes: (path: string) =>
      this.request(path, () => {
        this.downloads.push(path.replace('N/_sync/', ''));
        const file = this.files.get(path);
        if (!file) throw new CloudNotFoundError(path);
        return new TextEncoder().encode(file.text);
      }),
    listDir: (dir: string) =>
      this.request(dir, () => {
        const found = new Map<string, object>();
        for (const [p, f] of this.files) {
          if (!p.startsWith(`${dir}/`)) continue;
          const [name, ...rest] = p.slice(dir.length + 1).split('/');
          const version = this.versions === 'rev' ? { rev: String(f.rev) } : this.versions === 'mtime' ? { mtime: `t${f.rev}` } : {};
          found.set(name, { name, path: `${dir}/${name}`, is_dir: rest.length > 0, size: f.text.length, ...version });
        }
        return Array.from(found.values());
      }),
  } as unknown as CloudDriver;

  async sync(config = cfg) {
    this.downloads = [];
    this.requests = 0;
    return syncAllFromCloud(new RootPrefixedCloudFS(this.driver, 'N'), config);
  }
}

const session = (start_time: number) => ({ book_id: 'b1', start_time, duration_sec: 60 });
const progress = (percent: number) => ({ device_id: 'Kobo', books: { b1: { book_id: 'b1', percent, updated_at: percent * 100 } } });
let cloud: Cloud;

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  cloud = new Cloud();
  cloud.put('catalog.json', { version: 1, books: { b1: { id: 'b1', title: 'Dune' } } });
  cloud.put('devices/Kobo/progress.json', progress(0.2));
  cloud.put('devices/Kobo/goals.json', { daily_minutes: 20, updated_at: 5 });
  for (const m of ['10', '11', '12']) cloud.put(`devices/Kobo/sessions/2026-${m}.json`, { sessions: [session(Number(m) * 1000)] });
  cloud.put('devices/Phone/progress.json', { ...progress(0.1), device_id: 'Phone' });
});

describe('syncing from the cloud', () => {
  it('downloads nothing when nothing changed, and shows the same', async () => {
    const first = await cloud.sync();
    expect(cloud.downloads).toHaveLength(6);
    const second = await cloud.sync();
    expect(cloud.downloads).toEqual([]);
    expect(cloud.requests).toBe(5);
    for (const key of ['catalog', 'progress', 'annotations', 'sessions'] as const) expect(second[key]).toEqual(first[key]);
    expect(second.sessions).toHaveLength(3);
    expect(await db.catalog.count()).toBe(1);
  });

  it.each(['rev', 'mtime'] as const)('downloads only what changed, going by %s', async (versions) => {
    cloud.versions = versions;
    await cloud.sync();
    cloud.put('devices/Kobo/progress.json', progress(0.3));
    expect((await cloud.sync()).progress.b1.percent).toBe(0.3);
    expect(cloud.downloads).toEqual(['devices/Kobo/progress.json']);
  });

  it('downloads everything when the cloud gives no versions', async () => {
    cloud.versions = 'none';
    await cloud.sync();
    await cloud.sync();
    expect(cloud.downloads).toHaveLength(6);
  });

  it('forgets files and devices that were deleted', async () => {
    await cloud.sync();
    cloud.files.delete('N/_sync/devices/Phone/progress.json');
    cloud.files.delete('N/_sync/devices/Kobo/sessions/2026-10.json');
    const snap = await cloud.sync();
    expect(snap.devices).toEqual(['Kobo']);
    expect(snap.sessions).toHaveLength(2);
    await expect.poll(() => db.syncFiles.count()).toBe(4);
  });

  it('keeps copies when a folder could not be listed', async () => {
    await cloud.sync();
    const copies = await db.syncFiles.count();
    cloud.broken = 'Kobo/sessions';
    await cloud.sync();
    await new Promise((r) => setTimeout(r, 20));
    expect(await db.syncFiles.count()).toBe(copies);
  });

  it('still reports a catalog that cannot be read, instead of showing an empty library', async () => {
    cloud.broken = 'catalog.json';
    await expect(cloud.sync()).rejects.toThrow('offline');
  });

  it('does not mix up copies from another cloud', async () => {
    await cloud.sync();
    await cloud.sync({ ...cfg, provider: 'onedrive' as any });
    expect(cloud.downloads).toHaveLength(6);
  });

  it('reads goals only from devices that have them, and only once', async () => {
    let snap = await cloud.sync();
    cloud.downloads = [];
    expect((await fetchGoals(snap.files, snap.devices)).daily_minutes).toBe(20);
    expect(cloud.downloads).toEqual(['devices/Kobo/goals.json']);
    snap = await cloud.sync();
    expect((await fetchGoals(snap.files, snap.devices)).daily_minutes).toBe(20);
    expect(cloud.downloads).toEqual([]);
  });

  it('downloads months at the same time, but not too many', async () => {
    for (let i = 0; i < 30; i++) cloud.put(`devices/Kobo/sessions/20${10 + i}-01.json`, { sessions: [session(i)] });
    cloud.delay = 15;
    expect((await cloud.sync()).sessions).toHaveLength(33);
    expect(cloud.mostBusy).toBe(8);
  });
});
