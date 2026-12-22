import React, { useMemo, useRef, useState } from 'react';
import {
  BookMarked,
  BookOpen,
  CheckCircle2,
  CheckSquare,
  ChevronRight,
  CloudDownload,
  FolderInput,
  FolderPlus,
  GitMerge,
  HardDrive,
  Image,
  Pencil,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import { BookCatalogEntry, ProgressRecord } from '../../cloud/types';
import { findDuplicateGroups } from '../../sync/syncEngine';
import { allFolders, baseName, LibraryItem, listFolder, parentDir, pasteBlocker } from '../../sync/folders';
import {
  cardButton,
  ConflictDialog,
  describeItems,
  FolderCard,
  Modal,
  NameDialog,
  PasteBar,
  primaryButton,
  secondaryButton,
  SelectMark,
} from './FolderParts';
import { PICKABLE_STATUSES, ReadingStatus } from '../../sync/readingStatus';
import { LibraryFolders } from './useLibraryFolders';

type FilterTab = 'all' | 'reading' | 'unread' | 'finished' | 'offline';

const itemKey = (item: LibraryItem) => (item.kind === 'folder' ? `f:${item.path}` : `b:${item.id}`);

interface Props {
  /** Set once there is more than one account, so destructive actions can say which. */
  accountName?: string;
  /** Which cloud this is, as a quiet link by the heading. Only given once there is more than one. */
  accountSwitcher?: React.ReactNode;
  books: BookCatalogEntry[];
  progressByBook: Record<string, ProgressRecord>;
  offlineBookIds: Set<string>;
  coverUrls: Record<string, string>;
  onOpenBook: (book: BookCatalogEntry) => void;
  onSetStatus: (bookIds: string[], status: ReadingStatus) => void;
  /** One book opens in the editor, several can be changed together. */
  onEditBooks: (books: BookCatalogEntry[]) => void;
  onFindCover: (book: BookCatalogEntry) => void;
  onDownloadOffline: (book: BookCatalogEntry) => Promise<void>;
  onRemoveOffline: (book: BookCatalogEntry) => Promise<void>;
  onDeleteFromCloud: (book: BookCatalogEntry) => Promise<void>;
  onMergeDuplicates: (groups: BookCatalogEntry[][], preferredKeepIds?: Record<string, string>) => Promise<void>;
  onUploadFiles: (files: FileList, relativeDir: string) => Promise<void>;
  /** Opens Import Books from Your Cloud; missing where importing is not offered (Google Drive). */
  onImport?: () => void;
  folders: LibraryFolders;
}

export const LibraryView: React.FC<Props> = ({
  accountName,
  accountSwitcher,
  books,
  progressByBook,
  offlineBookIds,
  coverUrls,
  onOpenBook,
  onSetStatus,
  onEditBooks,
  onFindCover,
  onDownloadOffline,
  onRemoveOffline,
  onDeleteFromCloud,
  onMergeDuplicates,
  onUploadFiles,
  onImport,
  folders,
}) => {
  const [filter, setFilter] = useState<FilterTab>('all');
  const [query, setQuery] = useState('');
  const [statusMenu, setStatusMenu] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmDeleteBook, setConfirmDeleteBook] = useState<BookCatalogEntry | null>(null);
  const [deletingCloud, setDeletingCloud] = useState(false);
  const [confirmMergeOpen, setConfirmMergeOpen] = useState(false);
  const [selectedMergeKeys, setSelectedMergeKeys] = useState<Set<string>>(new Set());
  const [mergingDuplicates, setMergingDuplicates] = useState(false);
  const [manualMergeMode, setManualMergeMode] = useState(false);
  const [manualSelectedIds, setManualSelectedIds] = useState<Set<string>>(new Set());
  const [manualKeepId, setManualKeepId] = useState<string>('');
  const [confirmManualMergeOpen, setConfirmManualMergeOpen] = useState(false);
  const [selection, setSelection] = useState<Map<string, LibraryItem> | null>(null);
  const [newFolderParent, setNewFolderParent] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<LibraryItem[] | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const { dir } = folders;
  // Searching or filtering looks through the whole library; otherwise one folder is shown.
  const folderView = !query.trim() && filter === 'all';
  const selecting = selection !== null;

  const openFolder = (path: string) => {
    // A selection covers one folder level, so leaving the folder ends it.
    setSelection(null);
    setQuery('');
    folders.setDir(path);
  };
  const toggleSelected = (item: LibraryItem) => {
    setSelection((prev) => {
      const next = new Map(prev || []);
      if (next.has(itemKey(item))) next.delete(itemKey(item));
      else next.set(itemKey(item), item);
      return next;
    });
  };
  const askDelete = (items: LibraryItem[]) => {
    // Nothing leaves the cloud when only empty folders are chosen.
    if (folders.idsForDelete(items).length === 0) {
      folders.remove(items);
      setSelection(null);
    } else setDeleting(items);
  };

  const duplicateGroups = useMemo(() => findDuplicateGroups(books), [books]);
  const manualSelectedBooks = useMemo(
    () => books.filter((b) => !b.deleted && manualSelectedIds.has(b.id)),
    [books, manualSelectedIds],
  );

  const toggleManualSelect = (bookId: string) => {
    setManualSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(bookId)) next.delete(bookId);
      else next.add(bookId);
      return next;
    });
  };

  const openManualMergeConfirm = () => {
    if (manualSelectedBooks.length < 2) return;
    const best = [...manualSelectedBooks].sort((a, b) => {
      const aCal = String(a.cover_etag || '').startsWith('v2_cal_') ? 1 : 0;
      const bCal = String(b.cover_etag || '').startsWith('v2_cal_') ? 1 : 0;
      if (aCal !== bCal) return bCal - aCal;
      const aCov = a.has_cover ? 1 : 0;
      const bCov = b.has_cover ? 1 : 0;
      return bCov - aCov;
    })[0];
    setManualKeepId(best.id);
    setConfirmManualMergeOpen(true);
  };

  const openMergeModal = () => {
    setSelectedMergeKeys(new Set(duplicateGroups.map((g) => g[0].id)));
    setConfirmMergeOpen(true);
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const pool = folderView ? listFolder(books, dir).books : books;
    return pool
      .filter((b) => {
        if (b.deleted) return false;
        const prog = progressByBook[b.id];
        const status = prog?.status || 'unread';
        if (filter === 'reading' && status !== 'reading') return false;
        if (filter === 'unread' && status !== 'unread') return false;
        if (filter === 'finished' && status !== 'finished') return false;
        if (filter === 'offline' && !offlineBookIds.has(b.id)) return false;
        if (!q) return true;
        const authors = Array.isArray(b.authors) ? b.authors : [];
        const tags = Array.isArray(b.tags) ? b.tags : [];
        const hay = `${b.title || ''} ${authors.join(' ')} ${b.series || ''} ${tags.join(' ')}`.toLowerCase();
        return hay.includes(q);
      })
      .sort((a, b) => {
        const ta = progressByBook[a.id]?.updated_at || 0;
        const tb = progressByBook[b.id]?.updated_at || 0;
        if (ta !== tb) return tb - ta;
        return (a.title || '').localeCompare(b.title || '');
      });
  }, [books, progressByBook, offlineBookIds, filter, query, dir, folderView]);

  const shownFolders = useMemo(() => {
    const here = listFolder(books, dir, folders.emptyFolders).folders;
    if (folderView) return here;
    const q = query.trim().toLowerCase();
    if (!q || filter !== 'all') return [];
    return here.filter((f) => f.name.toLowerCase().includes(q));
  }, [books, dir, folders.emptyFolders, folderView, query, filter]);

  const selected = selection ? Array.from(selection.values()) : [];
  const selectedBookIds = selected.flatMap((i) => (i.kind === 'book' ? [i.id] : []));
  const deleteIds = deleting ? folders.idsForDelete(deleting) : [];
  const crumbs: string[] = [];
  for (let p = dir; p; p = parentDir(p)) crumbs.unshift(p);
  const dirIsGone = dir !== '' && !allFolders(books, folders.emptyFolders).has(dir);

  return (
    <div
      className="space-y-6"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        if (e.dataTransfer.files?.length) onUploadFiles(e.dataTransfer.files, folderView ? dir : '');
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-semibold tracking-tight">Cloud Library</h2>
          <p className="flex flex-wrap items-center gap-x-1.5 text-sm text-slate-500 dark:text-slate-400">
            {accountSwitcher}
            {accountSwitcher && <span aria-hidden="true">&middot;</span>}
            <span>
              {books.length} book{books.length === 1 ? '' : 's'} synced across your cloud storage
            </span>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {selecting ? null : manualMergeMode ? (
            <>
              <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
                {manualSelectedIds.size} selected
              </span>
              <button
                disabled={manualSelectedIds.size < 2}
                onClick={openManualMergeConfirm}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-sm font-semibold text-white transition hover:bg-emerald-50 disabled:opacity-50"
              >
                <GitMerge className="h-4 w-4" />
                Merge Selected ({manualSelectedIds.size})
              </button>
              <button
                onClick={() => {
                  setManualMergeMode(false);
                  setManualSelectedIds(new Set());
                }}
                className="rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                Cancel
              </button>
            </>
          ) : (
            <>
              {duplicateGroups.length > 0 && (
                <button
                  onClick={openMergeModal}
                  className="inline-flex items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3.5 py-2 text-sm font-semibold text-amber-800 transition hover:bg-amber-100 dark:border-amber-700/60 dark:bg-amber-950/50 dark:text-amber-300 dark:hover:bg-amber-900/60"
                >
                  <GitMerge className="h-4 w-4" />
                  Merge {duplicateGroups.length} Duplicate{duplicateGroups.length === 1 ? '' : 's'}
                </button>
              )}
              {books.length >= 2 && (
                <button
                  onClick={() => {
                    setManualSelectedIds(new Set());
                    setManualMergeMode(true);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <GitMerge className="h-4 w-4" />
                  Select to Merge
                </button>
              )}
            </>
          )}
          {!selecting && !manualMergeMode && (
            <>
              {folderView && (
                <button onClick={() => setNewFolderParent(dir)} className={secondaryButton}>
                  <FolderPlus className="h-4 w-4" />
                  New Folder
                </button>
              )}
              {(books.length > 0 || shownFolders.length > 0) && (
                <button onClick={() => setSelection(new Map())} className={secondaryButton}>
                  <CheckSquare className="h-4 w-4" />
                  Select
                </button>
              )}
            </>
          )}
          <input
            ref={fileRef}
            type="file"
            multiple
            accept=".epub,.pdf,.cbz,.mobi,.azw3,.fb2"
            className="hidden"
            onChange={(e) => {
              if (e.target.files?.length) onUploadFiles(e.target.files, folderView ? dir : '');
              e.target.value = '';
            }}
          />
          {onImport && (
            <button onClick={onImport} className={secondaryButton} title="Copy books that are already in your cloud storage into Nimbus">
              <FolderInput className="h-4 w-4" />
              Import from Cloud
            </button>
          )}
          <button
            onClick={() => fileRef.current?.click()}
            className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-emerald-500 dark:bg-button dark:text-on-button dark:hover:bg-button dark:hover:brightness-110"
          >
            <Upload className="h-4 w-4" />
            Upload Book
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search title, author, series, or tag..."
            className="w-full rounded-lg border border-slate-200 bg-white py-2 pl-9 pr-3 text-sm text-slate-900 placeholder-slate-400 focus:border-emerald-500 focus:outline-none dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100 dark:placeholder-slate-500"
          />
        </div>
        <div className="flex flex-wrap gap-1.5 rounded-lg border border-slate-200 bg-white p-1 dark:border-slate-800 dark:bg-slate-900">
          {(
            [
              ['all', 'All'],
              ['reading', 'Reading'],
              ['unread', 'Unread'],
              ['finished', 'Finished'],
              ['offline', 'Offline'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              onClick={() => setFilter(id)}
              className={`rounded-md px-3 py-1 text-xs font-medium transition ${
                filter === id
                  ? 'bg-emerald-600 text-white dark:bg-button dark:text-on-button'
                  : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {folderView && dir && (
        <nav aria-label="Folder path" className="flex flex-wrap items-center gap-1 text-sm">
          <button onClick={() => openFolder('')} className="font-medium text-emerald-600 hover:underline dark:text-emerald-400">
            Library
          </button>
          {crumbs.map((path) => (
            <React.Fragment key={path}>
              <ChevronRight className="h-4 w-4 text-slate-400" />
              {path === dir ? (
                <span className="font-medium">{baseName(path)}</span>
              ) : (
                <button onClick={() => openFolder(path)} className="text-emerald-600 hover:underline dark:text-emerald-400">
                  {baseName(path)}
                </button>
              )}
            </React.Fragment>
          ))}
        </nav>
      )}

      {folders.notice && (
        <div
          role="status"
          className={`flex items-center justify-between rounded-lg border px-4 py-2.5 text-sm ${
            folders.notice.isError
              ? 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300'
              : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
          }`}
        >
          <span>{folders.notice.text}</span>
          <button onClick={folders.dismissNotice} className="ml-4 text-xs underline">
            Dismiss
          </button>
        </div>
      )}

      {filtered.length === 0 && shownFolders.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white/60 p-16 text-center text-slate-500 dark:border-slate-800 dark:bg-slate-900/40 dark:text-slate-400">
          <BookOpen className="mx-auto mb-3 h-10 w-10 text-slate-400 dark:text-slate-600" />
          <p className="font-medium text-slate-700 dark:text-slate-300">
            {folderView && dir ? 'This folder is empty' : books.length === 0 ? 'No books yet' : 'No books match your filter'}
          </p>
          <p className="mt-1 text-xs">
            {folderView && dir
              ? dirIsGone
                ? 'Folders appear on your devices only while they hold books.'
                : 'Move books here, or drag & drop a book here to upload it.'
              : 'Drag & drop an EPUB, PDF, or CBZ here to upload to Nimbus Cloud.'}
          </p>
          {books.length === 0 && onImport && (
            <div className="mt-5 space-y-2">
              <p className="text-xs">Already have books in your cloud storage, such as a Calibre library?</p>
              <button onClick={onImport} className={`${secondaryButton} mx-auto`}>
                <FolderInput className="h-4 w-4" />
                Import from Cloud
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
          {shownFolders.map((folder) => {
            const item: LibraryItem = { kind: 'folder', path: folder.path };
            return (
              <FolderCard
                key={folder.path}
                folder={folder}
                coverUrls={coverUrls}
                selecting={selecting}
                selected={!!selection?.has(itemKey(item))}
                busy={folders.busy || manualMergeMode}
                canPaste={!!folders.clipboard && pasteBlocker(folders.clipboard.items, books, folder.path) === null}
                onOpen={() => (selecting ? toggleSelected(item) : openFolder(folder.path))}
                onPaste={() => folders.paste(folder.path)}
                onCut={() => folders.cut([item])}
                onRename={() => setRenaming(folder.path)}
                onDelete={() => askDelete([item])}
              />
            );
          })}
          {filtered.map((book) => {
            const prog = progressByBook[book.id];
            const pct = prog ? Math.round((prog.percent || 0) * 100) : 0;
            const isOffline = offlineBookIds.has(book.id);
            const cover = coverUrls[book.id];
            const isManualSelected = manualMergeMode && manualSelectedIds.has(book.id);
            const item: LibraryItem = { kind: 'book', id: book.id };
            const isSelected = !!selection?.has(itemKey(item));
            const open = () => (selecting ? toggleSelected(item) : onOpenBook(book));

            return (
              <div
                key={book.id}
                className={`group flex flex-col overflow-hidden rounded-xl border bg-white transition dark:bg-slate-900/70 ${
                  isManualSelected || isSelected
                    ? 'border-emerald-500 ring-2 ring-emerald-500/70 dark:border-emerald-400'
                    : 'border-slate-200 hover:border-slate-300 dark:border-slate-800 dark:hover:border-slate-700'
                }`}
              >
                <div
                  onClick={() => (manualMergeMode ? toggleManualSelect(book.id) : open())}
                  className="relative aspect-[2/3] cursor-pointer overflow-hidden bg-slate-100 dark:bg-slate-800"
                >
                  {(manualMergeMode || selecting) && <SelectMark selected={isManualSelected || isSelected} />}
                  {cover ? (
                    <img src={cover} alt={book.title} className="h-full w-full object-cover transition group-hover:scale-105" />
                  ) : (
                    <div className="flex h-full flex-col items-center justify-center p-4 text-center">
                      <BookOpen className="mb-2 h-8 w-8 text-slate-400 dark:text-slate-500" />
                      <span className="line-clamp-3 text-xs font-medium text-slate-600 dark:text-slate-300">{book.title}</span>
                    </div>
                  )}
                  <span className="absolute right-2 top-2 rounded bg-slate-900/80 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-slate-100 dark:bg-slate-950/80 dark:text-slate-200">
                    {book.format}
                  </span>
                  {isOffline && (
                    <span className="absolute left-2 top-2 rounded bg-emerald-500/90 p-1 text-slate-950" title="Cached offline">
                      <HardDrive className="h-3 w-3" />
                    </span>
                  )}
                  {!selecting && !manualMergeMode && (
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        onFindCover(book);
                      }}
                      className={`absolute bottom-3 left-1/2 inline-flex -translate-x-1/2 items-center gap-1.5 whitespace-nowrap rounded-full bg-slate-900/85 px-3 py-1.5 text-xs font-medium text-white shadow transition hover:bg-slate-900 focus-visible:opacity-100 ${
                        cover ? 'opacity-0 group-hover:opacity-100 [@media(hover:none)]:hidden' : ''
                      }`}
                    >
                      <Image className="h-3.5 w-3.5" /> Find Cover
                    </button>
                  )}
                  {pct > 0 && (
                    <div className="absolute inset-x-0 bottom-0 h-1.5 bg-slate-200/80 dark:bg-slate-950/80">
                      <div className="h-full bg-emerald-500 dark:bg-emerald-400" style={{ width: `${pct}%` }} />
                    </div>
                  )}
                </div>

                <div className="flex flex-1 flex-col justify-between p-3">
                  <div>
                    <h3
                      onClick={open}
                      className="line-clamp-2 cursor-pointer text-sm font-medium text-slate-900 hover:text-emerald-600 dark:text-slate-100 dark:hover:text-emerald-400"
                    >
                      {book.title}
                    </h3>
                    <p className="mt-0.5 line-clamp-1 text-xs text-slate-500 dark:text-slate-400">
                      {(Array.isArray(book.authors) ? book.authors : []).join(', ')}
                    </p>
                  </div>

                  <div className="mt-3 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                    <span className="inline-flex items-center gap-1">
                      {prog?.status === 'finished' ? (
                        <>
                          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500 dark:text-emerald-400" /> Done
                        </>
                      ) : (
                        `${pct}%`
                      )}
                    </span>
                    <div className={`flex items-center gap-1 ${selecting ? 'invisible' : ''}`}>
                      <button
                        disabled={manualMergeMode}
                        onClick={() => onEditBooks([book])}
                        className={cardButton}
                        title="Edit Details"
                        aria-label={`Edit details of ${book.title}`}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        disabled={folders.busy || manualMergeMode}
                        onClick={() => folders.cut([item])}
                        className={cardButton}
                        title="Move"
                      >
                        <FolderInput className="h-3.5 w-3.5" />
                      </button>
                      <button
                        disabled={busyId === book.id}
                        onClick={async () => {
                          setBusyId(book.id);
                          try {
                            if (isOffline) await onRemoveOffline(book);
                            else await onDownloadOffline(book);
                          } finally {
                            setBusyId(null);
                          }
                        }}
                        className="rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                        title={isOffline ? 'Remove offline copy' : 'Download for offline reading'}
                      >
                        {isOffline ? <HardDrive className="h-3.5 w-3.5 text-emerald-500 dark:text-emerald-400" /> : <CloudDownload className="h-3.5 w-3.5" />}
                      </button>
                      <button
                        disabled={busyId === book.id}
                        onClick={() => setConfirmDeleteBook(book)}
                        className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:text-slate-500 dark:hover:bg-rose-950/60 dark:hover:text-rose-400"
                        title="Delete from cloud"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {selecting && (
        <div className="sticky bottom-3 z-20 flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white p-3 shadow-lg dark:border-slate-700 dark:bg-slate-900">
          <span className="mr-auto text-sm font-semibold">{selected.length} selected</span>
          <button
            onClick={() => {
              const everything: LibraryItem[] = [
                ...shownFolders.map((f): LibraryItem => ({ kind: 'folder', path: f.path })),
                ...filtered.map((b): LibraryItem => ({ kind: 'book', id: b.id })),
              ];
              setSelection(new Map(everything.map((i) => [itemKey(i), i])));
            }}
            className={secondaryButton}
          >
            Select all
          </button>
          <div className="relative">
            <button
              disabled={selectedBookIds.length === 0}
              onClick={() => setStatusMenu((o) => !o)}
              className={secondaryButton}
            >
              <BookMarked className="h-4 w-4" />
              Set status
            </button>
            {statusMenu && (
              <div className="absolute bottom-full right-0 mb-2 w-36 rounded-lg border border-slate-200 bg-white py-1 shadow-lg dark:border-slate-700 dark:bg-slate-900">
                {PICKABLE_STATUSES.map((st) => (
                  <button
                    key={st.id}
                    onClick={() => {
                      onSetStatus(selectedBookIds, st.id);
                      setStatusMenu(false);
                      setSelection(null);
                    }}
                    className="block w-full px-3 py-1.5 text-left text-sm hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    {st.label}
                  </button>
                ))}
              </div>
            )}
          </div>
          <button
            disabled={selectedBookIds.length === 0}
            onClick={() => {
              onEditBooks(books.filter((b) => selectedBookIds.includes(b.id)));
              setSelection(null);
            }}
            className={secondaryButton}
          >
            <Pencil className="h-4 w-4" />
            Edit
          </button>
          <button
            disabled={folders.busy || selected.length === 0}
            onClick={() => {
              folders.cut(selected);
              setSelection(null);
            }}
            className={secondaryButton}
          >
            <FolderInput className="h-4 w-4" />
            Move
          </button>
          <button
            disabled={folders.busy || selected.length === 0}
            onClick={() => askDelete(selected)}
            className={secondaryButton}
          >
            <Trash2 className="h-4 w-4" />
            Delete
          </button>
          <button onClick={() => setSelection(null)} className={primaryButton}>
            Done
          </button>
        </div>
      )}

      {!selecting && !manualMergeMode && folderView && <PasteBar folders={folders} books={books} />}

      {folders.pendingConflict && (
        <ConflictDialog
          key={folders.pendingConflict.conflict.incoming?.id || folders.pendingConflict.conflict.name}
          pending={folders.pendingConflict}
          progressByBook={progressByBook}
        />
      )}

      {newFolderParent !== null && (
        <NameDialog
          title="New folder"
          initial=""
          okText="Create"
          onCancel={() => setNewFolderParent(null)}
          onSubmit={(name) => {
            const error = folders.newFolder(newFolderParent, name);
            if (!error) setNewFolderParent(null);
            return error;
          }}
        />
      )}

      {renaming !== null && (
        <NameDialog
          title="Rename folder"
          initial={baseName(renaming)}
          okText="Rename"
          onCancel={() => setRenaming(null)}
          onSubmit={(name) => {
            const error = folders.renameError(renaming, name);
            if (!error) {
              folders.rename(renaming, name);
              setRenaming(null);
            }
            return error;
          }}
        />
      )}

      {deleting && (
        <Modal title={accountName ? `Delete from ${accountName}` : 'Delete from Cloud'}>
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
            Permanently delete{' '}
            {describeItems(
              deleting.filter((i) => i.kind === 'folder').length,
              deleting.filter((i) => i.kind === 'book').length,
            )}{' '}
            ({deleteIds.length} book(s) in total) from Nimbus Cloud? Local copies will stay on your devices.
          </p>
          <div className="mt-6 flex justify-end gap-3">
            <button onClick={() => setDeleting(null)} className={secondaryButton}>
              Cancel
            </button>
            <button
              onClick={() => {
                folders.remove(deleting);
                setDeleting(null);
                setSelection(null);
              }}
              className="rounded-lg bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-500"
            >
              Delete
            </button>
          </div>
        </Modal>
      )}

      {confirmDeleteBook && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900">
            <h3 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
              {accountName ? `Delete from ${accountName}` : 'Delete from Cloud'}
            </h3>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
              Delete <span className="font-medium text-slate-900 dark:text-slate-200">{confirmDeleteBook.title}</span> from Nimbus Cloud? This will remove it from your cloud storage and synced devices.
            </p>
            <div className="mt-6 flex justify-end gap-3">
              <button
                disabled={deletingCloud}
                onClick={() => setConfirmDeleteBook(null)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                disabled={deletingCloud}
                onClick={async () => {
                  setDeletingCloud(true);
                  try {
                    await onDeleteFromCloud(confirmDeleteBook);
                    setConfirmDeleteBook(null);
                  } finally {
                    setDeletingCloud(false);
                  }
                }}
                className="rounded-lg bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
              >
                {deletingCloud ? 'Deleting...' : 'Delete'}
              </button>
            </div>
          </div>
        </div>
      )}

      {confirmMergeOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm">
          <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
                Merge Duplicate Books
              </h3>
              <button
                type="button"
                disabled={mergingDuplicates}
                onClick={() => {
                  if (selectedMergeKeys.size === duplicateGroups.length) {
                    setSelectedMergeKeys(new Set());
                  } else {
                    setSelectedMergeKeys(new Set(duplicateGroups.map((g) => g[0].id)));
                  }
                }}
                className="text-xs font-medium text-emerald-600 hover:underline disabled:opacity-50 dark:text-emerald-400"
              >
                {selectedMergeKeys.size === duplicateGroups.length ? 'Deselect All' : 'Select All'}
              </button>
            </div>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
              Select which duplicate groups to merge. Merging keeps the best cover/metadata and combines reading progress, highlights, and stats onto one entry:
            </p>
            <div className="mt-3 max-h-60 space-y-1.5 overflow-y-auto rounded-lg border border-slate-200 bg-slate-50 p-2.5 dark:border-slate-800 dark:bg-slate-950">
              {duplicateGroups.map((g) => {
                const key = g[0].id;
                const checked = selectedMergeKeys.has(key);
                const authors = Array.isArray(g[0].authors) ? g[0].authors.join(', ') : '';
                const copyDetails = g
                  .map((item) => {
                    const pct = Math.round((progressByBook[item.id]?.percent || 0) * 100);
                    const tag = item.metadata_source === 'calibre' ? 'Calibre' : item.format?.toUpperCase() || 'Book';
                    return `${tag} ${pct}%`;
                  })
                  .join(' · ');
                return (
                  <label
                    key={key}
                    className="flex cursor-pointer items-start gap-2.5 rounded-md p-1.5 hover:bg-slate-100 dark:hover:bg-slate-900"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={mergingDuplicates}
                      onChange={() => {
                        setSelectedMergeKeys((prev) => {
                          const next = new Set(prev);
                          if (next.has(key)) next.delete(key);
                          else next.add(key);
                          return next;
                        });
                      }}
                      className="mt-0.5 h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 dark:border-slate-700 dark:bg-slate-800"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs font-medium text-slate-900 dark:text-slate-100">
                        {g[0].title} <span className="font-normal text-slate-500">({g.length} copies)</span>
                      </div>
                      <div className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                        {authors ? `${authors} · ` : ''}
                        {copyDetails}
                      </div>
                    </div>
                  </label>
                );
              })}
            </div>
            <div className="mt-6 flex justify-end gap-3">
              <button
                disabled={mergingDuplicates}
                onClick={() => setConfirmMergeOpen(false)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                disabled={mergingDuplicates || selectedMergeKeys.size === 0}
                onClick={async () => {
                  const chosen = duplicateGroups.filter((g) => selectedMergeKeys.has(g[0].id));
                  if (chosen.length === 0) return;
                  setMergingDuplicates(true);
                  try {
                    await onMergeDuplicates(chosen);
                    setConfirmMergeOpen(false);
                  } finally {
                    setMergingDuplicates(false);
                  }
                }}
                className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
              >
                {mergingDuplicates
                  ? 'Merging...'
                  : `Merge Selected (${selectedMergeKeys.size})`}
              </button>
            </div>
          </div>
        </div>
      )}

      {confirmManualMergeOpen && manualSelectedBooks.length >= 2 && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm">
          <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900">
            <h3 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
              Merge {manualSelectedBooks.length} Selected Books
            </h3>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
              Choose which copy to keep as the primary cover & metadata. Progress, highlights, and reading stats from all selected copies will be combined onto it:
            </p>
            <div className="mt-3 max-h-64 space-y-2 overflow-y-auto rounded-lg border border-slate-200 bg-slate-50 p-2.5 dark:border-slate-800 dark:bg-slate-950">
              {manualSelectedBooks.map((item) => {
                const pct = Math.round((progressByBook[item.id]?.percent || 0) * 100);
                const authors = Array.isArray(item.authors) ? item.authors.join(', ') : String((item as any).authors || '');
                const cover = coverUrls[item.id];
                const isKeep = manualKeepId === item.id;
                return (
                  <label
                    key={item.id}
                    className={`flex cursor-pointer items-center gap-3 rounded-lg border p-2 transition ${
                      isKeep
                        ? 'border-emerald-500 bg-emerald-50/70 dark:border-emerald-500/70 dark:bg-emerald-950/30'
                        : 'border-transparent hover:bg-slate-100 dark:hover:bg-slate-900'
                    }`}
                  >
                    <input
                      type="radio"
                      name="manualKeepId"
                      checked={isKeep}
                      disabled={mergingDuplicates}
                      onChange={() => setManualKeepId(item.id)}
                      className="h-4 w-4 text-emerald-600 focus:ring-emerald-500"
                    />
                    {cover ? (
                      <img src={cover} alt={item.title} className="h-12 w-8 rounded object-cover" />
                    ) : (
                      <div className="flex h-12 w-8 items-center justify-center rounded bg-slate-200 dark:bg-slate-800">
                        <BookOpen className="h-4 w-4 text-slate-400" />
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs font-medium text-slate-900 dark:text-slate-100">
                        {item.title}
                      </div>
                      <div className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                        {authors ? `${authors} · ` : ''}
                        {item.metadata_source === 'calibre' ? 'Calibre' : item.format?.toUpperCase() || 'Book'} · {pct}%
                      </div>
                    </div>
                    {isKeep && (
                      <span className="rounded bg-emerald-600 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                        Keep
                      </span>
                    )}
                  </label>
                );
              })}
            </div>
            <div className="mt-6 flex justify-end gap-3">
              <button
                disabled={mergingDuplicates}
                onClick={() => setConfirmManualMergeOpen(false)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                disabled={mergingDuplicates || !manualKeepId}
                onClick={async () => {
                  setMergingDuplicates(true);
                  try {
                    await onMergeDuplicates([manualSelectedBooks], {
                      [manualSelectedBooks[0].id]: manualKeepId,
                    });
                    setConfirmManualMergeOpen(false);
                    setManualMergeMode(false);
                    setManualSelectedIds(new Set());
                  } finally {
                    setMergingDuplicates(false);
                  }
                }}
                className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
              >
                {mergingDuplicates ? 'Merging...' : 'Merge Books'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
