import preact from '@preact/preset-vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [preact()],
  build: { target: 'es2023', chunkSizeWarningLimit: 1500 },
  worker: { format: 'es' },
  // EASEL_HMR=0 keeps headless checks from being reloaded by someone else's edit.
  server: { hmr: process.env.EASEL_HMR !== '0' },
});
