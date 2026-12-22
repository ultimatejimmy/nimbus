import colors from 'tailwindcss/colors';
import plugin from 'tailwindcss/plugin';

// The warm colors, used wherever <html> has the class `paper`. Everything drawn in slate and emerald follows.
const PAPER = {
  light: {
    slate: { 50: '#f7f4ee', 100: '#f0ece4', 200: '#ddd6ca', 300: '#c9c0b1', 400: '#968d7e', 500: '#6d665a', 600: '#625c51', 700: '#48433a', 800: '#343129', 900: '#26241f', 950: '#131313' },
    emerald: { 50: '#e2ece5', 100: '#d0e2d6', 200: '#aed0ba', 300: '#7bb090', 400: '#458c62', 500: '#23754a', 600: '#176238', 700: '#176238', 800: '#124d2c', 900: '#0f3d24', 950: '#0a2717' },
  },
  dark: {
    slate: { 50: '#faf6ee', 100: '#f3eee4', 200: '#e2dcd0', 300: '#cfc9bd', 400: '#b8b2a7', 500: '#928d84', 600: '#5d5b58', 700: '#474645', 800: '#343433', 900: '#262626', 950: '#131313' },
    emerald: { 50: '#e2f4e9', 100: '#c4e8d2', 200: '#93d4ae', 300: '#55bf82', 400: '#31aa64', 500: '#2c9658', 600: '#176238', 700: '#145531', 800: '#124729', 900: '#103a23', 950: '#0b2517' },
  },
};

const HUES = ['slate', 'emerald'];
const channels = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(' ');
const variables = (set) =>
  Object.fromEntries(HUES.flatMap((hue) => Object.entries(set[hue]).map(([shade, hex]) => [`--${hue}-${shade}`, channels(hex)])));
const palette = (hue) =>
  Object.fromEntries(Object.keys(colors[hue]).map((shade) => [shade, `rgb(var(--${hue}-${shade}) / <alpha-value>)`]));

/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  darkMode: 'class',
  theme: {
    extend: {
      colors: { slate: palette('slate'), emerald: palette('emerald'), page: 'rgb(var(--page) / <alpha-value>)', button: 'rgb(var(--button) / <alpha-value>)', 'on-button': 'rgb(var(--on-button) / <alpha-value>)' },
      fontFamily: {
        sans: ['Inter', 'system-ui', 'sans-serif'],
        serif: ['"Literata Variable"', 'Literata', 'Georgia', 'serif'],
      },
    },
  },
  plugins: [
    plugin(({ addBase }) =>
      addBase({
        // The page behind the cards in light mode, a solid green button in dark mode, and the text on it.
        ':root': { ...variables(colors), '--page': channels(colors.slate[50]), '--button': channels(colors.emerald[500]), '--on-button': channels(colors.slate[950]) },
        ':root.paper': { ...variables(PAPER.light), '--page': channels('#eae5dc') },
        ':root.dark.paper': { ...variables(PAPER.dark), '--button': channels('#176238'), '--on-button': '255 255 255' },
      }),
    ),
  ],
};
