// Material library for the prototype.
// Textures are generated procedurally on a canvas so the prototype needs no asset files.
import * as THREE from 'three';

const SIZE = 512;

// --- small value-noise helper -------------------------------------------------
function makeNoise(seed = 1) {
  const perm = new Uint8Array(512);
  const p = Array.from({ length: 256 }, (_, i) => i);
  let s = seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [p[i], p[j]] = [p[j], p[i]];
  }
  for (let i = 0; i < 512; i++) perm[i] = p[i & 255];
  const grad = (h) => (h / 255) * 2 - 1;
  const fade = (t) => t * t * (3 - 2 * t);
  // periodic 2D value noise (period = `per` cells) so textures tile seamlessly
  return (x, y, per = 256) => {
    const xi = Math.floor(x), yi = Math.floor(y);
    const xf = x - xi, yf = y - yi;
    const X0 = ((xi % per) + per) % per, Y0 = ((yi % per) + per) % per;
    const X1 = (X0 + 1) % per, Y1 = (Y0 + 1) % per;
    const v = (a, b) => grad(perm[perm[a] + b]);
    const u = fade(xf), w = fade(yf);
    const a = v(X0, Y0) * (1 - u) + v(X1, Y0) * u;
    const b = v(X0, Y1) * (1 - u) + v(X1, Y1) * u;
    return a * (1 - w) + b * w;
  };
}

function fbm(noise, x, y, oct, per) {
  let sum = 0, amp = 0.5, f = 1;
  for (let o = 0; o < oct; o++) {
    sum += amp * noise(x * f, y * f, per * f);
    amp *= 0.5; f *= 2;
  }
  return sum;
}

function canvasTexture(draw, { srgb = true } = {}) {
  const c = document.createElement('canvas');
  c.width = c.height = SIZE;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(SIZE, SIZE);
  draw(img.data, ctx);
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function pixelLoop(data, fn) {
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const [r, g, b] = fn(x / SIZE, y / SIZE);
      const i = (y * SIZE + x) * 4;
      data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = 255;
    }
  }
}

const mix = (a, b, t) => a + (b - a) * t;
const mixc = (c1, c2, t) => [mix(c1[0], c2[0], t), mix(c1[1], c2[1], t), mix(c1[2], c2[2], t)];
const clamp01 = (v) => Math.min(1, Math.max(0, v));

// --- procedural maps --------------------------------------------------------
function woodMaps(light, dark, seed) {
  const n = makeNoise(seed);
  const value = (u, v) => {
    const warp = fbm(n, u * 4, v * 16, 4, 4) * 1.6;
    const rings = Math.sin((u * 24 + warp * 6) * Math.PI);
    const grain = fbm(n, u * 64, v * 4, 3, 64) * 0.5;
    return clamp01(rings * 0.5 + 0.5 + grain);
  };
  const map = canvasTexture((d) => pixelLoop(d, (u, v) => mixc(light, dark, value(u, v))));
  const rough = canvasTexture((d) => pixelLoop(d, (u, v) => {
    const r = 150 + value(u, v) * 70; return [r, r, r];
  }), { srgb: false });
  return { map, roughnessMap: rough };
}

function fabricMaps(base, seed) {
  const n = makeNoise(seed);
  const map = canvasTexture((d) => pixelLoop(d, (u, v) => {
    const wx = Math.sin(u * Math.PI * 2 * 96), wy = Math.sin(v * Math.PI * 2 * 96);
    const weave = (u * 96 + v * 96) % 2 < 1 ? wx : wy;
    const k = 0.82 + weave * 0.1 + fbm(n, u * 32, v * 32, 2, 32) * 0.15;
    return base.map((c) => c * k);
  }));
  return { map };
}

function leatherMaps(base, seed) {
  const n = makeNoise(seed);
  const map = canvasTexture((d) => pixelLoop(d, (u, v) => {
    const cell = Math.abs(fbm(n, u * 48, v * 48, 3, 48));
    const k = 0.75 + Math.min(cell * 2.2, 0.35);
    return base.map((c) => c * k);
  }));
  const rough = canvasTexture((d) => pixelLoop(d, (u, v) => {
    const r = 120 + Math.abs(fbm(n, u * 48, v * 48, 3, 48)) * 160; return [r, r, r];
  }), { srgb: false });
  return { map, roughnessMap: rough };
}

function marbleMaps(seed) {
  const n = makeNoise(seed);
  const map = canvasTexture((d) => pixelLoop(d, (u, v) => {
    const t = Math.abs(Math.sin((u * 6 + fbm(n, u * 4, v * 4, 5, 4) * 4) * Math.PI));
    const vein = Math.pow(1 - t, 8);
    return mixc([236, 234, 230], [70, 72, 80], vein);
  }));
  return { map };
}

function brushedMaps(seed) {
  const n = makeNoise(seed);
  const rough = canvasTexture((d) => pixelLoop(d, (u, v) => {
    const r = 70 + fbm(n, u * 2, v * 256, 3, 2) * 120 + 40; return [r, r, r];
  }), { srgb: false });
  return { roughnessMap: rough };
}

function concreteMaps(seed) {
  const n = makeNoise(seed);
  const map = canvasTexture((d) => pixelLoop(d, (u, v) => {
    const k = 150 + fbm(n, u * 16, v * 16, 5, 16) * 90 + (Math.random() - 0.5) * 14;
    return [k, k * 0.99, k * 0.96];
  }));
  return { map };
}

export function makeCheckerTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 1024;
  const ctx = c.getContext('2d');
  const cells = 16, s = 1024 / cells;
  const letters = 'ABCDEFGHIJKLMNOP';
  for (let y = 0; y < cells; y++) {
    for (let x = 0; x < cells; x++) {
      const hue = (x / cells) * 300;
      const light = (x + y) % 2 === 0;
      ctx.fillStyle = light ? `hsl(${hue},55%,78%)` : `hsl(${hue},45%,32%)`;
      ctx.fillRect(x * s, y * s, s, s);
      ctx.fillStyle = light ? '#222' : '#eee';
      ctx.font = `bold ${s * 0.36}px sans-serif`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(`${letters[x]}${cells - y}`, x * s + s / 2, y * s + s / 2);
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

// --- library -----------------------------------------------------------------
// Each entry: { id, name, category, material, tiling, swatch }
const DEFS = [
  { id: 'oak', name: 'Oak', category: 'Wood', tiling: 3, make: () => ({ ...woodMaps([205, 160, 110], [150, 100, 60], 3), roughness: 0.65 }) },
  { id: 'walnut', name: 'Walnut', category: 'Wood', tiling: 3, make: () => ({ ...woodMaps([120, 78, 50], [60, 36, 22], 7), roughness: 0.55 }) },
  { id: 'fabric-grey', name: 'Grey fabric', category: 'Fabric', tiling: 4, make: () => ({ ...fabricMaps([150, 150, 155], 11), roughness: 0.95 }) },
  { id: 'fabric-teal', name: 'Teal fabric', category: 'Fabric', tiling: 4, make: () => ({ ...fabricMaps([40, 120, 125], 13), roughness: 0.95 }) },
  { id: 'leather-tan', name: 'Tan leather', category: 'Leather', tiling: 3, make: () => ({ ...leatherMaps([170, 105, 60], 17), roughness: 1 }) },
  { id: 'leather-black', name: 'Black leather', category: 'Leather', tiling: 3, make: () => ({ ...leatherMaps([40, 38, 36], 19), roughness: 1 }) },
  { id: 'marble', name: 'White marble', category: 'Stone', tiling: 1, make: () => ({ ...marbleMaps(23), roughness: 0.25 }) },
  { id: 'concrete', name: 'Concrete', category: 'Stone', tiling: 2, make: () => ({ ...concreteMaps(29), roughness: 0.9 }) },
  { id: 'brushed-steel', name: 'Brushed steel', category: 'Metal', tiling: 1, make: () => ({ ...brushedMaps(31), color: '#c8ccd0', metalness: 1, roughness: 1 }) },
  { id: 'chrome', name: 'Chrome', category: 'Metal', tiling: 1, make: () => ({ color: '#e8e8e8', metalness: 1, roughness: 0.08 }) },
  { id: 'gold', name: 'Gold', category: 'Metal', tiling: 1, make: () => ({ color: '#e0b050', metalness: 1, roughness: 0.25 }) },
  { id: 'plastic-red', name: 'Red plastic', category: 'Plastic', tiling: 1, make: () => ({ color: '#c0302a', roughness: 0.4 }) },
  { id: 'plastic-black', name: 'Black plastic', category: 'Plastic', tiling: 1, make: () => ({ color: '#1d1d1f', roughness: 0.45 }) },
  { id: 'plastic-white', name: 'White plastic', category: 'Plastic', tiling: 1, make: () => ({ color: '#f2f2f0', roughness: 0.35 }) },
];

export class MaterialLibrary {
  constructor() {
    this.entries = [];
    for (const def of DEFS) {
      const params = def.make();
      const mat = new THREE.MeshPhysicalMaterial({ name: def.name, ...params });
      const entry = { id: def.id, name: def.name, category: def.category, material: mat, tiling: def.tiling };
      this.setTiling(entry, def.tiling);
      this.entries.push(entry);
    }
  }

  get(id) { return this.entries.find((e) => e.id === id); }

  setTiling(entry, t) {
    entry.tiling = t;
    for (const key of ['map', 'roughnessMap', 'normalMap', 'metalnessMap', 'aoMap']) {
      const tex = entry.material[key];
      if (tex) { tex.repeat.set(t, t); tex.needsUpdate = true; }
    }
  }

  // Add materials that came with an imported model so they can be kept or swapped.
  addImported(material, name) {
    const mat = material.clone();
    if (!mat.isMeshStandardMaterial) {
      const m2 = new THREE.MeshStandardMaterial({ color: mat.color ?? 0xcccccc, map: mat.map ?? null });
      m2.name = mat.name;
      mat.dispose();
      return this.addImported(m2, name);
    }
    let id = 'imported-' + (name || 'material').toLowerCase().replace(/[^a-z0-9]+/g, '-');
    while (this.get(id)) id += '-x';
    const entry = { id, name: `Imported: ${name || 'material'}`, category: 'Imported', material: mat, tiling: 1 };
    this.entries.push(entry);
    return entry;
  }

  // Build a material from a dropped Substance-style texture set (files named *_BaseColor, *_Roughness …).
  async addFromTextureSet(files) {
    const loader = new THREE.TextureLoader();
    const pick = (re) => files.find((f) => re.test(f.name));
    const slots = {
      map: pick(/(basecolor|base_color|albedo|diffuse|color)/i),
      roughnessMap: pick(/rough/i),
      metalnessMap: pick(/metal/i),
      normalMap: pick(/normal/i),
      aoMap: pick(/(ambientocclusion|_ao[._]|occlusion)/i),
      emissiveMap: pick(/emissive/i),
    };
    const params = {};
    for (const [key, file] of Object.entries(slots)) {
      if (!file) continue;
      const url = URL.createObjectURL(file);
      const tex = await loader.loadAsync(url);
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      tex.colorSpace = key === 'map' || key === 'emissiveMap' ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      // glTF / Substance "OpenGL" normal maps work as-is; DirectX ones would need the green channel flipped.
      tex.flipY = true;
      params[key] = tex;
    }
    if (!params.map && !params.roughnessMap && !params.normalMap) {
      throw new Error('No recognisable maps. Name files like Wood_BaseColor.png, Wood_Roughness.png, Wood_Normal.png.');
    }
    if (params.metalnessMap) params.metalness = 1;
    if (params.emissiveMap) params.emissive = new THREE.Color(0xffffff);
    const base = files[0].name.replace(/[_-]?(basecolor|base_color|albedo|diffuse|color|roughness|metal\w*|normal\w*|ao|ambientocclusion|emissive|height)\.\w+$/i, '') || 'Texture set';
    const mat = new THREE.MeshPhysicalMaterial({ name: base, ...params });
    let id = 'set-' + base.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    while (this.get(id)) id += '-x';
    const entry = { id, name: base, category: 'Texture sets', material: mat, tiling: 1 };
    this.entries.push(entry);
    return entry;
  }
}
