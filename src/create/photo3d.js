// Runs the photo models in a worker, one job at a time. The worker is closed after each job,
// which hands back the 1 GB or so of memory the models need.
import * as THREE from 'three';
import { bakeTexture } from './full3d.js';

let stop = null, gpu = true;
export const cancelPhotoJob = () => stop?.();

function run(job, image, alpha, onStage) {
  cancelPhotoJob();
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./photo.worker.js', import.meta.url), { type: 'module' });
    const end = (settle, value) => { worker.terminate(); if (stop === cancel) stop = null; settle(value); };
    const cancel = () => end(reject, Object.assign(new Error('Cancelled.'), { cancelled: true }));
    const fail = (why, offline) => {
      console.error('Photo model:', why);
      if (offline) return end(reject, new Error('The AI model could not be downloaded. Check your connection and try again; what was already downloaded is kept.'));
      if (/No object/.test(why)) return end(reject, new Error(why));
      if (!gpu) return end(reject, new Error(/No shape/.test(why) ? why : 'This device could not run the AI model, most likely because it ran out of memory. Close other tabs and try again, or use “Rounded”.'));
      gpu = false; // some graphics drivers fail on large models; the processor is slower but dependable
      end(() => run(job, image, alpha, onStage).then(resolve, reject));
    };
    stop = cancel;
    worker.onmessage = ({ data }) => (data.stage ? onStage(data.stage, data.progress) : data.error ? fail(data.error, data.offline) : end(resolve, data.result));
    worker.onerror = (e) => fail(e.message || 'the worker stopped');
    worker.postMessage({ job, image, alpha, gpu });
  });
}

export const cutOutObject = async (image, onStage) => (await run('cut', image, null, onStage)).mask;

// Closed, textured model of the object: { geometry (longest visible side = 1), canvas }
export async function photoTo3D(image, alpha, unwrap, onStage) {
  const model = await run('mesh', image, alpha, onStage);
  onStage('texture');
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(model.positions, 3));
  g.setIndex(new THREE.BufferAttribute(model.index, 1));
  g.computeVertexNormals();
  const geometry = await unwrap(g);
  const size = 2048, canvas = Object.assign(document.createElement('canvas'), { width: size, height: size });
  const pixels = bakeTexture(model, geometry.attributes.uv.array, geometry.index.array, image, alpha, model.frame, size);
  canvas.getContext('2d').putImageData(new ImageData(pixels, size, size), 0, 0);
  geometry.computeBoundingBox();
  const d = geometry.boundingBox.getSize(new THREE.Vector3()), k = 1 / Math.max(d.x, d.y);
  geometry.scale(k, k, k);
  return { geometry, canvas, match: model.iou };
}
