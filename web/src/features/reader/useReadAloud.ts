import { RefObject, useEffect, useRef, useState } from 'react';
import { isOnPage, Sentence, sentencesIn } from './speech';
import { canUseKitten, downloadKitten, installedSizes, KittenPlayer, KittenSize, kittenReads, KITTEN_VOICES, kittenVoice, parseKitten, removeKitten } from './kitten/kitten';
import { automaticVoice, cleanRate, maxRateFor, voicesFor } from './voices';

export const canReadAloud = typeof window !== 'undefined' && 'speechSynthesis' in window;

interface Options {
  viewRef: RefObject<any>;
  rate: number;
  voice: string;
  onSentence: () => void;
  onVoice: (voice: string) => void;
}

const languageOf = (view: any): string => {
  const lang = view?.book?.metadata?.language;
  return (Array.isArray(lang) ? lang[0] : lang) || '';
};

/** Reads the book aloud from the current page, turning pages as it goes. */
export function useReadAloud(options: Options) {
  const [state, setState] = useState<'off' | 'playing' | 'paused'>('off');
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [installed, setInstalled] = useState<KittenSize[]>([]);
  const [download, setDownload] = useState<{ size: KittenSize; progress: number } | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [slow, setSlow] = useState(false);
  const [problem, setProblem] = useState('');
  const player = useRef<KittenPlayer | null>(null);
  const abort = useRef<AbortController | null>(null);
  const kittenFailed = useRef(false);
  const latest = useRef(options);
  latest.current = options;
  const stateRef = useRef(state);
  const installedRef = useRef(installed);
  installedRef.current = installed;
  const run = useRef({ token: 0, doc: null as Document | null, sentences: [] as Sentence[], at: 0, moving: false, moved: false });
  const restart = useRef<ReturnType<typeof setTimeout>>();

  const change = (next: typeof state) => {
    stateRef.current = next;
    setState(next);
  };

  useEffect(() => {
    void installedSizes().then(setInstalled, () => {});
    return () => {
      abort.current?.abort();
      player.current?.close();
      player.current = null;
    };
  }, []);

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

  const getPlayer = () => (player.current ??= new KittenPlayer(setWaiting, setSlow));

  const kittenFor = (language: string) => {
    const choice = parseKitten(latest.current.voice);
    return choice && !kittenFailed.current && installedRef.current.includes(choice.size) && kittenReads(language) ? choice : null;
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
    if (!isOnPage(sentence.range, view?.lastLocation?.range)) {
      await move(() => view.renderer.scrollToAnchor(sentence.range));
      if (token !== r.token) return;
    }
    mark(sentence);
    latest.current.onSentence();
    const language = languageOf(view);
    const kitten = kittenFor(language);
    if (kitten) {
      const texts = r.sentences.slice(r.at, r.at + 5).map((s) => s.text);
      getPlayer()
        .say(texts, kitten, latest.current.rate)
        .then((finished) => {
          if (!finished || token !== r.token) return;
          r.at++;
          void speak(token);
        })
        .catch((e) => {
          if (token !== r.token) return;
          console.warn('The natural voice stopped', e);
          if (e?.name === 'NotAllowedError') return pause();
          // Reading goes on with the device's own voice.
          kittenFailed.current = true;
          setProblem('The natural voice stopped working, so your device’s own voice took over.');
          void speak(token);
        });
      return;
    }
    const utterance = new SpeechSynthesisUtterance(sentence.text);
    const available = speechSynthesis.getVoices();
    const voice = available.find((v) => v.voiceURI === latest.current.voice) || automaticVoice(available, language);
    if (voice) utterance.voice = voice;
    utterance.lang = voice?.lang || language;
    utterance.rate = cleanRate(latest.current.rate, maxRateFor(voice));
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

  /** The page changes height as the player comes and goes: this has Foliate stay at the current sentence. */
  const keepPlace = () => {
    const { sentences, at } = run.current;
    const view = latest.current.viewRef.current;
    const range = sentences[at]?.range;
    if (!range || view?.renderer?.scrolled || !isOnPage(range, view?.lastLocation?.range)) return;
    void move(() => view.renderer.scrollToAnchor(range));
  };

  const halt = () => {
    clearTimeout(restart.current);
    run.current.token++;
    speechSynthesis.cancel();
    player.current?.cancel();
  };

  const play = () => {
    halt();
    kittenFailed.current = false;
    setProblem('');
    if (kittenFor(languageOf(latest.current.viewRef.current))) getPlayer().unlock();
    if (stateRef.current !== 'paused' || run.current.moved) loadSection(true);
    run.current.moved = false;
    if (stateRef.current === 'off') keepPlace();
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
    keepPlace();
    change('off');
  };

  const skip = (by: number) => {
    halt();
    run.current.at = Math.max(0, run.current.at + by);
    if (stateRef.current === 'playing') void speak(run.current.token);
    else mark(run.current.sentences[run.current.at] || null);
  };

  /**
   * Call when the page may have changed: reading carries on from wherever the reader went.
   * Foliate also reports taps and layout changes, which leave the current sentence on the page.
   */
  const relocated = () => {
    const r = run.current;
    if (r.moving || stateRef.current === 'off') return;
    const sentence = r.sentences[r.at];
    const wasMoved = r.moved;
    r.moved = !sentence || !isOnPage(sentence.range, latest.current.viewRef.current?.lastLocation?.range);
    if (stateRef.current !== 'playing' || (!r.moved && !wasMoved)) return;
    clearTimeout(restart.current);
    if (r.moved) restart.current = setTimeout(play, 400);
  };

  const downloadVoices = async (size: KittenSize) => {
    if (abort.current) return;
    const control = (abort.current = new AbortController());
    getPlayer().unlock();
    setProblem('');
    setDownload({ size, progress: 0 });
    try {
      await downloadKitten(size, (progress) => setDownload({ size, progress }), control.signal);
      setInstalled(await installedSizes());
      kittenFailed.current = false;
      const current = parseKitten(latest.current.voice);
      latest.current.onVoice(kittenVoice({ size, id: current?.id ?? KITTEN_VOICES[0].id }));
    } catch (e) {
      if (control.signal.aborted) return;
      console.warn('Downloading voices failed', e);
      setProblem('The voices didn’t download. Check your connection and free space, then try again.');
    } finally {
      abort.current = null;
      setDownload(null);
    }
  };

  const removeVoices = async (size: KittenSize) => {
    if (parseKitten(latest.current.voice)?.size === size) latest.current.onVoice('');
    await removeKitten(size);
    setInstalled(await installedSizes());
  };

  // A new speed or voice applies from the current sentence on.
  useEffect(() => {
    setSlow(false);
    if (stateRef.current !== 'playing') return;
    halt();
    // Dragging the speed slider changes it many times, so wait for it to settle.
    restart.current = setTimeout(() => void speak(run.current.token), 250);
  }, [options.rate, options.voice]);

  const language = languageOf(options.viewRef.current);
  const kittenInUse = !!parseKitten(options.voice) && kittenReads(language);
  const inUse = voices.find((v) => v.voiceURI === options.voice) || automaticVoice(voices, language);

  return {
    state,
    voices: voicesFor(voices, language),
    maxRate: kittenInUse ? maxRateFor() : maxRateFor(inUse),
    kitten: canUseKitten && kittenReads(language) ? { installed, download } : null,
    waiting,
    slow,
    problem,
    downloadVoices,
    cancelDownload: () => abort.current?.abort(),
    removeVoices,
    play,
    pause,
    stop,
    skip,
    relocated,
  };
}
