import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  envDir: '../..', // read VITE_* variables from the repo-root .env
  plugins: [
    react(),
  ],
  server: {
    port: 5175,
    strictPort: true,
    proxy: { '/api': 'http://127.0.0.1:3000' },
  },
});
