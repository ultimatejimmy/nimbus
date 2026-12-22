import React, { useState } from 'react';
import { Headphones, Pause, Play, SkipBack, SkipForward, Undo2, X } from 'lucide-react';
import type { useReadAloud } from './useReadAloud';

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

  return (
    <footer
      style={{ backgroundColor: props.background, color: props.color }}
      className="pointer-events-auto border-t border-slate-500/20 px-4 pb-3 pt-2 shadow-lg"
    >
      <div className="mx-auto max-w-3xl">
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
          className="h-6 w-full cursor-pointer accent-emerald-500"
        />
        <div className="flex min-h-[2.75rem] items-center justify-between gap-3 text-xs">
          <span className="line-clamp-2 opacity-70">{dragging != null ? props.labelAt(value / max) : props.timeLeft}</span>
          <div className="flex shrink-0 items-center gap-1">
            {props.backLabel && (
              <button onClick={props.onBack} className="inline-flex items-center gap-1.5 rounded-lg h-11 px-2 hover:bg-slate-500/15">
                <Undo2 className="h-4 w-4" />
                {props.backLabel}
              </button>
            )}
            {props.onListen && (
              <button onClick={props.onListen} className="inline-flex h-11 w-11 items-center justify-center rounded-lg hover:bg-slate-500/15" title="Read aloud">
                <Headphones className="h-5 w-5" />
              </button>
            )}
          </div>
        </div>
      </div>
    </footer>
  );
};

const RATES = [0.75, 1, 1.25, 1.5, 1.75, 2];

interface SpeechProps {
  speech: ReturnType<typeof useReadAloud>;
  rate: number;
  voice: string;
  onRate: (rate: number) => void;
  onVoice: (voice: string) => void;
}

export const SpeechBar: React.FC<SpeechProps> = ({ speech, rate, voice, onRate, onVoice }) => (
  <div
    role="toolbar"
    aria-label="Read aloud"
    className="pointer-events-auto mx-auto mb-3 flex max-w-[95vw] items-center gap-1 rounded-full border border-slate-700/60 bg-slate-900 px-3 py-1.5 text-slate-100 shadow-2xl"
  >
    <button onClick={() => speech.skip(-1)} className="rounded-full p-2 hover:bg-slate-800" title="Previous sentence">
      <SkipBack className="h-4 w-4" />
    </button>
    <button
      onClick={speech.state === 'playing' ? speech.pause : speech.play}
      className="rounded-full bg-emerald-600 p-2.5 hover:bg-emerald-500"
      title={speech.state === 'playing' ? 'Pause' : 'Play'}
    >
      {speech.state === 'playing' ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
    </button>
    <button onClick={() => speech.skip(1)} className="rounded-full p-2 hover:bg-slate-800" title="Next sentence">
      <SkipForward className="h-4 w-4" />
    </button>
    <button
      onClick={() => onRate(RATES[(RATES.indexOf(rate) + 1) % RATES.length])}
      className="w-12 rounded-full py-1.5 text-xs font-medium hover:bg-slate-800"
      title="Speed"
    >
      {rate}×
    </button>
    {speech.voices.length > 1 && (
      <select
        aria-label="Voice"
        value={voice}
        onChange={(e) => onVoice(e.target.value)}
        className="w-24 min-w-0 truncate rounded-full border border-slate-700 bg-slate-900 px-2 py-1 text-xs sm:w-44"
      >
        <option value="">Default voice</option>
        {speech.voices.map((v) => (
          <option key={v.voiceURI} value={v.voiceURI}>
            {v.name}
          </option>
        ))}
      </select>
    )}
    <button onClick={speech.stop} className="rounded-full p-2 hover:bg-slate-800" title="Stop reading aloud">
      <X className="h-4 w-4" />
    </button>
  </div>
);
