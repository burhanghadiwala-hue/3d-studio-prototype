// Build that needs no outside hosts: the AI depth model is downloaded now and shipped with the app.
// Output: dist-hosted/, which can be put on any static web host.
import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, cpSync } from 'node:fs';
import { dirname } from 'node:path';

const MODEL = 'onnx-community/depth-anything-v2-small';
const cache = 'node_modules/.cache/models';
for (const f of ['config.json', 'preprocessor_config.json', 'onnx/model_quantized.onnx']) {
  const out = `${cache}/${MODEL}/${f}`;
  if (existsSync(out)) continue;
  console.log('downloading', f);
  mkdirSync(dirname(out), { recursive: true });
  const url = `https://huggingface.co/${MODEL}/resolve/main/${f}`;
  execSync(`curl -fsSL -o "${out}.part" "${url}" && mv "${out}.part" "${out}"`, { stdio: 'inherit' });
}
execSync('npx vite build --outDir dist-hosted --emptyOutDir', { stdio: 'inherit', env: { ...process.env, VITE_BUNDLED_MODEL: '1' } });
cpSync(cache, 'dist-hosted/models', { recursive: true });
