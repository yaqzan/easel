import preact from '@preact/preset-vite';
import { defineConfig } from 'vite';

export default defineConfig({
  // Works at any address, a subfolder included.
  base: './',
  plugins: [preact()],
  build: { target: 'es2023', chunkSizeWarningLimit: 1500 },
  worker: { format: 'es' },
  // Only the worker imports it, so the dev server would find it at the first picture and reload the page.
  optimizeDeps: { include: ['ag-psd'] },
  // EASEL_HMR=0 keeps headless checks from being reloaded by someone else's edit.
  server: { hmr: process.env.EASEL_HMR !== '0' },
});
