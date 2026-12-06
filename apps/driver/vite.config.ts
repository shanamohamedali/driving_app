import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

// Production builds are served from /driver/ by the API (apps/api/src/frontends.ts).
export default defineConfig(({ command }) => ({
  base: command === 'build' ? '/driver/' : '/',
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      manifest: {
        name: 'Povaam Driver',
        short_name: 'Povaam Driver',
        description: "Trips and earnings for Povaam drivers.",
        start_url: './',
        scope: './',
        display: 'standalone',
        theme_color: '#16181d',
        background_color: '#16181d',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // API calls always go to the network; only the app shell is cached.
        navigateFallbackDenylist: [/^\/api\//],
      },
    }),
  ],
  server: {
    port: 5174,
    strictPort: true,
    proxy: { '/api': 'http://127.0.0.1:3000' },
  },
}));
