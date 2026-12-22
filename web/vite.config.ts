import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  base: process.env.VITE_BASE_PATH || '/',
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.svg', 'apple-touch-icon-180x180.png'],
      workbox: {
        cleanupOutdatedCaches: true,
        clientsClaim: true,
        skipWaiting: true,
        // The voice test is a separate page: not downloaded with the app, and not answered by it.
        globIgnores: ['voice-test/**'],
        navigateFallbackDenylist: [/\/voice-test\//],
        // Reading fonts are kept once used, instead of every font being downloaded up front.
        runtimeCaching: [
          {
            urlPattern: ({ request }) => request.destination === 'font',
            handler: 'CacheFirst',
            options: { cacheName: 'reader-fonts', expiration: { maxEntries: 60 } },
          },
        ],
      },
      manifest: {
        name: 'Nimbus Cloud Library & Reader',
        short_name: 'Nimbus',
        description: 'Zero-self-hosting ebook library, Whispersync, highlights, and reading stats.',
        theme_color: '#1a1a1a',
        background_color: '#131313',
        display: 'standalone',
        icons: [
          {
            src: 'favicon.svg',
            sizes: 'any',
            type: 'image/svg+xml',
          },
          {
            src: 'pwa-192x192.png',
            sizes: '192x192',
            type: 'image/png',
          },
          {
            src: 'pwa-512x512.png',
            sizes: '512x512',
            type: 'image/png',
          },
          {
            src: 'maskable-icon-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
    }),
  ],
  build: {
    target: 'esnext',
  },
  server: {
    port: 5180,
  },
  preview: {
    port: 4180,
  },
});
