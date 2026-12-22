// Kitten's alphabet, in the order it was trained with. Where a character repeats, the last place counts.
const ALPHABET =
  '$;:,.!?¡¿—…"«»"" ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz' +
  "ɑɐɒæɓʙβɔɕçɗɖðʤəɘɚɛɜɝɞɟʄɡɠɢʛɦɧħɥʜɨɪʝɭɬɫɮʟɱɯɰŋɳɲɴøɵɸθœɶʘɹɺɾɻʀʁɽʂʃʈʧʉʊʋⱱʌɣɤʍχʎʏʑʐʒʔʡʕʢǀǁǂǃˈˌːˑʼʴʰʱʲʷˠˤ˞↓↑→↗↘'\u0329'ᵻ";
const PLACES = new Map([...ALPHABET].map((c, i) => [c, i]));

/** Splits a sentence into words to pronounce and the punctuation that gives them rhythm. */
export function piecesOf(text: string): { text: string; spoken: boolean }[] {
  return text
    .replace(/\b(Mrs?|Ms|Dr|St|Prof)\./g, '$1')
    .replace(/[“”„]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/\s*(?:--+|[–—])\s*/g, ' — ')
    .replace(/\.{3,}/g, '…')
    .split(/(\s*(?:[,.;:!?…—"]+(?=\s|"|$)|")\s*)/)
    .filter(Boolean)
    .map((piece) => ({ text: piece, spoken: /[\p{L}\p{N}]/u.test(piece) }));
}

/** Turns pronunciation symbols into the numbers Kitten reads. */
export function tokensOf(phonemes: string): number[] {
  const spaced = (phonemes.match(/[\p{L}\p{N}_]+|[^\p{L}\p{N}_\s]/gu) || []).join(' ');
  return [0, ...[...spaced].flatMap((c) => PLACES.get(c) ?? []), 10, 0];
}

/** Cuts a long sentence at a pause, so that reading can start before all of it is ready. */
export function openingParts(text: string): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > 90) {
    const pause = [...rest.matchAll(/[,;:—]["”’)]*\s+/g)].find((m) => m.index! >= 25 && rest.length - m.index! > 25);
    if (!pause) break;
    const cut = pause.index! + pause[0].length;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut);
  }
  return [...parts, rest];
}

/** A voice's table out of the voice file, which is an uncompressed zip of number tables. */
export function voiceTable(file: ArrayBuffer, name: string): Float32Array {
  const view = new DataView(file);
  const bytes = new Uint8Array(file);
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error('The voice file is damaged');
  let entry = view.getUint32(end + 16, true);
  for (let left = view.getUint16(end + 10, true); left > 0; left--) {
    const nameLength = view.getUint16(entry + 28, true);
    const entryName = new TextDecoder().decode(bytes.subarray(entry + 46, entry + 46 + nameLength));
    if (entryName === `${name}.npy` && view.getUint16(entry + 10, true) === 0) {
      const local = view.getUint32(entry + 42, true);
      const data = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      const numbers = data + 10 + view.getUint16(data + 8, true);
      return new Float32Array(file.slice(numbers, data + view.getUint32(entry + 24, true)));
    }
    entry += 46 + nameLength + view.getUint16(entry + 30, true) + view.getUint16(entry + 32, true);
  }
  throw new Error('That voice is missing');
}

/** Sound as a WAV file, with a short silence after it. */
export function wavOf(sound: Float32Array, rate: number, silence: number): Blob {
  const count = sound.length + Math.round(rate * silence);
  const view = new DataView(new ArrayBuffer(44 + count * 2));
  const text = (at: number, value: string) => [...value].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  text(0, 'RIFF');
  view.setUint32(4, 36 + count * 2, true);
  text(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, count * 2, true);
  for (let i = 0; i < sound.length; i++) view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, sound[i])) * 32767, true);
  return new Blob([view.buffer], { type: 'audio/wav' });
}
