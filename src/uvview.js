// 2D UV editor: draws the UV layout, highlights the selection, lets the artist
// click an island to select it and drag the selection to move it.
export class UVView {
  constructor(canvas, callbacks) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.cb = callbacks; // { getState, onPickTri, onMoveStart, onMove, onMoveEnd }
    this.zoom = 1;
    this.pan = { x: 0, y: 0 };
    this.layoutCache = null;
    this.dirtyLayout = true;
    this._raf = 0;

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(canvas.parentElement);

    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      const r = canvas.getBoundingClientRect();
      const mx = (e.clientX - r.left) * this.dpr, my = (e.clientY - r.top) * this.dpr;
      const f = Math.exp(-e.deltaY * 0.0015);
      const nz = Math.min(40, Math.max(0.3, this.zoom * f));
      const k = nz / this.zoom;
      const o = this.origin(), b = this.baseOrigin();
      this.pan.x = mx - (mx - o.x) * k - b.x;
      this.pan.y = my - (my - o.y) * k - b.y;
      this.zoom = nz;
      this.invalidate(true);
    }, { passive: false });

    let drag = null;
    canvas.addEventListener('pointerdown', (e) => {
      canvas.setPointerCapture(e.pointerId);
      const p = this.eventPos(e);
      if (e.button === 1 || e.button === 2 || e.altKey) {
        drag = { kind: 'pan', x: p.x, y: p.y, px: this.pan.x, py: this.pan.y };
        return;
      }
      const uv = this.toUV(p.x, p.y);
      const tri = this.cb.findTri(uv.u, uv.v);
      const st = this.cb.getState();
      if (tri >= 0 && st.selection[tri] && !e.shiftKey) {
        drag = { kind: 'move', start: uv, last: uv, moved: false };
        this.cb.onMoveStart();
      } else {
        drag = { kind: 'click', x: p.x, y: p.y, tri, shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey };
      }
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const p = this.eventPos(e);
      if (drag.kind === 'pan') {
        this.pan.x = drag.px + (p.x - drag.x);
        this.pan.y = drag.py + (p.y - drag.y);
        this.invalidate(true);
      } else if (drag.kind === 'move') {
        const uv = this.toUV(p.x, p.y);
        const du = uv.u - drag.last.u, dv = uv.v - drag.last.v;
        if (du || dv) { this.cb.onMove(du, dv); drag.moved = true; }
        drag.last = uv;
      }
    });
    const end = () => {
      if (!drag) return;
      if (drag.kind === 'move') this.cb.onMoveEnd(drag.moved);
      if (drag.kind === 'click') this.cb.onPickTri(drag.tri, drag.shift, drag.ctrl);
      drag = null;
    };
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  get dpr() { return Math.min(window.devicePixelRatio || 1, 2); }

  eventPos(e) {
    const r = this.canvas.getBoundingClientRect();
    return { x: (e.clientX - r.left) * this.dpr, y: (e.clientY - r.top) * this.dpr };
  }

  // UV (0..1, v up) <-> canvas pixels
  get unit() { return Math.min(this.canvas.width, this.canvas.height) * 0.9 * this.zoom; }
  baseOrigin() {
    const w = this.canvas.width, h = this.canvas.height;
    const base = Math.min(w, h) * 0.9;
    return { x: (w - base) / 2, y: (h + base) / 2 };
  }
  origin() {
    const b = this.baseOrigin();
    return { x: b.x + this.pan.x, y: b.y + this.pan.y };
  }
  toPx(u, v) {
    const o = this.origin();
    return { x: o.x + u * this.unit, y: o.y - v * this.unit };
  }
  toUV(x, y) {
    const o = this.origin();
    return { u: (x - o.x) / this.unit, v: (o.y - y) / this.unit };
  }

  resetView() { this.zoom = 1; this.pan = { x: 0, y: 0 }; this.invalidate(true); }

  resize() {
    const el = this.canvas.parentElement;
    const w = Math.max(50, el.clientWidth), h = Math.max(50, el.clientHeight);
    this.canvas.width = Math.round(w * this.dpr);
    this.canvas.height = Math.round(h * this.dpr);
    this.canvas.style.width = w + 'px';
    this.canvas.style.height = h + 'px';
    this.invalidate(true);
  }

  invalidate(layout = false) {
    if (layout) this.dirtyLayout = true;
    if (this._raf) return;
    this._raf = requestAnimationFrame(() => { this._raf = 0; this.draw(); });
  }

  draw() {
    const { canvas, ctx } = this;
    const st = this.cb.getState();
    const W = canvas.width, H = canvas.height;

    if (this.dirtyLayout || !this.layoutCache || this.layoutCache.width !== W || this.layoutCache.height !== H) {
      this.layoutCache = this.layoutCache && this.layoutCache.width === W && this.layoutCache.height === H
        ? this.layoutCache : Object.assign(document.createElement('canvas'), { width: W, height: H });
      this.drawLayout(this.layoutCache.getContext('2d'), st);
      this.dirtyLayout = false;
    }
    ctx.clearRect(0, 0, W, H);
    ctx.drawImage(this.layoutCache, 0, 0);
    this.drawSelection(ctx, st);
  }

  drawLayout(c, st) {
    const W = c.canvas.width, H = c.canvas.height;
    c.fillStyle = '#17181c';
    c.fillRect(0, 0, W, H);
    // 0..1 tile with a 10x10 grid
    const a = this.toPx(0, 0), b = this.toPx(1, 1);
    c.fillStyle = '#20222a';
    c.fillRect(a.x, b.y, b.x - a.x, a.y - b.y);
    c.strokeStyle = '#2c2f39';
    c.lineWidth = 1;
    c.beginPath();
    for (let i = 1; i < 10; i++) {
      const p = this.toPx(i / 10, 0), q = this.toPx(i / 10, 1);
      c.moveTo(p.x, p.y); c.lineTo(q.x, q.y);
      const r = this.toPx(0, i / 10), s = this.toPx(1, i / 10);
      c.moveTo(r.x, r.y); c.lineTo(s.x, s.y);
    }
    c.stroke();
    c.strokeStyle = '#4a4f5e';
    c.strokeRect(a.x, b.y, b.x - a.x, a.y - b.y);

    if (!st.uv) {
      c.fillStyle = '#9aa0ad';
      c.font = `${14 * this.dpr}px system-ui, sans-serif`;
      c.textAlign = 'center';
      c.fillText('No UVs yet. Press “Auto-unwrap”.', W / 2, H / 2);
      return;
    }

    const uv = st.uv.array, idx = st.index;
    const o = this.origin(), u = this.unit;
    const triCount = idx.length / 3;
    // Many triangles: draw thin, low-alpha lines in one path.
    c.strokeStyle = triCount > 300000 ? 'rgba(170,185,210,0.35)' : 'rgba(170,185,210,0.7)';
    c.lineWidth = Math.max(0.5, this.dpr * 0.5);
    // Canvas paths get very slow when huge, so stroke in small batches.
    const BATCH = 512;
    for (let b = 0; b < triCount; b += BATCH) {
      c.beginPath();
      const end = Math.min(triCount, b + BATCH);
      for (let t = b; t < end; t++) {
        const i0 = idx[t * 3] * 2, i1 = idx[t * 3 + 1] * 2, i2 = idx[t * 3 + 2] * 2;
        c.moveTo(o.x + uv[i0] * u, o.y - uv[i0 + 1] * u);
        c.lineTo(o.x + uv[i1] * u, o.y - uv[i1 + 1] * u);
        c.lineTo(o.x + uv[i2] * u, o.y - uv[i2 + 1] * u);
        c.closePath();
      }
      c.stroke();
    }
  }

  drawSelection(c, st) {
    if (!st.uv || !st.selectedCount) return;
    const uv = st.uv.array, idx = st.index, sel = st.selection;
    const o = this.origin(), u = this.unit;
    c.fillStyle = 'rgba(255,150,40,0.45)';
    let n = 0;
    c.beginPath();
    for (let t = 0; t < sel.length; t++) {
      if (!sel[t]) continue;
      const i0 = idx[t * 3] * 2, i1 = idx[t * 3 + 1] * 2, i2 = idx[t * 3 + 2] * 2;
      c.moveTo(o.x + uv[i0] * u, o.y - uv[i0 + 1] * u);
      c.lineTo(o.x + uv[i1] * u, o.y - uv[i1 + 1] * u);
      c.lineTo(o.x + uv[i2] * u, o.y - uv[i2 + 1] * u);
      c.closePath();
      if (++n % 512 === 0) { c.fill(); c.beginPath(); }
    }
    c.fill();
  }
}

// Find the triangle containing (u, v) — brute force, fine for a click.
export function findTriAtUV(uvAttr, index, u, v) {
  if (!uvAttr) return -1;
  const a = uvAttr.array;
  for (let t = index.length / 3 - 1; t >= 0; t--) {
    const i0 = index[t * 3] * 2, i1 = index[t * 3 + 1] * 2, i2 = index[t * 3 + 2] * 2;
    const x0 = a[i0], y0 = a[i0 + 1], x1 = a[i1], y1 = a[i1 + 1], x2 = a[i2], y2 = a[i2 + 1];
    const d = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2);
    if (Math.abs(d) < 1e-14) continue;
    const l0 = ((y1 - y2) * (u - x2) + (x2 - x1) * (v - y2)) / d;
    const l1 = ((y2 - y0) * (u - x2) + (x0 - x2) * (v - y2)) / d;
    if (l0 >= 0 && l1 >= 0 && l0 + l1 <= 1) return t;
  }
  return -1;
}
