import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronLeft, ChevronRight, Download, Headphones, Loader2, Minus, Pause, Play, Plus, SkipBack, SkipForward, Trash2, Undo2, X } from 'lucide-react';
import type { useReadAloud } from './useReadAloud';
import { KITTEN_SIZES, KITTEN_VOICES, KittenSize, kittenVoice, parseKitten } from './kitten/kitten';
import { cleanRate, MIN_RATE, voiceLabel, voiceQuality } from './voices';

interface Props {
  background: string;
  color: string;
  percent: number;
  rtl: boolean;
  /** For books counted in pages: how many there are. */
  pages?: number;
  timeLeft: string;
  labelAt: (fraction: number) => string;
  onSeek: (fraction: number) => void;
  backLabel: string | null;
  onBack: () => void;
  onListen?: () => void;
  onPrev: () => void;
  onNext: () => void;
}

export const ReaderFooter: React.FC<Props> = (props) => {
  // The page only moves on release, so dragging stays smooth.
  const [dragging, setDragging] = useState<number | null>(null);
  const max = props.pages ?? 1000;
  const min = props.pages ? 1 : 0;
  const value = dragging ?? Math.max(min, Math.round(props.percent * max));
  const commit = () => {
    if (dragging == null) return;
    props.onSeek(dragging / max);
    setDragging(null);
  };

  // Phones turn pages by tapping, so the arrows are only for mouse users.
  const button = 'inline-flex h-11 min-w-[2.75rem] shrink-0 items-center justify-center rounded-lg hover:bg-slate-500/15';
  const arrow = `${button} [@media(pointer:coarse)]:hidden`;

  // As tall as the page's own margin at most, so it never covers the text: see BAR_HEIGHT.
  return (
    <footer
      style={{ backgroundColor: props.background, color: props.color }}
      className="pointer-events-auto border-t border-slate-500/20 px-2 py-1 shadow-lg"
    >
      <div className="mx-auto flex h-11 max-w-4xl items-center gap-1">
        <button onClick={props.onPrev} className={arrow} title="Previous Page">
          <ChevronLeft className="h-5 w-5" />
        </button>
        <div className="flex min-w-0 flex-1 flex-col px-2">
          <input
            type="range"
            aria-label="Position in book"
            aria-valuetext={props.labelAt(value / max)}
            dir={props.rtl ? 'rtl' : 'ltr'}
            min={min}
            max={max}
            value={value}
            onChange={(e) => setDragging(Number(e.target.value))}
            onPointerUp={commit}
            onKeyUp={commit}
            onBlur={commit}
            className="h-7 w-full cursor-pointer accent-emerald-500"
          />
          <span className="truncate text-xs leading-4 opacity-70">
            {dragging != null ? (
              props.labelAt(value / max)
            ) : (
              <>
                <span className="min-[480px]:hidden">
                  {(props.percent * 100).toFixed(1)}%{props.timeLeft && ' · '}
                </span>
                {props.timeLeft}
              </>
            )}
          </span>
        </div>
        {props.backLabel && (
          <button onClick={props.onBack} className={`${button} gap-1.5 px-2 text-xs`}>
            <Undo2 className="h-4 w-4" />
            {props.backLabel}
          </button>
        )}
        {props.onListen && (
          <button onClick={props.onListen} className={button} title="Read aloud">
            <Headphones className="h-5 w-5" />
          </button>
        )}
        <button onClick={props.onNext} className={arrow} title="Next Page">
          <ChevronRight className="h-5 w-5" />
        </button>
      </div>
    </footer>
  );
};

const RATES = [0.75, 1, 1.25, 1.5, 2, 2.5];

interface SpeechProps {
  speech: ReturnType<typeof useReadAloud>;
  rate: number;
  voice: string;
  onRate: (rate: number) => void;
  onVoice: (voice: string) => void;
}

export const SpeechBar: React.FC<SpeechProps> = ({ speech, rate, voice, onRate, onVoice }) => {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const shown = cleanRate(rate, speech.maxRate);
  const kitten = speech.kitten;
  const chosen = parseKitten(voice);
  const [viewed, setViewed] = useState<KittenSize | null>(null);
  const size = viewed ?? chosen?.size ?? kitten?.installed[0] ?? 'medium';
  const has = (s: KittenSize) => !!kitten?.installed.includes(s);
  const setRate = (next: number) => onRate(cleanRate(next, speech.maxRate));

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setOpen(false);
    };
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerdown', onDown);
    // Taps in the book land in its frame, which only takes the focus away.
    const onBlur = () => setOpen(false);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('blur', onBlur);
    };
  }, [open]);

  const round = 'inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full hover:bg-slate-800 disabled:opacity-40';
  const option = (uri: string, label: string, note: string) => (
    <button
      key={uri}
      role="radio"
      aria-checked={voice === uri}
      onClick={() => onVoice(uri)}
      className="flex min-h-[2.75rem] w-full items-center gap-2 rounded-lg px-2 text-left text-sm hover:bg-slate-800"
    >
      <Check className={`h-4 w-4 shrink-0 text-emerald-400 ${voice === uri ? '' : 'invisible'}`} />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <span className="shrink-0 text-xs text-slate-400">{note}</span>
    </button>
  );

  return (
    <div ref={root} className="pointer-events-auto mx-auto mb-3 w-fit max-w-[95vw]">
      {open && (
        <div
          role="group"
          aria-label="Speed and voice"
          className="mx-auto mb-2 w-[22rem] max-w-full rounded-2xl border border-slate-700/60 bg-slate-900 p-3 text-slate-100 shadow-2xl"
        >
          <div className="flex items-center justify-between px-1">
            <span className="text-sm font-medium">Speed</span>
            <span className="text-sm tabular-nums">{shown}×</span>
          </div>
          <div className="flex items-center gap-1">
            <button onClick={() => setRate(shown - 0.05)} disabled={shown <= MIN_RATE} className={round} title="Slower">
              <Minus className="h-4 w-4" />
            </button>
            <input
              type="range"
              aria-label="Speed"
              aria-valuetext={`${shown} times`}
              min={MIN_RATE}
              max={speech.maxRate}
              step={0.05}
              value={shown}
              onChange={(e) => setRate(Number(e.target.value))}
              className="h-11 min-w-0 flex-1 cursor-pointer accent-emerald-500"
            />
            <button onClick={() => setRate(shown + 0.05)} disabled={shown >= speech.maxRate} className={round} title="Faster">
              <Plus className="h-4 w-4" />
            </button>
          </div>
          <div className="flex gap-1">
            {RATES.filter((r) => r <= speech.maxRate).map((r) => (
              <button
                key={r}
                onClick={() => setRate(r)}
                aria-pressed={shown === r}
                className={`h-10 flex-1 rounded-lg text-xs tabular-nums ${shown === r ? 'bg-emerald-600' : 'bg-slate-800 hover:bg-slate-700'}`}
              >
                {r}×
              </button>
            ))}
          </div>
          {speech.slow && chosen && (
            <p className="px-1 pt-2 text-xs text-amber-300">
              This device can’t keep up with this voice, so there may be gaps.{chosen.size === 'medium' && ' The small version is quicker.'}
            </p>
          )}
          {speech.problem && <p className="px-1 pt-2 text-xs text-amber-300">{speech.problem}</p>}
          <div className="mt-3 max-h-[42vh] overflow-y-auto overscroll-contain pr-1">
          {kitten && (
            <>
              <div className="px-1 text-sm font-medium">Natural voices</div>
              <p className="px-1 text-xs text-slate-400">Free, in English. Download once, then they work offline and nothing you read leaves this device.</p>
              <div className="mt-2 flex gap-1">
                {(Object.keys(KITTEN_SIZES) as KittenSize[]).map((s) => (
                  <button
                    key={s}
                    aria-pressed={size === s}
                    onClick={() => {
                      setViewed(s);
                      if (chosen && has(s)) onVoice(kittenVoice({ ...chosen, size: s }));
                    }}
                    className={`min-h-[2.75rem] flex-1 rounded-lg px-2 text-xs ${size === s ? 'bg-emerald-600' : 'bg-slate-800 hover:bg-slate-700'}`}
                  >
                    {KITTEN_SIZES[s].label}
                    <span className="block opacity-80">{s === 'small' ? 'Quickest' : 'Better sound'}</span>
                  </button>
                ))}
              </div>
              {has(size) ? (
                <>
                  <div role="radiogroup" aria-label="Natural voice" className="mt-1">
                    {KITTEN_VOICES.map((v) => option(kittenVoice({ size, id: v.id }), v.name, v.id.endsWith('f') ? 'Woman' : 'Man'))}
                  </div>
                  <button
                    onClick={() => void speech.removeVoices(size)}
                    className="flex min-h-[2.75rem] items-center gap-2 rounded-lg px-2 text-xs text-slate-400 hover:bg-slate-800"
                  >
                    <Trash2 className="h-4 w-4" />
                    Remove from this device ({KITTEN_SIZES[size].megabytes} MB)
                  </button>
                </>
              ) : kitten.download ? (
                <div className="mt-2 flex items-center gap-2 px-1 text-xs">
                  <progress aria-label="Download" value={kitten.download.progress} className="h-2 min-w-0 flex-1 accent-emerald-500" />
                  <span className="tabular-nums">{Math.round(kitten.download.progress * 100)}%</span>
                  <button onClick={speech.cancelDownload} className="h-11 rounded-lg px-3 hover:bg-slate-800">
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  onClick={() => {
                    setViewed(size);
                    void speech.downloadVoices(size);
                  }}
                  className="mt-2 flex min-h-[2.75rem] w-full items-center justify-center gap-2 rounded-lg border border-slate-600 text-sm hover:bg-slate-800"
                >
                  <Download className="h-4 w-4" />
                  Download 8 voices ({KITTEN_SIZES[size].megabytes} MB)
                </button>
              )}
            </>
          )}
          {speech.voices.length > 0 && (
            <>
              <div className="mt-3 px-1 text-sm font-medium">{kitten ? 'This device’s voices' : 'Voice'}</div>
              <div role="radiogroup" aria-label="Voice">
                {option('', 'Automatic', '')}
                {speech.voices.map((v) =>
                  option(
                    v.voiceURI,
                    voiceLabel(v),
                    [voiceQuality(v) > 1 && 'Natural', !v.localService && 'Online', v.lang.replace('_', '-')]
                      .filter(Boolean)
                      .join(' · '),
                  ),
                )}
              </div>
              {speech.voices.some((v) => !v.localService) && (
                <p className="px-1 pt-2 text-xs text-slate-400">Online voices send the text being read to the browser's maker.</p>
              )}
            </>
          )}
          </div>
        </div>
      )}
      <div
        role="toolbar"
        aria-label="Read aloud"
        className="mx-auto flex w-fit max-w-full items-center gap-1 rounded-full border border-slate-700/60 bg-slate-900 px-2 py-1 text-slate-100 shadow-2xl"
      >
        <button onClick={() => speech.skip(-1)} className={round} title="Previous sentence">
          <SkipBack className="h-4 w-4" />
        </button>
        <button
          onClick={speech.state === 'playing' ? speech.pause : speech.play}
          className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-emerald-600 hover:bg-emerald-500"
          title={speech.state === 'playing' ? 'Pause' : 'Play'}
        >
          {speech.waiting ? <Loader2 className="h-4 w-4 animate-spin" /> : speech.state === 'playing' ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
        </button>
        <button onClick={() => speech.skip(1)} className={round} title="Next sentence">
          <SkipForward className="h-4 w-4" />
        </button>
        <button
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          className={`h-11 rounded-full px-3 text-xs font-medium tabular-nums ${open ? 'bg-slate-700' : 'hover:bg-slate-800'}`}
          title="Speed and voice"
        >
          {shown}× · Voice
        </button>
        <button onClick={speech.stop} className={round} title="Stop reading aloud">
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
};
