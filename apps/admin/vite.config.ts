import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Production builds are served from /admin/ by the API (apps/api/src/frontends.ts).
export default defineConfig(({ command }) => ({
  base: command === 'build' ? '/admin/' : '/',
  plugins: [
    react(),
  ],
  server: {
    port: 5175,
    strictPort: true,
    proxy: { '/api': 'http://127.0.0.1:3000' },
  },
}));
