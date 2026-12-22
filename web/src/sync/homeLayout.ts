import { RootPrefixedCloudFS } from '../cloud';
import { scopedName } from '../cloud/accounts';
import { CloudNotFoundError } from '../cloud/types';
import { DEFAULT_LAYOUT, HomeLayout, readLayout } from '../features/home/layout';
import type { JsonReader } from './cachedFiles';
import { db, enqueueSyncOp } from './db';

export const HOME_KEY = 'nimbus_web_home_v1';

export function loadLocalHome(): HomeLayout {
  try {
    const raw = localStorage.getItem(scopedName(HOME_KEY));
    if (raw) return readLayout(JSON.parse(raw)) || DEFAULT_LAYOUT;
  } catch {
    // ignore
  }
  return DEFAULT_LAYOUT;
}

export function storeLocalHome(layout: HomeLayout): void {
  try {
    localStorage.setItem(scopedName(HOME_KEY), JSON.stringify(layout));
  } catch {
    // ignore
  }
}

/** The most recently changed layout wins; the default has never been changed. */
export function newestHome(candidates: (HomeLayout | null)[]): HomeLayout {
  return candidates.reduce<HomeLayout>((best, l) => (l && l.updated_at > best.updated_at ? l : best), DEFAULT_LAYOUT);
}

export async function fetchHome(fs: JsonReader, devices: string[]): Promise<HomeLayout> {
  return newestHome(
    await Promise.all(
      devices.map(async (dev) => {
        try {
          return readLayout(await fs.downloadJson<unknown>(`_sync/devices/${dev}/home.json`));
        } catch (e) {
          if (!(e instanceof CloudNotFoundError)) console.warn('Home layout fetch failed for', dev, e);
          return null;
        }
      }),
    ),
  );
}

export async function pushDeviceHome(
  fs: RootPrefixedCloudFS | null,
  deviceId: string,
  layout: HomeLayout,
): Promise<void> {
  const relPath = `_sync/devices/${deviceId}/home.json`;
  const shard = { version: 1, device_id: deviceId, ...layout };
  try {
    if (!fs) throw new Error('Not connected');
    await fs.uploadJson(relPath, shard);
  } catch {
    await enqueueSyncOp(db, 'home', relPath, shard);
  }
}
