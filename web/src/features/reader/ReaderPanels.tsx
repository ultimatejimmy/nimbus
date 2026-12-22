import React, { useEffect, useRef, useState } from 'react';
import { Bookmark, Loader2, Search, X } from 'lucide-react';
import { AnnotationRecord } from '../../cloud/types';
import type { ContentsItem } from './contents';
import type { BookSearch, SearchHit } from './useBookSearch';
import type { XRayEntry } from './xray';
import { XRAY_KINDS } from './xray';

const PANEL =
  'pointer-events-auto absolute bottom-0 top-0 flex w-80 max-w-[88vw] flex-col bg-slate-900 text-slate-100 shadow-2xl';

export const XRayCard: React.FC<{ entry: XRayEntry }> = ({ entry }) => (
  <div className="rounded-lg bg-slate-800/60 p-3">
    <p className="text-sm font-semibold">{entry.name}</p>
    {entry.detail && <p className="text-xs text-emerald-400">{entry.detail}</p>}
    {entry.description && <p className="mt-1 whitespace-pre-line text-xs leading-relaxed text-slate-300">{entry.description}</p>}
    {entry.aliases.length > 0 && <p className="mt-1.5 text-xs text-slate-400">Also: {entry.aliases.join(', ')}</p>}
  </div>
);

interface ContentsProps {
  contents: ContentsItem[];
  currentId: number | null;
  bookmarks: AnnotationRecord[];
  xray: XRayEntry[] | null;
  onOpenItem: (item: ContentsItem) => void;
  onOpenBookmark: (bookmark: AnnotationRecord) => void;
  onDeleteBookmark: (bookmark: AnnotationRecord) => void;
}

export const ContentsPanel: React.FC<ContentsProps> = (props) => {
  const { contents, currentId, bookmarks, xray } = props;
  const tabs = [
    contents.length > 0 && (['contents', 'Contents'] as const),
    ['bookmarks', 'Bookmarks'] as const,
    xray && (['xray', 'X-Ray'] as const),
  ].filter(Boolean) as (readonly [string, string])[];
  const [tab, setTab] = useState(tabs[0][0]);
  const currentRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    currentRef.current?.scrollIntoView({ block: 'center' });
  }, [tab]);

  return (
    <aside className={`${PANEL} left-0 border-r border-slate-700/60`}>
      <div role="tablist" className="flex gap-1 border-b border-slate-700/60 p-2">
        {tabs.map(([id, label]) => (
          <button
            key={id}
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            className={`flex-1 rounded-lg px-2 py-1.5 text-xs font-medium ${
              tab === id ? 'bg-emerald-500/20 text-emerald-300' : 'text-slate-300 hover:bg-slate-800'
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="flex-1 overflow-y-auto p-3">
        {tab === 'contents' && (
          <ul className="space-y-0.5">
            {contents.map((item, i) => (
              <li key={i}>
                <button
                  ref={item.id === currentId ? currentRef : undefined}
                  aria-current={item.id === currentId ? 'location' : undefined}
                  onClick={() => props.onOpenItem(item)}
                  style={{ paddingLeft: 8 + Math.min(item.depth, 5) * 14 }}
                  className={`w-full rounded py-1.5 pr-2 text-left text-xs hover:bg-slate-800 ${
                    item.id === currentId ? 'bg-emerald-500/15 font-semibold text-emerald-300' : ''
                  }`}
                >
                  {item.label || 'Untitled'}
                </button>
              </li>
            ))}
          </ul>
        )}

        {tab === 'bookmarks' &&
          (bookmarks.length === 0 ? (
            <p className="text-xs text-slate-400">Use the bookmark button at the top to mark a page.</p>
          ) : (
            <ul className="space-y-1">
              {bookmarks.map((b) => (
                <li key={b.id} className="flex items-start gap-1">
                  <button onClick={() => props.onOpenBookmark(b)} className="flex-1 rounded p-2 text-left text-xs hover:bg-slate-800">
                    <span className="flex items-center gap-1.5 text-slate-400">
                      <Bookmark className="h-3 w-3 shrink-0" />
                      <span className="line-clamp-1">
                        {b.chapter ? `${b.chapter} · ` : ''}
                        {((b.percent || 0) * 100).toFixed(0)}%
                      </span>
                    </span>
                    {(b.note || b.text) && <span className="mt-0.5 line-clamp-2">{b.note || b.text}</span>}
                  </button>
                  <button
                    onClick={() => props.onDeleteBookmark(b)}
                    className="rounded p-2 text-slate-400 hover:bg-slate-800 hover:text-rose-400"
                    title="Remove bookmark"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          ))}

        {tab === 'xray' && xray && (
          <div className="space-y-4">
            <p className="text-xs text-slate-400">Shows only what X-Ray knows up to this page.</p>
            {XRAY_KINDS.map(([kind, label]) => {
              const entries = xray.filter((e) => e.kind === kind);
              if (entries.length === 0) return null;
              return (
                <section key={kind}>
                  <h4 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">{label}</h4>
                  <div className="space-y-2">
                    {entries.map((e) => (
                      <XRayCard key={e.name} entry={e} />
                    ))}
                  </div>
                </section>
              );
            })}
          </div>
        )}
      </div>
    </aside>
  );
};

export const SearchPanel: React.FC<{ search: BookSearch; onOpen: (hit: SearchHit) => void }> = ({ search, onOpen }) => (
  <aside className={`${PANEL} right-0 border-l border-slate-700/60`}>
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void search.search();
      }}
      className="flex items-center gap-1 border-b border-slate-700/60 p-2"
    >
      <input
        autoFocus={!search.searched}
        type="search"
        enterKeyHint="search"
        value={search.query}
        onChange={(e) => search.setQuery(e.target.value)}
        placeholder="Search in this book"
        className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-base focus:border-emerald-500 focus:outline-none sm:text-sm"
      />
      <button type="submit" className="rounded-lg p-2 hover:bg-slate-800" title="Search">
        <Search className="h-4 w-4" />
      </button>
      {search.searched && (
        <button type="button" onClick={search.clear} className="rounded-lg p-2 hover:bg-slate-800" title="Clear search">
          <X className="h-4 w-4" />
        </button>
      )}
    </form>
    <div className="flex-1 overflow-y-auto p-3">
      {search.searched && (
        <p className="mb-2 flex items-center gap-1.5 text-xs text-slate-400" role="status">
          {search.progress != null && <Loader2 className="h-3 w-3 animate-spin" />}
          {search.full ? `First ${search.hits.length} results` : `${search.hits.length} result${search.hits.length === 1 ? '' : 's'}`}
          {search.progress != null && ` · ${Math.round(search.progress * 100)}% searched`}
        </p>
      )}
      <ul className="space-y-1">
        {search.hits.map((hit, i) => (
          <li key={i}>
            {hit.label && hit.label !== search.hits[i - 1]?.label && (
              <p className="mb-1 mt-3 text-[11px] font-semibold uppercase tracking-wider text-slate-400">{hit.label}</p>
            )}
            <button onClick={() => onOpen(hit)} className="w-full rounded p-2 text-left text-xs hover:bg-slate-800">
              {hit.pre}
              <mark className="rounded bg-emerald-500/30 text-emerald-200">{hit.match}</mark>
              {hit.post}
            </button>
          </li>
        ))}
      </ul>
    </div>
  </aside>
);
