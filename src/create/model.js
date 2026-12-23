// The Create 3D pipeline without any UI: source + settings -> outlines -> geometry.
import { traceField, otsu, inkField, backgroundDistance, silhouetteField, boxBlur, luminance } from './trace.js';
import { Region, findWalls, findFloor, chainLoops, bounds, pointInShape } from './shapes.js';
import { findOpenings, makeOpening } from './openings.js';
import { findPlans } from './plans.js';
import { scaleFromDoors, unitFromDimensions, quarterArc } from './scale.js';
import { openingParts, extrudeUp, floorSlab, extrudePart, revolve, inflate, relief, facesGeometry } from './build.js';

export const MODES = {
  full: { label: 'Full 3D', hint: 'Photo of one object. AI rebuilds the whole shape, with an estimate of the back and sides.' },
  layout: { label: 'Layout', hint: 'Floor plan or site layout. Walls are found and raised to height.' },
  part: { label: 'Flat part', hint: 'Logo, sign, bracket or profile. The outline gets a thickness.' },
  round: { label: 'Turned', hint: 'Vase, bottle, lamp or table leg. The outline is spun around its axis.' },
  solid: { label: 'Rounded', hint: 'Photo of a product, toy or cushion. The outline is filled out into a rounded body.' },
  relief: { label: 'Relief', hint: 'The whole picture becomes a raised panel. Light areas stand out.' },
  faces: { label: '3D faces', hint: 'Uses the 3D surfaces already stored in this drawing.' },
};

export const DEFAULTS = {
  mode: 'layout', crop: null, plan: -1, erased: [],
  threshold: null, tolerance: null, keepHoles: false,
  metresPerPx: null, unit: null, size: null,
  wallStyle: 'auto', wallHeight: 2.7, thickness: 0.12, maxWall: 0.35, objectHeight: 0.75, floor: 'drawing',
  exact: true, smart: true, openings: true, openingEdits: [], doorHeight: 2.1, sill: 0.9, windowTop: 2.1, doorPanels: true,
  roles: {}, depth: 0.1, bevel: true, axis: 'centre', fullness: 1, reliefHeight: 0.12, smooth: 0.008, invert: false, aiDepth: false, tilt: 0,
};

const WALLS = /wall|mur|wand|muro|pared|parede|muur|vegg|стен/i;
const NOTES = /dim|text|txt|anno|note|title|border|hatch|patt|grid|axis|axes|cent(er|re)|defpoint|viewport|vport/i;
const FURNITURE = /furn|möbel|mobel|meuble|mueble|mobili|sanit|fixture|equip|casework|millwork|kitchen/i;
const NOT_WALLS = /dim|text|txt|anno|note|title|border|frame|hatch|patt|grid|axis|axes|defpoint|door|dr\b|window|glaz|stair|furn|sanit|fixture|equip|elec|light|plumb|hvac|landsc|tree|symbol|viewport|vport|ceil|roof/i;

export function guessRoles(layers) {
  const named = layers.some((l) => l.visible && WALLS.test(l.name) && !/dim|text|hatch|patt/i.test(l.name));
  return Object.fromEntries(layers.map((l) => {
    let role = 'ignore';
    if (l.visible) {
      if (FURNITURE.test(l.name)) role = 'object';
      else if (named ? WALLS.test(l.name) && !/dim|text|hatch|patt/i.test(l.name) : !NOT_WALLS.test(l.name)) role = 'wall';
    }
    return [l.name, role];
  }));
}

// First guess at what the user wants
export function guessMode(source) {
  if (source.type === 'drawing') return source.drawing.faces.length > source.drawing.paths.length ? 'faces' : 'layout';
  if (source.kind === 'pdf') return 'layout';
  const { data } = source.image;
  let paper = 0, grey = 0, n = 0;
  for (let i = 0; i < data.length; i += 4 * 97) {
    const [r, g, b, a] = [data[i], data[i + 1], data[i + 2], data[i + 3]];
    const lo = Math.min(r, g, b), hi = Math.max(r, g, b);
    n++;
    if (a < 128 || lo > 215) paper++;
    if (hi - lo < 24) grey++;
  }
  return paper > n * 0.55 && grey > n * 0.9 && !shaded(source.image) ? 'layout' : 'full';
}

// Product shots on white look like drawings by colour, but their surfaces change tone; walls and lines are flat ink.
function shaded({ width: w, height: h, data }) {
  const r = Math.max(2, Math.round(Math.max(w, h) * 0.006)), step = Math.max(1, Math.round(Math.max(w, h) / 400));
  const tone = (x, y) => { const i = (y * w + x) * 4; return data[i + 3] < 128 ? 255 : (data[i] + data[i + 1] + data[i + 2]) / 3; };
  let n = 0, sum = 0, squares = 0, all = 0;
  for (let y = r; y < h - r; y += step) for (let x = r; x < w - r; x += step) {
    const v = tone(x, y);
    all++;
    if (v > 235 || [tone(x - r, y), tone(x + r, y), tone(x, y - r), tone(x, y + r)].some((t) => t > 235)) continue;
    n++; sum += v; squares += v * v;
  }
  return n > all * 0.03 && Math.sqrt(squares / n - (sum / n) ** 2) > 22;
}

// A plain picture carries no scale. Try typical building sizes and keep the one at which
// the lines read as the most wall, i.e. where wall thicknesses come out realistic.
// Door widths vary much less than wall thicknesses, so they decide when doors with a swing are found.
export function guessPictureScale(source, s) {
  const W = source.image.width;
  let best = 0, width = 12, swings = [];
  for (const w of [8, 12, 18, 27, 40, 60]) {
    const m = w / W, o = computeOutlines(source, { ...s, metresPerPx: m, floor: 'none' });
    const doors = (o.openings ?? []).filter((q) => q.type === 'door' && q.swing).map((q) => q.width / m);
    if (doors.length > swings.length) swings = doors;
    if (o.style === 'single') continue;
    const area = Math.abs(o.R.area(o.main.flatMap((q) => [q.outer, ...q.holes]).map((r) => o.R.toInt(r)))) / (m * m);
    if (area > best * 1.1) { best = area; width = w; }
  }
  if (swings.length) return { metresPerPx: 0.88 / swings.sort((x, y) => x - y)[swings.length >> 1], from: 'doors', count: swings.length };
  return { metresPerPx: width / W, from: 'guess' };
}

// Drawings can have stray items far away; centre and frame on where most of the content is.
const fillPaths = (d) => (d.fills ?? []).map((f) => ({ pts: f.rings[0], closed: true, layer: f.layer }));
export function drawingFrame(drawing) {
  const drawn = [...drawing.paths, ...fillPaths(drawing)];
  const boxes = drawn.length ? drawn.map((p) => bounds([p.pts])) : drawing.faces.map((f) => bounds([f.pts]));
  const q = (vals, t) => vals.sort((a, b) => a - b)[Math.min(vals.length - 1, Math.floor(t * vals.length))];
  const cut = boxes.length > 30 ? 0.03 : 0;
  const lo = (k) => q(boxes.map((b) => b[k]), cut), hi = (k) => q(boxes.map((b) => b[k]), 1 - cut);
  const f = { x0: lo('x0'), y0: lo('y0'), x1: hi('x1'), y1: hi('y1') };
  return { ...f, cx: (f.x0 + f.x1) / 2, cy: (f.y0 + f.y1) / 2, w: Math.max(f.x1 - f.x0, 1e-6), h: Math.max(f.y1 - f.y0, 1e-6) };
}

// The unit saved in a drawing is often wrong, so check it against the width of the doors.
export function guessUnit(source, frame) {
  const saved = source.drawing.metresPerUnit, candidates = [0.001, 0.01, 1, 0.0254, 0.3048];
  const units = saved ? [saved, ...candidates] : candidates;
  const doors = scaleFromDoors(source.drawing.paths, units);
  // what is written on the dimensions settles it; "250" can be mm or cm, so doors and the saved unit break ties
  const dimensions = source.drawing.dimensions ?? [], best = unitFromDimensions(dimensions, units);
  if (best) {
    const same = (k) => { const q = k && unitFromDimensions(dimensions, [k]); return q && q.count >= best.count ? q : null; };
    const d = same(doors?.k) ?? same(saved) ?? best;
    if (d.count > 1 || d.k === saved || d.k === doors?.k) return { unit: d.k, from: 'written', count: d.count, wrong: d.wrong, saved };
  }
  if (doors && doors.k !== saved) {
    const own = saved && scaleFromDoors(source.drawing.paths, [saved]);
    if (!own) return { unit: doors.k, from: 'doors', count: doors.count, saved };
  }
  if (saved) return { unit: saved, from: doors ? 'checked' : 'file', count: doors?.count };
  const s = Math.max(frame.w, frame.h);
  return { unit: s > 2000 ? 0.001 : s > 200 ? 0.01 : 1, from: 'guess' };
}

// Separate drawings in the file, as boxes in preview coordinates (Y down)
export function planBoxes(source, unit) {
  const paths = [...source.drawing.paths, ...fillPaths(source.drawing)].filter((p) => source.visible.has(p.layer));
  return findPlans(paths, unit, (l) => source.walls?.has(l)).map((g) => ({ ...g, y0: -g.y1, y1: -g.y0 }));
}

function cropped(image, crop) {
  if (!crop) return { image, ox: 0, oy: 0 };
  const x0 = Math.max(0, Math.floor(crop.x0)), y0 = Math.max(0, Math.floor(crop.y0));
  const w = Math.min(image.width, Math.ceil(crop.x1)) - x0, h = Math.min(image.height, Math.ceil(crop.y1)) - y0;
  if (w < 8 || h < 8) return { image, ox: 0, oy: 0 };
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) data.set(image.data.subarray(((y + y0) * image.width + x0) * 4, ((y + y0) * image.width + x0 + w) * 4), y * w * 4);
  return { image: { width: w, height: h, data }, ox: x0, oy: y0 };
}

const cache = new WeakMap();
const cutKey = (s) => JSON.stringify(s.crop);
// Object found by AI in the current crop (see photo3d.js), 0..1 per pixel
export const savedCut = (source, s) => source.cuts?.get(cutKey(s));
export function saveCut(source, s, mask) { (source.cuts ??= new Map()).set(cutKey(s), mask); }
// The plan as read by the network in the current crop (see planread.js)
export const savedScan = (source, s) => source.scans?.get(cutKey(s));
export function saveScan(source, s, scan) { (source.scans ??= new Map()).set(cutKey(s), scan); }
export const croppedPicture = (source, s) => cropped(source.image, s.crop).image;

function prepared(source, s, what) {
  const cut = what === 'bg' && savedCut(source, s);
  const key = `${what}:${!!cut}:${JSON.stringify(s.crop)}`;
  if (!cache.has(source)) cache.set(source, new Map());
  const c = cache.get(source);
  if (!c.has(key)) {
    if (c.size > 3) c.clear();
    const { image, ox, oy } = cropped(source.image, s.crop);
    const base = { ox, oy, w: image.width, h: image.height };
    if (what === 'ink') { const { field } = inkField(image); c.set(key, { ...base, field, auto: Math.min(0.7, Math.max(0.12, otsu(field))) }); }
    else c.set(key, { ...base, image, bg: cut ? { dist: cut.map((v) => v * 100), auto: 50, alpha: true } : backgroundDistance(image) });
  }
  return c.get(key);
}

// Finds the outlines for the current settings. View coordinates are what the preview draws in:
// picture pixels, or drawing units with Y down.
export function computeOutlines(source, s) {
  if (source.type === 'drawing') return drawingOutlines(source, s);
  const { width: W, height: H } = source.image;
  const layout = s.mode === 'layout';
  const m = layout ? s.metresPerPx : 1;
  const toView = (x, y) => [x / m + W / 2, H / 2 - y / m];
  const toWorld = (px, py) => [(px - W / 2) * m, (H / 2 - py) * m];
  const uvAt = (x, y) => [x / m / W + 0.5, y / m / H + 0.5];
  const R = new Region(Math.max(W, H) * m);
  const base = { R, toView, toWorld, uvAt, metres: layout };

  if (s.mode === 'relief') {
    const c = s.crop ?? { x0: 0, y0: 0, x1: W, y1: H };
    const [a, b] = [toWorld(Math.max(0, c.x0), Math.min(H, c.y1)), toWorld(Math.min(W, c.x1), Math.max(0, c.y0))];
    return { ...base, main: [{ outer: [a, [b[0], a[1]], b, [a[0], b[1]]], holes: [] }], hidden: [] };
  }
  if (layout && s.exact && source.vector) return { ...base, ...vectorLayout(R, source, s, toWorld, m) };
  const scan = layout && s.smart && s.wallStyle === 'auto' && savedScan(source, s);
  if (scan && scan.walls.length) return { ...base, ...scannedLayout(R, scan, s, toWorld, m) };
  if (layout) {
    const p = prepared(source, s, 'ink');
    const rings = traceField(p.field, p.w, p.h, s.threshold ?? p.auto).map((r) => r.map(([x, y]) => toWorld(x + p.ox, y + p.oy)));
    const ink = R.fromRings(rings);
    // door swings are often fainter than walls, so look for them in the picture itself
    const at = (x, y) => {
      const px = Math.floor(x / m + W / 2) - p.ox, py = Math.floor(H / 2 - y / m) - p.oy;
      for (let j = Math.max(0, py - 1); j <= Math.min(p.h - 1, py + 1); j++) for (let i = Math.max(0, px - 1); i <= Math.min(p.w - 1, px + 1); i++) if (p.field[j * p.w + i] > 0.12) return true;
      return false;
    };
    // measure how thick the lines are, so walls end at the middle of their outline
    const inkWidth = Math.min(8 * m, Math.max(m, R.lineWidth(R.dropSmall(ink, 0.4))));
    return { ...base, ...layoutOutlines(R, { ink, inkWidth, drawn: { pixels: { at, cell: m } }, tolerance: 1.6 * m }, [], s, toWorld), autoThreshold: p.auto };
  }
  const p = prepared(source, s, 'bg');
  if (s.mode === 'full' && !p.bg.alpha) return { ...base, main: [], hidden: [], needsCut: true };
  const field = silhouetteField(p.bg, p.w, p.h, s.tolerance ?? p.bg.auto, s.keepHoles);
  const rings = traceField(field, p.w, p.h, 0.5, 0.5, 30).map((r) => r.map(([x, y]) => toWorld(x + p.ox, y + p.oy)));
  // trim a few pixels so the photo's background does not bleed onto the edge
  let shapes = R.shapes(R.offset(R.fromRings(rings), { part: -1.2, full: -0.5 }[s.mode] ?? -3));
  const size = (q) => { const b = bounds([q.outer]); return (b.x1 - b.x0) * (b.y1 - b.y0); };
  const biggest = Math.max(0, ...shapes.map(size));
  shapes = shapes.filter((q) => size(q) > biggest * 0.004);
  return { ...base, ...erase(shapes, s, toWorld), autoTolerance: p.bg.auto };
}

// The picture and how much of each pixel belongs to the object, for the "Full 3D" networks
export function objectPicture(source, s, o) {
  const { image, bg, w, h, ox, oy } = prepared(source, s, 'bg');
  const alpha = bg.dist.map((v) => v / 100);
  for (const q of o.hidden) {
    const b = bounds([q.outer]), [x0, y0] = o.toView(b.x0, b.y1), [x1, y1] = o.toView(b.x1, b.y0);
    for (let y = Math.max(0, Math.floor(y0 - oy) - 3); y < Math.min(h, y1 - oy + 3); y++) for (let x = Math.max(0, Math.floor(x0 - ox) - 3); x < Math.min(w, x1 - ox + 3); x++) {
      const p = o.toWorld(x + ox + 0.5, y + oy + 0.5);
      if (alpha[y * w + x] && !o.main.some((m) => pointInShape(p[0], p[1], m))) alpha[y * w + x] = 0;
    }
  }
  return { image, alpha };
}

function erase(shapes, s, toWorld) {
  const pts = s.erased.map(([x, y]) => toWorld(x, y));
  const gone = (q) => pts.some(([x, y]) => pointInShape(x, y, q));
  return { main: shapes.filter((q) => !gone(q)), hidden: shapes.filter(gone) };
}

// Door swings are not part of the wall they touch
const notSwing = (l) => { const q = quarterArc(l); return q < 0.4 || q > 1.6; };

// Walls and openings found by the plan network
function scannedLayout(R, scan, s, toWorld, m) {
  const ox = Math.max(0, Math.floor(s.crop?.x0 ?? 0)), oy = Math.max(0, Math.floor(s.crop?.y0 ?? 0));
  const all = R.fromRings(scan.walls.map((r) => r.map(([x, y]) => toWorld(x + ox, y + oy))));
  const openings = !s.openings ? [] : scan.openings.map((o) => {
    const [x, y] = toWorld(o.x + ox, o.y + oy);
    return makeOpening(o.type, x, y, o.ux, -o.uy, o.width * m, o.thickness * m, o.type === 'door');
  });
  const cuts = openings.map((o) => R.toInt(makeOpening('open', o.x, o.y, o.ux, o.uy, o.width, o.thickness * 1.1 + 0.02).outer));
  return finishLayout(R, 'read', { walls: cuts.length ? R.difference(all, cuts) : all, openings }, [], s, toWorld);
}

// Walls from the exact lines stored in a PDF
function vectorLayout(R, source, s, toWorld, m) {
  const c = s.crop, world = (pts) => pts.map(([x, y]) => toWorld(x, y));
  const inCrop = (pts) => {
    if (!c) return true;
    const b = bounds([pts]), x = (b.x0 + b.x1) / 2, y = (b.y0 + b.y1) / 2;
    return x >= c.x0 && x <= c.x1 && y >= c.y0 && y <= c.y1;
  };
  const lines = source.vector.lines.filter((l) => inCrop(l.pts)).map((l) => ({ pts: world(l.pts), closed: l.closed, width: l.width * m }));
  const inkWidth = 0.004, thick = lines.filter((l) => l.width > 0.05);
  const areas = source.vector.fills.filter((f) => inCrop(f.flat())).flatMap((f) => R.fromRings(f.map(world)));
  const solidLines = lines.filter(notSwing);
  const ink = R.union([...R.strokes(solidLines, inkWidth / 2), ...thick.flatMap((l) => R.strokes([l], l.width / 2)), ...areas]);
  return layoutOutlines(R, { ink, lines: solidLines, inkWidth, filled: areas.length + thick.length > 0, drawn: { lines } }, [], s, toWorld);
}

function layoutOutlines(R, ink, objects, s, toWorld) {
  const { style, walls } = findWalls(R, ink, { style: s.wallStyle, thickness: s.thickness, maxWall: s.maxWall, minWall: Math.min(0.06, s.maxWall / 2) });
  const cut = s.openings ? findOpenings(R, walls, { drawn: ink.drawn, inkPaths: ink.detail ?? ink.ink, style, inkWidth: ink.inkWidth, maxWall: s.maxWall, tolerance: ink.tolerance }) : { walls, openings: [] };
  return finishLayout(R, style, cut, objects, s, toWorld);
}

function finishLayout(R, style, cut, objects, s, toWorld) {
  for (const { at, type } of s.openingEdits) {
    const [x, y] = toWorld(...at), o = cut.openings.find((q) => pointInShape(x, y, q));
    if (o) Object.assign(o, { type, swing: true });
  }
  const { main, hidden } = erase(R.shapes(cut.walls, 0.002), s, toWorld);
  const obj = erase(objects, s, toWorld);
  const ints = (list) => list.flatMap((q) => [q.outer, ...q.holes]).map((r) => R.toInt(r));
  const floor = s.floor === 'none' ? [] : R.shapes(findFloor(R, R.union([...ints(main), ...ints(cut.openings.filter((o) => o.type !== 'open'))])), 0.002);
  return { style, main, floor, objects: obj.main, openings: cut.openings, hidden: [...hidden, ...obj.hidden] };
}

// Typical heights by what the block or layer is called, in several languages
const HEIGHTS = [
  [/wardrobe|closet|cupboard|tall|fridge|refrig|armoire|schrank|armario|placard/i, 2.1], [/shel(f|ves)|book|regal|rack/i, 1.8],
  [/bed|bett|cama|\blit\b|letto/i, 0.5], [/sofa|couch|canap|settee/i, 0.8], [/chair|stuhl|silla|chaise|stool|sedia/i, 0.85],
  [/desk|table|tisch|mesa|tavolo/i, 0.75], [/sink|basin|counter|worktop|hob|stove|cook|oven|lavabo|wash/i, 0.9], [/toilet|\bwc\b|bidet/i, 0.4], [/bath|tub|shower/i, 0.55],
];
function furniture(R, paths, loops, s) {
  const byHeight = Map.groupBy(paths, (p) => HEIGHTS.find(([re]) => re.test(p.block ?? '') || re.test(p.layer))?.[1] ?? s.objectHeight);
  return [...byHeight].flatMap(([height, list]) => R.shapes(R.union(loops(list))).map((q) => ({ ...q, height })));
}

function drawingOutlines(source, s) {
  const { frame, drawing } = source, u = s.unit;
  const toView = (x, y) => [x / u + frame.cx, -(y / u + frame.cy)];
  const toWorld = (vx, vy) => [(vx - frame.cx) * u, (-vy - frame.cy) * u];
  const inCrop = (p) => {
    if (!s.crop) return true;
    const b = bounds([p.pts]), x = (b.x0 + b.x1) / 2, y = -(b.y0 + b.y1) / 2;
    return x >= s.crop.x0 && x <= s.crop.x1 && y >= s.crop.y0 && y <= s.crop.y1;
  };
  const place = (p) => ({ closed: p.closed, block: p.block, layer: p.layer, pts: p.pts.map(([x, y]) => [(x - frame.cx) * u, (y - frame.cy) * u]) });
  const take = (role) => drawing.paths.filter((p) => s.roles[p.layer] === role && inCrop(p)).map(place);
  // filled or hatched walls; wide areas are floors or ground
  const wallFills = s.mode !== 'layout' ? [] : (drawing.fills ?? []).filter((f) => (s.roles[f.layer] === 'wall' || (s.roles[f.layer] !== 'object' && WALLS.test(f.layer) && source.visible.has(f.layer))) && inCrop({ pts: f.rings[0] }))
    .map((f) => f.rings.map((r) => r.map(([x, y]) => [(x - frame.cx) * u, (y - frame.cy) * u])));
  const lines = take('wall').filter((l) => s.mode !== 'layout' || notSwing(l)), others = take('object');
  const b = bounds([...lines, ...others].map((p) => p.pts).concat(wallFills.flat()));
  const extent = Math.max(b.x1 - b.x0, b.y1 - b.y0, Math.abs(b.x0), Math.abs(b.x1), Math.abs(b.y0), Math.abs(b.y1)) || 1;
  const R = new Region(Number.isFinite(extent) ? extent : 1);
  const base = { R, toView, toWorld, uvAt: null, metres: true };
  if (s.mode === 'faces') return { ...base, main: [], hidden: [] };
  const loops = (paths) => R.fromRings(chainLoops(paths, extent * 2e-5));
  if (s.mode === 'layout') {
    const solid = wallFills.map((f) => R.fromRings(f)).filter((f) => { const len = f.reduce((n, r) => n + r.reduce((m, a, i) => m + Math.hypot(a.X - r[(i + 1) % r.length].X, a.Y - r[(i + 1) % r.length].Y), 0), 0) / R.S; const t = (2 * Math.abs(R.area(f))) / (len || 1); return t > 0.03 && t < s.maxWall * 1.6; }).flat();
    if (!lines.length && !solid.length) return { ...base, main: [], hidden: [], objects: furniture(R, others, loops, s), openings: [], floor: [] };
    const inkWidth = 0.004;
    // doors and windows are usually on their own layers
    const detail = drawing.paths.filter((p) => s.roles[p.layer] !== 'object' && !NOTES.test(p.layer) && source.visible.has(p.layer) && inCrop(p)).map(place);
    return { ...base, ...layoutOutlines(R, { ink: solid.length ? R.union([...R.strokes(lines, inkWidth / 2), ...solid]) : R.strokes(lines, inkWidth / 2), solid, lines, inkWidth, drawn: { lines: detail }, detail: R.strokes(detail, inkWidth / 2) }, furniture(R, others, loops, s), s, toWorld) };
  }
  let region = loops([...lines, ...others]);
  if (!region.length) region = R.strokes([...lines, ...others], extent * 0.004); // nothing closed: give the lines a width
  return { ...base, ...erase(R.shapes(region), s, toWorld) };
}

// Longest side of the detected object in metres (drawings) or pixels (pictures)
export function nativeSize(o) {
  if (!o.main.length) return 0;
  const b = bounds(o.main.map((q) => q.outer));
  return Math.max(b.x1 - b.x0, b.y1 - b.y0);
}

export function buildModel(source, s, o, depthMap = null) {
  if (s.mode === 'faces') {
    const byLayer = Map.groupBy(source.drawing.faces, (f) => f.layer);
    const parts = [], slots = [];
    for (const [name, faces] of byLayer) { const g = facesGeometry(faces); g.scale(s.unit, s.unit, s.unit); parts.push({ geometry: g, slot: slots.length }); slots.push({ name, materialId: 'plastic-white' }); }
    return { parts, slots };
  }
  if (!o.main.length && !o.objects?.length) throw new Error('Nothing was detected to build. Adjust the detection settings first.');
  const photo = source.type === 'raster';
  if (s.mode === 'layout') {
    const parts = [], slots = [];
    const add = (geometry, slot) => { parts.push({ geometry, slot: slots.length }); slots.push(slot); };
    const extra = openingParts(o.openings ?? [], s);
    const addAll = (list, slot) => { if (list.length) { for (const geometry of list) parts.push({ geometry, slot: slots.length }); slots.push(slot); } };
    addAll([...(o.main.length ? [extrudeUp(o.main, s.wallHeight)] : []), ...extra.walls], { name: 'Walls', materialId: 'plastic-white' });
    if (o.floor.length) {
      const drawn = photo && s.floor === 'drawing';
      add(floorSlab(o.floor, 0.1, drawn ? o.uvAt : null), drawn ? { name: 'Floor', photo: true } : { name: 'Floor', materialId: 'oak' });
    }
    addAll(extra.doors, { name: 'Doors', materialId: 'oak' });
    addAll(extra.glass, { name: 'Glass', glass: true });
    addAll((o.objects ?? []).map((q) => extrudeUp([q], q.height ?? s.objectHeight)), { name: 'Furniture', materialId: 'walnut' });
    return { parts, slots };
  }
  const native = nativeSize(o);
  const depthAt = depthMap && sampler(depthMap, source.image, s, o);
  let g;
  if (s.mode === 'part') g = extrudePart(o.main, native * s.depth, s.bevel, o.uvAt);
  if (s.mode === 'round') g = revolve(o.main, s.axis, o.uvAt);
  if (s.mode === 'solid') g = inflate(o.main, { fullness: s.fullness, depthAt }, o.uvAt ?? undefined);
  if (s.mode === 'relief') g = relief(o.main, { height: native * s.reliefHeight, base: native * 0.02, heightAt: depthAt ?? brightness(source, s, o) }, o.uvAt);
  const k = (s.size ?? (o.metres ? native : 0.3)) / native;
  g.scale(k, k, k);
  return { parts: [{ geometry: g, slot: 0 }], slots: [photo ? { name: 'Photo', photo: true } : { name: 'Body', materialId: 'brushed-steel' }] };
}

function sampler({ data: raw, width, height }, image, s, o) {
  // the estimate carries fine noise that would show as a hammered surface
  const data = boxBlur(raw, width, height, Math.round(Math.max(width, height) * (s.mode === 'solid' ? 0.012 : 0.003)));
  const inside = [];
  for (let i = 0; i < data.length; i += 7) {
    const x = ((i % width) + 0.5) / width, y = (Math.floor(i / width) + 0.5) / height;
    const p = o.toWorld(x * image.width, y * image.height);
    if (o.main.some((q) => pointInShape(p[0], p[1], q))) inside.push(data[i]);
  }
  inside.sort((a, b) => a - b);
  const lo = inside[Math.floor(inside.length * 0.02)] ?? 0, hi = inside[Math.floor(inside.length * 0.98)] ?? 1;
  return bilinear(data, width, height, o, lo, hi);
}

function bilinear(data, w, h, o, lo = 0, hi = 1) {
  return (x, y) => {
    const [u, v] = o.uvAt(x, y);
    const px = Math.min(w - 1.001, Math.max(0, u * w - 0.5)), py = Math.min(h - 1.001, Math.max(0, (1 - v) * h - 0.5));
    const i = Math.floor(py) * w + Math.floor(px), fx = px % 1, fy = py % 1;
    const d = (data[i] * (1 - fx) + data[i + 1] * fx) * (1 - fy) + (data[i + w] * (1 - fx) + data[i + w + 1] * fx) * fy;
    return Math.min(1, Math.max(0, (d - lo) / (hi - lo || 1)));
  };
}

function brightness(source, s, o) {
  const { width: w, height: h } = source.image;
  const f = bilinear(boxBlur(luminance(source.image), w, h, Math.max(1, Math.round((Math.max(w, h) * s.smooth) / 2))), w, h, o);
  return s.invert ? (x, y) => 1 - f(x, y) : f;
}
