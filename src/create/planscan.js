// Starts the plan reader in a worker, one plan at a time.
let stop = null;
export const cancelPlanScan = () => stop?.();

// onlyCheck: just answers whether this is a plan at all
export function scanPlan(image, onStage, onlyCheck = false) {
  cancelPlanScan();
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./plan.worker.js', import.meta.url), { type: 'module' });
    const end = (settle, value) => { worker.terminate(); if (stop === cancel) stop = null; settle(value); };
    const cancel = () => end(reject, Object.assign(new Error('Cancelled.'), { cancelled: true }));
    stop = cancel;
    worker.onmessage = ({ data }) => (data.stage ? onStage(data.stage) : data.error ? end(reject, new Error(data.error)) : end(resolve, data.result));
    worker.onerror = (e) => end(reject, new Error(e.message || 'the worker stopped'));
    worker.postMessage({ image, onlyCheck });
  });
}
