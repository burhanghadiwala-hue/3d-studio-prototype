// "Create 3D" dialog: pick a file, check what was detected on a live preview, build the model.
import { openSource, CREATE_ACCEPT } from './sources.js';
import { estimateDepth } from './depth.js';
import { cutOutObject, photoTo3D, cancelPhotoJob } from './photo3d.js';
import { scanPlan, cancelPlanScan } from './planscan.js';
import { CUTOUT, SHAPE, megabytes, isSaved } from './models.js';
import { pointInShape, bounds } from './shapes.js';
import { MODES, DEFAULTS, guessMode, guessRoles, guessUnit, guessPictureScale, planBoxes, drawingFrame, computeOutlines, nativeSize, buildModel, savedCut, saveCut, savedScan, saveScan, croppedPicture, objectPicture } from './model.js';

const UNITS = [['Millimetres', 0.001], ['Centimetres', 0.01], ['Metres', 1], ['Inches', 0.0254], ['Feet', 0.3048]];
// The photo models come from another site, which the self-contained build must not use
const PHOTO_AI = !import.meta.env.VITE_BUNDLED_MODEL;
// phones and small computers rarely have the memory for the large model, so do not suggest it there
const smallDevice = () => navigator.deviceMemory < 4 || /Android|iPhone|iPad/.test(navigator.userAgent) || (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
const READ = new Set(['read', 'whole', 'rooms', 'areas', 'dimensions', 'note']);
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
        <button data-tool="opening" title="Click a door or window to change what it is">Doors &amp; windows</button>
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

export function setupCreateDialog({ dialog, unwrap, onModel, onSolids, onError }) {
  dialog.innerHTML = HTML;
  const $ = (id) => dialog.querySelector('#' + id);
  const canvas = $('cr-canvas'), ctx = canvas.getContext('2d');
  let source = null, s = null, out = null, fileName = '';
  let tool = 'pan', view = { x: 0, y: 0, k: 1 }, drag = null, measure = [], loadId = 0, timer = 0;

  let saved = { cut: false, full: false }, working = false; // which AI models are already on this device
  const checkSaved = async () => {
    if (!PHOTO_AI) return;
    saved = { cut: await isSaved(CUTOUT), full: await isSaved(CUTOUT, SHAPE) };
    if (source) { nameButton(); syncControls(); }
  };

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
    cancelPhotoJob(); cancelPlanScan();
    source = src;
    s = { ...DEFAULTS, erased: [], openingEdits: [], mode: src.mode ?? guessMode(src) };
    if (s.mode === 'full' && (!PHOTO_AI || smallDevice())) s.mode = 'solid';
    checkSaved();
    src.unsure = src.kind === 'image' && s.mode !== 'layout'; src.mode = s.mode;
    if (src.type === 'drawing') {
      src.frame = drawingFrame(src.drawing);
      src.visible = new Set(src.drawing.layers.filter((l) => l.visible).map((l) => l.name));
      src.scale = guessUnit(src, src.frame);
      s.unit = src.scale.unit;
      s.roles = guessRoles(src.drawing.layers);
      if (!Object.values(s.roles).includes('wall')) for (const l of src.drawing.layers) if (l.visible) s.roles[l.name] = 'wall';
      src.walls = new Set(Object.keys(s.roles).filter((l) => s.roles[l] === 'wall'));
      src.plans = s.mode === 'layout' ? planBoxes(src, s.unit) : [];
      if (src.plans.length > 1) { s.plan = 0; s.crop = src.plans[0]; }
      // small drawings are parts, not buildings
      if (s.mode === 'layout' && Math.max(src.frame.w, src.frame.h) * s.unit < 1.5) s.mode = 'part';
    } else { src.scale ??= { from: 'guess' }; s.metresPerPx = src.scale.metresPerPx ?? 12 / src.image.width; }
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
    cancelPhotoJob(); cancelPlanScan();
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
    nameButton();
    status('Detecting…');
    $('cr-create').disabled = true;
    clearTimeout(timer);
    timer = setTimeout(async () => {
      try {
        if (source.unsure && !await planOrPhoto()) return;
        if (needsScan() && !await readPlanPicture()) return;
        const hadSliders = showsLineSliders();
        out = computeOutlines(source, s);
        describe();
        if (hadSliders !== showsLineSliders()) renderControls();
        syncControls();
      } catch (err) { console.error(err); out = null; status('Detection failed: ' + err.message); }
      draw();
    }, 120);
  }

  // An AI read measures the walls itself, so the sliders for following lines do nothing then
  const showsLineSliders = () => out?.style !== 'read';
  // Pictures of plans are read by the plan network; PDFs with real lines do not need it
  const needsScan = () => source.type === 'raster' && s.mode === 'layout' && s.smart && s.wallStyle === 'auto' && !(s.exact && source.vector) && !savedScan(source, s);
  // Coloured, shaded or greyish scans can pass for a photo by their colours
  async function planOrPhoto() {
    const src = source, settings = s;
    status('Checking what the picture shows…'); out = null;
    let plan = false;
    try { plan = await scanPlan(src.image, () => {}, true); } catch (err) { if (err.cancelled) return false; console.error('Plan reader:', err); }
    if (src !== source || settings !== s) return false;
    src.unsure = false;
    if (plan && settings.mode === src.mode) { s.mode = 'layout'; renderControls(); nameButton(); }
    return true;
  }
  async function readPlanPicture() {
    const src = source, settings = s, key = JSON.stringify(s.crop), started = performance.now();
    let text = 'Reading the plan…';
    const show = () => status(`${text} ${Math.round((performance.now() - started) / 1000)} s`), clock = setInterval(show, 1000);
    show(); out = null; draw();
    const same = () => src === source && settings === s && s.mode === 'layout' && key === JSON.stringify(s.crop);
    try {
      const scan = await scanPlan(croppedPicture(src, s), (stage) => { text = stage === 'text' ? 'Reading the dimensions…' : 'Finding walls, doors and windows…'; show(); });
      saveScan(src, { crop: JSON.parse(key) }, scan);
      if (!same()) return false;
      // written sizes beat estimates, and nothing beats what the user set
      if (src.scale?.from !== 'you' && scan.scale && !(READ.has(src.scale?.from) && (src.kind === 'pdf' || !READ.has(scan.scale.from)))) { src.scale = scan.scale; s.metresPerPx = scan.scale.metresPerPx; }
    } catch (err) {
      if (err.cancelled || !same()) return false;
      console.error('Plan reader:', err);
      s.smart = false; // fall back to following the lines
    } finally { clearInterval(clock); }
    if (src.kind === 'image' && (src.scale?.from ?? 'guess') === 'guess') { src.scale = guessPictureScale(src, s); s.metresPerPx = src.scale.metresPerPx; }
    renderControls();
    return true;
  }

  // How far the size can be trusted, in words
  function scaleNote() {
    const c = source.scale, pct = (v) => `${round(Math.max(v * 100, 0.1), 1)}%`, unit = (u) => UNITS.find(([, v]) => v === u)?.[0].toLowerCase() ?? 'a custom unit';
    switch (c?.from) {
      case 'you': return ['Scale set by you.', true];
      case 'dimensions': return [`Scale read from ${c.count} dimension${c.count > 1 ? 's' : ''} on the drawing${c.count > 1 ? `, which agree within ${pct(c.spread)}` : '. Check it against one more'}.`, c.count > 1];
      case 'written': return [`Drawing units are ${unit(c.unit)}, confirmed by ${c.count} dimension${c.count > 1 ? 's' : ''} in the file.${c.saved && c.saved !== c.unit ? ` The file itself says ${unit(c.saved)}, which does not fit.` : ''}${c.wrong?.length ? ` ${c.wrong.length} dimension${c.wrong.length > 1 ? 's do' : ' does'} not match what is drawn (for example “${c.wrong[0].text}” is drawn as ${round(c.wrong[0].length * c.unit, 3)} m), so check there.` : ''}`, !c.wrong?.length];
      case 'read': return [`Scale read from ${c.count} dimensions written on the picture, which agree with each other. ${c.count > 2 ? 'Check one length to be sure.' : 'Two can agree by chance, so check one length.'}`, c.count > 2];
      case 'whole': return ['Scale read from the dimension written along the whole building. Check one more length to be sure.', true];
      case 'rooms': return [`Scale worked out from ${c.count} room sizes written on the picture. Check one length to be sure.`, true];
      case 'areas': return [`Scale worked out from ${c.count} room areas (m²) written on the picture, so expect a few percent of error. Use “Set scale” for exact sizes.`, false];
      case 'note': return [`Scale 1:${round(c.note, 1)} read from the drawing. This is only right if the PDF was not resized.`, false];
      case 'checked': return [`Drawing units are ${unit(c.unit)}, and door widths confirm it.`, true];
      case 'file': return [`Drawing units are ${unit(c.unit)}, as saved in the file. Check one length to be sure.`, false];
      case 'doors': return [c.saved ? `The file says ${unit(c.saved)}, but door widths only make sense in ${unit(c.unit)}, so that is used.` : 'Scale estimated from door widths. Set it from a known length for exact sizes.', false];
      default: return ['The scale is a guess. Use “Set scale” before relying on any size.', false];
    }
  }

  function describe() {
    const n = out.main.length + (out.objects?.length ?? 0);
    let text;
    if (out.needsCut) text = 'The object is cut out automatically when you create the model. If there are several objects, crop to one first.';
    else if (s.mode === 'faces') text = `${source.drawing.faces.length} faces found in the drawing.`;
    else if (!n) text = s.mode === 'layout' ? 'No walls found. Change the wall style or line darkness, or crop to the plan.' : 'No object found. Adjust the background setting, or crop closer.';
    else if (s.mode === 'layout') {
      const style = { read: 'walls', solid: 'filled walls', double: 'double-line walls', single: 'single-line walls' }[out.style];
      const area = out.floor?.length ? out.R.area(out.floor.map((f) => out.R.toInt(f.outer))) : 0;
      const count = (t) => out.openings?.filter((o) => o.type === t).length ?? 0, many = (c, w) => `${c} ${w}${c === 1 ? '' : 's'}`;
      const found = [style, count('door') && many(count('door'), 'door'), count('window') && many(count('window'), 'window'), out.objects?.length && many(out.objects.length, 'furniture item')].filter(Boolean);
      const b = out.main.length ? bounds(out.main.map((q) => q.outer)) : null;
      text = `Found ${found.join(', ')}.${b ? ` Overall ${(b.x1 - b.x0).toFixed(2)} × ${(b.y1 - b.y0).toFixed(2)} m` : ''}${area ? `, ${round(Math.abs(area), 1)} m² including walls` : ''}. ${scaleNote()[0]}`;
    } else if (s.mode === 'relief') text = 'The whole picture will be used. Crop it to use a part.';
    else text = `${out.main.length === 1 ? '1 shape' : out.main.length + ' shapes'} found.`;
    const skipped = source.type === 'drawing' && Object.entries(source.drawing.skipped).filter(([, c]) => c).map(([t, c]) => `${c} ${t}`).join(', ');
    status(text + (skipped ? ` Not supported and left out: ${skipped}.` : ''));
    $('cr-create').disabled = s.mode !== 'faces' && !n && !out.needsCut;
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
    const modes = Object.keys(MODES).filter((m) => (m === 'full' ? raster && PHOTO_AI : m === 'relief' ? raster : m === 'faces' ? !raster && source.drawing.faces.length : raster || source.drawing.paths.length));
    const cards = el('div', { className: 'cr-modes' }, ...modes.map((m) => {
      const b = el('button', { type: 'button', textContent: MODES[m].label, className: m === s.mode ? 'on' : '' });
      b.setAttribute('aria-pressed', m === s.mode);
      b.addEventListener('click', () => { source.unsure = false; s.mode = m; s.size = null; s.erased = []; s.openingEdits = []; update(true); });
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
    if (layout && source.plans?.length > 1) {
      const pick = choice('Show', [...source.plans.map((p, i) => [`Drawing ${i + 1}: ${round((p.x1 - p.x0) * s.unit, 1)} × ${round((p.y1 - p.y0) * s.unit, 1)} m${p.doors ? `, ${p.doors} doors` : ''}`, i]), ['Everything in the file', -1]], () => s.plan, (v) => { s.plan = +v; s.crop = source.plans[s.plan] ?? null; s.erased = []; s.openingEdits = []; fit(); renderControls(); });
      list.push(section('Which drawing?', pick, el('p', { className: 'hint', textContent: `This file holds ${source.plans.length} separate drawings. Build one floor at a time.` })));
    }
    if (source.type === 'drawing') {
      const known = UNITS.some(([, v]) => v === s.unit);
      scale.push(choice('Drawing units', known ? UNITS : [...UNITS, ['Custom', s.unit]], () => s.unit, (v) => { s.unit = +v; s.size = null; source.scale = { from: 'you' }; renderControls(); }));
    } else if (layout) {
      scale.push(source.paperMetresPerPx
        ? number('Drawing scale 1 :', '', { get: () => round(s.metresPerPx / source.paperMetresPerPx, 1), set: (v) => { s.metresPerPx = source.paperMetresPerPx * v; source.scale = { from: 'you' }; renderControls(); } })
        : number('Picture width', 'm', { get: () => round(s.metresPerPx * source.image.width), set: (v) => { s.metresPerPx = v / source.image.width; source.scale = { from: 'you' }; renderControls(); } }));
      scale.push(el('p', { className: 'hint', textContent: 'Not sure? Use “Set scale” on the preview and click both ends of something you know the length of, such as a dimension line.' }));
    }
    if (!layout && s.mode !== 'faces') scale.push(number('Longest side', 'cm', { get: () => round((s.size ?? (out?.metres ? nativeSize(out) : 0.3)) * 100, 2), set: (v) => { s.size = v / 100; } }));
    if (layout) { const [text, sure] = scaleNote(); scale.unshift(el('p', { className: `cr-note ${sure ? 'good' : 'warn'}`, textContent: text })); }
    if (scale.length) list.push(section('Size', ...scale));

    if (layout) {
      list.push(section('Walls',
        source.vector && check('Use the exact lines in the PDF', () => s.exact, (v) => { s.exact = v; }),
        raster && !(s.exact && source.vector) && check('Read the plan with AI', () => s.smart, (v) => { s.smart = v; }),
        choice('Drawn as', [['Detect for me', 'auto'], ['Filled in', 'solid'], ['Two lines', 'double'], ['One line', 'single']], () => s.wallStyle, (v) => { s.wallStyle = v; }),
        slider('Height', { min: 0.2, max: 6, step: 0.05, get: () => s.wallHeight, set: (v) => { s.wallHeight = v; }, show: (v) => `${v.toFixed(2)} m` }),
        showsLineSliders() && slider('Thickest wall', { min: 0.1, max: 0.8, step: 0.05, get: () => s.maxWall, set: (v) => { s.maxWall = v; }, show: (v) => `${Math.round(v * 100)} cm` }),
        showsLineSliders() && slider('One-line wall thickness', { min: 0.05, max: 0.5, step: 0.01, get: () => s.thickness, set: (v) => { s.thickness = v; }, show: (v) => `${Math.round(v * 100)} cm` }),
        raster && showsLineSliders() && slider('Line darkness', { min: 0.05, max: 0.95, step: 0.01, get: () => s.threshold ?? out?.autoThreshold ?? 0.5, set: (v) => { s.threshold = v; }, show: (v) => `${Math.round(v * 100)}%` }),
        choice('Floor', [...(raster ? [['Show the drawing', 'drawing'], ['Wood', 'wood']] : [['Wood', 'drawing']]), ['No floor', 'none']], () => s.floor, (v) => { s.floor = v; })));
      const metres = (label, key, min, max) => slider(label, { min, max, step: 0.05, get: () => s[key], set: (v) => { s[key] = v; }, show: (v) => `${v.toFixed(2)} m` });
      list.push(section('Doors and windows',
        check('Find doors and windows', () => s.openings, (v) => { s.openings = v; }),
        metres('Door height', 'doorHeight', 1.8, 3),
        metres('Window bottom', 'sill', 0, 1.8),
        metres('Window top', 'windowTop', 1, 3.5),
        check('Add door panels', () => s.doorPanels, (v) => { s.doorPanels = v; }),
        el('p', { className: 'hint', textContent: 'Green is a door, blue is a window, dashed is an open gap. If one is wrong, pick “Doors & windows” above the drawing and click it to change it. Heights are not on a plan, so set them here.' })));
    } else if (s.mode === 'full') {
      const note = el('p', { className: 'hint' });
      const sync = () => { note.textContent = `${saved.full ? 'The AI model is on this device.' : `The first time, this downloads an AI model of ${megabytes(CUTOUT, SHAPE)} MB, so use Wi-Fi.`} Creating takes from a few seconds to about three minutes, depending on your computer. Your picture stays on this device.`; };
      syncers.push(sync); sync();
      list.push(section('Shape',
        slider('Photo taken from above', { min: 0, max: 80, step: 5, get: () => s.tilt, set: (v) => { s.tilt = v; }, show: (v) => `${v}°` }),
        el('p', { className: 'hint', textContent: 'If the model leans back, raise this until it stands upright.' }),
        el('p', { className: 'cr-note warn', textContent: 'The sides and back are an estimate. Set “Longest side” to the real size, but do not take measurements from the parts the photo does not show.' }), note));
    } else if (raster && s.mode !== 'relief') {
      const cut = el('button', { type: 'button' });
      const sync = () => { cut.textContent = savedCut(source, s) ? 'Cut out with AI ✓' : `Cut out with AI${saved.cut ? '' : ` (${megabytes(CUTOUT)} MB, first time only)`}`; cut.disabled = !!savedCut(source, s); };
      syncers.push(sync); sync();
      cut.addEventListener('click', () => photoWork(async (say) => { await findObject(say); s.tolerance = null; }));
      list.push(section('Outline',
        PHOTO_AI && cut,
        slider('Background removal', { min: 2, max: 80, step: 1, get: () => Math.round(s.tolerance ?? out?.autoTolerance ?? 20), set: (v) => { s.tolerance = v; }, show: (v) => `${v}` }),
        check('Cut out holes', () => s.keepHoles, (v) => { s.keepHoles = v; }),
        el('p', { className: 'hint', textContent: PHOTO_AI ? 'If the background is busy, use “Cut out with AI”.' : 'Works best with a plain background that contrasts with the object.' })));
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
    const planCrop = source.plans?.[s.plan] ?? null;
    if (s.crop !== planCrop || s.erased.length || s.openingEdits.length) {
      const b = el('button', { type: 'button', textContent: 'Undo my edits' });
      b.addEventListener('click', () => { s.crop = planCrop; s.erased = []; s.openingEdits = []; update(true); });
      list.push(section('Edits', b));
    }
    const top = box.scrollTop;
    box.replaceChildren(...list);
    box.scrollTop = top;
  }

  // --- preview --------------------------------------------------------------------
  const extent = () => (source.type === 'raster'
    ? { x: 0, y: 0, w: source.image.width, h: source.image.height }
    : s.crop && s.crop === source.plans?.[s.plan] ? { x: s.crop.x0, y: s.crop.y0, w: s.crop.x1 - s.crop.x0, h: s.crop.y1 - s.crop.y0 }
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
        ctx.stroke();
        ctx.fillStyle = role === 'wall' ? 'rgba(35,38,46,0.35)' : 'rgba(120,125,140,0.18)';
        ctx.beginPath();
        for (const f of source.drawing.fills) if (s.roles[f.layer] === role && source.visible.has(f.layer)) for (const r of f.rings) { r.forEach(([x, y], i) => ctx[i ? 'lineTo' : 'moveTo'](...toScreen(x, -y))); ctx.closePath(); }
        ctx.fill('evenodd');
        ctx.beginPath();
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
      const of = (t) => (out.openings ?? []).filter((o) => o.type === t);
      fill(of('wall'), 'rgba(255,130,20,0.5)', '#d95f00');
      fill(of('door'), 'rgba(30,160,90,0.5)', '#0f7a43');
      fill(of('window'), 'rgba(30,110,240,0.5)', '#1450b8');
      ctx.setLineDash([4, 3]); fill(of('open'), 'rgba(0,0,0,0)', '#6b7080'); ctx.setLineDash([]);
      if (s.mode === 'layout') drawSizes();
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

  // Widths of openings and the overall size, so they can be checked against the drawing
  function drawSizes() {
    const label = (x, y, text, angle = 0) => {
      ctx.save(); ctx.translate(x, y); ctx.rotate(angle);
      const w = ctx.measureText(text).width + 8;
      ctx.fillStyle = 'rgba(255,255,255,0.92)'; ctx.fillRect(-w / 2, -8, w, 16);
      ctx.fillStyle = '#23262e'; ctx.fillText(text, 0, 0.5); ctx.restore();
    };
    ctx.font = '11px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const at = (x, y) => toScreen(...out.toView(x, y));
    for (const o of out.openings ?? []) {
      const a = at(o.x - (o.ux * o.width) / 2, o.y - (o.uy * o.width) / 2), b = at(o.x + (o.ux * o.width) / 2, o.y + (o.uy * o.width) / 2);
      if (o.type === 'wall' || Math.hypot(b[0] - a[0], b[1] - a[1]) < 34) continue; // zoom in to see it
      label((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, o.width.toFixed(2));
    }
    if (out.main.length) {
      const b = bounds(out.main.map((q) => q.outer)), [x0, y0] = at(b.x0, b.y1), [x1, y1] = at(b.x1, b.y0);
      label((x0 + x1) / 2, y0 - 14, `${(b.x1 - b.x0).toFixed(2)} m`);
      label(x0 - 14, (y0 + y1) / 2, `${(b.y1 - b.y0).toFixed(2)} m`, -Math.PI / 2);
    }
  }

  function setTool(t) {
    tool = t; measure = [];
    $('cr-measure').classList.add('hidden');
    dialog.querySelectorAll('#cr-tools button').forEach((b) => b.classList.toggle('on', b.dataset.tool === t));
    canvas.style.cursor = { pan: 'grab', crop: 'crosshair', measure: 'crosshair', erase: 'pointer', opening: 'pointer' }[t];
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
    } else if (tool === 'opening' && out) {
      const w = out.toWorld(...p), o = out.openings?.find((q) => inShape(w, q));
      if (!o) return;
      const order = ['door', 'window', 'open', 'wall'];
      s.openingEdits = s.openingEdits.filter((k) => !inShape(out.toWorld(...k.at), o));
      s.openingEdits.push({ at: p, type: order[(order.indexOf(o.type) + 1) % order.length] });
      update(true);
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
    source.scale = { from: 'you' };
    if (source.type === 'drawing') { s.unit = perView; s.size = null; }
    else if (s.mode === 'layout') s.metresPerPx = perView;
    else if (out) s.size = nativeSize(out) * perView;
    setTool('pan');
    update(true);
  });

  // --- photo models -----------------------------------------------------------------
  function nameButton() {
    if (working) return;
    $('cr-create').textContent = s?.mode === 'full' && !saved.full ? `Create 3D (${megabytes(CUTOUT, SHAPE)} MB download)` : 'Create 3D';
  }
  // Runs one job with the controls locked; the main button cancels it
  async function photoWork(task) {
    const started = performance.now(), lock = (on) => { working = on; $('cr-controls').inert = $('cr-tools').inert = on; canvas.inert = on; };
    let text = 'Starting…', gone = false;
    const show = () => status(`${text} ${Math.round((performance.now() - started) / 1000)} s`);
    const STAGES = { download: 'Downloading the AI model, first time only:', cut: 'Finding the object…', shape: 'Working out the 3D shape. This can take two minutes…', 'shape-fast': 'Working out the 3D shape…', surface: 'Building the surface:', texture: 'Painting the model…' };
    const say = (stage, p) => { text = stage === 'download' && saved.full ? 'Loading the AI model…' : STAGES[stage] + (p === undefined ? '' : ` ${Math.floor(p * 100)}%`); show(); };
    lock(true);
    $('cr-create').textContent = 'Cancel';
    $('cr-create').disabled = false;
    const clock = setInterval(show, 1000);
    try { await task(say); } catch (err) {
      gone = true;
      if (!err.cancelled) { console.error(err); onError?.(err); }
      status(err.message);
    } finally {
      clearInterval(clock);
      lock(false);
      await checkSaved();
      nameButton();
      if (!gone && dialog.open && source) update(true); else $('cr-create').disabled = false;
    }
  }
  async function findObject(say) {
    if (!savedCut(source, s)) saveCut(source, s, await cutOutObject(croppedPicture(source, s), say));
    out = computeOutlines(source, s);
    draw();
  }
  const createFull = () => photoWork(async (say) => {
    const src = source;
    if (out?.needsCut) await findObject(say);
    if (!out.main.length) throw new Error('No object was found in the picture. Crop closer to it and try again.');
    const key = JSON.stringify([s.crop, s.erased]);
    if (src.full?.key !== key) {
      const { image, alpha } = objectPicture(src, s, out);
      src.full = { key, ...await photoTo3D(image, alpha, unwrap, say) };
    }
    if (source !== src || !dialog.open) return;
    const geometry = src.full.geometry.clone(), size = s.size ?? 0.3;
    geometry.scale(size, size, size);
    geometry.rotateX((-s.tilt * Math.PI) / 180);
    geometry.computeBoundingBox();
    const b = geometry.boundingBox;
    geometry.translate(-(b.min.x + b.max.x) / 2, -b.min.y, -(b.min.z + b.max.z) / 2);
    await onModel({ parts: [{ geometry, slot: 0 }], slots: [{ name: 'Photo', photo: true }], canvas: src.full.canvas, name: fileName });
    dialog.close();
  });
  dialog.addEventListener('close', () => { cancelPhotoJob(); cancelPlanScan(); });

  // --- wiring ----------------------------------------------------------------------
  async function create() {
    if (working) return cancelPhotoJob();
    if (s.mode === 'full') return createFull();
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
    show: () => { dialog.showModal(); if (source) { resize(); if (out) { draw(); describe(); } else update(); } },
    get state() { return { source, settings: s, out }; },
  };
}
