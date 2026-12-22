import * as ort from 'onnxruntime-web/wasm';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import { phonemize } from 'phonemizer';
import { piecesOf, tokensOf, voiceTable } from './text';

// Makes speech away from the page, so that reading stays smooth.
ort.env.wasm.wasmPaths = { wasm: wasmUrl };
ort.env.wasm.numThreads = 1;

export interface SpeechJob {
  id: number;
  text: string;
  voice: string;
  speed: number;
}

let session: ort.InferenceSession;
let voices: ArrayBuffer;
const tables = new Map<string, Float32Array>();
const STYLE = 256;

async function speak({ text, voice, speed }: SpeechJob): Promise<Float32Array> {
  let phonemes = '';
  for (const piece of piecesOf(text)) {
    phonemes += piece.spoken ? ` ${(await phonemize(piece.text, 'en-us')).join(' ')} ` : piece.text;
  }
  const tokens = tokensOf(phonemes);
  let table = tables.get(voice);
  if (!table) tables.set(voice, (table = voiceTable(voices, voice)));
  const row = Math.min(text.length, table.length / STYLE - 1) * STYLE;
  const result = await session.run({
    input_ids: new ort.Tensor('int64', BigInt64Array.from(tokens, BigInt), [1, tokens.length]),
    style: new ort.Tensor('float32', table.slice(row, row + STYLE), [1, STYLE]),
    speed: new ort.Tensor('float32', Float32Array.of(speed), [1]),
  });
  const sound = result[session.outputNames[0]].data as Float32Array;
  // The end is noise, which Kitten's own player drops too.
  return sound.slice(0, Math.max(0, sound.length - 5000));
}

self.onmessage = async ({ data }: MessageEvent<{ model: ArrayBuffer; voices: ArrayBuffer } | SpeechJob>) => {
  const post = (message: unknown, move: Transferable[] = []) => (self as unknown as Worker).postMessage(message, move);
  try {
    if ('model' in data) {
      voices = data.voices;
      session = await ort.InferenceSession.create(new Uint8Array(data.model), { executionProviders: ['wasm'] });
      post({ ready: true });
      return;
    }
    const started = performance.now();
    const sound = await speak(data);
    post({ id: data.id, sound, took: (performance.now() - started) / 1000 }, [sound.buffer]);
  } catch (e) {
    post({ id: 'id' in data ? data.id : undefined, error: e instanceof Error ? e.message : String(e) });
  }
};
