/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import { resolve } from 'node:path';
import { VitePWA } from 'vite-plugin-pwa';

// Three pages: a landing page, the Station (broadcaster) and Ghostlight (receiver).
// Ghostlight is the installable, offline-first PWA.
export default defineConfig({
  base: './',
  build: {
    target: 'es2022',
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        station: resolve(__dirname, 'station.html'),
        ghostlight: resolve(__dirname, 'ghostlight.html'),
      },
    },
  },
  plugins: [
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: 'auto',
      includeAssets: ['icons/*.svg', 'icons/*.png'],
      manifest: {
        name: 'Ghostlight by DEAD AIR',
        short_name: 'Ghostlight',
        description: 'Receive emergency bulletins from radio broadcasts. Works with no internet and no signal.',
        start_url: './ghostlight.html',
        scope: './',
        display: 'standalone',
        orientation: 'portrait',
        background_color: '#050807',
        theme_color: '#050807',
        icons: [
          { src: 'icons/ghostlight-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icons/ghostlight-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icons/ghostlight-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,woff,woff2}'],
        maximumFileSizeToCacheInBytes: 6 * 1024 * 1024,
        navigateFallback: null,
      },
    }),
  ],
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
