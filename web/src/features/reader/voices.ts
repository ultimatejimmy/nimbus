export type VoiceInfo = Pick<SpeechSynthesisVoice, 'name' | 'lang' | 'voiceURI' | 'localService' | 'default'>;

export const MIN_RATE = 0.5;
export const MAX_RATE = 3;

/** Joke and sound-effect voices that Apple devices list next to the real ones. */
const NOVELTY =
  /^(albert|bad news|bahh|bells|boing|bubbles|cellos|deranged|good news|hysterical|jester|junior|kathy|organ|pipe organ|ralph|superstar|trinoids|whisper|wobble|zarvox)\b/i;

const baseOf = (lang: string) => lang.toLowerCase().split(/[-_]/)[0];

/** Higher sounds more natural, going by how each system names its better voices. */
export function voiceQuality(voice: VoiceInfo): number {
  if (/\b(natural|neural|premium)\b/i.test(voice.name)) return 3;
  if (/\benhanced\b|^siri\b/i.test(voice.name)) return 2;
  if (/^google\b/i.test(voice.name)) return 1;
  return 0;
}

/** Voices for a language, best first, or every voice when there is none for it. */
export function voicesFor<T extends VoiceInfo>(voices: T[], language: string): T[] {
  const real = voices.filter((v) => !NOVELTY.test(v.name));
  const matching = real.filter((v) => baseOf(v.lang) === baseOf(language));
  return (matching.length > 0 ? matching : real).slice().sort((a, b) => voiceQuality(b) - voiceQuality(a));
}

/**
 * The voice to use when none is chosen. Only one that runs on the device is picked, because online voices
 * send the book's text away; undefined leaves it to the browser.
 */
export function automaticVoice<T extends VoiceInfo>(voices: T[], language: string): T | undefined {
  const own = voices.filter((v) => v.localService && baseOf(v.lang) === baseOf(language));
  const best = voicesFor(own, language)[0];
  return best && voiceQuality(best) > 0 ? best : undefined;
}

/** Google's online voices go silent above double speed. */
export const maxRateFor = (voice?: VoiceInfo): number =>
  voice && !voice.localService && /^google\b/i.test(voice.name) ? 2 : MAX_RATE;

/** Keeps a speed within limits and on a step of 0.05. */
export const cleanRate = (rate: number, max = MAX_RATE): number =>
  Math.round(Math.min(max, Math.max(MIN_RATE, rate)) * 20) / 20;

/** "Microsoft Aria Online (Natural) - English (United States)" becomes "Aria". */
export function voiceLabel(voice: VoiceInfo): string {
  const name = voice.name
    .replace(/^Microsoft\s+/i, '')
    .replace(/\s+-\s+.*$/, '')
    .replace(/\s+Online\b/i, '')
    .replace(/\s*\((natural|premium|enhanced)\)/i, '')
    .trim();
  return name || voice.name;
}
