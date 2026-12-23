// "Create 3D" dialog: pick a file, check what was detected on a live preview, build the model.
import { openSource, CREATE_ACCEPT } from './sources.js';
import { estimateDepth } from './depth.js';
import { pointInShape } from './shapes.js';
import { MODES, DEFAULTS, guessMode, guessRoles, guessUnit, guessPictureScale, drawingFrame, computeOutlines, nativeSize, buildModel } from './model.js';

const UNITS = [['Millimetres', 0.001], ['Centimetres', 0.01], ['Metres', 1], ['Inches', 0.0254], ['Feet', 0.3048]];
const round = (v, d = 2) => +v.toFixed(d);

const HTML = `
  <div class="cr-head">
    <h2 id="cr-title">Create 3D</h2>
    <span id="cr-file" class="muted"></span>
    <button id="cr-other" class="hidden">Choose another file</button>
    <button id="cr-close" aria-label="Close">✕</button>
  </div>
  <label id="cr-drop" class="cr-drop">
    <input id="cr-input" type="file" accept="${CREATE_ACCEPT}" />
    <strong>Drop a file here, or click to choose</strong>
    <span>Images (JPG, PNG, WebP, SVG) · PDF · DWG · DXF · STEP · IGES</span>
    <span class="muted">Files are processed on this device and are not uploaded.</span>
  </label>
  <div id="cr-work" class="cr-work hidden">
    <div class="cr-preview">
      <canvas id="cr-canvas"></canvas>
      <div class="cr-tools seg" id="cr-tools">
        <button data-tool="pan" class="on" title="Drag to move, wheel to zoom">Move</button>
        <button data-tool="crop" title="Drag a box around the part you want">Crop</button>
        <button data-tool="measure" title="Click two points a known distance apart to set the scale">Set scale</button>
        <button data-tool="erase" title="Click a detected shape to leave it out, click again to bring it back">Remove</button>
      </div>
      <form id="cr-measure" class="cr-measure hidden">
        <label>Real distance <input id="cr-distance" type="number" min="0" step="any" required /></label>
        <select id="cr-distance-unit" aria-label="Unit"><option value="1">m</option><option value="0.01">cm</option><option value="0.001">mm</option><option value="0.3048">ft</option></select>
        <button class="primary">Set</button>
      </form>
      <div id="cr-status" class="cr-status" role="status"></div>
    </div>
    <div class="cr-side">
      <div class="cr-controls" id="cr-controls"></div>
      <div class="cr-foot"><button id="cr-create" class="primary">Create 3D</button></div>
    </div>
  </div>`;

export function setupCreateDialog({ dialog, onModel, onSolids, onError }) {
  dialog.innerHTML = HTML;
  const $ = (id) => dialog.querySelector('#' + id);
  const canvas = $('cr-canvas'), ctx = canvas.getContext('2d');
  let source = null, s = null, out = null, fileName = '';
  let tool = 'pan', view = { x: 0, y: 0, k: 1 }, drag = null, measure = [], loadId = 0, timer = 0;

  // --- files -------------------------------------------------------------------
  async function open(file) {
    const id = ++loadId;
    if (!dialog.open) dialog.showModal();
    status(`Opening ${file.name}…`);
    $('cr-drop').classList.add('busy');
    showDropError('');
    $('cr-drop').querySelector('strong').textContent = `Opening ${file.name}…`;
    try {
      const src = await openSource(file);
      if (id !== loadId) return;
      if (src.type === 'solids') { dialog.close(); reset(); await onSolids(src.meshes, file.name); return; }
      fileName = file.name;
      start(src);
    } catch (err) {
      if (id !== loadId) return;
      console.error(err);
      reset();
      showDropError(err.message || String(err));
    } finally { $('cr-drop').classList.remove('busy'); }
  }

  function start(src) {
    source = src;
    s = { ...DEFAULTS, erased: [], mode: guessMode(src) };
    if (src.type === 'drawing') {
      src.frame = drawingFrame(src.drawing);
      s.unit = guessUnit(src, src.frame);
      s.roles = guessRoles(src.drawing.layers);
      if (!Object.values(s.roles).includes('wall')) for (const l of src.drawing.layers) if (l.visible) s.roles[l.name] = 'wall';
      // small drawings are parts, not buildings
      if (s.mode === 'layout' && Math.max(src.frame.w, src.frame.h) * s.unit < 1.5) s.mode = 'part';
    } else s.metresPerPx = src.paperMetresPerPx ? src.paperMetresPerPx * 100 : 12 / src.image.width;
    if (src.kind === 'image' && s.mode === 'layout') s.metresPerPx = guessPictureScale(src, s);
    $('cr-drop').classList.add('hidden');
    $('cr-work').classList.remove('hidden');
    $('cr-other').classList.remove('hidden');
    $('cr-file').textContent = fileName;
    setTool('pan');
    resize();
    fit();
    update(true);
  }

  function reset() {
    source = null; out = null;
    $('cr-work').classList.add('hidden');
    $('cr-other').classList.add('hidden');
    $('cr-drop').classList.remove('hidden');
    $('cr-file').textContent = '';
    showDropError('');
  }
  function showDropError(msg) {
    const el = $('cr-drop').querySelector('strong');
    el.textContent = msg || 'Drop a file here, or click to choose';
    el.classList.toggle('error', !!msg);
  }

  // --- detection ----------------------------------------------------------------
  const status = (t) => { $('cr-status').textContent = t; };
  function update(redrawControls = false) {
    if (redrawControls) renderControls();
    status('Detecting…');
    $('cr-create').disabled = true;
    clearTimeout(timer);
    timer = setTimeout(() => {
      try {
        out = computeOutlines(source, s);
        describe();
        syncControls();
      } catch (err) { console.error(err); out = null; status('Detection failed: ' + err.message); }
      draw();
    }, 120);
  }

  function describe() {
    const n = out.main.length + (out.objects?.length ?? 0);
    let text;
    if (s.mode === 'faces') text = `${source.drawing.faces.length} faces found in the drawing.`;
    else if (!n) text = s.mode === 'layout' ? 'No walls found. Change the wall style or line darkness, or crop to the plan.' : 'No object found. Adjust the background setting, or crop closer.';
    else if (s.mode === 'layout') {
      const style = { solid: 'filled walls', double: 'double-line walls', single: 'single-line walls' }[out.style];
      const area = out.floor?.length ? out.R.area(out.floor.map((f) => out.R.toInt(f.outer))) : 0;
      text = `Found ${style ?? 'objects'}${area ? ` around ${round(Math.abs(area), 1)} m² of floor` : ''}. Check the scale before you create.`;
    } else if (s.mode === 'relief') text = 'The whole picture will be used. Crop it to use a part.';
    else text = `${out.main.length === 1 ? '1 shape' : out.main.length + ' shapes'} found.`;
    const skipped = source.type === 'drawing' && Object.entries(source.drawing.skipped).filter(([, c]) => c).map(([t, c]) => `${c} ${t}`).join(', ');
    status(text + (skipped ? ` Not supported and left out: ${skipped}.` : ''));
    $('cr-create').disabled = s.mode !== 'faces' && !n;
  }

  // --- controls ------------------------------------------------------------------
  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
  let syncers = [];
  const syncControls = () => syncers.forEach((f) => f());

  function slider(label, { min, max, step, get, set, show }) {
    const value = el('output'), input = el('input', { type: 'range', min, max, step });
    const sync = () => { input.value = get(); value.textContent = show(get()); };
    input.addEventListener('input', () => { set(+input.value); value.textContent = show(+input.value); update(); });
    syncers.push(sync); sync();
    return el('label', { className: 'cr-row' }, el('span', { textContent: label }), value, input);
  }
  function number(label, unit, { get, set, step = 'any', min = 0 }) {
    const input = el('input', { type: 'number', min, step });
    const sync = () => { if (document.activeElement !== input) input.value = get(); };
    input.addEventListener('change', () => { if (+input.value > 0) { set(+input.value); update(); } else sync(); });
    syncers.push(sync); sync();
    return el('label', { className: 'cr-row' }, el('span', { textContent: label }), el('span', { className: 'cr-num' }, input, el('span', { className: 'muted', textContent: unit })));
  }
  function choice(label, options, get, set) {
    const sel = el('select');
    for (const [text, v] of options) sel.append(new Option(text, v));
    const sync = () => { sel.value = get(); };
    sel.addEventListener('change', () => { set(sel.value); update(); });
    syncers.push(sync); sync();
    return el('label', { className: 'cr-row' }, el('span', { textContent: label }), sel);
  }
  function check(label, get, set) {
    const input = el('input', { type: 'checkbox', checked: get() });
    input.addEventListener('change', () => { set(input.checked); update(); });
    return el('label', { className: 'cr-check' }, input, label);
  }
  const section = (title, ...kids) => el('section', {}, el('h2', { textContent: title }), ...kids.filter(Boolean));

  function renderControls() {
    syncers = [];
    const box = $('cr-controls'), raster = source.type === 'raster', layout = s.mode === 'layout';
    const modes = Object.keys(MODES).filter((m) => (m === 'relief' ? raster : m === 'faces' ? !raster && source.drawing.faces.length : raster || source.drawing.paths.length));
    const cards = el('div', { className: 'cr-modes' }, ...modes.map((m) => {
      const b = el('button', { type: 'button', textContent: MODES[m].label, className: m === s.mode ? 'on' : '' });
      b.setAttribute('aria-pressed', m === s.mode);
      b.addEventListener('click', () => { s.mode = m; s.size = null; s.erased = []; update(true); });
      return b;
    }));
    const list = [section('What is it?', cards, el('p', { className: 'hint', textContent: MODES[s.mode].hint }))];

    if (raster && source.pages > 1) {
      const pages = Array.from({ length: source.pages }, (_, i) => [`Page ${i + 1} of ${source.pages}`, i + 1]);
      const sel = choice('PDF page', pages, () => source.page, () => {});
      sel.querySelector('select').addEventListener('change', async (e) => {
        clearTimeout(timer);
        const id = ++loadId, n = +e.target.value;
        status(`Opening page ${n}…`);
        const keep = s.mode;
        try {
          const page = await source.renderPage(n);
          if (id !== loadId) return;
          start(page);
          s.mode = keep;
          update(true);
        } catch (err) { if (id === loadId) { status('This page could not be opened: ' + err.message); } }
      });
      list.push(section('Page', sel));
    }

    const scale = [];
    if (source.type === 'drawing') {
      const known = UNITS.some(([, v]) => v === s.unit);
      scale.push(choice('Drawing units', known ? UNITS : [...UNITS, ['Custom', s.unit]], () => s.unit, (v) => { s.unit = +v; s.size = null; }));
    } else if (layout) {
      scale.push(source.paperMetresPerPx
        ? number('Drawing scale 1 :', '', { get: () => round(s.metresPerPx / source.paperMetresPerPx, 1), set: (v) => { s.metresPerPx = source.paperMetresPerPx * v; } })
        : number('Picture width', 'm', { get: () => round(s.metresPerPx * source.image.width), set: (v) => { s.metresPerPx = v / source.image.width; } }));
      scale.push(el('p', { className: 'hint', textContent: 'Not sure? Use “Set scale” on the preview and click both ends of something you know the length of, such as a dimension line.' }));
    }
    if (!layout && s.mode !== 'faces') scale.push(number('Longest side', 'cm', { get: () => round((s.size ?? (out?.metres ? nativeSize(out) : 0.3)) * 100, 2), set: (v) => { s.size = v / 100; } }));
    if (scale.length) list.push(section('Size', ...scale));

    if (layout) {
      list.push(section('Walls',
        choice('Drawn as', [['Detect for me', 'auto'], ['Filled in', 'solid'], ['Two lines', 'double'], ['One line', 'single']], () => s.wallStyle, (v) => { s.wallStyle = v; }),
        slider('Height', { min: 0.2, max: 6, step: 0.05, get: () => s.wallHeight, set: (v) => { s.wallHeight = v; }, show: (v) => `${v.toFixed(2)} m` }),
        slider('Thickest wall', { min: 0.1, max: 0.8, step: 0.05, get: () => s.maxWall, set: (v) => { s.maxWall = v; }, show: (v) => `${Math.round(v * 100)} cm` }),
        slider('One-line wall thickness', { min: 0.05, max: 0.5, step: 0.01, get: () => s.thickness, set: (v) => { s.thickness = v; }, show: (v) => `${Math.round(v * 100)} cm` }),
        raster && slider('Line darkness', { min: 0.05, max: 0.95, step: 0.01, get: () => s.threshold ?? out?.autoThreshold ?? 0.5, set: (v) => { s.threshold = v; }, show: (v) => `${Math.round(v * 100)}%` }),
        choice('Floor', [...(raster ? [['Show the drawing', 'drawing'], ['Wood', 'wood']] : [['Wood', 'drawing']]), ['No floor', 'none']], () => s.floor, (v) => { s.floor = v; })));
    } else if (raster && s.mode !== 'relief') {
      list.push(section('Outline',
        slider('Background removal', { min: 2, max: 80, step: 1, get: () => Math.round(s.tolerance ?? out?.autoTolerance ?? 20), set: (v) => { s.tolerance = v; }, show: (v) => `${v}` }),
        check('Cut out holes', () => s.keepHoles, (v) => { s.keepHoles = v; }),
        el('p', { className: 'hint', textContent: 'Works best with a plain background that contrasts with the object.' })));
    }
    if (s.mode === 'part') list.push(section('Shape',
      slider('Thickness', { min: 0.005, max: 1, step: 0.005, get: () => s.depth, set: (v) => { s.depth = v; }, show: (v) => `${round(v * (s.size ?? (out?.metres ? nativeSize(out) : 0.3)) * 100)} cm` }),
      check('Rounded edges', () => s.bevel, (v) => { s.bevel = v; })));
    if (s.mode === 'round') list.push(section('Shape', choice('Centre line', [['Middle of the shape', 'centre'], ['Left edge (half profile)', 'left'], ['Right edge (half profile)', 'right']], () => s.axis, (v) => { s.axis = v; })));
    if (s.mode === 'solid') list.push(section('Shape',
      raster && check('Use AI depth', () => s.aiDepth, (v) => { s.aiDepth = v; }),
      raster && el('p', { className: 'hint', textContent: 'Estimates the real shape from the photo. Downloads a model of about 27 MB the first time. Your picture stays on this device.' }),
      slider('Fullness', { min: 0.15, max: 1.6, step: 0.05, get: () => s.fullness, set: (v) => { s.fullness = v; }, show: (v) => `${Math.round(v * 100)}%` })));
    if (s.mode === 'relief') list.push(section('Shape',
      slider('Height', { min: 0.01, max: 0.5, step: 0.01, get: () => s.reliefHeight, set: (v) => { s.reliefHeight = v; }, show: (v) => `${Math.round(v * 100)}%` }),
      slider('Smoothing', { min: 0, max: 0.04, step: 0.002, get: () => s.smooth, set: (v) => { s.smooth = v; }, show: (v) => `${Math.round(v * 2500)}%` }),
      check('Dark areas stand out', () => s.invert, (v) => { s.invert = v; }),
      check('Use AI depth', () => s.aiDepth, (v) => { s.aiDepth = v; }),
      el('p', { className: 'hint', textContent: 'Estimates the real shape from the photo. Downloads a model of about 27 MB the first time. Your picture stays on this device.' })));

    if (source.type === 'drawing' && s.mode !== 'faces') {
      const roles = layout ? [['Walls', 'wall'], ['Furniture', 'object'], ['Leave out', 'ignore']] : [['Use', 'wall'], ['Leave out', 'ignore']];
      list.push(section('Layers',
        layout && slider('Furniture height', { min: 0.1, max: 3, step: 0.05, get: () => s.objectHeight, set: (v) => { s.objectHeight = v; }, show: (v) => `${v.toFixed(2)} m` }),
        ...source.drawing.layers.toSorted((a, b) => a.name.localeCompare(b.name)).map((l) => choice(l.name, roles, () => (!layout && s.roles[l.name] === 'object' ? 'wall' : s.roles[l.name]), (v) => { s.roles[l.name] = v; }))));
    }
    if (s.crop || s.erased.length) {
      const b = el('button', { type: 'button', textContent: 'Undo crop and removals' });
      b.addEventListener('click', () => { s.crop = null; s.erased = []; update(true); });
      list.push(section('Edits', b));
    }
    const top = box.scrollTop;
    box.replaceChildren(...list);
    box.scrollTop = top;
  }

  // --- preview --------------------------------------------------------------------
  const extent = () => (source.type === 'raster'
    ? { x: 0, y: 0, w: source.image.width, h: source.image.height }
    : { x: source.frame.x0, y: -source.frame.y1, w: source.frame.w, h: source.frame.h });
  const toScreen = (x, y) => [x * view.k + view.x, y * view.k + view.y];
  const toViewPt = (e) => { const r = canvas.getBoundingClientRect(); return [(e.clientX - r.left - view.x) / view.k, (e.clientY - r.top - view.y) / view.k]; };

  function fit() {
    const e = extent(), w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    view.k = Math.min((w - 40) / e.w, (h - 110) / e.h);
    view.x = (w - e.w * view.k) / 2 - e.x * view.k;
    view.y = (h - e.h * view.k) / 2 - e.y * view.k;
  }
  function resize() {
    const d = Math.min(devicePixelRatio || 1, 2);
    canvas.width = Math.round(canvas.clientWidth * d);
    canvas.height = Math.round(canvas.clientHeight * d);
  }

  function draw() {
    if (!source) return;
    const d = canvas.width / (canvas.clientWidth || 1);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#e9eaee';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(d, 0, 0, d, 0, 0);
    if (source.type === 'raster') {
      ctx.drawImage(source.canvas, view.x, view.y, source.canvas.width * view.k, source.canvas.height * view.k);
    } else {
      ctx.lineWidth = 1;
      for (const role of ['ignore', 'object', 'wall']) {
        ctx.strokeStyle = role === 'ignore' ? '#b9bdc7' : role === 'object' ? '#7a5b3a' : '#23262e';
        ctx.beginPath();
        for (const p of source.drawing.paths) {
          if (s.roles[p.layer] !== role) continue;
          p.pts.forEach(([x, y], i) => ctx[i ? 'lineTo' : 'moveTo'](...toScreen(x, -y)));
          if (p.closed) ctx.closePath();
        }
        for (const f of source.drawing.faces) {
          if (s.roles[f.layer] !== role) continue;
          f.pts.forEach(([x, y], i) => ctx[i ? 'lineTo' : 'moveTo'](...toScreen(x, -y)));
          ctx.closePath();
        }
        ctx.stroke();
      }
    }
    if (out && s.mode !== 'relief') {
      const fill = (shapes, color, line) => {
        ctx.beginPath();
        for (const q of shapes) for (const r of [q.outer, ...q.holes]) { r.forEach(([x, y], i) => ctx[i ? 'lineTo' : 'moveTo'](...toScreen(...out.toView(x, y)))); ctx.closePath(); }
        ctx.fillStyle = color; ctx.fill('evenodd');
        if (line) { ctx.strokeStyle = line; ctx.lineWidth = 1.5; ctx.stroke(); }
      };
      fill(out.floor ?? [], 'rgba(60,130,230,0.13)');
      fill(out.hidden ?? [], 'rgba(120,125,135,0.35)', '#7b808c');
      fill(out.objects ?? [], 'rgba(122,91,58,0.45)', '#7a5b3a');
      fill(out.main, 'rgba(255,130,20,0.5)', '#d95f00');
    }
    const crop = drag?.crop ?? s.crop;
    if (crop) {
      const [x0, y0] = toScreen(crop.x0, crop.y0), [x1, y1] = toScreen(crop.x1, crop.y1);
      ctx.fillStyle = 'rgba(20,22,28,0.45)';
      ctx.beginPath(); ctx.rect(0, 0, canvas.clientWidth, canvas.clientHeight); ctx.rect(x0, y0, x1 - x0, y1 - y0); ctx.fill('evenodd');
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
    }
    if (measure.length) {
      ctx.strokeStyle = ctx.fillStyle = '#1463ff'; ctx.lineWidth = 2;
      ctx.beginPath(); measure.forEach((p, i) => ctx[i ? 'lineTo' : 'moveTo'](...toScreen(...p))); ctx.stroke();
      for (const p of measure) { ctx.beginPath(); ctx.arc(...toScreen(...p), 5, 0, 7); ctx.fill(); }
    }
  }

  function setTool(t) {
    tool = t; measure = [];
    $('cr-measure').classList.add('hidden');
    dialog.querySelectorAll('#cr-tools button').forEach((b) => b.classList.toggle('on', b.dataset.tool === t));
    canvas.style.cursor = { pan: 'grab', crop: 'crosshair', measure: 'crosshair', erase: 'pointer' }[t];
    draw();
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (!source) return;
    canvas.setPointerCapture(e.pointerId);
    drag = { sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y, start: toViewPt(e), pan: tool === 'pan' || e.button === 1 || e.altKey };
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag) return;
    if (drag.pan) { view.x = drag.vx + e.clientX - drag.sx; view.y = drag.vy + e.clientY - drag.sy; draw(); }
    else if (tool === 'crop') {
      const [x, y] = toViewPt(e), [a, b] = drag.start;
      drag.crop = { x0: Math.min(a, x), y0: Math.min(b, y), x1: Math.max(a, x), y1: Math.max(b, y) };
      draw();
    }
  });
  canvas.addEventListener('pointerup', (e) => {
    const d = drag; drag = null;
    if (!d || d.pan) return;
    const p = toViewPt(e);
    if (tool === 'crop') {
      if (d.crop && Math.min(d.crop.x1 - d.crop.x0, d.crop.y1 - d.crop.y0) * view.k > 12) { s.crop = d.crop; setTool('pan'); update(true); } else draw();
    } else if (tool === 'measure') {
      if (measure.length > 1) measure = [];
      measure.push(p);
      $('cr-measure').classList.toggle('hidden', measure.length < 2);
      if (measure.length > 1) $('cr-distance').focus();
      draw();
    } else if (tool === 'erase' && out) {
      const w = out.toWorld(...p);
      const hiddenHere = out.hidden.find((q) => inShape(w, q));
      if (hiddenHere) s.erased = s.erased.filter((k) => !inShape(out.toWorld(...k), hiddenHere));
      else if ([...out.main, ...(out.objects ?? [])].some((q) => inShape(w, q))) s.erased.push(p);
      else return;
      update(true);
    }
  });
  canvas.addEventListener('pointercancel', () => { drag = null; draw(); });
  const inShape = ([x, y], q) => pointInShape(x, y, q);
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const r = canvas.getBoundingClientRect(), mx = e.clientX - r.left, my = e.clientY - r.top;
    const f = Math.exp(-e.deltaY * 0.0015);
    view.x = mx - (mx - view.x) * f; view.y = my - (my - view.y) * f; view.k *= f;
    draw();
  }, { passive: false });

  $('cr-measure').addEventListener('submit', (e) => {
    e.preventDefault();
    const real = +$('cr-distance').value * +$('cr-distance-unit').value;
    const length = Math.hypot(measure[1][0] - measure[0][0], measure[1][1] - measure[0][1]);
    if (!(real > 0) || !(length > 0)) return;
    const perView = real / length;
    if (source.type === 'drawing') { s.unit = perView; s.size = null; }
    else if (s.mode === 'layout') s.metresPerPx = perView;
    else if (out) s.size = nativeSize(out) * perView;
    setTool('pan');
    update(true);
  });

  // --- wiring ----------------------------------------------------------------------
  async function create() {
    $('cr-create').disabled = true;
    status('Building…');
    await new Promise((r) => setTimeout(r, 30));
    try {
      const useDepth = s.aiDepth && source.type === 'raster' && (s.mode === 'solid' || s.mode === 'relief');
      if (useDepth) status('Estimating depth…');
      const depth = useDepth ? await estimateDepth(source.image, (p) => status(`Downloading the depth model, first time only: ${Math.round(p * 100)}%`)) : null;
      const model = buildModel(source, s, out, depth);
      await onModel({ ...model, canvas: source.canvas ?? null, name: fileName });
      dialog.close();
    } catch (err) { console.error(err); status(err.message); onError?.(err); }
    finally { $('cr-create').disabled = false; }
  }
  $('cr-create').addEventListener('click', create);
  $('cr-close').addEventListener('click', () => dialog.close());
  $('cr-other').addEventListener('click', () => { loadId++; reset(); });
  $('cr-input').addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) open(f); });
  $('cr-tools').addEventListener('click', (e) => { if (e.target.dataset.tool) setTool(e.target.dataset.tool); });
  dialog.addEventListener('dragover', (e) => { e.preventDefault(); });
  dialog.addEventListener('drop', (e) => { e.preventDefault(); e.stopPropagation(); const f = e.dataTransfer.files[0]; if (f) open(f); });
  new ResizeObserver(() => { if (source && canvas.clientWidth) { resize(); if (!drag) fit(); draw(); } }).observe(canvas);

  return {
    open,
    show: () => { dialog.showModal(); if (source) { resize(); draw(); describe(); } },
    get state() { return { source, settings: s, out }; },
  };
}
