import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';

// the GPL requires the licence text to travel with the published app
const licence = {
  name: 'licence', apply: 'build',
  generateBundle() { this.emitFile({ type: 'asset', fileName: 'LICENSE.txt', source: readFileSync(new URL('./LICENSE', import.meta.url), 'utf8') }); },
};

// writes sw.js with the names of this release's files
const offline = {
  name: 'offline', apply: 'build', enforce: 'post',
  generateBundle(_, bundle) {
    const assets = Object.keys(bundle).filter((f) => f.startsWith('assets/')).sort();
    const shell = assets.filter((f) => bundle[f].isEntry || f.endsWith('.css'));
    const source = readFileSync(new URL('./src/sw.js', import.meta.url), 'utf8')
      .replace('__SHELL__', JSON.stringify(shell)).replace('__ASSETS__', JSON.stringify(assets));
    this.emitFile({ type: 'asset', fileName: 'sw.js', source });
  },
};

export default defineConfig({
  base: './',
  plugins: [licence, offline],
  worker: { format: 'es' },
  build: { target: 'es2022', chunkSizeWarningLimit: 1500 },
  // these load on demand inside a worker; listing them avoids a page reload on first use in dev
  optimizeDeps: { include: ['clipper-lib', 'dxf-parser', 'occt-import-js', '@mlightcad/libredwg-web', 'pdfjs-dist/legacy/build/pdf.mjs', '@huggingface/transformers'] },
});
