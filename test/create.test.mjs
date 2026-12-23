// Geometry checks for "Create 3D". Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import DxfParser from 'dxf-parser';
import { drawingFromDxf } from '../src/create/drawing.js';
import { traceField, ringArea, inkField, otsu, backgroundDistance, silhouetteField } from '../src/create/trace.js';
import { Region, findWalls, findFloor, chainLoops, bounds, pointInShape } from '../src/create/shapes.js';
import { readLength, readScaleNote, scaleFromDimensions, quarterArc } from '../src/create/scale.js';
import { computeOutlines, guessUnit, guessRoles, drawingFrame, buildModel, DEFAULTS } from '../src/create/model.js';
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
  return { R, ink: R.fromRings(rings), inkWidth: kind === 'single' ? 0.04 : 0.02 };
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
