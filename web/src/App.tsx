import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { BarChart3, BookOpen, CloudLightning, Highlighter, House, Moon, RefreshCw, Settings, Sun } from 'lucide-react';
import { buildWebCloudFS } from './cloud';
import {
  Account,
  configFor,
  currentAccount,
  findAccount,
  loadStore,
  loginFor,
  saveTokens,
  setAccountRoot,
} from './cloud/accounts';
import { OAuthProvider } from './cloud/oauth';
import {
  AnnotationRecord,
  BookCatalogEntry,
  OAuthTokens,
  ProgressRecord,
  ReadingGoals,
  ReadingSession,
} from './cloud/types';
import { AccountSwitcher } from './features/auth/AccountSwitcher';
import { ConnectModal } from './features/auth/ConnectModal';
import { HighlightsView } from './features/highlights/HighlightsView';
import { HomeView } from './features/home/HomeView';
import { HomePage } from './features/home/ModulePage';
import { HomeTarget } from './features/home/modules';
import { HomeLayout, HomeModule } from './features/home/layout';
import { LibraryView } from './features/library/LibraryView';
import { useLibraryFolders } from './features/library/useLibraryFolders';
import { BookEditor } from './features/metadata/BookEditor';
import { BulkEditor } from './features/metadata/BulkEditor';
import { ReaderView } from './features/reader/ReaderView';
import { upsertAnnotation } from './features/reader/highlights';
import { SettingsView } from './features/settings/SettingsView';
import { StatsView } from './features/stats/StatsView';
import { deleteAccountData } from './sync/accountData';
import { BookChange, flushBookEdits, loadBookSources, storeBookChange } from './sync/bookEdits';
import { readFileDetails } from './sync/bookFileDetails';
import { BookSources, shownEntry } from './sync/bookInfo';
import { newDuplicates } from './sync/duplicates';
import { loadXRay } from './sync/xrayData';
import { db } from './sync/db';
import { fetchHome, loadLocalHome, newestHome, pushDeviceHome, storeLocalHome } from './sync/homeLayout';
import { ReadingStatus, withStatus } from './sync/readingStatus';
import { upsertSession } from './sync/sessionOutbox';
import { fetchGoals, loadLocalGoals, newestGoals, pushDeviceGoals, storeLocalGoals } from './sync/goals';
import {
  deleteBookFromCloud,
  findDuplicateGroups,
  mergeDuplicateGroups,
  pushDeviceAnnotations,
  pushDeviceProgress,
  pushDeviceSession,
  syncAllFromCloud,
  syncCoversFromCloud,
  uploadBookToCloud,
} from './sync/syncEngine';

/** KOReader links here (`?import=1`) to start an import of books already in the cloud. */
function takeImportRequest(): boolean {
  const params = new URLSearchParams(window.location.search);
  if (!params.has('import')) return false;
  params.delete('import');
  const query = params.toString();
  window.history.replaceState(null, '', `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`);
  return true;
}

// Read once at start-up: React may run component code twice, and the address is cleaned up here.
const IMPORT_REQUESTED = takeImportRequest();

type TabId = 'home' | 'library' | 'highlights' | 'stats' | 'settings';

const THEME_KEY = 'nimbus_web_theme_v1';

function loadTheme(): 'light' | 'dark' {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // ignore
  }
  return 'dark';
}

export function App() {
  // Fixed for the life of the page: changing accounts or folders reloads it.
  const [account] = useState(() => currentAccount());
  const [config] = useState(() => configFor(account));
  const [theme, setTheme] = useState<'light' | 'dark'>(() => loadTheme());
  const importRequested = IMPORT_REQUESTED;
  const [importFolder, setImportFolder] = useState<string | null>(null);
  /** Bumped to scroll the import card into view. */
  const [importFocus, setImportFocus] = useState(IMPORT_REQUESTED ? 1 : 0);
  const [tab, setTab] = useState<TabId>(importRequested ? 'settings' : 'home');
  const [showConnect, setShowConnect] = useState(() => importRequested && config.provider === 'none');
  const [reauth, setReauth] = useState<Account | undefined>(undefined);
  const [syncing, setSyncing] = useState(false);

  const [books, setBooks] = useState<BookCatalogEntry[]>([]);
  const [devices, setDevices] = useState<string[]>([]);
  const [progressByBook, setProgressByBook] = useState<Record<string, ProgressRecord>>({});
  const [annotationsByBook, setAnnotationsByBook] = useState<Record<string, AnnotationRecord[]>>({});
  const [sessions, setSessions] = useState<ReadingSession[]>([]);
  const [goals, setGoals] = useState<ReadingGoals>(() => loadLocalGoals());
  const [home, setHome] = useState<HomeLayout>(() => loadLocalHome());
  /** Home's modules while they are being customized; kept here so changing tabs does not lose them. */
  const [homeDraft, setHomeDraft] = useState<HomeModule[] | null>(null);
  /** What was opened from a module on Home: a full page there, or a place in another tab. */
  const [homePage, setHomePage] = useState<HomePage | null>(null);
  const [arrival, setArrival] = useState<Extract<HomeTarget, { tab: string }> | null>(null);
  const homeScroll = useRef(0);
  /** False until this browser's own copy of the library has been read. */
  const [loaded, setLoaded] = useState(false);
  const [offlineIds, setOfflineIds] = useState<Set<string>>(new Set());
  const [coverUrls, setCoverUrls] = useState<Record<string, string>>({});

  const [activeBook, setActiveBook] = useState<{ book: BookCatalogEntry; blob: Blob } | null>(null);
  const [editing, setEditing] = useState<{ sources: BookSources; coverOnly: boolean } | null>(null);
  const [editingMany, setEditingMany] = useState<BookSources[] | null>(null);
  const [openingBookTitle, setOpeningBookTitle] = useState<string | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const syncSeqRef = useRef(0);

  const fs = useMemo(() => {
    if (config.provider === 'none') return null;
    try {
      const login = account && loginFor(account);
      return buildWebCloudFS(config, (_: OAuthProvider, tok: OAuthTokens) => {
        if (login) saveTokens(login.id, tok);
      });
    } catch {
      return null;
    }
  }, [config]);

  const loadFromIndexedDB = async () => {
    const [cat, prog, anns, sess, offline, covers, infos, edits] = await Promise.all([
      db.catalog.toArray(),
      db.progress.toArray(),
      db.annotations.toArray(),
      db.sessions.toArray(),
      db.books.toCollection().primaryKeys(),
      db.covers.toArray(),
      db.bookinfo.toArray(),
      db.pendingEdits.toArray(),
    ]);
    const fields = new Map(infos.map((i) => [i.book_id, i.fields]));
    const pending = new Map(edits.map((e) => [e.book_id, e]));
    setBooks(cat.map((entry) => shownEntry({ entry, fields: fields.get(entry.id), pending: pending.get(entry.id) })));
    setProgressByBook(Object.fromEntries(prog.map((p) => [p.book_id, p])));
    setAnnotationsByBook(Object.fromEntries(anns.map((a) => [a.book_id, a.items])));
    setSessions(sess.map((s) => s.session));
    setOfflineIds(new Set(offline));
    if (covers.length > 0) {
      setCoverUrls((prev) => {
        const next = { ...prev };
        for (const c of covers) {
          if (!next[c.book_id]) {
            next[c.book_id] = URL.createObjectURL(c.data);
          }
        }
        return next;
      });
    }
  };

  const showCover = (bookId: string, blob: Blob | null) =>
    setCoverUrls((prev) => {
      if (prev[bookId]) URL.revokeObjectURL(prev[bookId]);
      const { [bookId]: _, ...rest } = prev;
      return blob ? { ...rest, [bookId]: URL.createObjectURL(blob) } : rest;
    });

  const runSync = async () => {
    if (!fs) return;
    const seq = ++syncSeqRef.current;
    setSyncError(null);
    setSyncing(true);
    try {
      const snap = await syncAllFromCloud(fs, config);
      if (seq !== syncSeqRef.current) return;
      setDevices(snap.devices);
      await loadFromIndexedDB();
      void fetchGoals(snap.files, snap.devices).then((remote) => {
        if (seq !== syncSeqRef.current) return;
        const next = newestGoals([loadLocalGoals(), remote]);
        storeLocalGoals(next);
        setGoals(next);
      });
      void fetchHome(snap.files, snap.devices).then((remote) => {
        if (seq !== syncSeqRef.current) return;
        const next = newestHome([loadLocalHome(), remote]);
        storeLocalHome(next);
        setHome(next);
      });
      void syncCoversFromCloud(fs, Object.values(snap.catalog.books || {}), (bookId, blob) => {
        if (seq !== syncSeqRef.current) return;
        showCover(bookId, blob);
      });
    } catch (e: any) {
      if (seq === syncSeqRef.current) {
        console.error('Sync failed:', e);
        setSyncError(`Sync failed for "/${config.remoteRoot}": ${e?.message || String(e)}`);
      }
    } finally {
      if (seq === syncSeqRef.current) setSyncing(false);
    }
  };

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      // ignore
    }
  }, [theme]);

  // The app is drawn in warm paper colors (tailwind.config.js). The reader keeps its own.
  const paper = !activeBook;
  useLayoutEffect(() => {
    document.documentElement.classList.toggle('paper', paper);
    // A phone's status bar follows the top bar.
    const bar = !paper ? '#0f172a' : theme === 'dark' ? '#1a1a1a' : '#f5f2ec';
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', bar);
  }, [paper, theme]);

  useEffect(() => {
    void loadFromIndexedDB().finally(() => setLoaded(true));
  }, []);

  useEffect(() => {
    if (fs) runSync();
  }, [fs]);

  const downloadBookFile = async (book: BookCatalogEntry): Promise<Uint8Array> => {
    if (!fs) throw new Error('Cloud is not connected');
    try {
      return await fs.downloadBytes(`${book.folder}/${book.filename}`);
    } catch (err: any) {
      if (err?.name !== 'CloudNotFoundError' || !book.folder) throw err;
      const entries = await fs.listDir(book.folder);
      const ext = `.${(book.format || 'epub').toLowerCase()}`;
      const match =
        entries.find((e) => !e.is_dir && e.name.toLowerCase().endsWith(ext)) ||
        entries.find((e) => !e.is_dir && !['cover.jpg', 'cover_original.jpg', 'metadata.json'].includes(e.name));
      if (!match) throw err;
      return fs.downloadBytes(`${book.folder}/${match.name}`);
    }
  };

  const downloadOffline = async (book: BookCatalogEntry): Promise<Blob> => {
    const bytes = await downloadBookFile(book);
    const blob = new Blob([bytes.slice().buffer]);
    await db.books.put({
      book_id: book.id,
      filename: book.filename,
      format: book.format,
      data: blob,
      cached_at: Date.now(),
    });
    setOfflineIds((prev) => new Set(prev).add(book.id));
    return blob;
  };

  const openBook = async (book: BookCatalogEntry) => {
    setOpenError(null);
    setOpeningBookTitle(book.title);
    try {
      const cached = await db.books.get(book.id);
      const blob = cached ? cached.data : await downloadOffline(book);
      setActiveBook({ book, blob });
    } catch (e: any) {
      console.error('Failed to open book:', e);
      setOpenError(`Failed to open "${book.title}": ${e?.message || String(e)}`);
    } finally {
      setOpeningBookTitle(null);
    }
  };

  // The reader keeps the handler it was opened with, so the latest map is reached through a ref.
  const progressRef = useRef(progressByBook);
  progressRef.current = progressByBook;

  const handleSaveProgress = async (prog: ProgressRecord) => {
    const next = { ...progressRef.current, [prog.book_id]: { ...prog, device_id: config.deviceId } };
    progressRef.current = next;
    setProgressByBook(next);
    await db.progress.put(next[prog.book_id]);
    await pushDeviceProgress(fs, config.deviceId, next);
  };

  const handleSetStatus = async (bookIds: string[], status: ReadingStatus) => {
    const now = Math.floor(Date.now() / 1000);
    const next = { ...progressRef.current };
    for (const id of bookIds) {
      const book = books.find((b) => b.id === id);
      if (!book) continue;
      next[id] = { ...withStatus(book, next[id], status, now), device_id: config.deviceId };
    }
    progressRef.current = next;
    setProgressByBook(next);
    await db.progress.bulkPut(bookIds.filter((id) => next[id]).map((id) => next[id]));
    await pushDeviceProgress(fs, config.deviceId, next);
  };

  const annotationsRef = useRef(annotationsByBook);
  annotationsRef.current = annotationsByBook;
  // Uploads replace the whole file, so they run one at a time, in order.
  const annotationUploadRef = useRef<Promise<void>>(Promise.resolve());

  const handleSaveAnnotation = async (ann: AnnotationRecord) => {
    const nextList = upsertAnnotation(annotationsRef.current[ann.book_id] || [], ann);
    const nextMap = { ...annotationsRef.current, [ann.book_id]: nextList };
    annotationsRef.current = nextMap;
    setAnnotationsByBook(nextMap);
    await db.annotations.put({ book_id: ann.book_id, items: nextList });
    annotationUploadRef.current = annotationUploadRef.current
      .then(() => pushDeviceAnnotations(fs, config.deviceId, nextMap))
      .catch((e) => console.warn('Highlight upload failed', e));
  };

  const handleRecordSession = async (session: ReadingSession) => {
    const withDev = { ...session, device_id: config.deviceId };
    setSessions((prev) => upsertSession(prev, withDev));
    // Upload first: it stores the session before returning, which matters while the tab is closing.
    const pushed = pushDeviceSession(fs, config.deviceId, withDev);
    await db.sessions.put({ id: `${withDev.device_id}|${withDev.book_id}|${withDev.start_time}`, session: withDev });
    await pushed;
  };

  const handleSaveGoals = async (next: ReadingGoals) => {
    setGoals(next);
    storeLocalGoals(next);
    await pushDeviceGoals(fs, config.deviceId, next);
  };

  const handleSaveHome = async (modules: HomeModule[]) => {
    const next = { modules, updated_at: Math.max(Math.floor(Date.now() / 1000), home.updated_at + 1) };
    setHome(next);
    setHomeDraft(null);
    storeLocalHome(next);
    await pushDeviceHome(fs, config.deviceId, next);
  };

  const handleUploadFiles = async (files: FileList, relativeDir: string) => {
    if (!fs) {
      setShowConnect(true);
      return;
    }
    setSyncing(true);
    try {
      for (const f of Array.from(files)) {
        await uploadBookToCloud(fs, config.deviceId, f, { relativeDir });
      }
      await loadFromIndexedDB();
    } finally {
      setSyncing(false);
    }
  };

  const openEditor = async (book: BookCatalogEntry, coverOnly = false) => {
    const sources = await loadBookSources(book.id);
    if (sources) setEditing({ sources, coverOnly });
  };

  const editBooks = async (chosen: BookCatalogEntry[]) => {
    if (chosen.length === 1) return openEditor(chosen[0]);
    const sources = await Promise.all(chosen.map((b) => loadBookSources(b.id)));
    setEditingMany(sources.filter((s): s is BookSources => !!s));
  };

  const readBookCover = async (book: BookCatalogEntry): Promise<Blob | null> => {
    const cached = await db.books.get(book.id);
    const bytes = cached ? new Uint8Array(await cached.data.arrayBuffer()) : await downloadBookFile(book);
    return (await readFileDetails(bytes, book.filename, 1200)).cover || null;
  };

  /** The change shows straight away; sending it can take its time, or wait until the next sync. */
  const handleSaveBooks = async (changes: { book: BookCatalogEntry; change: BookChange }[]) => {
    try {
      for (const { book, change } of changes) {
        await storeBookChange(book.id, change);
        if (change.cover !== undefined) showCover(book.id, change.cover?.thumb ?? null);
      }
    } finally {
      await loadFromIndexedDB();
    }
    if (!fs) return;
    void (async () => {
      try {
        await flushBookEdits(fs, config.deviceId);
        await loadFromIndexedDB();
        const reset = await db.catalog.bulkGet(changes.filter((c) => c.change.cover === null).map((c) => c.book.id));
        const entries = reset.filter((e): e is BookCatalogEntry => !!e);
        if (entries.length > 0) await syncCoversFromCloud(fs, entries, showCover);
      } catch (e: any) {
        console.warn('Book change could not be sent', e);
        const what = changes.length === 1 ? `"${changes[0].book.title}"` : `${changes.length} books`;
        setSyncError(`Your changes to ${what} are saved in this browser and will be sent at the next sync. (${e?.message || String(e)})`);
      }
    })();
  };

  const libraryFolders = useLibraryFolders({
    books,
    fs,
    deviceId: config.deviceId,
    libraryKey: `${account?.suffix || config.provider}:${config.remoteRoot}`,
    syncing,
    onNeedConnect: () => setShowConnect(true),
    onChanged: loadFromIndexedDB,
  });

  const goFromHome = (target: HomeTarget) => {
    if (homePage === null) homeScroll.current = window.scrollY;
    // One step in the browser's history, so a phone's Back button returns to Home.
    if (!window.history.state?.fromHome) window.history.pushState({ fromHome: true }, '');
    if ('page' in target) {
      setHomePage(target.page);
      return;
    }
    if (target.tab === 'library' && target.folder) libraryFolders.setDir(target.folder);
    setArrival(target);
    setTab(target.tab);
    window.scrollTo(0, 0);
  };
  const backToHome = () => {
    setTab('home');
    setHomePage(null);
    setArrival(null);
    requestAnimationFrame(() => window.scrollTo(0, homeScroll.current));
  };
  useEffect(() => {
    window.addEventListener('popstate', backToHome);
    return () => window.removeEventListener('popstate', backToHome);
  }, []);

  const activeId = activeBook?.book.id;
  const activeSessions = useMemo(() => sessions.filter((s) => s.book_id === activeId), [sessions, activeId]);

  const store = loadStore();
  const accountName = store.accounts.length > 1 ? account?.name : undefined;
  const addAccount = () => {
    setReauth(undefined);
    setShowConnect(true);
  };

  // Customizing puts a panel beside the modules, so it uses more of a wide screen.
  const pageWidth = tab === 'home' && homeDraft ? 'max-w-[90rem]' : 'max-w-6xl';

  return (
    <div className="min-h-screen bg-page text-slate-900 transition-colors dark:bg-slate-950 dark:text-slate-100">
      <nav className="sticky top-0 z-30 border-b border-slate-200 bg-white/90 backdrop-blur dark:border-slate-800/80 dark:bg-slate-950/90">
        <div className={`mx-auto flex ${pageWidth} min-h-[56px] items-center justify-between gap-2 px-4`}>
          <div className="flex flex-1 items-center gap-2 sm:gap-6">
            <div className="hidden items-center gap-2 font-semibold tracking-tight text-emerald-600 dark:text-emerald-400 sm:flex">
              <CloudLightning className="h-5 w-5" />
              <span className="text-slate-900 dark:text-slate-100">Nimbus</span>
            </div>
            <div className="flex max-w-xs flex-1 items-center sm:max-w-none sm:gap-1">
              {(
                [
                  ['home', 'Home', House],
                  ['library', 'Library', BookOpen],
                  ['highlights', 'Highlights', Highlighter],
                  ['stats', 'Stats', BarChart3],
                  ['settings', 'Settings', Settings],
                ] as const
              ).map(([id, label, Icon]) => (
                <button
                  key={id}
                  onClick={() => {
                    setArrival(null);
                    setHomePage(null);
                    setTab(id);
                  }}
                  aria-label={label}
                  aria-current={tab === id ? 'page' : undefined}
                  className={`inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-lg text-sm font-medium transition sm:flex-none sm:px-3 sm:[@media(pointer:fine)]:h-8 ${
                    tab === id
                      ? 'bg-emerald-50 text-emerald-700 dark:bg-slate-800 dark:text-emerald-300'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                  }`}
                >
                  <Icon className="h-[22px] w-[22px] sm:h-4 sm:w-4" />
                  <span className="hidden sm:inline">{label}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
              className="inline-flex h-11 w-11 items-center justify-center rounded-lg border border-slate-200 bg-white sm:[@media(pointer:fine)]:h-8 sm:[@media(pointer:fine)]:w-8 text-slate-600 transition hover:bg-slate-100 hover:text-slate-900 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 dark:hover:border-slate-700 dark:hover:text-slate-100"
              title={theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
              aria-label={theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
            >
              {theme === 'dark' ? <Sun className="h-5 w-5 sm:h-4 sm:w-4" /> : <Moon className="h-5 w-5 sm:h-4 sm:w-4" />}
            </button>

            {config.provider === 'none' ? (
              <button
                onClick={() => setShowConnect(true)}
                className="h-11 rounded-lg bg-emerald-600 px-3 sm:[@media(pointer:fine)]:h-8 text-xs font-semibold text-white transition hover:bg-emerald-500 dark:bg-button dark:text-on-button dark:hover:bg-button dark:hover:brightness-110"
              >
                Connect<span className="hidden sm:inline"> Cloud</span>
              </button>
            ) : (
              <button
                onClick={runSync}
                disabled={syncing}
                aria-label={syncing ? 'Syncing' : 'Synced. Sync again'}
                className="inline-flex h-11 min-w-[2.75rem] items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white text-xs sm:px-3 sm:[@media(pointer:fine)]:h-8 font-medium text-slate-700 transition hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 dark:hover:border-slate-700"
              >
                <RefreshCw className={`h-5 w-5 sm:h-3.5 sm:w-3.5 ${syncing ? 'animate-spin text-emerald-500 dark:text-emerald-400' : ''}`} />
                <span className="hidden sm:inline">{syncing ? 'Syncing…' : 'Synced'}</span>
              </button>
            )}
          </div>
        </div>
      </nav>

      <main className={`mx-auto ${pageWidth} px-4 ${tab === 'home' ? 'py-5' : 'py-8'}`}>
        {openingBookTitle && (
          <div className="mb-4 flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-sm text-emerald-700 dark:text-emerald-300">
            <RefreshCw className="h-4 w-4 animate-spin" />
            <span>Downloading & opening “{openingBookTitle}”…</span>
          </div>
        )}
        {(openError || syncError) && (
          <div className="mb-4 flex items-center justify-between rounded-lg border border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-sm text-rose-700 dark:text-rose-300">
            <span>{openError || syncError}</span>
            <button
              onClick={() => {
                setOpenError(null);
                setSyncError(null);
              }}
              className="ml-4 text-xs underline"
            >
              Dismiss
            </button>
          </div>
        )}
        {tab === 'home' && loaded && (
          books.length === 0 ? (
            <div className="mx-auto max-w-lg py-16 text-center">
              <House className="mx-auto h-9 w-9 text-emerald-600 dark:text-emerald-400" />
              <h2 className="mt-4 text-2xl font-semibold tracking-tight">{syncing ? 'Getting your library…' : 'Welcome to Nimbus'}</h2>
              <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-400">
                {syncing
                  ? 'Your home screen fills in as soon as your books arrive.'
                  : config.provider === 'none'
                    ? 'Connect your cloud storage and your books, highlights and reading time come together here.'
                    : 'Add your first book, and this page fills in as you read.'}
              </p>
              {!syncing && (
                <button
                  onClick={() => (config.provider === 'none' ? setShowConnect(true) : setTab('library'))}
                  className="mt-6 rounded-lg bg-emerald-600 px-5 py-3 text-sm font-semibold text-white transition hover:bg-emerald-500 dark:bg-button dark:text-on-button dark:hover:bg-button dark:hover:brightness-110"
                >
                  {config.provider === 'none' ? 'Connect Cloud' : 'Go to Library'}
                </button>
              )}
            </div>
          ) : (
            <HomeView
              books={books}
              progressByBook={progressByBook}
              annotationsByBook={annotationsByBook}
              sessions={sessions}
              goals={goals}
              coverUrls={coverUrls}
              layout={home}
              draft={homeDraft}
              onDraft={setHomeDraft}
              onSave={handleSaveHome}
              onLoadXRay={(id) => loadXRay(fs, id)}
              onOpenBook={openBook}
              page={homePage}
              onGo={goFromHome}
              onBack={() => (window.history.state?.fromHome ? window.history.back() : backToHome())}
            />
          )
        )}
        {tab === 'library' && (
          <LibraryView
            accountName={accountName}
            accountSwitcher={
              store.accounts.length > 1 ? (
                <AccountSwitcher store={store} currentId={account?.id ?? ''} onAdd={addAccount} />
              ) : undefined
            }
            books={books}
            progressByBook={progressByBook}
            offlineBookIds={offlineIds}
            coverUrls={coverUrls}
            onOpenBook={openBook}
            onSetStatus={handleSetStatus}
            onEditBooks={(chosen) => void editBooks(chosen)}
            onFindCover={(b) => void openEditor(b, true)}
            onDownloadOffline={async (b) => {
              await downloadOffline(b);
            }}
            onRemoveOffline={async (b) => {
              await db.books.delete(b.id);
              setOfflineIds((prev) => {
                const n = new Set(prev);
                n.delete(b.id);
                return n;
              });
            }}
            onDeleteFromCloud={async (b) => {
              if (!fs) {
                setShowConnect(true);
                return;
              }
              await deleteBookFromCloud(fs, b, config.deviceId);
              setOfflineIds((prev) => {
                const n = new Set(prev);
                n.delete(b.id);
                return n;
              });
              await loadFromIndexedDB();
            }}
            onMergeDuplicates={async (groups, preferredKeepIds) => {
              if (!fs) {
                setShowConnect(true);
                return;
              }
              setSyncing(true);
              try {
                await mergeDuplicateGroups(fs, config, groups, preferredKeepIds);
                await runSync();
              } finally {
                setSyncing(false);
              }
            }}
            onUploadFiles={handleUploadFiles}
            onImport={
              fs?.canImport
                ? () => {
                    setTab('settings');
                    setImportFocus((n) => n + 1);
                  }
                : undefined
            }
            folders={libraryFolders}
          />
        )}
        {tab === 'highlights' && (
          <HighlightsView
            books={books}
            annotationsByBook={annotationsByBook}
            focusId={arrival?.tab === 'highlights' ? arrival.highlightId : undefined}
          />
        )}
        {tab === 'stats' && (
          <StatsView
            start={arrival?.tab === 'stats' ? arrival.start : undefined}
            sessions={sessions}
            books={books}
            progressByBook={progressByBook}
            coverUrls={coverUrls}
            goals={goals}
            onSaveGoals={handleSaveGoals}
          />
        )}
        {tab === 'settings' && (
          <SettingsView
            config={config}
            devices={devices}
            store={store}
            accountId={account?.id ?? ''}
            onAddAccount={addAccount}
            onSignInAgain={(target) => {
              setReauth(target);
              setShowConnect(true);
            }}
            onChangeRemoteRoot={async (nextRoot) => {
              if (!account) return;
              const taken = findAccount(loginFor(account)?.identityKey, nextRoot);
              if (taken && taken.id !== account.id) {
                throw new Error(`${taken.name} already uses this account and folder.`);
              }
              // Another folder is another library, so nothing cached or unsent carries over.
              setAccountRoot(account.id, nextRoot);
              await deleteAccountData(account);
              window.location.reload();
            }}
            onSyncNow={runSync}
            importBooks={{
              fs,
              provider: config.provider,
              deviceId: config.deviceId,
              startFolder: importFolder,
              focus: importFocus,
              onImported: async () => {
                await runSync();
              },
            }}
            onImportFolder={(folder) => {
              setImportFolder(folder);
              setImportFocus((n) => n + 1);
            }}
            onClearCache={async () => {
              await db.books.clear();
              await db.covers.clear();
              setOfflineIds(new Set());
              setCoverUrls({});
            }}
          />
        )}
      </main>

      {showConnect && (
        <ConnectModal
          reauth={reauth}
          onClose={() => {
            setShowConnect(false);
            setReauth(undefined);
          }}
        />
      )}

      {editing && (
        <BookEditor
          sources={editing.sources}
          coverOnly={editing.coverOnly}
          coverUrl={coverUrls[editing.sources.entry.id]}
          onReadBookCover={() => readBookCover(editing.sources.entry)}
          onSave={(change) => handleSaveBooks([{ book: editing.sources.entry, change }])}
          findDuplicates={(changes) => newDuplicates(books, changes)}
          onClose={() => setEditing(null)}
        />
      )}

      {editingMany && (
        <BulkEditor
          books={editingMany}
          onSave={handleSaveBooks}
          findDuplicates={(changes) => newDuplicates(books, changes)}
          onClose={() => setEditingMany(null)}
        />
      )}

      {activeBook && (
        <ReaderView
          book={activeBook.book}
          fileBlob={activeBook.blob}
          initialProgress={progressByBook[activeBook.book.id]}
          annotations={annotationsByBook[activeBook.book.id] || []}
          sessions={activeSessions}
          onLoadXRay={(id) => loadXRay(fs, id)}
          onSaveProgress={handleSaveProgress}
          onSetStatus={handleSetStatus}
          onSaveAnnotation={handleSaveAnnotation}
          onRecordSession={handleRecordSession}
          onClose={() => setActiveBook(null)}
        />
      )}
    </div>
  );
}

export default App;
