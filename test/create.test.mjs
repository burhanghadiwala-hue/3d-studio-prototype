// Geometry checks for "Create 3D". Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import DxfParser from 'dxf-parser';
import { drawingFromDxf } from '../src/create/drawing.js';
import { traceField, ringArea, inkField, otsu, backgroundDistance, silhouetteField } from '../src/create/trace.js';
import { Region, findWalls, findFloor, chainLoops, bounds, pointInShape } from '../src/create/shapes.js';
import Hatch from '../src/create/dxfhatch.js';
import { readPlan, isPlan, sharpen, scaleFromWriting, readRoomSize } from '../src/create/planread.js';
import { readLength, readScaleNote, scaleFromDimensions, unitFromDimensions, quarterArc } from '../src/create/scale.js';
import { computeOutlines, planBoxes, guessMode, saveCut, objectPicture, guessUnit, guessRoles, drawingFrame, buildModel, DEFAULTS } from '../src/create/model.js';
import { RADIUS, frameObject, planeFeatures, sampleField, surfaceNets, dropSpecks, smooth, fitToPhoto, bakeTexture } from '../src/create/full3d.js';
import { extrudeUp, extrudePart, revolve, inflate, relief } from '../src/create/build.js';

const near = (a, b, rel, msg) => assert.ok(Math.abs(a - b) <= Math.abs(b) * rel, `${msg ?? ''} got ${a}, expected ${b} ±${rel * 100}%`);

function image(w, h, bg = [255, 255, 255]) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) data.set([...bg, 255], i * 4);
  const img = { width: w, height: h, data };
  img.rect = (x0, y0, x1, y1, c = [0, 0, 0]) => { for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) data.set([...c, 255], (y * w + x) * 4); };
  return img;
}
// signed volume also proves the surface is closed and faces outwards
function solid(g) {
  const p = g.attributes.position, n = g.index ? g.index.count : p.count, at = (i) => (g.index ? g.index.getX(i) : i);
  const key = (i) => [p.getX(i), p.getY(i), p.getZ(i)].map((v) => Math.round(v * 1e5)).join();
  const edges = new Map();
  let vol = 0;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  for (let t = 0; t < n; t += 3) {
    const id = [at(t), at(t + 1), at(t + 2)], k = id.map(key);
    a.fromBufferAttribute(p, id[0]); b.fromBufferAttribute(p, id[1]); c.fromBufferAttribute(p, id[2]);
    vol += a.dot(b.clone().cross(c)) / 6;
    if (new Set(k).size < 3) continue;
    for (let e = 0; e < 3; e++) { const f = `${k[e]}|${k[(e + 1) % 3]}`, r = `${k[(e + 1) % 3]}|${k[e]}`; if (edges.get(r) > 0) edges.set(r, edges.get(r) - 1); else edges.set(f, (edges.get(f) || 0) + 1); }
  }
  return { vol, open: [...edges.values()].filter((v) => v > 0).length };
}
const disc = (r, n = 96) => ({ outer: Array.from({ length: n }, (_, i) => [r * Math.cos((i / n) * 2 * Math.PI), r * Math.sin((i / n) * 2 * Math.PI)]), holes: [] });
const box = (x0, y0, x1, y1) => ({ outer: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], holes: [] });

test('traces a square with a hole at the right place', () => {
  const f = new Float32Array(100 * 80);
  for (let y = 10; y < 60; y++) for (let x = 20; x < 80; x++) f[y * 100 + x] = x >= 40 && x < 50 && y >= 30 && y < 40 ? 0 : 1;
  const rings = traceField(f, 100, 80, 0.5);
  assert.equal(rings.length, 2);
  const [o, h] = rings.sort((a, b) => Math.abs(ringArea(b)) - Math.abs(ringArea(a)));
  near(Math.abs(ringArea(o)), 3000, 0.01); near(Math.abs(ringArea(h)), 100, 0.05);
  const b = bounds([o]);
  assert.deepEqual([b.x0, b.y0, b.x1, b.y1].map(Math.round), [20, 10, 80, 60]);
});

// 10 x 8 m house, 0.2 m walls, 1 m door gap, at 50 px per metre
function plan(kind) {
  const im = image(600, 500);
  const [x0, y0, x1, y1, t] = [50, 50, 550, 450, 10];
  const wall = (a, b, c, d) => {
    if (kind === 'solid') return im.rect(a, b, c, d);
    im.rect(a, b, c, b + 1); im.rect(a, d - 1, c, d); im.rect(a, b, a + 1, d); im.rect(c - 1, b, c, d);
  };
  if (kind === 'solid') { wall(x0, y0, x1, y0 + t); wall(x0, y0, x0 + t, y1); wall(x1 - t, y0, x1, y1); wall(x0, y1 - t, 250, y1); wall(300, y1 - t, x1, y1); }
  if (kind === 'double') {
    im.rect(x0, y0, x1, y0 + 1); im.rect(x0, y0, x0 + 1, y1); im.rect(x1 - 1, y0, x1, y1);
    im.rect(x0 + t, y0 + t, x1 - t, y0 + t + 1); im.rect(x0 + t, y0 + t, x0 + t + 1, y1 - t); im.rect(x1 - t, y0 + t, x1 - t + 1, y1 - t);
    for (const [a, b, c, d] of [[x0, 250, x0 + t, 250], [300, x1, 300, x1 - t]]) { im.rect(a, y1 - 1, b, y1); im.rect(c, y1 - t, d, y1 - t + 1); }
    im.rect(249, y1 - t, 250, y1); im.rect(300, y1 - t, 301, y1);
  }
  if (kind === 'single') { im.rect(x0, y0, x1, y0 + 2); im.rect(x0, y0, x0 + 2, y1); im.rect(x1 - 2, y0, x1, y1); im.rect(x0, y1 - 2, 250, y1); im.rect(300, y1 - 2, x1, y1); }
  for (let i = 0; i < 5; i++) { im.rect(200 + i * 12, 200, 202 + i * 12, 212); im.rect(200 + i * 12, 205, 208 + i * 12, 207); } // text
  const { field } = inkField(im);
  const rings = traceField(field, 600, 500, otsu(field)).map((r) => r.map(([x, y]) => [x / 50, -y / 50]));
  const R = new Region(12);
  return { im, R, ink: R.fromRings(rings), inkWidth: kind === 'single' ? 0.04 : 0.02 };
}
for (const kind of ['solid', 'double', 'single']) {
  test(`finds ${kind} walls, ignores text, and lays a floor through the door gap`, () => {
    const { R, ink, inkWidth } = plan(kind);
    const { style, walls } = findWalls(R, { ink, inkWidth }, { thickness: 0.2 });
    assert.equal(style, kind);
    near(R.area(walls), 0.2 * (10 * 2 + 8 * 2 - 0.8 - 1), 0.12, 'wall area');
    const shapes = R.shapes(walls);
    assert.ok(!shapes.some((s) => pointInShape(4.3, -4.1, s)), 'text is not a wall');
    near(R.area(findFloor(R, walls)), kind === 'single' ? 10.16 * 8.16 : 80, 0.02, 'floor area');
    const s = solid(extrudeUp(shapes, 2.7));
    assert.equal(s.open, 0);
    near(s.vol, R.area(walls) * 2.7, 0.01, 'wall volume');
  });
}

test('cuts an object out of a coloured background', () => {
  const im = image(200, 200, [60, 120, 70]);
  im.rect(60, 40, 140, 160, [200, 60, 40]);
  im.rect(90, 90, 110, 110, [60, 120, 70]); // background-coloured spot
  const d = backgroundDistance(im);
  const area = (keep) => traceField(silhouetteField(d, 200, 200, d.auto, keep), 200, 200, 0.5).reduce((a, r) => a + ringArea(r), 0);
  near(Math.abs(area(false)), 9600, 0.02); near(Math.abs(area(true)), 9200, 0.02);
});

test('solids are closed with the right volume', () => {
  const inflated = solid(inflate([disc(1)], { detail: 120 }));
  assert.equal(inflated.open, 0); near(inflated.vol, (4 / 3) * Math.PI, 0.03, 'sphere');
  const turned = solid(revolve([box(-1, 0, 1, 3)], 'centre'));
  assert.equal(turned.open, 0); near(turned.vol, Math.PI * 3, 0.02, 'cylinder');
  const part = solid(extrudePart([box(0, 0, 2, 1)], 0.5, false));
  assert.equal(part.open, 0); near(part.vol, 1, 0.001, 'box');
  assert.equal(solid(extrudePart([disc(1)], 0.5, true)).open, 0);
  const panel = solid(relief([box(0, 0, 4, 2)], { height: 0.2, base: 0.1, detail: 100, heightAt: () => 0.5 }, (x, y) => [x, y]));
  assert.equal(panel.open, 0); near(panel.vol, 4 * 2 * 0.2, 0.03, 'panel');
});

test('reads DXF arcs, bulges, blocks and units, and joins loose lines', () => {
  const e = (...p) => p.join('\n');
  const line = (x0, y0, x1, y1) => e(0, 'LINE', 8, 'part', 10, x0, 20, y0, 11, x1, 21, y1);
  const text = e(0, 'SECTION', 2, 'HEADER', 9, '$INSUNITS', 70, 4, 0, 'ENDSEC',
    0, 'SECTION', 2, 'BLOCKS', 0, 'BLOCK', 8, '0', 2, 'HOLE', 70, 0, 10, 0, 20, 0, 30, 0, 0, 'CIRCLE', 8, '0', 10, 0, 20, 0, 40, 10, 0, 'ENDBLK', 0, 'ENDSEC',
    0, 'SECTION', 2, 'ENTITIES',
    line(0, 0, 100, 0), line(100, 50, 100, 0), line(0, 50, 0, 0),
    e(0, 'LWPOLYLINE', 8, 'part', 90, 2, 70, 0, 10, 100, 20, 50, 42, 1, 10, 0, 20, 50),
    e(0, 'INSERT', 8, 'part', 2, 'HOLE', 10, 50, 20, 25, 41, 0.5, 42, 0.5, 50, 90),
    0, 'ENDSEC', 0, 'EOF');
  const d = drawingFromDxf(new DxfParser().parseSync(text));
  assert.equal(d.metresPerUnit, 0.001);
  assert.deepEqual(d.layers.map((l) => l.name), ['part']);
  const R = new Region(100);
  near(R.area(R.fromRings(chainLoops(d.paths, 0.01))), 100 * 50 + (Math.PI * 50 * 50) / 2 - Math.PI * 25, 0.005);
});

test('reads lengths and scales written on drawings', () => {
  const eq = (t, v) => near(readLength(t)[0], v, 1e-6, t);
  eq('3450', 3.45); eq('3,450', 3.45); eq('3.45', 3.45); eq('3,45', 3.45); eq('3.45 m', 3.45); eq('450mm', 0.45); eq('120 cm', 1.2);
  eq('12\'-6"', 3.81); eq('12\' 6 1/2"', 3.8227); eq("10'", 3.048);
  for (const t of ['LIVING 41 m²', 'A-101', '12', '']) assert.deepEqual(readLength(t), [], t);
  assert.equal(readScaleNote('SCALE 1:75'), 75); assert.equal(readScaleNote('1/4" = 1\'-0"'), 48); assert.equal(readScaleNote('12:30'), null);
});

test('recognises door swings only', () => {
  const arc = (deg, r = 9) => ({ closed: false, pts: Array.from({ length: 13 }, (_, i) => [r * Math.cos((i / 12) * deg * Math.PI / 180), r * Math.sin((i / 12) * deg * Math.PI / 180)]) });
  near(quarterArc(arc(90)), 9, 1e-6); assert.equal(quarterArc(arc(180)), 0); assert.equal(quarterArc(arc(40)), 0);
});

test('dimension lines vote for the scale and a wrong one is outvoted', () => {
  const lines = [], texts = [], add = (mm, y, label = String(mm)) => { const L = mm / 6.25; lines.push({ pts: [[100, y], [100 + L, y]] }); texts.push({ str: label, x: 100 + L / 2, y: y - 8, angle: 0, width: 30, height: 10 }); };
  add(14400, 100); add(2000, 200); add(3600, 300); add(5000, 400, '9999'); // typed over by hand
  const r = scaleFromDimensions(texts, lines, null);
  near(r.k, 0.00625, 1e-9); assert.equal(r.count, 3);
  assert.equal(scaleFromDimensions([{ str: '101', x: 0, y: 0, angle: 0, width: 10, height: 10 }], lines, null), null, 'a room number is not a scale');
});

// 8 x 6 m house in millimetres: two doors, two windows, wrong unit in the file
function house(unit) {
  const paths = [], P = (layer, pts, closed = false, block = null) => paths.push({ layer, pts, closed, block });
  const w = (x, y, a, h) => P('A-WALL', [[x, y], [x + a, y], [x + a, y + h], [x, y + h]], true);
  w(0, 0, 2000, 200); w(2900, 0, 5100, 200); w(0, 200, 200, 5600); w(7800, 200, 200, 5600); w(0, 5800, 8000, 200); w(4000, 200, 100, 2000); w(4000, 3100, 100, 2700);
  for (const [x, y] of [[2000, 200], [4100, 2200]]) { P('A-DOOR', [[x, y], [x, y + 900]]); P('A-DOOR', Array.from({ length: 13 }, (_, i) => [x + 900 * Math.cos((i / 24) * Math.PI), y + 900 * Math.sin((i / 24) * Math.PI)])); }
  for (const x of [1000, 5500]) { P('A-GLAZ', [[x, 5900], [x + 1200, 5900]]); P('A-GLAZ', [[x, 5800], [x, 6000]]); P('A-GLAZ', [[x + 1200, 5800], [x + 1200, 6000]]); }
  P('A-FURN', [[5000, 400], [6800, 400], [6800, 1000], [5000, 1000]], true, 'WARDROBE');
  const layers = ['A-WALL', 'A-DOOR', 'A-GLAZ', 'A-FURN'].map((name) => ({ name, visible: true }));
  const source = { type: 'drawing', drawing: { paths, faces: [], layers, skipped: {}, metresPerUnit: unit }, visible: new Set(layers.map((l) => l.name)) };
  source.frame = drawingFrame(source.drawing);
  return source;
}

test('door widths expose a wrong unit in the file, and a right one is kept', () => {
  const wrong = house(0.0254), right = house(0.001);
  assert.deepEqual([guessUnit(wrong, wrong.frame).unit, guessUnit(wrong, wrong.frame).from], [0.001, 'doors']);
  assert.deepEqual([guessUnit(right, right.frame).unit, guessUnit(right, right.frame).from], [0.001, 'checked']);
});

test('doors, windows and furniture come out at their exact size and height', () => {
  const source = house(0.001), s = { ...DEFAULTS, mode: 'layout', unit: 0.001, roles: guessRoles(source.drawing.layers) };
  const o = computeOutlines(source, s);
  const widths = (t) => o.openings.filter((q) => q.type === t).map((q) => q.width);
  assert.equal(widths('door').length, 2); assert.equal(widths('window').length, 2); assert.equal(o.openings.length, 4);
  widths('door').forEach((v) => near(v, 0.9, 0.003)); widths('window').forEach((v) => near(v, 1.2, 0.003));
  const b = bounds(o.main.map((q) => q.outer));
  near(b.x1 - b.x0, 8, 0.0005); near(b.y1 - b.y0, 6, 0.0005);
  assert.equal(o.objects[0].height, 2.1, 'a wardrobe is tall');
  const m = buildModel(source, s, o), of = (name) => m.parts.filter((p) => m.slots[p.slot].name === name).map((p) => solid(p.geometry));
  for (const g of m.parts) assert.equal(solid(g.geometry).open, 0, 'every part is closed');
  const wall = 2 * 0.2 * 8 + 2 * 0.2 * 5.6 - 0.9 * 0.2 + 0.1 * (5.6 - 0.9); // plan area
  const expected = wall * 2.7 + 0.6 * 0.9 * (0.2 + 0.1) - 2 * 1.2 * 0.2 * 1.2;
  near(of('Walls').reduce((a, g) => a + g.vol, 0), expected, 0.005, 'wall volume with openings');
  assert.equal(of('Doors').length, 2); assert.equal(of('Glass').length, 2);
});

test('a click can change a door into a window or solid wall', () => {
  const source = house(0.001), f = source.frame, base = { ...DEFAULTS, mode: 'layout', unit: 0.001, roles: guessRoles(source.drawing.layers) };
  const at = [2450, -100];
  assert.ok(f);
  const types = (type) => computeOutlines(source, { ...base, openingEdits: [{ at, type }] }).openings.map((q) => q.type).sort().join();
  assert.equal(types('window'), 'door,window,window,window'); assert.equal(types('wall'), 'door,wall,window,window');
});

// --- Full 3D (the networks are replaced by a known shape) ---
const ball = (r, at = [0, 0, 0]) => async (p, n) => ({ density: Float32Array.from({ length: n }, (_, i) => 25 * Math.exp(20 * (r - Math.hypot(p[i * 3] - at[0], p[i * 3 + 1] - at[1], p[i * 3 + 2] - at[2])))) });
const asGeometry = (m) => { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(m.positions, 3)); g.setIndex(new THREE.BufferAttribute(m.index, 1)); return g; };

test('full 3D: the surface is closed, faces outwards and has the right size', async () => {
  const mesh = smooth(dropSpecks(surfaceNets(await sampleField(ball(0.5), 32))));
  const { vol, open } = solid(asGeometry(mesh));
  assert.equal(open, 0);
  near(vol, (4 / 3) * Math.PI * 0.125, 0.02);
  // an object that reaches past the cube is still closed
  const cut = solid(asGeometry(surfaceNets(await sampleField(ball(0.5, [0.6, 0, 0]), 32))));
  assert.equal(cut.open, 0); assert.ok(cut.vol > 0);
});

test('full 3D: specks are dropped', async () => {
  const a = ball(0.5, [0, 0.2, 0]), b = ball(0.03, [0, -0.7, 0]);
  const both = async (p, n) => { const [x, y] = await Promise.all([a(p, n), b(p, n)]); return { density: x.density.map((v, i) => Math.max(v, y.density[i])) }; };
  const raw = surfaceNets(await sampleField(both, 48)), kept = dropSpecks(raw);
  assert.ok(kept.index.length < raw.index.length);
  near(solid(asGeometry(kept)).vol, (4 / 3) * Math.PI * 0.125, 0.03);
});

test('full 3D: triplane features are read at the right place', () => {
  const planes = new Float32Array(3 * 40 * 64 * 64);
  // channel 0 of each plane holds the column, channel 1 the row
  for (let k = 0; k < 3; k++) for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) { planes[(k * 40) * 4096 + y * 64 + x] = x; planes[(k * 40 + 1) * 4096 + y * 64 + x] = y; }
  const px = (v) => ((v / RADIUS + 1) * 64 - 1) / 2, f = planeFeatures(planes, Float32Array.of(0.1, -0.3, 0.5), 1);
  [[0.1, -0.3], [0.1, 0.5], [-0.3, 0.5]].forEach(([u, v], k) => { near(f[k * 40], px(u), 1e-4); near(f[k * 40 + 1], px(v), 1e-4); });
});

test('full 3D: the model lines up with the photo and takes its colours', async () => {
  // 400 x 300 photo: a disc, red on the left and blue on the right
  const im = image(400, 300), alpha = new Float32Array(400 * 300);
  for (let y = 0; y < 300; y++) for (let x = 0; x < 400; x++) if (Math.hypot(x + 0.5 - 250, y + 0.5 - 140) < 80) { alpha[y * 400 + x] = 1; im.rect(x, y, x + 1, y + 1, x < 250 ? [220, 30, 30] : [30, 30, 220]); }
  const { input, mask, frame } = frameObject(im, alpha);
  near(frame.side, 160 / 0.85, 0.01); near(frame.x + frame.side / 2, 250, 0.01);
  assert.equal(input[0], 0.5); // grey around the object
  const mesh = surfaceNets(await sampleField(ball(0.5), 72)), n = mesh.positions.length / 3;
  const model = { ...fitToPhoto(mesh, mask), colors: new Float32Array(n * 3).fill(0.5) };
  assert.ok(model.iou > 0.95, `overlap ${model.iou}`);
  const b = new THREE.Box3().setFromArray(model.positions), d = b.getSize(new THREE.Vector3());
  near(d.x / d.y, 1, 0.03);
  // give every triangle its own square of the texture and look up colours by position
  const T = model.index.length / 3, side = Math.ceil(Math.sqrt(T)), size = side * 6, uv = new Float32Array(T * 6), own = new Uint32Array(T * 3).map((_, i) => i);
  for (let t = 0; t < T; t++) [[0, 0], [1, 0], [0, 1]].forEach(([u, v], k) => uv.set([(t % side + 0.1 + u * 0.8) / side, 1 - ((t / side | 0) + 0.1 + v * 0.8) / side], (t * 3 + k) * 2));
  const px = bakeTexture(model, uv, own, im, alpha, frame, size);
  const colour = (t) => { const x = (t % side) * 6 + 2, y = (t / side | 0) * 6 + 2; return [...px.subarray((y * size + x) * 4, (y * size + x) * 4 + 3)]; };
  let left = 0, right = 0;
  for (let t = 0; t < T; t++) {
    const [x, , z] = [0, 1, 2].map((c) => (model.positions[model.index[t * 3] * 3 + c] + model.positions[model.index[t * 3 + 1] * 3 + c] + model.positions[model.index[t * 3 + 2] * 3 + c]) / 3), [r, , bl] = colour(t);
    if (z > 0.42 && x < -0.05) { left++; assert.ok(r > 180 && bl < 80, `left is ${colour(t)}`); }
    if (z > 0.42 && x > 0.05) { right++; assert.ok(bl > 180 && r < 80, `right is ${colour(t)}`); }
    if (z < -0.1) assert.ok(Math.abs(r - bl) < 110, 'the photo must not show on the back');
  }
  assert.ok(left > 20 && right > 20);
});

test('photos: product shots are not taken for plans, and the AI cut-out is used', () => {
  assert.equal(guessMode({ type: 'raster', kind: 'image', image: plan('solid').im }), 'layout');
  assert.equal(guessMode({ type: 'raster', kind: 'image', image: plan('double').im }), 'layout');
  const im = image(600, 500);
  for (let y = 100; y < 350; y++) im.rect(200, y, 400, y + 1, [60 + (y - 100) / 2, 60 + (y - 100) / 2, 60 + (y - 100) / 2]);
  const source = { type: 'raster', kind: 'image', image: im };
  assert.equal(guessMode(source), 'full');
  const s = { ...DEFAULTS, mode: 'full' };
  assert.ok(computeOutlines(source, s).needsCut);
  // two objects found by AI; the one that is removed must not reach the model
  const mask = new Float32Array(600 * 500);
  for (let y = 100; y < 350; y++) mask.fill(1, y * 600 + 200, y * 600 + 400);
  for (let y = 100; y < 200; y++) mask.fill(1, y * 600 + 450, y * 600 + 550);
  saveCut(source, s, mask);
  assert.equal(computeOutlines(source, s).main.length, 2);
  s.erased = [[500, 150]];
  const { alpha } = objectPicture(source, s, computeOutlines(source, s));
  assert.equal(alpha[150 * 600 + 300], 1); assert.equal(alpha[150 * 600 + 500], 0); assert.equal(alpha.subarray(0, 600).some(Boolean), false);
});

// 6 x 4 m room with hatched walls 0.2 m thick, drawn as hatches only, plus written dimensions, a second
// drawing beside it and a stray line far away. `k` = metres per drawing unit.
function hatchedDxf(k, saved, label = (m) => String(Math.round(m * 1000))) {
  const o = [], add = (...p) => o.push(...p), v = (m) => (m / k).toFixed(6);
  const line = (l, a, b, c, d) => add(0, 'LINE', 8, l, 10, v(a), 20, v(b), 11, v(c), 21, v(d));
  const hatch = (x0, y0, x1, y1, poly) => {
    const p = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
    add(0, 'HATCH', 8, 'A-WALL', 10, 0, 20, 0, 30, 0, 2, 'ANSI31', 70, 0, 71, 0, 91, 1);
    if (poly) { add(92, 3, 72, 0, 73, 1, 93, 4); for (const [x, y] of p) add(10, v(x), 20, v(y)); }
    else { add(92, 1, 93, 4); p.forEach(([x, y], i) => add(72, 1, 10, v(x), 20, v(y), 11, v(p[(i + 1) % 4][0]), 21, v(p[(i + 1) % 4][1]))); }
    add(97, 0, 75, 0, 76, 1, 98, 1, 10, 0, 20, 0);
  };
  const dim = (x0, y0, x1, y1, turn) => add(0, 'DIMENSION', 8, 'A-DIMS', 10, v(x0), 20, v(y0), 70, 32, 1, label(Math.hypot(x1 - x0, y1 - y0)), 13, v(x0), 23, v(y0), 14, v(x1), 24, v(y1), 50, turn);
  add(0, 'SECTION', 2, 'HEADER', 9, '$INSUNITS', 70, saved, 0, 'ENDSEC', 0, 'SECTION', 2, 'ENTITIES');
  hatch(0, 0, 2, 0.2, true); hatch(2.9, 0, 6, 0.2, false); hatch(0, 3.8, 6, 4, true); hatch(0, 0.2, 0.2, 3.8, false); hatch(5.8, 0.2, 6, 3.8, true);
  line('A-DOOR', 2, 0.2, 2, 1.1); add(0, 'ARC', 8, 'A-DOOR', 10, v(2), 20, v(0.2), 40, v(0.9), 50, 0, 51, 90);
  dim(0, -1, 6, -1, 0); dim(-1, 0, -1, 4, 90); dim(0, -1.5, 2, -1.5, 0);
  for (let i = 0; i < 4; i++) { line('A-ELEV', 20, i, 30, i); line('A-ELEV', 20 + i * 3, 0, 20 + i * 3, 3); }
  line('A-WALL', 3000, 2000, 3001, 2000);
  add(0, 'ENDSEC', 0, 'EOF');
  const parser = new DxfParser(); parser.registerEntityHandler(Hatch);
  const drawing = drawingFromDxf(parser.parseSync(o.join('\n')));
  const source = { type: 'drawing', drawing, visible: new Set(drawing.layers.map((l) => l.name)), frame: drawingFrame(drawing) };
  return source;
}

test('hatched walls, written dimensions and stray items: the size is exact', () => {
  for (const [k, saved, label] of [[0.001, 4], [0.01, 4, (m) => m.toFixed(2)], [0.0254, 0, (m) => `${Math.floor(m / 0.3048)}'-${((m / 0.3048 % 1) * 12).toFixed(1)}"`]]) {
    const source = hatchedDxf(k, saved, label), g = guessUnit(source, source.frame), roles = guessRoles(source.drawing.layers);
    assert.deepEqual([g.unit, g.from, g.count], [k, 'written', 3]);
    source.walls = new Set(['A-WALL']);
    const plans = planBoxes(source, g.unit);
    assert.ok(plans.length === 2 && plans[0].doors === 1, 'the plan comes before the elevation');
    const o = computeOutlines(source, { ...DEFAULTS, mode: 'layout', unit: k, roles, crop: plans[0] }), b = bounds(o.main.map((q) => q.outer));
    near(b.x1 - b.x0, 6, 0.001); near(b.y1 - b.y0, 4, 0.001);
    assert.equal(o.openings.length, 1); near(o.openings[0].width, 0.9, 0.003);
    near(o.R.area(o.main.flatMap((q) => [q.outer, ...q.holes]).map((r) => o.R.toInt(r))), 6 * 4 - 5.6 * 3.6 - 0.9 * 0.2, 0.01);
  }
  // a dimension typed over by hand is reported, not believed
  const u = unitFromDimensions([{ text: '6000', length: 6000 }, { text: '4000', length: 4000 }, { text: '2500', length: 2000 }], [0.001, 0.01, 1]);
  assert.equal(u.k, 0.001); assert.equal(u.wrong[0].text, '2500');
});

// What a perfect network would say about a 10 x 7 m plan at 40 px per metre, turned by `turn` degrees
function perfect(turn = 0) {
  const w = 560, h = 460, p = { w, h, wall: new Float32Array(w * h), door: new Float32Array(w * h), window: new Float32Array(w * h) };
  const c = Math.cos((turn * Math.PI) / 180), s = Math.sin((turn * Math.PI) / 180), inside = (x, y, [a, b, d, e]) => x >= a && y >= b && x < d && y < e;
  const walls = [[0, 0, 10, 0.3], [0, 6.7, 10, 7], [0, 0, 0.3, 7], [9.7, 0, 10, 7], [5, 0, 5.1, 7]], doors = [[5, 2, 5.1, 2.9], [7, 6.7, 7.9, 7]], windows = [[1.5, 0, 3, 0.3]];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let k = 0; k < 9; k++) {
    const dx = (x + ((k % 3) + 0.5) / 3 - w / 2) / 40, dy = (y + (((k / 3) | 0) + 0.5) / 3 - h / 2) / 40, u = dx * c + dy * s + 5, v = -dx * s + dy * c + 3.5, q = [u, v];
    const into = doors.some((r) => inside(...q, r)) ? p.door : windows.some((r) => inside(...q, r)) ? p.window : walls.some((r) => inside(...q, r)) ? p.wall : null;
    if (into) into[y * w + x] += 1 / 9;
  }
  return p;
}

test('plan reader: walls come out straight and doors and windows at their real width', () => {
  assert.ok(isPlan(readPlan(perfect(2))));
  for (const turn of [0, 2, 30]) {
    const plan = readPlan(perfect(turn)), of = (t) => plan.openings.filter((o) => o.type === t);
    assert.deepEqual([of('door').length, of('window').length], [2, 1], `turned ${turn}`);
    for (const o of of('door')) near(o.width / 40, 0.9, 0.05, 'door'); near(of('window')[0].width / 40, 1.5, 0.03, 'window');
    const a = (turn * Math.PI) / 180, along = plan.rings.flat().map(([x, y]) => x * Math.cos(a) + y * Math.sin(a)), across = plan.rings.flat().map(([x, y]) => -x * Math.sin(a) + y * Math.cos(a));
    near((Math.max(...along) - Math.min(...along)) / 40, 10, 0.004); near((Math.max(...across) - Math.min(...across)) / 40, 7, 0.006);
    assert.ok(plan.rings.every((r) => r.length <= 8), 'no ragged edges');
  }
});

test('plan reader: written dimensions, room sizes and areas give the scale', () => {
  const plan = readPlan(perfect()), w = 560, h = 460, ink = { w, h, data: new Uint8Array(w * h) }, x0 = (w - 400) / 2, y0 = (h - 280) / 2;
  const row = (y, a, b) => { for (let x = a; x <= b; x++) ink.data[y * w + x] = 1; }, tick = (x, y) => { for (let d = -7; d <= 7; d++) ink.data[(y + d) * w + x] = 1; };
  // a chain 5000 + 5000 and a total of 10000 above the plan
  row(60, x0, x0 + 400); [x0, x0 + 200, x0 + 400].forEach((x) => tick(x, 60)); row(30, x0, x0 + 400); [x0, x0 + 400].forEach((x) => tick(x, 30));
  const t = (str, x, y) => ({ str, x, y, w: 26, h: 10, vertical: false });
  const dims = scaleFromWriting(plan, [t('5000', x0 + 100, 50), t('5000', x0 + 300, 50), t('10000', x0 + 200, 20), t('101', x0 + 90, 200)], ink, 1);
  assert.equal(dims.from, 'read'); near(dims.metresPerPx, 1 / 40, 0.003);
  const rooms = scaleFromWriting(plan, [t('4.70 x 6.40 m', x0 + 100, y0 + 140), t('4.60 x 6.40', x0 + 300, y0 + 140)], ink, 1);
  assert.equal(rooms.from, 'rooms'); near(rooms.metresPerPx, 1 / 40, 0.01);
  const areas = scaleFromWriting(plan, [t('30,1 m²', x0 + 100, y0 + 140), t('29.4 m2', x0 + 300, y0 + 140)], ink, 1);
  assert.equal(areas.from, 'areas'); near(areas.metresPerPx, 1 / 40, 0.015);
  assert.equal(scaleFromWriting(plan, [t('5000', x0 + 100, 50)], ink, 1).from, 'doors', 'one number alone is not proof');
  assert.deepEqual(readRoomSize('12\'-6" x 11\'-9"').map((v) => +v.toFixed(2)), [3.81, 3.58]);
});

test('plan reader: walls and doors move onto the lines that are really drawn', () => {
  const w = 700, h = 500, grey = new Uint8Array(w * h).fill(255), fill = (x0, y0, x1, y1, v) => { for (let y = y0; y < y1; y++) grey.fill(v, y * w + x0, y * w + x1); };
  // filled wall ring 100..600 x 80..420, 20 px thick, with a door gap 300..390 in the top wall
  fill(100, 80, 600, 420, 30); fill(120, 100, 580, 400, 255); fill(300, 80, 390, 100, 255);
  const off = [[[103, 77], [598, 77], [598, 423], [103, 423]], [[117, 103], [117, 397], [577, 397], [577, 103]]];
  const r = sharpen(off, [{ type: 'door', x: 346, y: 90, ux: 1, uy: 0, width: 84, thickness: 20 }], { w, h, grey }, 6), b = bounds([r.walls[0]]), i = bounds([r.walls[1]]);
  for (const [got, want] of [[b.x0, 100], [b.x1, 600], [b.y0, 80], [b.y1, 420], [i.x0, 120], [i.x1, 580], [i.y0, 100], [i.y1, 400]]) assert.ok(Math.abs(got - want) < 0.9, `${got} instead of ${want}`);
  near(r.openings[0].width, 90, 0.01); near(r.openings[0].x, 345, 0.002);
  // two thin lines: the middle of the outline counts
  grey.fill(255); for (const [x0, y0, x1, y1] of [[100, 80, 600, 420], [120, 100, 580, 400]]) { fill(x0 - 1, y0 - 1, x1 + 2, y1 + 2, 0); fill(x0 + 2, y0 + 2, x1 - 1, y1 - 1, 255); }
  const t = bounds([sharpen(off, [], { w, h, grey }, 6).walls[0]]);
  near(t.x1 - t.x0, 500, 0.002); near(t.y1 - t.y0, 340, 0.003);
});
