import { describe, expect, it } from 'vitest';
import { automaticVoice, cleanRate, maxRateFor, voiceLabel, voicesFor } from '../src/features/reader/voices';

const voice = (name: string, lang = 'en-US', localService = true) => ({ name, lang, localService, voiceURI: name, default: false });
const david = voice('Microsoft David - English (United States)');
const aria = voice('Microsoft Aria Online (Natural) - English (United States)', 'en-US', false);
const ava = voice('Ava (Premium)');
const google = voice('Google US English', 'en-US', false);
const zarvox = voice('Zarvox');
const thomas = voice('Thomas', 'fr-FR');

describe('reading voices', () => {
  it('lists the best voices for the language first, without joke voices', () => {
    expect(voicesFor([zarvox, david, google, thomas, aria], 'en-GB')).toEqual([aria, google, david]);
    expect(voicesFor([zarvox, thomas], 'de')).toEqual([thomas]);
  });

  it('never picks an online voice by itself', () => {
    expect(automaticVoice([david, aria, ava], 'en')).toBe(ava);
    expect(automaticVoice([david, aria], 'en')).toBeUndefined();
    expect(automaticVoice([ava], 'fr')).toBeUndefined();
  });

  it('shortens names', () => {
    expect([david, aria, ava, google].map(voiceLabel)).toEqual(['David', 'Aria', 'Ava', 'Google US English']);
  });

  it('keeps speeds in range', () => {
    expect(cleanRate(1.0500000001)).toBe(1.05);
    expect(cleanRate(9)).toBe(3);
    expect(cleanRate(0.1)).toBe(0.5);
    expect(maxRateFor(google)).toBe(2);
    expect(maxRateFor(aria)).toBe(3);
  });
});
