import { RootPrefixedCloudFS } from '../cloud';
import { scopedName } from '../cloud/accounts';
import { CloudNotFoundError, ReadingGoals } from '../cloud/types';
import type { JsonReader } from './cachedFiles';
import { db, enqueueSyncOp } from './db';

export const GOALS_KEY = 'nimbus_web_goals_v1';

export const NO_GOALS: ReadingGoals = { daily_minutes: null, yearly_books: null, updated_at: 0 };

export function loadLocalGoals(): ReadingGoals {
  try {
    const raw = localStorage.getItem(scopedName(GOALS_KEY));
    if (raw) return { ...NO_GOALS, ...JSON.parse(raw) };
  } catch {
    // ignore
  }
  return NO_GOALS;
}

export function storeLocalGoals(goals: ReadingGoals): void {
  try {
    localStorage.setItem(scopedName(GOALS_KEY), JSON.stringify(goals));
  } catch {
    // ignore
  }
}

/** The most recently edited goals win. */
export function newestGoals(candidates: ReadingGoals[]): ReadingGoals {
  return candidates.reduce((best, g) => ((g?.updated_at || 0) > best.updated_at ? g : best), NO_GOALS);
}

export async function fetchGoals(fs: JsonReader, devices: string[]): Promise<ReadingGoals> {
  const shards = await Promise.all(
    devices.map(async (dev) => {
      try {
        return await fs.downloadJson<ReadingGoals>(`_sync/devices/${dev}/goals.json`);
      } catch (e) {
        if (!(e instanceof CloudNotFoundError)) console.warn('Goals fetch failed for', dev, e);
        return NO_GOALS;
      }
    }),
  );
  return newestGoals(shards);
}

export async function pushDeviceGoals(
  fs: RootPrefixedCloudFS | null,
  deviceId: string,
  goals: ReadingGoals,
): Promise<void> {
  const relPath = `_sync/devices/${deviceId}/goals.json`;
  const shard = { version: 1, device_id: deviceId, ...goals };
  if (!fs) {
    await enqueueSyncOp(db, 'goals', relPath, shard);
    return;
  }
  try {
    await fs.uploadJson(relPath, shard);
  } catch {
    await enqueueSyncOp(db, 'goals', relPath, shard);
  }
}
