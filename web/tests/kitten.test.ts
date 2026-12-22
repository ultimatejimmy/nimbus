import { describe, expect, it } from 'vitest';
import { kittenReads, kittenVoice, parseKitten } from '../src/features/reader/kitten/kitten';
import { openingParts, piecesOf, tokensOf, voiceTable, wavOf } from '../src/features/reader/kitten/text';
import { sentenceOffsets } from '../src/features/reader/speech';

/** A small uncompressed zip holding one number table, laid out like Kitten's voice file. */
function voiceFile(name: string, numbers: number[]): ArrayBuffer {
  const file = `${name}.npy`;
  const header = 'x'.repeat(54);
  const size = 10 + header.length + numbers.length * 4;
  const local = 30 + file.length;
  const bytes = new Uint8Array(local + size + 46 + file.length + 22);
  const view = new DataView(bytes.buffer);
  const put = (at: number, text: string) => bytes.set(new TextEncoder().encode(text), at);
  view.setUint16(26, file.length, true);
  put(30, file);
  view.setUint16(local + 8, header.length, true);
  put(local + 10, header);
  numbers.forEach((n, i) => view.setFloat32(local + 10 + header.length + i * 4, n, true));
  const entry = local + size;
  view.setUint32(entry + 24, size, true);
  view.setUint16(entry + 28, file.length, true);
  put(entry + 46, file);
  const end = entry + 46 + file.length;
  view.setUint32(end, 0x06054b50, true);
  view.setUint16(end + 10, 1, true);
  view.setUint32(end + 16, entry, true);
  return bytes.buffer;
}

describe('natural voices', () => {
  it('keeps the voice setting readable', () => {
    expect(parseKitten(kittenVoice({ size: 'medium', id: '2-f' }))).toEqual({ size: 'medium', id: '2-f' });
    expect(parseKitten('kitten:huge:2-f')).toBeNull();
    expect(parseKitten('')).toBeNull();
    expect(parseKitten('com.apple.voice.premium.en-US.Ava')).toBeNull();
  });

  it('is only offered for English books', () => {
    expect(['en', 'en-GB', '', 'fr', 'enm'].map(kittenReads)).toEqual([true, true, true, false, false]);
  });

  it('separates words from punctuation without losing either', () => {
    expect(piecesOf('“But it is,” said Mrs. Long; “pi is 3.14.”').map((p) => p.text.trim())).toEqual([
      '"', 'But it is', ',"', 'said Mrs Long', ';', '"', 'pi is 3.14', '."',
    ]);
    expect(piecesOf('Wait—what?').map((p) => [p.text.trim(), p.spoken])).toEqual([['Wait', true], ['—', false], ['what', true], ['?', false]]);
  });

  it('turns pronunciation into numbers between the start and end marks', () => {
    // Checked against Kitten's own list: a quote is 15, a space 16 and the stress mark 156.
    expect(tokensOf('"ˈa')).toEqual([0, 15, 16, 156, 43, 10, 0]);
    expect(tokensOf('\u4e00')).toEqual([0, 10, 0]);
  });

  it('starts long sentences at a pause and leaves short ones whole', () => {
    expect(openingParts('A short one, indeed.')).toEqual(['A short one, indeed.']);
    const long = 'It is a truth universally acknowledged, that a single man in possession of a good fortune, must be in want of a wife.';
    const parts = openingParts(long);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.join(' ')).toBe(long);
  });

  it('finds a voice in the voice file', () => {
    const file = voiceFile('expr-voice-2-f', [1.5, -2, 3]);
    expect([...voiceTable(file, 'expr-voice-2-f')]).toEqual([1.5, -2, 3]);
    expect(() => voiceTable(file, 'expr-voice-9-f')).toThrow('missing');
    expect(() => voiceTable(new ArrayBuffer(40), 'x')).toThrow('damaged');
  });

  it('writes sound with silence after it', () => {
    expect(wavOf(new Float32Array(100), 1000, 0.05).size).toBe(44 + 150 * 2);
  });

  it('does not end a sentence after a title', () => {
    const text = '“My dear Mr. Bennet,” said Mrs. Long. He met Dr. Grey. It rained.';
    expect(sentenceOffsets(text, 'en').map(([a, b]) => text.slice(a, b).trim())).toEqual([
      '“My dear Mr. Bennet,” said Mrs. Long.', 'He met Dr. Grey.', 'It rained.',
    ]);
  });
});
