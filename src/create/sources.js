// Opens a file and returns a "source" the Create 3D dialog can work with:
//   raster:  { type: 'raster', canvas, image, px metadata }   pictures and PDF pages
//   drawing: { type: 'drawing', drawing }                     DWG / DXF line work
//   solids:  { type: 'solids', meshes }                       STEP / IGES / BREP, already 3D
import { BASE } from '../base.js';
import { pdfVectors } from './pdfvector.js';
import { planScale } from './scale.js';
import { guessMode } from './model.js';

const KINDS = {
  dwg: 'dwg', dxf: 'dxf', step: 'step', stp: 'step', iges: 'iges', igs: 'iges', brep: 'brep', brp: 'brep',
  pdf: 'pdf', png: 'image', jpg: 'image', jpeg: 'image', webp: 'image', gif: 'image', bmp: 'image', avif: 'image', svg: 'image',
};
export const extensionOf = (file) => file.name.split('.').pop().toLowerCase();
export const canCreateFrom = (file) => extensionOf(file) in KINDS || file.type.startsWith('image/');
export const CREATE_ACCEPT = Object.keys(KINDS).map((k) => '.' + k).join(',');

const MAX_SIDE = { image: 2000, plan: 3200, pdf: 3200 }; // plans keep more detail so that small dimensions stay readable

function readCad(file, kind) {
  return file.arrayBuffer().then((buffer) => new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./cad.worker.js', import.meta.url), { type: 'module' });
    const done = (fn, v) => { worker.terminate(); fn(v); };
    worker.onmessage = ({ data }) => (data.error ? done(reject, new Error(data.error)) : done(resolve, data.result));
    worker.onerror = (e) => done(reject, new Error(e.message || 'The CAD reader stopped unexpectedly.'));
    worker.postMessage({ buffer, kind }, [buffer]);
  }));
}

function newCanvas(w, h) {
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  return { canvas, ctx: canvas.getContext('2d', { willReadFrequently: true }) };
}

async function readImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image(); // applies phone-photo rotation and also handles SVG
    img.src = url;
    await img.decode().catch(() => { throw new Error('This picture format can’t be opened by your browser. Convert it to JPG or PNG (iPhone HEIC photos need converting too).'); });
    const w0 = img.naturalWidth || 1600, h0 = img.naturalHeight || 1200;
    const vector = extensionOf(file) === 'svg';
    const at = (side) => {
      const s = vector ? side / Math.max(w0, h0) : Math.min(1, side / Math.max(w0, h0));
      const { canvas, ctx } = newCanvas(Math.max(1, Math.round(w0 * s)), Math.max(1, Math.round(h0 * s)));
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      return { type: 'raster', kind: 'image', canvas, image: ctx.getImageData(0, 0, canvas.width, canvas.height) };
    };
    const source = at(MAX_SIDE.image), mode = guessMode(source);
    return { ...(mode === 'layout' && (vector || Math.max(w0, h0) > MAX_SIDE.image) ? at(MAX_SIDE.plan) : source), mode };
  } finally { URL.revokeObjectURL(url); }
}

async function openPdf(file) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const { default: workerSrc } = await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url');
  pdfjs.GlobalWorkerOptions.workerSrc = workerSrc;
  let doc;
  try {
    doc = await pdfjs.getDocument({ data: await file.arrayBuffer(), wasmUrl: BASE + 'pdfjs/', isEvalSupported: false }).promise;
  } catch (err) {
    throw new Error(err?.name === 'PasswordException' ? 'This PDF is password protected. Remove the password and try again.' : 'This PDF could not be opened. It may be damaged.');
  }
  const readContent = async (page, viewport) => {
    const [content, ops, layers] = await Promise.all([page.getTextContent(), page.getOperatorList(), doc.getOptionalContentConfig()]);
    const [a, b, c, d, e, f] = viewport.transform;
    const texts = content.items.filter((t) => t.str?.trim()).map((t) => {
      const [ta, tb, tc, td, x, y] = t.transform;
      const dir = [a * ta + c * tb, b * ta + d * tb], up = [a * tc + c * td, b * tc + d * td];
      const l = Math.hypot(...dir) || 1, height = Math.hypot(...up), width = t.width * viewport.scale;
      const p = [a * x + c * y + e, b * x + d * y + f];
      return { str: t.str, angle: Math.atan2(dir[1], dir[0]), width, height, x: p[0] + (dir[0] / l) * width / 2 + (up[0] * 0.35), y: p[1] + (dir[1] / l) * width / 2 + (up[1] * 0.35) };
    });
    return { texts, vector: pdfVectors(ops, pdfjs.OPS, viewport.transform, (g) => layers.isVisible(g)) };
  };
  const renderPage = async (n) => {
    const page = await doc.getPage(n);
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: MAX_SIDE.pdf / Math.max(base.width, base.height) });
    const { canvas, ctx } = newCanvas(Math.round(viewport.width), Math.round(viewport.height));
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvas, canvasContext: ctx, viewport }).promise;
    // a PDF point is 1/72 inch, so the paper size is known
    const paper = ((base.width / 72) * 0.0254) / canvas.width;
    const { texts, vector } = await readContent(page, viewport).catch((err) => { console.warn('Exact lines could not be read, using the picture', err); return { texts: [], vector: null }; });
    return { vector, scale: planScale({ texts, lines: vector?.lines ?? [], paper }), type: 'raster', kind: 'pdf', canvas, image: ctx.getImageData(0, 0, canvas.width, canvas.height), paperMetresPerPx: paper, page: n, pages: doc.numPages, renderPage };
  };
  return renderPage(1);
}

export async function openSource(file) {
  const kind = KINDS[extensionOf(file)] ?? (file.type.startsWith('image/') ? 'image' : null);
  if (kind === 'image') return readImage(file);
  if (kind === 'pdf') return openPdf(file);
  if (kind === 'dwg' || kind === 'dxf') {
    const drawing = await readCad(file, kind);
    if (!drawing.paths.length && !drawing.faces.length && !drawing.fills.length) {
      const solids = (drawing.skipped['3DSOLID'] || 0) + (drawing.skipped.BODY || 0) + (drawing.skipped.REGION || 0) + (drawing.skipped.SURFACE || 0);
      throw new Error(solids ? 'This drawing only contains AutoCAD 3D solids, which are stored in a closed format. In your CAD program, export it as STEP and open that instead.' : 'No lines or shapes were found in this drawing.');
    }
    return { type: 'drawing', kind, drawing };
  }
  if (kind) return { type: 'solids', kind, meshes: await readCad(file, kind) };
  throw new Error(`“.${extensionOf(file)}” files are not supported. Use an image, PDF, DWG, DXF, STEP or IGES file.`);
}
