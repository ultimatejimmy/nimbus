import type { RootPrefixedCloudFS } from '../cloud';
import { CloudEntry, CloudNotFoundError } from '../cloud/types';
import { db } from './db';

/** Anything that can read a JSON file by its path in the Nimbus folder. */
export type JsonReader = Pick<RootPrefixedCloudFS, 'downloadJson'>;

/** Enough to keep the connection busy; many more at once and providers start refusing them. */
const MAX_REQUESTS = 8;

/** Changes whenever the file does. Undefined when the cloud says too little to tell. */
function versionOf(entry: CloudEntry): string | undefined {
  if (entry.rev) return `r:${entry.rev}`;
  return entry.mtime ? `t:${entry.mtime}:${entry.size}` : undefined;
}

/** Reads sync files for one sync, downloading only those that changed since the last one. */
export class CachedFiles implements JsonReader {
  private listed = new Set<string>();
  private versions = new Map<string, string | undefined>();
  private incomplete = false;
  private running = 0;
  private waiting: (() => void)[] = [];

  /** `scope` keeps copies from different clouds or folders apart. */
  constructor(
    private fs: RootPrefixedCloudFS,
    private scope: string,
  ) {}

  /** Lists a folder. Its files are then known to exist or not without asking again. */
  async list(dir: string): Promise<CloudEntry[]> {
    try {
      const entries = await this.limit(() => this.fs.listDir(dir));
      this.listed.add(dir);
      for (const e of entries) if (!e.is_dir) this.versions.set(`${dir}/${e.name}`, versionOf(e));
      return entries;
    } catch (err) {
      this.incomplete = true;
      throw err;
    }
  }

  has(path: string): boolean {
    return this.versions.has(path);
  }

  async downloadJson<T>(path: string): Promise<T> {
    if (!this.has(path) && this.listed.has(path.slice(0, path.lastIndexOf('/')))) throw new CloudNotFoundError(path);
    const version = this.versions.get(path);
    if (!version) return this.limit(() => this.fs.downloadJson<T>(path));
    const key = this.key(path);
    const saved = await db.syncFiles.get(key).catch(() => undefined);
    if (saved?.version === version) return saved.data as T;
    const data = await this.limit(() => this.fs.downloadJson<T>(path));
    // Without a saved copy, for example when storage is full, it is downloaded again next time.
    await db.syncFiles.put({ key, version, data }).catch(() => undefined);
    return data;
  }

  /** Deletes copies of files that are gone from the cloud. */
  async prune(): Promise<void> {
    if (this.incomplete) return;
    const keep = new Set(Array.from(this.versions.keys(), (p) => this.key(p)));
    const keys = await db.syncFiles.toCollection().primaryKeys();
    await db.syncFiles.bulkDelete(keys.filter((k) => !keep.has(k)));
  }

  private async limit<T>(request: () => Promise<T>): Promise<T> {
    // A finished request hands its place straight to the next one waiting.
    if (this.running >= MAX_REQUESTS) await new Promise<void>((resolve) => this.waiting.push(resolve));
    else this.running++;
    try {
      return await request();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.running--;
    }
  }

  private key(path: string): string {
    return `${this.scope}|${path}`;
  }
}
