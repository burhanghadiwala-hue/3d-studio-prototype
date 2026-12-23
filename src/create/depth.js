import { BASE } from '../base.js';

let worker = null;
const cache = new WeakMap(); // image -> depth map

export async function estimateDepth(image, onProgress) {
  if (cache.has(image)) return cache.get(image);
  worker ??= new Worker(new URL('./depth.worker.js', import.meta.url), { type: 'module' });
  const result = await new Promise((resolve, reject) => {
    const fail = (why) => {
      console.error('AI depth:', why);
      worker.terminate(); worker = null;
      reject(new Error('AI depth is not available. It needs an internet connection the first time, to download the model. Turn it off to continue without it.'));
    };
    worker.onmessage = ({ data }) => (data.progress !== undefined ? onProgress(data.progress) : data.error ? fail(data.error) : resolve(data.result));
    worker.onerror = (e) => fail(e.message);
    worker.postMessage({ data: image.data, width: image.width, height: image.height, base: BASE });
  });
  cache.set(image, result);
  return result;
}
