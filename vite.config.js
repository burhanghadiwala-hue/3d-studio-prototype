import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';

// the GPL requires the licence text to travel with the published app
const licence = {
  name: 'licence', apply: 'build',
  generateBundle() { this.emitFile({ type: 'asset', fileName: 'LICENSE.txt', source: readFileSync(new URL('./LICENSE', import.meta.url), 'utf8') }); },
};

export default defineConfig({
  base: './',
  plugins: [licence],
  worker: { format: 'es' },
  build: { target: 'es2022', chunkSizeWarningLimit: 1500 },
  // these load on demand inside a worker; listing them avoids a page reload on first use in dev
  optimizeDeps: { include: ['clipper-lib', 'dxf-parser', 'occt-import-js', '@mlightcad/libredwg-web', 'pdfjs-dist/legacy/build/pdf.mjs', '@huggingface/transformers'] },
});
