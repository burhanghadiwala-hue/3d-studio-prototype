// Cuts an object out of a photo and rebuilds it in 3D, on this device.
// BiRefNet lite finds the object, TripoSR estimates its whole shape, back included.
// Only the model files are downloaded, once; the picture is never sent anywhere.
import * as ort from 'onnxruntime-web/webgpu';
import ortMjs from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url';
import ortWasm from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';
import { CUTOUT, SHAPE, loadFile } from './models.js';
import { SIZE, resample, frameObject, planeFeatures, sampleField, surfaceNets, dropSpecks, smooth, calmHighlights, fitToPhoto } from './full3d.js';

ort.env.wasm.wasmPaths = { mjs: new URL(ortMjs, self.location.origin).href, wasm: new URL(ortWasm, self.location.origin).href };
ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(8, navigator.hardwareConcurrency || 4) : 1;
ort.env.logLevel = 'error';

const say = (stage, progress) => self.postMessage({ stage, progress });
const load = (files) => {
  const total = files.reduce((n, f) => n + f.size, 0), got = files.map(() => 0);
  return Promise.all(files.map((f, i) => loadFile(f, (n) => { got[i] = n; say('download', got.reduce((a, b) => a + b) / total); })));
};

async function graphicsCard(needsHalf, gpu) {
  if (!gpu) return false;
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' }).catch(() => null);
  return !!adapter && !(adapter.info?.isFallbackAdapter ?? adapter.isFallbackAdapter) && (!needsHalf || adapter.features.has('shader-f16'));
}
const session = (data, gpu, options) => ort.InferenceSession.create(data, { executionProviders: [gpu ? 'webgpu' : 'wasm'], logSeverityLevel: 3, ...options });

async function cutOut(image, allowGpu) {
  const [model] = await load(CUTOUT.files);
  say('cut');
  const { width: w, height: h } = image, px = resample(image, new Float32Array(w * h).fill(1), 0, 0, w / SIZE, h / SIZE, SIZE);
  const input = new Float32Array(3 * SIZE * SIZE), n = SIZE * SIZE;
  [[0.485, 0.229], [0.456, 0.224], [0.406, 0.225]].forEach(([mean, std], c) => { for (let i = 0; i < n; i++) input[c * n + i] = (px[i * 4 + c] - mean) / std; });
  const s = await session(model, await graphicsCard(true, allowGpu));
  const result = await s.run({ [s.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, SIZE, SIZE]) });
  const raw = result[s.outputNames[0]].data, small = Float32Array.from(raw, (v) => 1 / (1 + Math.exp(-v)));
  await s.release();
  if (!small.every(Number.isFinite)) throw new Error('The cut-out came back empty.');
  const mask = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const u = Math.min(SIZE - 1.001, Math.max(0, ((x + 0.5) / w) * SIZE - 0.5)), v = Math.min(SIZE - 1.001, Math.max(0, ((y + 0.5) / h) * SIZE - 0.5));
    const i = (v | 0) * SIZE + (u | 0), fx = u % 1, fy = v % 1;
    mask[y * w + x] = (small[i] * (1 - fx) + small[i + 1] * fx) * (1 - fy) + (small[i + SIZE] * (1 - fx) + small[i + SIZE + 1] * fx) * fy;
  }
  return { result: { mask }, transfer: [mask.buffer] };
}

async function rebuild(image, alpha, allowGpu) {
  const { input, mask, frame } = frameObject(image, alpha);
  let [graph, weights, small] = await load(SHAPE.files);
  const gpu = await graphicsCard(false, allowGpu);
  say(gpu ? 'shape-fast' : 'shape');
  const encoder = await session(graph, gpu, { externalData: [{ path: SHAPE.files[1].name, data: weights }] });
  weights = null;
  const planes = (await encoder.run({ image: new ort.Tensor('float32', input, [1, 3, SIZE, SIZE]) })).triplane.data;
  await encoder.release();
  if (!Number.isFinite(planes[0]) || planes.every((v) => v === planes[0])) throw new Error('The shape came back empty.');
  const decoder = await session(small, false);
  const decode = async (points, count) => {
    const r = await decoder.run({ features: new ort.Tensor('float32', planeFeatures(planes, points, count), [count, 120]) });
    return { density: r.density.data, color: r.color.data };
  };
  const mesh = smooth(dropSpecks(surfaceNets(await sampleField(decode, 96, (p) => say('surface', p)))));
  if (!mesh.index.length) throw new Error('No shape could be made from this picture.');
  const n = mesh.positions.length / 3, colors = new Float32Array(n * 3);
  for (let s = 0; s < n; s += 65536) { const c = Math.min(65536, n - s); colors.set((await decode(mesh.positions.subarray(s * 3, (s + c) * 3), c)).color, s * 3); }
  calmHighlights(mesh, colors);
  const fitted = fitToPhoto(mesh, mask);
  return { result: { ...fitted, colors, frame }, transfer: [fitted.positions.buffer, fitted.index.buffer, fitted.place.buffer, colors.buffer] };
}

self.onmessage = async ({ data: { job, image, alpha, gpu } }) => {
  try {
    const { result, transfer } = await (job === 'cut' ? cutOut(image, gpu) : rebuild(image, alpha, gpu));
    self.postMessage({ result }, transfer);
  } catch (err) { self.postMessage({ error: err?.message || String(err), offline: !!err?.offline }); }
};
