import { RefObject, useEffect, useRef, useState } from 'react';
import { Sentence, sentencesIn } from './speech';

export const canReadAloud = typeof window !== 'undefined' && 'speechSynthesis' in window;

interface Options {
  viewRef: RefObject<any>;
  rate: number;
  voice: string;
  onSentence: () => void;
}

const languageOf = (view: any): string => {
  const lang = view?.book?.metadata?.language;
  return (Array.isArray(lang) ? lang[0] : lang) || '';
};

/** Voices for a language, or every voice when there is none for it. */
export function voicesFor(voices: SpeechSynthesisVoice[], language: string): SpeechSynthesisVoice[] {
  const base = language.toLowerCase().split(/[-_]/)[0];
  const matching = voices.filter((v) => v.lang.toLowerCase().split(/[-_]/)[0] === base);
  return matching.length > 0 ? matching : voices;
}

/** Reads the book aloud from the current page with the device's own voices, turning pages as it goes. */
export function useReadAloud(options: Options) {
  const [state, setState] = useState<'off' | 'playing' | 'paused'>('off');
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const latest = useRef(options);
  latest.current = options;
  const stateRef = useRef(state);
  const run = useRef({ token: 0, doc: null as Document | null, sentences: [] as Sentence[], at: 0, moving: false, moved: false });
  const restart = useRef<ReturnType<typeof setTimeout>>();

  const change = (next: typeof state) => {
    stateRef.current = next;
    setState(next);
  };

  useEffect(() => {
    if (!canReadAloud) return;
    const load = () => setVoices(speechSynthesis.getVoices());
    load();
    speechSynthesis.addEventListener?.('voiceschanged', load);
    return () => {
      speechSynthesis.removeEventListener?.('voiceschanged', load);
      clearTimeout(restart.current);
      run.current.token++;
      speechSynthesis.cancel();
    };
  }, []);

  const mark = (sentence: Sentence | null) => {
    const win = run.current.doc?.defaultView as any;
    if (!win?.CSS?.highlights) return;
    if (sentence) win.CSS.highlights.set('nimbus-speech', new win.Highlight(sentence.range));
    else win.CSS.highlights.delete('nimbus-speech');
  };

  /** Moves the page without it counting as the reader turning it. */
  const move = async (action: () => Promise<unknown>) => {
    run.current.moving = true;
    try {
      await action();
    } finally {
      run.current.moving = false;
    }
  };

  const loadSection = (fromPage: boolean) => {
    const r = run.current;
    const view = latest.current.viewRef.current;
    const doc: Document | undefined = view?.renderer?.getContents?.()[0]?.doc;
    r.doc = doc || null;
    r.sentences = doc ? sentencesIn(doc, languageOf(view)) : [];
    r.at = 0;
    const page: Range | undefined = view?.lastLocation?.range;
    if (fromPage && page && page.startContainer.ownerDocument === doc) {
      const first = r.sentences.findIndex((s) => s.range.compareBoundaryPoints(Range.START_TO_START, page) >= 0);
      r.at = first === -1 ? r.sentences.length : first;
    }
  };

  const speak = async (token: number) => {
    const r = run.current;
    const view = latest.current.viewRef.current;
    while (r.at >= r.sentences.length) {
      const sections: any[] = view?.book?.sections || [];
      const current: number = view?.renderer?.getContents?.()[0]?.index ?? sections.length;
      const next = sections.findIndex((s, i) => i > current && s.linear !== 'no');
      if (next === -1) return stop();
      mark(null);
      await move(() => view.renderer.goTo({ index: next }));
      if (token !== r.token) return;
      loadSection(false);
    }
    const sentence = r.sentences[r.at];
    const page: Range | undefined = view?.lastLocation?.range;
    const { startContainer, startOffset } = sentence.range;
    const visible =
      page && page.startContainer.ownerDocument === r.doc && page.comparePoint(startContainer, startOffset) === 0;
    if (!visible) {
      await move(() => view.renderer.scrollToAnchor(sentence.range));
      if (token !== r.token) return;
    }
    mark(sentence);
    latest.current.onSentence();
    const utterance = new SpeechSynthesisUtterance(sentence.text);
    const language = languageOf(view);
    const available = speechSynthesis.getVoices();
    const voice = available.find((v) => v.voiceURI === latest.current.voice);
    if (voice) utterance.voice = voice;
    utterance.lang = voice?.lang || language;
    utterance.rate = latest.current.rate;
    utterance.onend = () => {
      if (token !== r.token) return;
      r.at++;
      void speak(token);
    };
    utterance.onerror = (e) => {
      if (token !== r.token) return;
      console.warn('Reading aloud stopped', e.error);
      stop();
    };
    speechSynthesis.speak(utterance);
  };

  const halt = () => {
    clearTimeout(restart.current);
    run.current.token++;
    speechSynthesis.cancel();
  };

  const play = () => {
    halt();
    if (stateRef.current !== 'paused' || run.current.moved) loadSection(true);
    run.current.moved = false;
    change('playing');
    void speak(run.current.token);
  };

  // Pausing speech itself is unreliable on Android, so the sentence is started again instead.
  const pause = () => {
    halt();
    change('paused');
  };

  const stop = () => {
    if (stateRef.current === 'off') return;
    halt();
    mark(null);
    change('off');
  };

  const skip = (by: number) => {
    halt();
    run.current.at = Math.max(0, run.current.at + by);
    if (stateRef.current === 'playing') void speak(run.current.token);
    else mark(run.current.sentences[run.current.at] || null);
  };

  /** Call when the page changes: reading carries on from wherever the reader went. */
  const relocated = () => {
    if (run.current.moving || stateRef.current === 'off') return;
    run.current.moved = true;
    if (stateRef.current !== 'playing') return;
    clearTimeout(restart.current);
    restart.current = setTimeout(play, 400);
  };

  // A new speed or voice applies from the current sentence on.
  useEffect(() => {
    if (stateRef.current !== 'playing') return;
    halt();
    void speak(run.current.token);
  }, [options.rate, options.voice]);

  return {
    state,
    voices: voicesFor(voices, languageOf(options.viewRef.current)),
    play,
    pause,
    stop,
    skip,
    relocated,
  };
}
