import { defineConfig } from 'vite';
import { fill } from './src/ui/partials.ts';

/** The server gives out this folder as /landing/. The pictures in `ride` and `icon.svg` live there, the build writes `index.html` and `assets` next to them. */
const OUT = '../src/deputy/pages/landing';

export default defineConfig({
  base: '/landing/',
  publicDir: false,
  // The thread that unpacks the pictures is a module like the rest, and finds its decoder by itself.
  worker: { format: 'es' },
  optimizeDeps: { exclude: ['@jsquash/webp'] },
  build: { target: 'es2022', outDir: OUT, emptyOutDir: false },
  plugins: [{ name: 'deputy-partials', transformIndexHtml: { order: 'pre', handler: fill } }],
});
