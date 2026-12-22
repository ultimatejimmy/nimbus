import React, { useEffect, useState } from 'react';
import { Check, Folder, Laptop, RefreshCw, Trash2 } from 'lucide-react';
import { NimbusWebConfig } from '../../cloud';
import { Account, AccountStore } from '../../cloud/accounts';
import { loadCoverSettings, storeCoverSettings } from '../metadata/coverSources';
import { CoverSourceSwitches } from '../metadata/CoverSourceSwitches';
import { PrivacyNote } from '../auth/PrivacyNote';
import { AccountsCard } from './AccountsCard';
import { ImportBooks, ImportBooksProps } from './ImportBooks';

interface Props {
  config: NimbusWebConfig;
  devices: string[];
  store: AccountStore;
  accountId: string;
  onAddAccount: () => void;
  onSignInAgain: (account: Account) => void;
  onChangeRemoteRoot: (nextRoot: string) => Promise<void>;
  onSyncNow: () => Promise<void>;
  onClearCache: () => Promise<void>;
  importBooks: ImportBooksProps;
  /** Opens the importer on a folder, such as a Calibre library picked as the Nimbus folder. */
  onImportFolder: (folder: string) => void;
}

export const SettingsView: React.FC<Props> = ({
  config,
  devices,
  store,
  accountId,
  onAddAccount,
  onSignInAgain,
  onChangeRemoteRoot,
  onSyncNow,
  onClearCache,
  importBooks,
  onImportFolder,
}) => {
  const [rootInput, setRootInput] = useState(config.remoteRoot || 'Nimbus');
  const [savedFolder, setSavedFolder] = useState(false);
  const [libraryAsk, setLibraryAsk] = useState<string | null>(null);
  const [folderError, setFolderError] = useState('');
  const [coverSettings, setCoverSettings] = useState(loadCoverSettings);

  useEffect(() => {
    setRootInput(config.remoteRoot || 'Nimbus');
  }, [config.remoteRoot]);

  const handleSaveRoot = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = rootInput.trim().replace(/^\/+|\/+$/g, '') || 'Nimbus';
    setRootInput(cleaned);
    // Nimbus writes its own files into this folder, so a Calibre library should be imported instead.
    const fs = importBooks.fs;
    if (fs?.canImport) {
      try {
        const entries = await fs.account().listDir(cleaned);
        if (entries.some((e) => !e.is_dir && e.name === 'metadata.db')) {
          setLibraryAsk(cleaned);
          return;
        }
      } catch {
        // A folder that cannot be read is simply used as asked.
      }
    }
    await saveRoot(cleaned);
  };

  const saveRoot = async (root: string) => {
    setFolderError('');
    try {
      await onChangeRemoteRoot(root);
    } catch (e: any) {
      setFolderError(e?.message || String(e));
      return;
    }
    setSavedFolder(true);
    setTimeout(() => setSavedFolder(false), 2000);
  };
  return (
    <div className="max-w-2xl space-y-6">
      <div>
        <h2 className="text-2xl font-semibold tracking-tight">Settings & Connected Devices</h2>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          Manage your accounts, device identity, and offline IndexedDB cache.
        </p>
      </div>

      <AccountsCard store={store} currentId={accountId} onAdd={onAddAccount} onSignInAgain={onSignInAgain} />

      <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900/70">
        <div className="flex items-center justify-between">
          <p className="text-sm font-medium">This Library</p>
          <button
            onClick={onSyncNow}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Sync Now
          </button>
        </div>
        <form onSubmit={handleSaveRoot} className="border-t border-slate-200 pt-3 dark:border-slate-800">
          <label className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-slate-500 dark:text-slate-400">
            <Folder className="h-3.5 w-3.5" /> Nimbus Folder
          </label>
          <div className="flex gap-2">
            <input
              value={rootInput}
              onChange={(e) => setRootInput(e.target.value)}
              placeholder="Nimbus"
              className="flex-1 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-900 focus:border-emerald-500 focus:outline-none dark:border-slate-800 dark:bg-slate-950 dark:text-slate-100"
            />
            <button
              type="submit"
              disabled={(rootInput.trim().replace(/^\/+|\/+$/g, '') || 'Nimbus') === config.remoteRoot}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              {savedFolder ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-500" /> Saved
                </>
              ) : (
                'Save Folder'
              )}
            </button>
          </div>
        </form>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Where Nimbus keeps its own books and data. To bring in books you already have, use Import Books from Your Cloud below.
        </p>
        {folderError && <p className="text-xs text-rose-600 dark:text-rose-300">{folderError}</p>}
        {libraryAsk && (
          <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs">
            <p className="text-slate-700 dark:text-slate-200">
              /{libraryAsk} looks like a Calibre library. The Nimbus folder is where Nimbus keeps its own books and
              data, so it would add files there. To bring these books into Nimbus, import them instead.
            </p>
            <div className="mt-2 flex gap-2">
              <button
                className="rounded-lg border border-slate-300 px-3 py-1.5 font-medium dark:border-slate-600"
                onClick={() => {
                  const folder = libraryAsk;
                  setLibraryAsk(null);
                  setRootInput(config.remoteRoot || 'Nimbus');
                  onImportFolder(folder);
                }}
              >
                Import these books
              </button>
              <button
                className="rounded-lg border border-slate-300 px-3 py-1.5 font-medium dark:border-slate-600"
                onClick={async () => {
                  const root = libraryAsk;
                  setLibraryAsk(null);
                  await saveRoot(root);
                }}
              >
                Use anyway
              </button>
              <button className="rounded-lg px-3 py-1.5 font-medium" onClick={() => setLibraryAsk(null)}>
                Cancel
              </button>
            </div>
          </div>
        )}
        <div className="border-t border-slate-200 pt-3 text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
          This browser device ID:{' '}
          <code className="rounded bg-slate-100 px-1.5 py-0.5 text-emerald-700 dark:bg-slate-950 dark:text-emerald-300">
            {config.deviceId}
          </code>
        </div>
      </div>

      <ImportBooks {...importBooks} />

      <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900/70">
        <h3 className="text-sm font-medium">Cover and Detail Sources</h3>
        <p className="mb-2 mt-1 text-xs text-slate-500 dark:text-slate-400">
          Find Cover and Find Details always search Open Library. Turn on others to search them as well, in this
          browser.
        </p>
        <CoverSourceSwitches
          settings={coverSettings}
          onChange={(next) => {
            setCoverSettings(next);
            storeCoverSettings(next);
          }}
        />
      </div>

      <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900/70">
        <h3 className="text-sm font-medium">Connected Sync Devices ({devices.length})</h3>
        {devices.length === 0 ? (
          <p className="text-xs text-slate-500">No device shards found yet.</p>
        ) : (
          <ul className="space-y-2">
            {devices.map((d) => (
              <li key={d} className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
                <Laptop className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>{d}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900/70">
        <div>
          <p className="text-sm font-medium">Local Offline Cache</p>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Clear downloaded ebooks & cover thumbnails from IndexedDB.
          </p>
        </div>
        <button
          onClick={onClearCache}
          className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs font-medium text-rose-600 hover:bg-rose-500/20 dark:text-rose-300"
        >
          <Trash2 className="h-3.5 w-3.5" /> Clear Cache
        </button>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900/70">
        <PrivacyNote provider={config.provider} />
      </div>
    </div>
  );
};
