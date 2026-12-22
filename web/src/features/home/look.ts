import type { CSSProperties } from 'react';
import type { BookColors } from './coverColor';
import type { HomeModule, ModuleColor } from './layout';

type Palette = [bg: string, ink: string, mute: string, accent: string, track: string];

export const PALETTES: Record<Exclude<ModuleColor, 'book'>, Palette> = {
  yellow: ['#f5b91f', '#2e2002', '#4a3603', '#2e2002', '#cf960c'],
  orange: ['#ef7a37', '#2a0d08', '#40160c', '#2a0d08', '#c95a1c'],
  lilac: ['#dccbf2', '#2a1446', '#523a74', '#4c2889', '#bda3de'],
  blue: ['#bfdcf3', '#0c2747', '#24466e', '#143a66', '#93bfe2'],
  green: ['#047857', '#ffffff', '#d9f5ea', '#ffffff', '#35997d'],
  red: ['#b3263a', '#ffffff', '#ffe1e4', '#ffffff', '#d26473'],
  pink: ['#f6bfd2', '#43091f', '#6b2440', '#8a1645', '#df93ae'],
  violet: ['#5a35a5', '#ffffff', '#e6dcfb', '#ffffff', '#8465c4'],
  navy: ['#1e3a7b', '#ffffff', '#d5e0fa', '#a9c8ff', '#4a66a8'],
  mint: ['#b7e6cd', '#06311f', '#1f5139', '#0a5a38', '#86c5a4'],
  lime: ['#cfe05c', '#252b02', '#434c0a', '#2f3703', '#a5b636'],
  sand: ['#ead8b7', '#33240b', '#5b4520', '#6b4309', '#ccb487'],
  graphite: ['#343a46', '#ffffff', '#d3d9e4', '#ffd479', '#5b6474'],
  teal: ['#0b5563', '#eefbfd', '#c4e3e8', '#f6dd8b', '#2f7885'],
};

export const swatch = (color: ModuleColor, bookColor: string) => (color === 'book' ? bookColor : PALETTES[color][0]);
export const swatchInk = (color: ModuleColor) => (color === 'book' ? '#ffffff' : PALETTES[color][1]);

/** Continue reading takes its color from the book in both styles, unless a Bold one was given another. */
export const usesCover = (m: HomeModule) =>
  m.type === 'continue' ? m.style === 'classic' || m.color === 'book' : m.style === 'bold' && m.color === 'book';

/** The CSS variables for a module's colors, or nothing for the plain Classic card. */
export function moduleColors(m: HomeModule, book: BookColors): CSSProperties | undefined {
  if (m.style === 'classic' && !usesCover(m)) return undefined;
  const [bg, ink, mute, accent, track]: Palette = usesCover(m)
    ? [book.main, '#ffffff', 'rgb(255 255 255 / 0.84)', '#ffffff', 'rgb(255 255 255 / 0.28)']
    : PALETTES[m.color as Exclude<ModuleColor, 'book'>];
  return {
    '--m-bg': bg,
    '--m-ink': ink,
    '--m-mute': mute,
    '--m-accent': accent,
    '--m-track': track,
    // The circle behind the Bold banner's cover.
    '--m-pop': usesCover(m) ? book.accent : `color-mix(in srgb, ${bg} 45%, white)`,
  } as CSSProperties;
}
