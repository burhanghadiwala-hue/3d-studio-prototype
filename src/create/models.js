// AI models for photos. Fixed versions, so a change on the other side cannot alter results.
const HF = 'https://huggingface.co/', STORE = '3d-studio-models', PART = 32 * 1024 * 1024;
const files = (repo, revision, list) => list.map(([path, size]) => ({ name: path.split('/').pop(), size, url: `${HF}${repo}/resolve/${revision}/${path}` }));

export const CUTOUT = { files: files('studioludens/birefnet-lite-512', '962e67969ec6acec9c19fab76acee4f5e22e990c', [['onnx/model_fp16.onnx', 98484532]]) };
export const SHAPE = {
  files: files('cgb/triposr-onnx-webgpu', '6f63d20348a169e9a2f04bdd8c520816dd3200e0', [['triplane_q8.onnx', 885712], ['triplane_q8.onnx.data', 483785728], ['decoder.onnx', 173796]]),
};
export const megabytes = (...models) => Math.round(models.flatMap((m) => m.files).reduce((n, f) => n + f.size, 0) / 1e6);

const parts = (f) => Array.from({ length: Math.ceil(f.size / PART) }, (_, i) => ({ key: `${f.url}?part=${i}`, from: i * PART, to: Math.min(f.size, (i + 1) * PART) }));
const store = () => globalThis.caches?.open(STORE).catch(() => null);

export async function isSaved(...models) {
  const cache = await store();
  if (!cache) return false;
  const found = await Promise.all(models.flatMap((m) => m.files).flatMap(parts).map((p) => cache.match(p.key)));
  return found.every(Boolean);
}

// Downloads in parts that are kept as they arrive, so a broken connection does not start over.
export async function loadFile(f, onBytes) {
  const cache = await store(), out = new Uint8Array(f.size);
  let done = 0;
  for (const p of parts(f)) {
    const length = p.to - p.from;
    let bytes = await cache?.match(p.key).then((r) => r?.arrayBuffer());
    if (bytes?.byteLength !== length) {
      bytes = await fetchPart(f.url, p, length, (n) => onBytes(done + n));
      await cache?.put(p.key, new Response(bytes)).catch(() => {}); // storage may be full
    }
    out.set(new Uint8Array(bytes), p.from);
    onBytes(done += length);
  }
  return out;
}

async function fetchPart(url, { from, to }, length, onBytes) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { headers: { Range: `bytes=${from}-${to - 1}` } });
      if (res.status !== 206 && !(res.status === 200 && from === 0 && +res.headers.get('content-length') === length)) throw new Error(`HTTP ${res.status}`);
      const out = new Uint8Array(length);
      let n = 0;
      for (const reader = res.body.getReader(); ;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (n + value.length > length) throw new Error('Unexpected size');
        out.set(value, n); onBytes(n += value.length);
      }
      if (n !== length) throw new Error('Connection lost');
      return out;
    } catch (err) {
      if (attempt >= 3) throw Object.assign(new Error(`Model download failed: ${err.message}`), { offline: true });
      await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }
}
