import { useEffect, useState } from 'react';

export type Rgb = [number, number, number];

const channel = (v: number) => {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const luminance = ([r, g, b]: Rgb) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);

/** Contrast of white text on this color. */
export const whiteContrast = (rgb: Rgb) => 1.05 / (luminance(rgb) + 0.05);

/** Darkened until white text, and the quieter text beside it, reads easily. */
export function darkEnough(rgb: Rgb): Rgb {
  let out = rgb;
  while (whiteContrast(out) < 8) out = out.map((v) => Math.floor(v * 0.92)) as Rgb;
  return out;
}

/** The color a cover is remembered by: its most common strong color, or its plain average. */
export function mainColor(pixels: ArrayLike<number>): Rgb {
  const bins = new Map<number, { weight: number; sum: Rgb }>();
  const total: Rgb = [0, 0, 0];
  let count = 0;
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    if (pixels[i + 3] < 128) continue;
    const rgb: Rgb = [pixels[i], pixels[i + 1], pixels[i + 2]];
    rgb.forEach((v, k) => (total[k] += v));
    count++;
    const max = Math.max(...rgb);
    const strength = max === 0 ? 0 : (max - Math.min(...rgb)) / max;
    // Near-black, near-white and gray say little about a cover.
    if (max < 40 || strength < 0.25) continue;
    const key = (rgb[0] >> 5) * 64 + (rgb[1] >> 5) * 8 + (rgb[2] >> 5);
    const bin = bins.get(key) || { weight: 0, sum: [0, 0, 0] as Rgb };
    bin.weight += strength;
    rgb.forEach((v, k) => (bin.sum[k] += v * strength));
    bins.set(key, bin);
  }
  if (count === 0) return [51, 65, 85];
  const best = [...bins.values()].sort((a, b) => b.weight - a.weight)[0];
  // A few colored specks on a gray cover do not make it a colored one.
  if (best && best.weight > count * 0.02) return best.sum.map((v) => Math.round(v / best.weight)) as Rgb;
  return total.map((v) => Math.round(v / count)) as Rgb;
}

/** A second color from the cover that stands out against the first, or a pale tint of it when there is none. */
export function accentColor(pixels: ArrayLike<number>, main: Rgb): Rgb {
  const bins = new Map<number, { count: number; sum: Rgb }>();
  let count = 0;
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    if (pixels[i + 3] < 128) continue;
    count++;
    const rgb: Rgb = [pixels[i], pixels[i + 1], pixels[i + 2]];
    const key = (rgb[0] >> 5) * 64 + (rgb[1] >> 5) * 8 + (rgb[2] >> 5);
    const bin = bins.get(key) || { count: 0, sum: [0, 0, 0] as Rgb };
    bin.count++;
    rgb.forEach((v, k) => (bin.sum[k] += v));
    bins.set(key, bin);
  }
  let best: Rgb | null = null;
  let most = 0;
  for (const bin of bins.values()) {
    if (bin.count < count * 0.04) continue;
    const rgb = bin.sum.map((v) => Math.round(v / bin.count)) as Rgb;
    if ((luminance(rgb) + 0.05) / (luminance(main) + 0.05) < 3) continue;
    // Colorful ones count for more than white or gray.
    const score = bin.count * (0.25 + (Math.max(...rgb) - Math.min(...rgb)) / Math.max(...rgb));
    if (score > most) [best, most] = [rgb, score];
  }
  return best ?? (main.map((v) => Math.round(v + (255 - v) * 0.78)) as Rgb);
}

export interface BookColors {
  /** Dark enough for white text. */
  main: string;
  accent: string;
}

/** Slate, for books without a cover. */
const PLAIN: BookColors = { main: 'rgb(51 65 85)', accent: 'rgb(203 213 225)' };
const known = new Map<string, BookColors>();

async function readCover(url: string): Promise<BookColors> {
  const img = new Image();
  img.src = url;
  await img.decode();
  const canvas = document.createElement('canvas');
  canvas.width = 32;
  canvas.height = 48;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return PLAIN;
  ctx.drawImage(img, 0, 0, 32, 48);
  const { data } = ctx.getImageData(0, 0, 32, 48);
  const main = darkEnough(mainColor(data));
  return { main: `rgb(${main.join(' ')})`, accent: `rgb(${accentColor(data, main).join(' ')})` };
}

/** Two colors taken from a cover: a dark one for the background and one that stands out on it. */
export function useCoverColors(url: string | undefined): BookColors {
  const [, redraw] = useState(0);
  useEffect(() => {
    if (!url || known.has(url)) return;
    let live = true;
    readCover(url)
      .catch(() => PLAIN)
      .then((color) => {
        known.set(url, color);
        if (live) redraw((n) => n + 1);
      });
    return () => {
      live = false;
    };
  }, [url]);
  return (url && known.get(url)) || PLAIN;
}
