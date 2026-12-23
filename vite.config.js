import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  worker: { format: 'es' },
  build: { target: 'es2022', chunkSizeWarningLimit: 1500 },
  // these load on demand inside a worker; listing them avoids a page reload on first use in dev
  optimizeDeps: { include: ['clipper-lib', 'dxf-parser', 'occt-import-js', '@mlightcad/libredwg-web', 'pdfjs-dist/legacy/build/pdf.mjs', '@huggingface/transformers'] },
});
