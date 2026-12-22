import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { CloudNotFoundError } from '../src/cloud/types';
import { db } from '../src/sync/db';
import { loadXRay } from '../src/sync/xrayData';

const file = (updated_at: string, ...names: string[]) => ({
  version: 1,
  updated_at,
  toc: [{ title: 'One', percent: 0 }],
  characters: names.map((name) => ({ name })),
});

const cloud = (files: Record<string, unknown>, online = true) =>
  ({
    listDir: async () => {
      if (!online) throw new Error('offline');
      return ['kobo', 'kindle', 'web'].map((name) => ({ name, is_dir: true }));
    },
    downloadJson: async (path: string) => {
      if (!files[path]) throw new CloudNotFoundError(path);
      return files[path];
    },
  }) as any;

const names = (f: any) => f?.characters.map((c: any) => c.name);

describe('loadXRay', () => {
  beforeEach(() => db.xray.clear());

  it('combines e-readers, and keeps a copy for offline', async () => {
    const fs = cloud({
      '_sync/devices/kobo/xray/b.json': file('2026-01-02', 'Ann'),
      '_sync/devices/kindle/xray/b.json': file('2026-01-01', 'Ann', 'Bob'),
    });
    expect(names(await loadXRay(fs, 'b'))).toEqual(['Ann', 'Bob']);
    expect(names(await loadXRay(cloud({}, false), 'b'))).toEqual(['Ann', 'Bob']);
    expect(names(await loadXRay(null, 'b'))).toEqual(['Ann', 'Bob']);
  });

  it('is null for a book without data', async () => {
    expect(await loadXRay(cloud({}), 'b')).toBeNull();
    expect(await loadXRay(cloud({}, false), 'b')).toBeNull();
  });
});
