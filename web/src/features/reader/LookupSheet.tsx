import React, { useEffect, useState } from 'react';
import { ExternalLink, Loader2, X } from 'lucide-react';
import { Definition, define } from './dictionary';
import { XRayCard } from './ReaderPanels';
import type { XRayEntry } from './xray';

interface Props {
  term: string;
  language: string;
  xray: XRayEntry[];
  onClose: () => void;
}

/** Longer selections are for translating; no dictionary has them. */
const MAX_WORDS = 4;
const LINK = 'inline-flex items-center gap-1.5 rounded-lg border border-slate-700 px-3 py-1.5 text-xs hover:bg-slate-800';

export const LookupSheet: React.FC<Props> = ({ term, language, xray, onClose }) => {
  // The word only leaves this device when X-Ray has no answer, or the reader asks for more.
  const [wanted, setWanted] = useState(xray.length === 0);
  const [found, setFound] = useState<Definition[] | null>(null);
  const [failed, setFailed] = useState(false);
  const short = term.split(' ').length <= MAX_WORDS;

  useEffect(() => {
    if (!wanted || !short) return;
    const abort = new AbortController();
    define(term, language, abort.signal)
      .then(setFound)
      .catch(() => !abort.signal.aborted && setFailed(true));
    return () => abort.abort();
  }, [wanted, term]);

  const target = navigator.language.split('-')[0] || 'en';
  const translate = `https://translate.google.com/?sl=auto&tl=${encodeURIComponent(target)}&op=translate&text=${encodeURIComponent(term)}`;
  const wikipedia = `https://${language || 'en'}.wikipedia.org/w/index.php?search=${encodeURIComponent(term)}`;

  return (
    <div
      role="dialog"
      aria-label="Look up"
      className="fixed inset-x-0 bottom-0 z-50 mx-auto flex max-h-[60vh] max-w-xl flex-col rounded-t-2xl border border-slate-700/60 bg-slate-900 text-slate-100 shadow-2xl"
    >
      <div className="flex items-center justify-between gap-3 border-b border-slate-700/60 px-4 py-3">
        <h3 className="line-clamp-2 text-base font-semibold">{term}</h3>
        <button onClick={onClose} className="rounded-lg p-1.5 hover:bg-slate-800" title="Close">
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="flex-1 space-y-3 overflow-y-auto p-4">
        {xray.map((e) => (
          <XRayCard key={`${e.kind}:${e.name}`} entry={e} />
        ))}
        {short && !wanted && (
          <button onClick={() => setWanted(true)} className={LINK}>
            Look up in the dictionary
          </button>
        )}
        {short && wanted && !found && !failed && <Loader2 className="h-4 w-4 animate-spin text-slate-400" />}
        {failed && <p className="text-xs text-slate-400">The dictionary could not be reached. Check your connection and try again.</p>}
        {found?.length === 0 && <p className="text-xs text-slate-400">Nothing in the dictionary for this.</p>}
        {found?.map((d, i) => (
          <div key={i}>
            <p className="text-xs italic text-slate-400">
              {d.partOfSpeech}
              {d.language && d.language !== 'English' ? ` · ${d.language}` : ''}
            </p>
            <ol className="ml-4 list-decimal space-y-0.5 text-sm">
              {d.meanings.map((m, n) => (
                <li key={n}>{m}</li>
              ))}
            </ol>
          </div>
        ))}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <a href={translate} target="_blank" rel="noreferrer" className={LINK}>
            Translate <ExternalLink className="h-3 w-3" />
          </a>
          {short && (
            <a href={wikipedia} target="_blank" rel="noreferrer" className={LINK}>
              Wikipedia <ExternalLink className="h-3 w-3" />
            </a>
          )}
          {!!found?.length && <span className="text-[11px] text-slate-500">Definitions from Wiktionary, CC BY-SA</span>}
        </div>
      </div>
    </div>
  );
};
