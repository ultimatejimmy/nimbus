import type { SpeechJob } from './worker';
import { openingParts, wavOf } from './text';

export type KittenSize = 'small' | 'medium';

const HOST = 'https://huggingface.co/KittenML/';
const STORE = 'kitten-voices';
const RATE = 24000;
/** Kitten slurs words when asked to go faster than this; the rest is done while playing. */
const MAX_MODEL_SPEED = 1.8;

// Fixed versions, so a change on their side can't break reading.
export const KITTEN_SIZES: Record<KittenSize, { label: string; megabytes: number; files: [model: string, voices: string] }> = {
  small: {
    label: 'Small',
    megabytes: 28,
    files: [
      `${HOST}kitten-tts-nano-0.8-int8/resolve/84781d74e29ee25217551556398b42f80593a813/kitten_tts_nano_v0_8.onnx`,
      `${HOST}kitten-tts-nano-0.8-int8/resolve/84781d74e29ee25217551556398b42f80593a813/voices.npz`,
    ],
  },
  medium: {
    label: 'Medium',
    megabytes: 45,
    files: [
      `${HOST}kitten-tts-micro-0.8/resolve/1ccf72b2c2048fd17efac7de2fab32d10e225084/kitten_tts_micro_v0_8.onnx`,
      `${HOST}kitten-tts-micro-0.8/resolve/1ccf72b2c2048fd17efac7de2fab32d10e225084/voices.npz`,
    ],
  },
};

/** The voices, and the speed at which each reads about 170 words a minute; left alone, some crawl and others rush. */
export const KITTEN_VOICES: { id: string; name: string; pace: Record<KittenSize, number> }[] = [
  { id: '2-f', name: 'Bella', pace: { small: 1.1, medium: 1.49 } },
  { id: '2-m', name: 'Jasper', pace: { small: 0.75, medium: 0.86 } },
  { id: '3-f', name: 'Luna', pace: { small: 0.77, medium: 1.09 } },
  { id: '3-m', name: 'Bruno', pace: { small: 0.76, medium: 1.01 } },
  { id: '4-f', name: 'Rosie', pace: { small: 0.82, medium: 1.01 } },
  { id: '4-m', name: 'Hugo', pace: { small: 0.74, medium: 0.94 } },
  { id: '5-f', name: 'Kiki', pace: { small: 0.65, medium: 0.85 } },
  { id: '5-m', name: 'Leo', pace: { small: 0.9, medium: 1.26 } },
];

export interface KittenChoice {
  size: KittenSize;
  id: string;
}

export const kittenVoice = ({ size, id }: KittenChoice) => `kitten:${size}:${id}`;

/** Reads a saved voice setting; null when it is one of the device's voices. */
export function parseKitten(voice: string): KittenChoice | null {
  const [kind, size, id] = voice.split(':');
  if (kind !== 'kitten' || !(size in KITTEN_SIZES) || !KITTEN_VOICES.some((v) => v.id === id)) return null;
  return { size: size as KittenSize, id };
}

/** Kitten only speaks English; books that don't say their language are taken to be English. */
export const kittenReads = (language: string) => !language || /^en\b/i.test(language);

export const canUseKitten =
  typeof window !== 'undefined' && 'caches' in window && 'Worker' in window && 'WebAssembly' in window && 'DecompressionStream' in window;

export async function installedSizes(): Promise<KittenSize[]> {
  if (!canUseKitten) return [];
  const store = await caches.open(STORE);
  const sizes = Object.keys(KITTEN_SIZES) as KittenSize[];
  const found = await Promise.all(
    sizes.map(async (size) => (await Promise.all(KITTEN_SIZES[size].files.map((f) => store.match(f)))).every(Boolean)),
  );
  return sizes.filter((_, i) => found[i]);
}

export async function downloadKitten(size: KittenSize, onProgress: (fraction: number) => void, signal: AbortSignal) {
  const store = await caches.open(STORE);
  const total = KITTEN_SIZES[size].megabytes * 1e6;
  let received = 0;
  for (const url of KITTEN_SIZES[size].files) {
    const reply = await fetch(url, { signal });
    if (!reply.ok || !reply.body) throw new Error(`The download failed (${reply.status})`);
    const chunks: BlobPart[] = [];
    const reader = reply.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value as BlobPart);
      received += value.length;
      onProgress(Math.min(0.99, received / total));
    }
    await store.put(url, new Response(new Blob(chunks)));
  }
}

export async function removeKitten(size: KittenSize) {
  const store = await caches.open(STORE);
  await Promise.all(KITTEN_SIZES[size].files.map((f) => store.delete(f)));
}

interface Clip {
  url: Promise<string>;
  resolve: (url: string) => void;
  reject: (e: Error) => void;
  job: SpeechJob;
  ready: boolean;
}

/** Speaks sentences with a downloaded Kitten voice, making the next ones while one plays. */
export class KittenPlayer {
  private audio = new Audio();
  private worker: Worker | null = null;
  private size: KittenSize | null = null;
  private loaded = false;
  private clips = new Map<string, Clip>();
  private waiting: string[] = [];
  private working: string | null = null;
  private turn = 0;
  private ids = 0;
  private stopPlaying: (() => void) | null = null;
  private made: { took: number; lasts: number }[] = [];

  constructor(private onWaiting: (waiting: boolean) => void, private onSlow: (slow: boolean) => void) {}

  /** Phones only allow sound that starts from a tap, so this is called from one. */
  unlock() {
    if (this.stopPlaying) return;
    this.audio.src = URL.createObjectURL(wavOf(new Float32Array(1), RATE, 0.05));
    this.audio.play().catch(() => {});
  }

  /** Speaks the first text and gets the others ready. False when it was cancelled. */
  async say(texts: string[], choice: KittenChoice, rate: number): Promise<boolean> {
    const turn = ++this.turn;
    this.open(choice.size);
    const pace = KITTEN_VOICES.find((v) => v.id === choice.id)!.pace[choice.size];
    const speed = Math.min(MAX_MODEL_SPEED, Math.round(pace * rate * 100) / 100);
    const key = (text: string) => `${choice.id}|${speed}|${text}`;
    const parts = this.clips.has(key(texts[0])) ? [texts[0]] : openingParts(texts[0]);
    const wanted = [...parts, ...texts.slice(1)];
    for (const text of wanted) if (!this.clips.has(key(text))) this.add(key(text), { id: 0, text, voice: `expr-voice-${choice.id}`, speed });
    this.waiting = wanted.map(key).filter((k) => !this.clips.get(k)!.ready && k !== this.working);
    this.forget(new Set(wanted.map(key)));
    this.next();
    for (const part of parts) {
      const clip = this.clips.get(key(part))!;
      const notice = setTimeout(() => turn === this.turn && this.onWaiting(true), 400);
      let url: string;
      try {
        url = await clip.url;
      } finally {
        clearTimeout(notice);
        if (turn === this.turn) this.onWaiting(false);
      }
      if (turn !== this.turn) return false;
      await this.play(url, (pace * rate) / speed);
      if (turn !== this.turn) return false;
    }
    return true;
  }

  cancel() {
    this.turn++;
    this.waiting = [];
    this.audio.pause();
    this.stopPlaying?.();
    this.onWaiting(false);
  }

  close() {
    this.cancel();
    this.shut(new Error('Stopped'));
  }

  private play(url: string, playbackRate: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const finish = (action: () => void) => () => {
        this.audio.onended = this.audio.onerror = null;
        this.stopPlaying = null;
        action();
      };
      this.stopPlaying = finish(resolve);
      this.audio.onended = finish(resolve);
      this.audio.onerror = finish(() => reject(new Error('The sound could not be played')));
      this.audio.src = url;
      this.audio.defaultPlaybackRate = this.audio.playbackRate = playbackRate;
      // Cancelling interrupts this on purpose.
      this.audio.play().catch((e) => e.name !== 'AbortError' && finish(() => reject(e))());
    });
  }

  private open(size: KittenSize) {
    if (this.worker && this.size === size) return;
    this.shut(new Error('Changed voice'));
    this.size = size;
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'kitten' });
    this.worker = worker;
    const fail = (message: string) => worker === this.worker && this.shut(new Error(message));
    worker.onerror = (e) => fail(e.message || 'The voice could not start');
    worker.onmessage = ({ data }) => {
      if (worker !== this.worker) return;
      if (data.ready) {
        this.loaded = true;
        this.next();
        return;
      }
      if (data.id === undefined) return fail(data.error);
      const key = this.working;
      const clip = key != null ? this.clips.get(key) : undefined;
      this.working = null;
      if (clip && key != null) {
        if (data.error) {
          this.clips.delete(key);
          clip.reject(new Error(data.error));
        } else {
          this.measure(data.took, data.sound.length / RATE);
          clip.ready = true;
          clip.resolve(URL.createObjectURL(wavOf(data.sound, RATE, 0.25 / clip.job.speed)));
        }
      }
      this.next();
    };
    void (async () => {
      const store = await caches.open(STORE);
      const [model, voices] = await Promise.all(KITTEN_SIZES[size].files.map(async (f) => (await store.match(f))?.arrayBuffer()));
      if (!model || !voices) return fail('The voice is no longer on this device');
      if (worker === this.worker) worker.postMessage({ model, voices }, [model, voices]);
    })().catch((e) => fail(String(e?.message || e)));
  }

  private shut(reason: Error) {
    this.worker?.terminate();
    this.worker = null;
    this.loaded = false;
    this.working = null;
    this.waiting = [];
    this.made = [];
    for (const clip of this.clips.values()) this.drop(clip, reason);
    this.clips.clear();
  }

  private add(key: string, job: SpeechJob) {
    const clip = { job: { ...job, id: ++this.ids }, ready: false } as Clip;
    clip.url = new Promise<string>((resolve, reject) => Object.assign(clip, { resolve, reject }));
    // Clips made ahead may fail before anyone is waiting for them.
    clip.url.catch(() => {});
    this.clips.set(key, clip);
  }

  private next() {
    if (!this.loaded || this.working != null) return;
    const key = this.waiting.shift();
    if (key == null) return;
    this.working = key;
    this.worker!.postMessage(this.clips.get(key)!.job);
  }

  /** Keeps recent sentences for skipping back, and lets go of the rest. */
  private forget(needed: Set<string>) {
    for (const [key, clip] of this.clips) {
      if (needed.has(key) || key === this.working) continue;
      if (clip.ready && this.clips.size <= 24) continue;
      this.clips.delete(key);
      this.drop(clip, new Error('Skipped'));
    }
  }

  private drop(clip: Clip, reason: Error) {
    if (clip.ready) void clip.url.then(URL.revokeObjectURL);
    else clip.reject(reason);
  }

  private measure(took: number, lasts: number) {
    this.made = [...this.made.slice(-4), { took, lasts }];
    if (this.made.length < 4) return;
    const sum = (field: 'took' | 'lasts') => this.made.reduce((total, m) => total + m[field], 0);
    this.onSlow(sum('took') > sum('lasts'));
  }
}
