// Geometry checks for "Create 3D". Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import DxfParser from 'dxf-parser';
import { drawingFromDxf } from '../src/create/drawing.js';
import { traceField, ringArea, inkField, otsu, backgroundDistance, silhouetteField } from '../src/create/trace.js';
import { Region, findWalls, findFloor, chainLoops, bounds, pointInShape } from '../src/create/shapes.js';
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
