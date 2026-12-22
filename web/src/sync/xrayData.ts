import { RootPrefixedCloudFS } from '../cloud';
import { CloudNotFoundError } from '../cloud/types';
import { XRayFile, mergeXRay } from '../features/reader/xray';
import { db } from './db';

/** X-Ray data for a book from every e-reader that has some, or the last copy when offline. */
export async function loadXRay(fs: RootPrefixedCloudFS | null, bookId: string): Promise<XRayFile | null> {
  const saved = async () => (await db.xray.get(bookId))?.file ?? null;
  if (!fs) return saved();
  const files: XRayFile[] = [];
  let failed = false;
  try {
    const devices = (await fs.listDir('_sync/devices')).filter((e) => e.is_dir);
    await Promise.all(
      devices.map(async ({ name }) => {
        try {
          files.push(await fs.downloadJson<XRayFile>(`_sync/devices/${name}/xray/${bookId}.json`));
        } catch (e) {
          if (!(e instanceof CloudNotFoundError)) failed = true;
        }
      }),
    );
  } catch {
    failed = true;
  }
  const merged = mergeXRay(files);
  if (!merged) return failed ? saved() : null;
  await db.xray.put({ book_id: bookId, file: merged });
  return merged;
}
