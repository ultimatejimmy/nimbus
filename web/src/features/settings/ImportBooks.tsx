import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronLeft, Cloud, Copy, Folder, FolderInput, RefreshCw } from 'lucide-react';
import { RootPrefixedCloudFS } from '../../cloud';
import { CloudProviderId } from '../../cloud/types';
import { isSkippedName, sourceOverlapsRoot } from '../../sync/folderBooks';
import {
  formatBytes,
  importError,
  ImportPlan,
  ImportProgress,
  ImportResult,
  planImport,
  runImport,
} from '../../sync/importFolder';

export interface ImportBooksProps {
  fs: RootPrefixedCloudFS | null;
  provider: CloudProviderId;
  deviceId: string;
  /** A folder to look at straight away, such as a Calibre library picked as the Nimbus folder. */
  startFolder?: string | null;
  /** Scrolls the card into view each time it changes (opened from the Library or KOReader's link). */
  focus?: number;
  onImported: () => Promise<void>;
}

type Stage =
  | { kind: 'idle' }
  | { kind: 'browsing'; path: string }
  | { kind: 'planning'; folder: string; folders: number }
  | { kind: 'ready'; plan: ImportPlan }
  | { kind: 'importing'; plan: ImportPlan; progress: ImportProgress }
  | { kind: 'done'; plan: ImportPlan; result: ImportResult };

const button =
  'inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800';
const primary =
  'inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50 dark:bg-button dark:text-on-button dark:hover:bg-button dark:hover:brightness-110';
const muted = 'text-xs text-slate-500 dark:text-slate-400';

export const ImportBooks: React.FC<ImportBooksProps> = ({ fs, provider, deviceId, startFolder, focus, onImported }) => {
  const [stage, setStage] = useState<Stage>({ kind: 'idle' });
  const [subfolders, setSubfolders] = useState<{ names: string[]; books: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const cancelRef = useRef(false);
  const cardRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (focus) setTimeout(() => cardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
  }, [focus]);

  const look = async (folder: string) => {
    if (!fs) return;
    const problem = importError(fs, folder);
    if (problem) return setError(problem);
    setError(null);
    setStage({ kind: 'planning', folder, folders: 0 });
    try {
      const plan = await planImport(fs, deviceId, folder, (folders) =>
        setStage((s) => (s.kind === 'planning' ? { ...s, folders } : s)),
      );
      setStage({ kind: 'ready', plan });
    } catch (e: any) {
      setError(e?.message || String(e));
      setStage({ kind: 'idle' });
    }
  };

  useEffect(() => {
    if (startFolder && fs) void look(startFolder);
  }, [startFolder, fs]);

  useEffect(() => {
    if (stage.kind !== 'browsing' || !fs) return;
    let current = true;
    setSubfolders(null);
    fs.account()
      .listDir(stage.path)
      .then((entries) => {
        if (!current) return;
        setSubfolders({
          names: entries
            .filter((e) => e.is_dir && !isSkippedName(e.name))
            .map((e) => e.name)
            .sort((a, b) => a.localeCompare(b)),
          books: entries.filter((e) => !e.is_dir && /\.(epub|pdf|cbz|mobi|azw3|fb2)$/i.test(e.name)).length,
        });
      })
      .catch((e) => current && setError(e?.message || String(e)));
    return () => {
      current = false;
    };
  }, [stage, fs]);

  const start = async (plan: ImportPlan) => {
    if (!fs) return;
    cancelRef.current = false;
    setStage({ kind: 'importing', plan, progress: { done: 0, total: plan.books.length } });
    const result = await runImport(fs, deviceId, plan, {
      isCanceled: () => cancelRef.current,
      onProgress: (progress) => setStage((s) => (s.kind === 'importing' ? { ...s, progress } : s)),
    });
    setStage({ kind: 'done', plan, result });
    await onImported();
  };

  if (!fs) return null;
  const supported = fs.canImport;

  return (
    <div
      ref={cardRef}
      className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900/70"
    >
      <div className="space-y-2">
        <h3 className="text-sm font-medium">Import Books from Your Cloud</h3>
        <p className={muted}>
          Copy books that are already in your cloud storage, such as a Calibre library, into Nimbus.
        </p>
        <ul className={`space-y-1 ${muted}`}>
          <li className="flex gap-2">
            <Copy className="mt-0.5 h-3.5 w-3.5 shrink-0" /> Each book keeps its title, author and cover.
          </li>
          <li className="flex gap-2">
            <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" /> Your original folder is never changed.
          </li>
          <li className="flex gap-2">
            <Cloud className="mt-0.5 h-3.5 w-3.5 shrink-0" /> Uses extra cloud storage, about the size of the books.
            You'll see how much first.
          </li>
          <li className="flex gap-2">
            <RefreshCw className="mt-0.5 h-3.5 w-3.5 shrink-0" /> Added more books later? Import again; ones already
            imported are skipped.
          </li>
        </ul>
      </div>

      {!supported && (
        <p className={muted}>
          {provider === 'gdrive'
            ? "Google Drive doesn't let Nimbus see books you added yourself. Upload them through Nimbus instead."
            : 'Importing is not available with this provider.'}
        </p>
      )}

      {supported && stage.kind === 'idle' && (
        <div className="space-y-2">
          {provider === 'dropbox' && (
            <p className={muted}>
              Nimbus can only see its own folder in your Dropbox (under Apps), so put the books there first, beside the
              Nimbus folder.
            </p>
          )}
          <button className={primary} onClick={() => setStage({ kind: 'browsing', path: '' })}>
            <FolderInput className="h-3.5 w-3.5" /> Choose a folder to import
          </button>
        </div>
      )}

      {stage.kind === 'browsing' && (
        <div className="rounded-lg border border-slate-200 p-3 dark:border-slate-700">
          <div className="mb-1 flex items-center gap-2 text-xs">
            <button
              className={button}
              disabled={stage.path === ''}
              aria-label="Up one folder"
              onClick={() => setStage({ kind: 'browsing', path: stage.path.slice(0, Math.max(0, stage.path.lastIndexOf('/'))) })}
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
            <span className="truncate font-medium">{stage.path ? `/${stage.path}` : 'Top of your cloud storage'}</span>
          </div>
          <p className={`mb-2 ${muted}`}>
            {subfolders ? `${subfolders.books} book file(s) directly in this folder. ` : ''}Go into the folder that holds
            your books, then choose Import from this folder.
          </p>
          <ul className="max-h-56 overflow-y-auto">
            {subfolders === null && <li className={muted}>Loading folders…</li>}
            {subfolders?.names.length === 0 && <li className={muted}>No folders in here.</li>}
            {subfolders?.names
              .filter((name) => (stage.path ? `${stage.path}/${name}` : name).toLowerCase() !== fs.rootPath.toLowerCase())
              .map((name) => (
                <li key={name}>
                  <button
                    className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs hover:bg-slate-100 dark:hover:bg-slate-800"
                    onClick={() => setStage({ kind: 'browsing', path: stage.path ? `${stage.path}/${name}` : name })}
                  >
                    <Folder className="h-3.5 w-3.5 shrink-0" /> {name}
                  </button>
                </li>
              ))}
          </ul>
          <div className="mt-3 flex justify-end gap-2">
            <button className={button} onClick={() => setStage({ kind: 'idle' })}>
              Cancel
            </button>
            <button
              className={primary}
              disabled={!stage.path || sourceOverlapsRoot(stage.path, fs.rootPath)}
              onClick={() => look(stage.path)}
            >
              Import from this folder
            </button>
          </div>
        </div>
      )}

      {stage.kind === 'planning' && (
        <p className={muted}>
          Looking through /{stage.folder}… {stage.folders > 0 ? `${stage.folders} folder(s) so far.` : ''}
        </p>
      )}

      {stage.kind === 'ready' && (
        <div className="space-y-2 rounded-lg border border-slate-200 p-3 text-xs dark:border-slate-700">
          <p className="font-medium">/{stage.plan.folder}</p>
          {stage.plan.books.length === 0 ? (
            <p className={muted}>
              No new books to import.
              {stage.plan.alreadyImported > 0 ? ` ${stage.plan.alreadyImported} were imported before.` : ''}
            </p>
          ) : (
            <>
              <p>
                <span className="font-semibold">{stage.plan.books.length} book(s)</span> to import, about{' '}
                <span className="font-semibold">{formatBytes(stage.plan.bytes)}</span>. Your cloud storage will use
                about {formatBytes(stage.plan.bytes)} more.
              </p>
              {stage.plan.alreadyImported > 0 && (
                <p className={muted}>{stage.plan.alreadyImported} were imported before and will be skipped.</p>
              )}
              {stage.plan.calibre && (
                <p className={muted}>Books in a Calibre library get their titles, authors, series and covers from Calibre.</p>
              )}
              <p className={muted}>
                Books Nimbus already has are skipped. Keep this page open until the import finishes; if it stops, import
                again to carry on.
              </p>
            </>
          )}
          <div className="flex justify-end gap-2">
            <button className={button} onClick={() => setStage({ kind: 'idle' })}>
              {stage.plan.books.length ? 'Cancel' : 'Done'}
            </button>
            {stage.plan.books.length > 0 && (
              <button className={primary} onClick={() => start(stage.plan)}>
                Import {stage.plan.books.length} book(s)
              </button>
            )}
          </div>
        </div>
      )}

      {stage.kind === 'importing' && (
        <div className="space-y-2 text-xs">
          <p>
            Importing {stage.progress.done} of {stage.progress.total}…
          </p>
          <div className="h-2 overflow-hidden rounded bg-slate-200 dark:bg-slate-800">
            <div
              className="h-full bg-emerald-500 transition-all"
              style={{ width: `${(100 * stage.progress.done) / Math.max(1, stage.progress.total)}%` }}
            />
          </div>
          {stage.progress.current && <p className={`truncate ${muted}`}>{stage.progress.current}</p>}
          <button className={button} onClick={() => (cancelRef.current = true)}>
            Stop
          </button>
        </div>
      )}

      {stage.kind === 'done' && (
        <div className="space-y-1 text-xs">
          <p className="font-medium">
            {stage.result.canceled ? 'Import stopped. ' : 'Import finished. '}
            {stage.result.imported} book(s) imported.
          </p>
          {stage.result.alreadyInNimbus > 0 && (
            <p className={muted}>{stage.result.alreadyInNimbus} were already in Nimbus and were skipped.</p>
          )}
          {stage.result.failed.length > 0 && (
            <details>
              <summary className="cursor-pointer text-rose-600 dark:text-rose-300">
                {stage.result.failed.length} could not be imported
              </summary>
              <ul className={`mt-1 space-y-0.5 ${muted}`}>
                {stage.result.failed.slice(0, 50).map((f) => (
                  <li key={f.path}>
                    {f.path}: {f.error}
                  </li>
                ))}
              </ul>
            </details>
          )}
          <button className={button} onClick={() => setStage({ kind: 'idle' })}>
            Done
          </button>
        </div>
      )}

      {error && <p className="text-xs text-rose-600 dark:text-rose-300">{error}</p>}
    </div>
  );
};
