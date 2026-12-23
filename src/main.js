import { setupInstall } from './install.js';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { computeBoundsTree, disposeBoundsTree, acceleratedRaycast } from 'three-mesh-bvh';
import { Unwrapper, CHART_PRESETS } from './unwrap/index.js';

import { BASE } from './base.js';
import { MaterialLibrary, makeCheckerTexture } from './materials.js';
import { mergeParts, normalizeGeometry, makeChair, makeStressModel, Connectivity } from './geometry.js';
import { UVView, findTriAtUV } from './uvview.js';
import { setupCreateDialog } from './create/dialog.js';
import { canCreateFrom } from './create/sources.js';

THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;

const $ = (id) => document.getElementById(id);

// ---------------------------------------------------------------------------
// Renderer and scene
// ---------------------------------------------------------------------------
const canvas = $('viewport');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x2a2c33);
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;

const camera = new THREE.PerspectiveCamera(40, 1, 0.01, 100);
camera.position.set(2.6, 2.1, 3.3);
const controls = new OrbitControls(camera, canvas);
controls.target.set(0, 0.9, 0);
controls.enableDamping = true;

const grid = new THREE.GridHelper(6, 24, 0x4a4d57, 0x34363e);
scene.add(grid);

const library = new MaterialLibrary();
const checkerTex = makeCheckerTexture();
const checkerMat = new THREE.MeshStandardMaterial({ map: checkerTex, roughness: 0.8 });
const ID_COLORS = ['#e6194b', '#3cb44b', '#4363d8', '#f58231', '#911eb4', '#42d4f4', '#f032e6', '#bfef45',
  '#fabed4', '#469990', '#dcbeff', '#9a6324', '#fffac8', '#800000', '#aaffc3', '#808000', '#ffd8b1', '#000075'];
const idColor = (i) => ID_COLORS[i % ID_COLORS.length];
const idMats = [];
const idMat = (i) => (idMats[i] ??= new THREE.MeshStandardMaterial({ color: idColor(i), roughness: 0.7 }));

const wireMat = new THREE.MeshBasicMaterial({ color: 0x000000, wireframe: true, transparent: true, opacity: 0.18 });
const selMat = new THREE.MeshBasicMaterial({
  color: 0xff9628, transparent: true, opacity: 0.55, depthWrite: false,
  polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
});

// ---------------------------------------------------------------------------
// Editor state
// ---------------------------------------------------------------------------
const state = {
  geo: null,            // canonical geometry: triangle order never changes, so face data stays aligned
  faceSlot: null,       // Material ID per triangle
  slots: [],            // [{ name, materialId }]
  activeSlot: 0,
  selection: null,      // Uint8Array per triangle
  selectedCount: 0,
  view: 'pbr',
  selMode: 'element',
  conn: null,
  undo: [],
  lastUnwrapMs: null,
  realScale: null,      // editor units per metre, when the real size is known
};

let displayMesh = null;   // geometry with an index sorted by Material ID + groups
let wireMesh = null;
let selMesh = null;

const triCount = () => (state.geo ? state.geo.index.count / 3 : 0);

// ---------------------------------------------------------------------------
// Building the scene objects from state
// ---------------------------------------------------------------------------
function rebuildAll() {
  for (const m of [displayMesh, wireMesh, selMesh]) {
    if (m) { scene.remove(m); m.geometry.dispose(); }
  }
  const g = state.geo;
  g.computeBoundingBox();
  g.computeBoundingSphere();
  // BVH for fast picking; `indirect` leaves the index order untouched.
  g.disposeBoundsTree?.();
  g.computeBoundsTree({ indirect: true });

  const disp = new THREE.BufferGeometry();
  for (const name of ['position', 'normal', 'uv']) if (g.attributes[name]) disp.setAttribute(name, g.attributes[name]);
  disp.boundingBox = g.boundingBox; disp.boundingSphere = g.boundingSphere;
  displayMesh = new THREE.Mesh(disp, []);
  scene.add(displayMesh);

  wireMesh = new THREE.Mesh(disp, wireMat);
  wireMesh.visible = $('wire').checked;
  scene.add(wireMesh);

  const sg = new THREE.BufferGeometry();
  sg.setAttribute('position', g.attributes.position);
  sg.boundingSphere = g.boundingSphere;
  selMesh = new THREE.Mesh(sg, selMat);
  selMesh.renderOrder = 2;
  scene.add(selMesh);

  state.conn = new Connectivity(g);
  rebuildDisplayIndex();
  updateSelection();
  applyView();
  uvView.invalidate(true);
  renderSlots();
  renderStats();
}

// Counting sort of triangles by Material ID so each ID is one contiguous draw group.
function rebuildDisplayIndex() {
  const idx = state.geo.index.array;
  const n = triCount();
  const S = state.slots.length;
  const counts = new Uint32Array(S + 1);
  for (let t = 0; t < n; t++) counts[state.faceSlot[t] + 1]++;
  const starts = new Uint32Array(S + 1);
  for (let s = 1; s <= S; s++) starts[s] = starts[s - 1] + counts[s];
  const fill = starts.slice();
  const out = new Uint32Array(n * 3);
  for (let t = 0; t < n; t++) {
    const p = fill[state.faceSlot[t]]++ * 3;
    out[p] = idx[t * 3]; out[p + 1] = idx[t * 3 + 1]; out[p + 2] = idx[t * 3 + 2];
  }
  const g = displayMesh.geometry;
  g.setIndex(new THREE.BufferAttribute(out, 1));
  g.clearGroups();
  for (let s = 0; s < S; s++) if (counts[s + 1]) g.addGroup(starts[s] * 3, counts[s + 1] * 3, s);
  state.slotCounts = counts.slice(1);
}

function applyView() {
  if (!displayMesh) return;
  const mats = state.slots.map((s, i) => {
    if (state.view === 'checker') return checkerMat;
    if (state.view === 'ids') return idMat(i);
    return library.get(s.materialId)?.material ?? checkerMat;
  });
  displayMesh.material = mats;
  document.querySelectorAll('#view-mode button').forEach((b) => b.classList.toggle('on', b.dataset.view === state.view));
  if (state.view !== 'ids' && !state.geo.attributes.uv) toast('This model has no UVs yet. Press “Auto-unwrap” so textures can show.');
}

// ---------------------------------------------------------------------------
// Loading models
// ---------------------------------------------------------------------------
function setModel({ geometry, faceSlot, slots, metres = false }) {
  const scale = normalizeGeometry(geometry);
  state.realScale = metres ? scale : null;
  if (state.geo) state.geo.disposeBoundsTree?.();
  state.geo = geometry;
  state.faceSlot = faceSlot;
  state.slots = slots;
  state.activeSlot = 0;
  state.selection = new Uint8Array(triCount());
  state.undo = [];
  state.lastUnwrapMs = null;
  rebuildAll();
  renderLibrary();
  frameModel();
}

function frameModel() {
  const s = state.geo.boundingSphere;
  controls.target.copy(s.center);
  // fit the narrower of the two view angles, and look further down on wide flat models such as floor plans
  const half = THREE.MathUtils.degToRad(camera.fov / 2);
  const dist = (s.radius / Math.sin(Math.min(half, Math.atan(Math.tan(half) * camera.aspect)))) * 1.05;
  const box = state.geo.boundingBox;
  const flat = (box.max.y - box.min.y) < 0.4 * Math.min(box.max.x - box.min.x, box.max.z - box.min.z);
  camera.position.copy(s.center).add(new THREE.Vector3(0.55, flat ? 1.25 : 0.4, 0.75).normalize().multiplyScalar(dist));
  camera.near = dist / 100; camera.far = dist * 20;
  camera.updateProjectionMatrix();
}

async function loadDemo(kind) {
  await withBusy('Building demo model…', async () => {
    if (kind === 'chair1') setModel(makeChair(1));
    if (kind === 'chair4') setModel(makeChair(3));
    if (kind === 'knot200') setModel(makeStressModel(200000));
    if (kind === 'knot1m') setModel(makeStressModel(1000000));
  });
}

const gltfLoader = new GLTFLoader();
gltfLoader.setDRACOLoader(new DRACOLoader().setDecoderPath(BASE + 'draco/'));
gltfLoader.setMeshoptDecoder(MeshoptDecoder);

async function loadFile(file) {
  const ext = file.name.split('.').pop().toLowerCase();
  await withBusy(`Loading ${file.name}…`, async () => {
    let root;
    if (ext === 'glb' || ext === 'gltf') {
      const buf = await file.arrayBuffer();
      root = (await gltfLoader.parseAsync(buf, '')).scene;
    } else if (ext === 'obj') {
      root = new OBJLoader().parse(await file.text());
    } else if (ext === 'stl') {
      const g = new STLLoader().parse(await file.arrayBuffer());
      g.rotateX(-Math.PI / 2); // STL files are normally Z up
      root = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ name: 'Body', color: 0xb8bcc4, roughness: 0.5 }));
    } else {
      throw new Error('Unsupported file type. Use GLB, glTF, OBJ or STL (FBX comes through the server converter).');
    }
    root.updateMatrixWorld(true);

    const slotOf = new Map();
    const slots = [];
    const slotForMaterial = (mat) => {
      const key = mat?.uuid ?? 'default';
      if (!slotOf.has(key)) {
        const name = mat?.name || `Material ${slots.length + 1}`;
        const entry = mat ? library.addImported(mat, name) : null;
        slots.push({ name, materialId: entry?.id ?? 'plastic-white' });
        slotOf.set(key, slots.length - 1);
      }
      return slotOf.get(key);
    };

    const parts = [];
    root.traverse((o) => {
      if (!o.isMesh || !o.geometry?.attributes?.position) return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      const part = { geometry: o.geometry, matrix: o.matrixWorld, slot: slotForMaterial(mats[0]) };
      if (Array.isArray(o.material) && o.geometry.groups.length) {
        part.slotOfGroup = (mi) => slotForMaterial(mats[mi] ?? mats[0]);
      }
      parts.push(part);
    });
    if (!parts.length) throw new Error('No meshes found in this file.');
    const merged = mergeParts(parts);
    merged.slots = slots;
    setModel(merged);
    renderLibrary();
    toast(`Loaded ${file.name}: ${fmt(triCount())} triangles, ${slots.length} Material IDs${merged.geometry.attributes.uv ? ', existing UVs kept' : ', no UVs'}.`);
  });
}

// ---------------------------------------------------------------------------
// UV unwrapping (xatlas compiled to WebAssembly, running in a Web Worker)
// ---------------------------------------------------------------------------
const unwrapper = new Unwrapper();

async function runUnwrap(repack = false) {
  if (!state.geo) return;
  if (repack && !state.geo.attributes.uv) return toast('Nothing to repack: unwrap first.');
  const preset = $('unwrap-preset').value;
  $('btn-cancel').classList.remove('hidden');
  try {
    await withBusy(repack ? 'Repacking UV islands…' : `Unwrapping ${fmt(triCount())} triangles…`, async () => {
      const old = state.geo;
      const t0 = performance.now();
      const g = await unwrapper.unwrap(old, {
        repack,
        preset,
        onProgress: (text, f) => {
          $('busy-text').textContent = `${repack ? 'Repacking' : 'Unwrapping'} ${fmt(triCount())} triangles… ${text} (${Math.round(f * 100)}%)`;
        },
      });
      const ms = performance.now() - t0;
      pushUndo({ type: 'geo', geo: old });
      state.geo = g;
      state.lastUnwrapMs = ms;
      rebuildAll();
      const parts = g.userData.unwrapParts > 1 ? ` on ${g.userData.unwrapParts} cores` : '';
      toast(`${repack ? 'Repacked' : 'Unwrapped'} in ${(ms / 1000).toFixed(1)} s${parts} · ${countIslands()} UV islands`);
    });
  } finally {
    $('btn-cancel').classList.add('hidden');
  }
}

function countIslands() {
  const seen = new Uint8Array(triCount());
  const adj = state.conn.island;
  let n = 0;
  for (let t = 0; t < seen.length; t++) if (!seen[t]) { state.conn.flood(t, adj, seen); n++; }
  return n;
}

// ---------------------------------------------------------------------------
// Selection
// ---------------------------------------------------------------------------
const raycaster = new THREE.Raycaster();
raycaster.firstHitOnly = true;
const pickMesh = new THREE.Mesh(undefined, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));

function pickTriangle(clientX, clientY) {
  if (!state.geo) return -1;
  const r = canvas.getBoundingClientRect();
  const ndc = new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  pickMesh.geometry = state.geo;
  const hit = raycaster.intersectObject(pickMesh)[0];
  return hit ? hit.faceIndex : -1;
}

function selectFrom(tri, { add = false, remove = false, mode = state.selMode } = {}) {
  if (!add && !remove) state.selection.fill(0);
  if (tri >= 0) {
    let region;
    if (mode === 'face') { region = new Uint8Array(state.selection.length); region[tri] = 1; }
    else {
      region = new Uint8Array(state.selection.length);
      state.conn.flood(tri, mode === 'island' ? state.conn.island : state.conn.element, region);
    }
    const v = remove ? 0 : 1;
    for (let t = 0; t < region.length; t++) if (region[t]) state.selection[t] = v;
  }
  updateSelection();
}

function updateSelection() {
  const sel = state.selection, idx = state.geo.index.array;
  let count = 0;
  for (let t = 0; t < sel.length; t++) count += sel[t];
  state.selectedCount = count;
  const out = new Uint32Array(count * 3);
  let p = 0;
  for (let t = 0; t < sel.length; t++) {
    if (!sel[t]) continue;
    out[p++] = idx[t * 3]; out[p++] = idx[t * 3 + 1]; out[p++] = idx[t * 3 + 2];
  }
  selMesh.geometry.setIndex(new THREE.BufferAttribute(out, 1));
  selMesh.visible = count > 0;
  $('sel-info').textContent = count ? `${fmt(count)} triangles selected` : 'Nothing selected';
  uvView.invalidate(false);
}

// ---------------------------------------------------------------------------
// Material IDs
// ---------------------------------------------------------------------------
function snapshotSlots() {
  return { type: 'slots', faceSlot: state.faceSlot.slice(), slots: state.slots.map((s) => ({ ...s })), activeSlot: state.activeSlot };
}

function assignSelection() {
  if (!state.selectedCount) return toast('Select some faces first.');
  pushUndo(snapshotSlots());
  const s = state.activeSlot;
  for (let t = 0; t < state.selection.length; t++) if (state.selection[t]) state.faceSlot[t] = s;
  rebuildDisplayIndex();
  applyView();
  renderSlots();
  toast(`${fmt(state.selectedCount)} triangles assigned to “${state.slots[s].name}”`);
}

function addSlot() {
  pushUndo(snapshotSlots());
  const used = new Set(state.slots.map((s) => s.materialId));
  const free = library.entries.find((e) => !used.has(e.id) && e.category !== 'Imported') ?? library.entries[0];
  state.slots.push({ name: `ID ${state.slots.length + 1}`, materialId: free.id });
  state.activeSlot = state.slots.length - 1;
  rebuildDisplayIndex();
  applyView();
  renderSlots();
  renderLibrary();
}

function deleteSlot(i) {
  if (state.slots.length <= 1) return toast('A model needs at least one Material ID.');
  pushUndo(snapshotSlots());
  const target = i === 0 ? 0 : i - 1;
  for (let t = 0; t < state.faceSlot.length; t++) {
    const s = state.faceSlot[t];
    if (s === i) state.faceSlot[t] = target;
    else if (s > i) state.faceSlot[t] = s - 1;
  }
  state.slots.splice(i, 1);
  state.activeSlot = Math.min(state.activeSlot, state.slots.length - 1);
  rebuildDisplayIndex();
  applyView();
  renderSlots();
}

function oneIdPerIsland() {
  if (!state.geo.attributes.uv) return toast('Unwrap first: islands come from the UV layout.');
  const n = triCount();
  const islandOf = new Int32Array(n).fill(-1);
  const adj = state.conn.island;
  const tmp = new Uint8Array(n);
  let k = 0;
  for (let t = 0; t < n; t++) {
    if (islandOf[t] >= 0) continue;
    tmp.fill(0);
    state.conn.flood(t, adj, tmp);
    for (let j = 0; j < n; j++) if (tmp[j]) islandOf[j] = k;
    k++;
    if (k > 64) return toast(`More than 64 UV islands: too many for one ID each. Use selection instead.`);
  }
  pushUndo(snapshotSlots());
  const mats = library.entries.filter((e) => e.category !== 'Imported');
  state.slots = Array.from({ length: k }, (_, i) => ({ name: `Island ${i + 1}`, materialId: mats[i % mats.length].id }));
  for (let t = 0; t < n; t++) state.faceSlot[t] = islandOf[t];
  state.activeSlot = 0;
  rebuildDisplayIndex();
  state.view = 'ids';
  applyView();
  renderSlots();
  renderLibrary();
}

function setSlotMaterial(materialId) {
  const slot = state.slots[state.activeSlot];
  if (!slot || slot.materialId === materialId) return;
  pushUndo(snapshotSlots());
  slot.materialId = materialId;
  if (state.view !== 'pbr') state.view = 'pbr';
  applyView();
  renderSlots();
  renderLibrary();
}

// ---------------------------------------------------------------------------
// UV island editing
// ---------------------------------------------------------------------------
let moveVerts = null;
function selectedUVVerts() {
  const idx = state.geo.index.array, sel = state.selection;
  const mark = new Uint8Array(state.geo.attributes.position.count);
  const list = [];
  for (let t = 0; t < sel.length; t++) {
    if (!sel[t]) continue;
    for (let k = 0; k < 3; k++) { const v = idx[t * 3 + k]; if (!mark[v]) { mark[v] = 1; list.push(v); } }
  }
  return list;
}

function transformSelectionUV(fn) {
  const uv = state.geo.attributes.uv;
  if (!uv) return toast('Unwrap first.');
  if (!state.selectedCount) return toast('Select an island first (click it in the UV editor).');
  pushUndo({ type: 'uv', uv: uv.array.slice() });
  const verts = selectedUVVerts();
  let minU = Infinity, minV = Infinity, maxU = -Infinity, maxV = -Infinity;
  for (const v of verts) {
    const u0 = uv.array[v * 2], v0 = uv.array[v * 2 + 1];
    minU = Math.min(minU, u0); maxU = Math.max(maxU, u0); minV = Math.min(minV, v0); maxV = Math.max(maxV, v0);
  }
  const cu = (minU + maxU) / 2, cv = (minV + maxV) / 2;
  for (const v of verts) {
    const [nu, nv] = fn(uv.array[v * 2] - cu, uv.array[v * 2 + 1] - cv);
    uv.array[v * 2] = nu + cu; uv.array[v * 2 + 1] = nv + cv;
  }
  uv.needsUpdate = true;
  uvView.invalidate(true);
}

// ---------------------------------------------------------------------------
// Undo
// ---------------------------------------------------------------------------
function pushUndo(entry) {
  state.undo.push(entry);
  if (state.undo.length > 15) state.undo.shift();
  $('btn-undo').disabled = false;
}

function undo() {
  const e = state.undo.pop();
  $('btn-undo').disabled = state.undo.length === 0;
  if (!e) return;
  if (e.type === 'geo') {
    state.geo.disposeBoundsTree?.();
    state.geo = e.geo;
    rebuildAll();
  } else if (e.type === 'uv') {
    state.geo.attributes.uv.array.set(e.uv);
    state.geo.attributes.uv.needsUpdate = true;
    uvView.invalidate(true);
  } else if (e.type === 'slots') {
    state.faceSlot = e.faceSlot;
    state.slots = e.slots;
    state.activeSlot = Math.min(e.activeSlot, e.slots.length - 1);
    rebuildDisplayIndex();
    applyView();
    renderSlots();
    renderLibrary();
  }
  toast('Undone');
}

// ---------------------------------------------------------------------------
// Create 3D from pictures, PDFs and CAD files
// ---------------------------------------------------------------------------
let createdMaterials = []; // photo and CAD colours of the last created model

function setCreatedModel(parts, slots) {
  const merged = mergeParts(parts);
  parts.forEach((p) => p.geometry.dispose());
  library.entries = library.entries.filter((e) => !createdMaterials.includes(e));
  createdMaterials = [];
  merged.slots = slots.map(({ name, materialId, material }) => {
    if (!material) return { name, materialId };
    const entry = library.addImported(material, name);
    createdMaterials.push(entry);
    return { name, materialId: entry.id };
  });
  state.view = 'pbr';
  setModel({ ...merged, metres: true });
}

const createDialog = setupCreateDialog({
  dialog: $('create-dialog'),
  unwrap: (g) => unwrapper.unwrap(g, { preset: 'seams' }),
  onModel: ({ parts, slots, canvas: picture, name }) => {
    const withPhoto = slots.map((s) => {
      if (s.glass) return { name: s.name, material: new THREE.MeshStandardMaterial({ color: 0xbfe0ea, roughness: 0.05, metalness: 0.1, transparent: true, opacity: 0.35 }) };
      if (!s.photo) return s;
      const map = new THREE.CanvasTexture(picture);
      map.colorSpace = THREE.SRGBColorSpace;
      map.wrapS = map.wrapT = THREE.RepeatWrapping;
      map.anisotropy = 8;
      return { name: s.name, material: new THREE.MeshStandardMaterial({ map, roughness: 0.75 }) };
    });
    setCreatedModel(parts, withPhoto);
    toast(`Created a 3D model from ${name}. Press “Create 3D…” to go back and adjust it.`);
  },
  onSolids: (meshes, name) => withBusy(`Building ${name}…`, async () => {
    const slots = [], slotOf = new Map();
    const parts = meshes.map((m) => {
      const key = m.color ? m.color.map((c) => c.toFixed(3)).join() : 'default';
      if (!slotOf.has(key)) {
        slotOf.set(key, slots.length);
        const color = m.color ? new THREE.Color().setRGB(...m.color, THREE.SRGBColorSpace) : new THREE.Color(0xb8bcc4);
        slots.push({ name: m.name && !slots.some((s) => s.name === m.name) ? m.name : `Colour ${slots.length + 1}`, material: new THREE.MeshStandardMaterial({ color, roughness: 0.45, metalness: 0.1 }) });
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(m.position, 3));
      if (m.normal) g.setAttribute('normal', new THREE.BufferAttribute(m.normal, 3));
      g.setIndex(new THREE.BufferAttribute(m.index, 1));
      g.rotateX(-Math.PI / 2); // CAD is Z up
      return { geometry: g, slot: slotOf.get(key) };
    });
    setCreatedModel(parts, slots);
    toast(`Opened ${name}: ${meshes.length} ${meshes.length === 1 ? 'part' : 'parts'}, ${fmt(triCount())} triangles.`);
  }),
});

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------
async function exportGLB() {
  if (!state.geo) return;
  await withBusy('Exporting GLB…', async () => {
    const mats = state.slots.map((s) => {
      const m = (library.get(s.materialId)?.material ?? checkerMat).clone();
      m.name = s.name; // engines show the material slot by this name
      m.userData = { libraryMaterial: s.materialId };
      return m;
    });
    const mesh = new THREE.Mesh(displayMesh.geometry, mats);
    mesh.name = 'Model';
    if (state.realScale) mesh.scale.setScalar(1 / state.realScale); // glTF is in metres
    mesh.userData = { materialIds: state.slots.map((s, i) => ({ index: i, name: s.name, material: s.materialId })) };
    const glb = await new GLTFExporter().parseAsync(mesh, { binary: true, maxTextureSize: 2048 });
    const blob = new Blob([glb], { type: 'model/gltf-binary' });
    // hosted on claude.ai the page has to ask the viewer before saving, and .glb must go inside a .zip
    const downloads = await window.claude?.use?.('downloads');
    if (downloads) {
      const { zipSync } = await import('three/addons/libs/fflate.module.js');
      const zip = zipSync({ 'model.glb': new Uint8Array(glb) }, { level: 6 });
      try { await downloads.save({ filename: 'model.zip', data: zip }); } catch (err) { console.warn(err); toast(err?.code === 'declined' ? 'The file was not saved.' : `The file could not be saved (${err?.code ?? 'unknown reason'}).`); return; }
      toast('Exported model.zip. Unzip it to get model.glb.');
      return;
    }
    if (window.claude?.use) { toast('Saving files is not available in this view. Open the page on claude.ai while signed in.'); return; }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'model.glb';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    toast(`Exported model.glb (${(blob.size / 1e6).toFixed(1)} MB, ${state.slots.length} materials)`);
  });
}

// ---------------------------------------------------------------------------
// UI rendering
// ---------------------------------------------------------------------------
function renderSlots() {
  const ul = $('slot-list');
  ul.innerHTML = '';
  state.slots.forEach((s, i) => {
    const li = document.createElement('li');
    li.className = i === state.activeSlot ? 'active' : '';
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.style.background = idColor(i);
    const name = document.createElement('input');
    name.value = s.name;
    name.addEventListener('change', () => { s.name = name.value || s.name; });
    name.addEventListener('click', (e) => e.stopPropagation());
    const count = document.createElement('span');
    count.className = 'count';
    count.textContent = fmt(state.slotCounts?.[i] ?? 0);
    const del = document.createElement('button');
    del.className = 'del'; del.textContent = '✕'; del.title = 'Delete this ID (its faces move to the ID above)';
    del.addEventListener('click', (e) => { e.stopPropagation(); deleteSlot(i); });
    const mat = document.createElement('div');
    mat.className = 'mat';
    mat.textContent = library.get(s.materialId)?.name ?? '—';
    li.append(chip, name, count, del, mat);
    li.addEventListener('click', () => { state.activeSlot = i; renderSlots(); renderLibrary(); });
    ul.append(li);
  });
}

// swatch previews rendered once with a small offscreen renderer
const swatchRenderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, alpha: true });
swatchRenderer.setSize(96, 96);
swatchRenderer.toneMapping = THREE.ACESFilmicToneMapping;
const swatchScene = new THREE.Scene();
swatchScene.environment = new THREE.PMREMGenerator(swatchRenderer).fromScene(new RoomEnvironment(), 0.04).texture;
const swatchCam = new THREE.PerspectiveCamera(30, 1, 0.1, 10);
swatchCam.position.set(0, 0, 3.9);
const swatchBall = new THREE.Mesh(new THREE.SphereGeometry(1, 64, 32));
swatchScene.add(swatchBall);
const swatchCache = new Map();

function drawSwatch(entry, target) {
  const ctx = target.getContext('2d');
  if (!swatchCache.has(entry.id) || entry._dirty) {
    swatchBall.material = entry.material;
    swatchRenderer.render(swatchScene, swatchCam);
    const c = document.createElement('canvas');
    c.width = c.height = 96;
    c.getContext('2d').drawImage(swatchRenderer.domElement, 0, 0);
    swatchCache.set(entry.id, c);
    entry._dirty = false;
  }
  ctx.clearRect(0, 0, target.width, target.height);
  ctx.drawImage(swatchCache.get(entry.id), 0, 0, target.width, target.height);
}

function renderLibrary() {
  const box = $('library');
  box.innerHTML = '';
  const slot = state.slots[state.activeSlot];
  $('lib-target').textContent = slot ? `Click a material to apply it to “${slot.name}”.` : 'Load a model first.';
  for (const e of library.entries) {
    const d = document.createElement('div');
    d.className = 'swatch' + (slot?.materialId === e.id ? ' on' : '');
    d.title = `${e.name} (${e.category})`;
    const c = document.createElement('canvas');
    c.width = c.height = 96;
    drawSwatch(e, c);
    const label = document.createElement('span');
    label.textContent = e.name;
    d.append(c, label);
    d.addEventListener('click', () => setSlotMaterial(e.id));
    box.append(d);
  }
  renderMatProps();
}

function renderMatProps() {
  const slot = state.slots[state.activeSlot];
  const entry = slot && library.get(slot.materialId);
  $('mat-props').classList.toggle('hidden', !entry);
  if (!entry) return;
  const m = entry.material;
  $('mat-name').textContent = `${entry.name} · used by “${slot.name}”`;
  $('p-color').value = '#' + m.color.getHexString(THREE.SRGBColorSpace);
  $('p-rough').value = m.roughness;
  $('p-metal').value = m.metalness;
  $('p-tiling').value = entry.tiling;
}

function bindMatProps() {
  const entry = () => library.get(state.slots[state.activeSlot]?.materialId);
  const refreshSwatch = (e) => { e._dirty = true; clearTimeout(bindMatProps.t); bindMatProps.t = setTimeout(renderLibrary, 250); };
  $('p-color').addEventListener('input', (ev) => { const e = entry(); if (!e) return; e.material.color.set(ev.target.value); refreshSwatch(e); });
  $('p-rough').addEventListener('input', (ev) => { const e = entry(); if (!e) return; e.material.roughness = +ev.target.value; refreshSwatch(e); });
  $('p-metal').addEventListener('input', (ev) => { const e = entry(); if (!e) return; e.material.metalness = +ev.target.value; refreshSwatch(e); });
  $('p-tiling').addEventListener('input', (ev) => { const e = entry(); if (!e) return; library.setTiling(e, +ev.target.value); refreshSwatch(e); });
}

function renderStats() {
  const g = state.geo;
  if (!g) { $('stats').textContent = ''; return; }
  const uv = g.attributes.uv ? 'UVs ✓' : 'no UVs';
  const t = state.lastUnwrapMs != null ? ` · unwrap ${(state.lastUnwrapMs / 1000).toFixed(1)} s` : '';
  const b = g.boundingBox;
  const metres = (v) => { const m = v / state.realScale; return m >= 1 ? `${m.toFixed(2)} m` : `${(m * 100).toFixed(1)} cm`; };
  const size = state.realScale && b ? ` · ${metres(b.max.x - b.min.x)} × ${metres(b.max.z - b.min.z)} × ${metres(b.max.y - b.min.y)} high` : '';
  $('stats').innerHTML = `${fmt(triCount())} tris · ${fmt(g.attributes.position.count)} verts · ${uv}${t}${size}<br><span id="fps"></span>`;
}

const fmt = (n) => n.toLocaleString('en-US');

let toastTimer;
function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 4000);
}

async function withBusy(text, fn) {
  $('busy-text').textContent = text;
  $('busy').classList.remove('hidden');
  await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
  try { await fn(); }
  catch (err) {
    if (err?.cancelled) toast(err.message);
    else { console.error(err); toast('Error: ' + (err.message || err)); }
  }
  finally { $('busy').classList.add('hidden'); }
}

// ---------------------------------------------------------------------------
// UV view wiring
// ---------------------------------------------------------------------------
const uvView = new UVView($('uv-canvas'), {
  getState: () => ({
    uv: state.geo?.attributes.uv,
    index: state.geo?.index.array,
    selection: state.selection ?? new Uint8Array(0),
    selectedCount: state.selectedCount,
  }),
  findTri: (u, v) => (state.geo ? findTriAtUV(state.geo.attributes.uv, state.geo.index.array, u, v) : -1),
  onPickTri: (tri, shift, ctrl) => { if (state.geo) selectFrom(tri, { add: shift, remove: ctrl, mode: state.selMode === 'face' ? 'face' : 'island' }); },
  onMoveStart: () => {
    pushUndo({ type: 'uv', uv: state.geo.attributes.uv.array.slice() });
    moveVerts = selectedUVVerts();
  },
  onMove: (du, dv) => {
    const a = state.geo.attributes.uv.array;
    for (const v of moveVerts) { a[v * 2] += du; a[v * 2 + 1] += dv; }
    state.geo.attributes.uv.needsUpdate = true;
    uvView.invalidate(true);
  },
  onMoveEnd: (moved) => { if (!moved) state.undo.pop(); moveVerts = null; },
});

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------
let down = null;
canvas.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, b: e.button }; });
canvas.addEventListener('pointerup', (e) => {
  if (!down || down.b !== 0) return;
  const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4;
  down = null;
  if (moved || !state.geo) return;
  selectFrom(pickTriangle(e.clientX, e.clientY), { add: e.shiftKey, remove: e.ctrlKey || e.metaKey });
});

$('file-input').addEventListener('change', (e) => { const f = e.target.files[0]; if (f) loadFile(f); e.target.value = ''; });
$('btn-create').addEventListener('click', () => createDialog.show());
$('demo-select').addEventListener('change', (e) => { if (e.target.value) loadDemo(e.target.value); e.target.value = ''; });
$('btn-unwrap').addEventListener('click', () => runUnwrap(false));
$('btn-repack').addEventListener('click', () => runUnwrap(true));
$('btn-cancel').addEventListener('click', () => unwrapper.cancel());
for (const [key, p] of Object.entries(CHART_PRESETS)) {
  $('unwrap-preset').append(new Option(p.label, key, key === 'balanced', key === 'balanced'));
}
$('btn-undo').addEventListener('click', undo);
$('btn-undo').disabled = true;
$('btn-export').addEventListener('click', exportGLB);
$('btn-add-slot').addEventListener('click', addSlot);
$('btn-assign').addEventListener('click', assignSelection);
$('btn-auto-island').addEventListener('click', oneIdPerIsland);
$('btn-grow').addEventListener('click', () => { if (!state.geo) return; state.conn.grow(state.selection); updateSelection(); });
$('btn-select-all').addEventListener('click', () => { if (!state.geo) return; state.selection.fill(1); updateSelection(); });
$('btn-clear').addEventListener('click', () => { if (!state.geo) return; state.selection.fill(0); updateSelection(); });
$('btn-select-slot').addEventListener('click', () => {
  if (!state.geo) return;
  for (let t = 0; t < state.selection.length; t++) state.selection[t] = state.faceSlot[t] === state.activeSlot ? 1 : 0;
  updateSelection();
});
$('btn-rot').addEventListener('click', () => transformSelectionUV((u, v) => [-v, u]));
$('btn-scale-up').addEventListener('click', () => transformSelectionUV((u, v) => [u * 1.1, v * 1.1]));
$('btn-scale-down').addEventListener('click', () => transformSelectionUV((u, v) => [u / 1.1, v / 1.1]));
$('btn-uv-reset').addEventListener('click', () => uvView.resetView());
$('wire').addEventListener('change', (e) => { if (wireMesh) wireMesh.visible = e.target.checked; });
document.querySelectorAll('#view-mode button').forEach((b) => b.addEventListener('click', () => { state.view = b.dataset.view; applyView(); }));
document.querySelectorAll('#sel-mode button').forEach((b) => b.addEventListener('click', () => {
  state.selMode = b.dataset.mode;
  document.querySelectorAll('#sel-mode button').forEach((x) => x.classList.toggle('on', x === b));
}));
$('texset-input').addEventListener('change', async (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  if (!files.length) return;
  await withBusy('Importing texture set…', async () => {
    const entry = await library.addFromTextureSet(files);
    renderLibrary();
    if (state.slots.length) setSlotMaterial(entry.id);
    toast(`Added “${entry.name}” to the library.`);
  });
});

// drag & drop: model files, texture sets, or anything Create 3D can read
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', async (e) => {
  e.preventDefault();
  const files = [...e.dataTransfer.files];
  const model = files.find((f) => /\.(glb|gltf|obj|stl)$/i.test(f.name));
  if (model) return loadFile(model);
  const images = files.filter((f) => f.type.startsWith('image/'));
  const textureSet = images.length > 1 || /(basecolor|base_color|albedo|diffuse|rough|metal|normal|_ao[._]|occlusion|emissive)/i.test(images[0]?.name ?? '');
  const source = files.find(canCreateFrom);
  if (source && !(images.length && textureSet)) return createDialog.open(source);
  if (images.length) {
    await withBusy('Importing texture set…', async () => {
      const entry = await library.addFromTextureSet(images);
      renderLibrary();
      if (state.slots.length) setSlotMaterial(entry.id);
    });
  }
});

window.addEventListener('keydown', (e) => {
  if ($('create-dialog').open) return;
  if (e.target.tagName === 'INPUT') return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); }
  else if (e.key === 'Escape' && state.geo) { state.selection.fill(0); updateSelection(); }
  else if (e.key === '1') { state.view = 'pbr'; applyView(); }
  else if (e.key === '2') { state.view = 'checker'; applyView(); }
  else if (e.key === '3') { state.view = 'ids'; applyView(); }
  else if (e.key.toLowerCase() === 'f' && state.geo) frameModel();
});

// ---------------------------------------------------------------------------
// Render loop
// ---------------------------------------------------------------------------
function resize() {
  const w = canvas.parentElement.clientWidth, h = canvas.parentElement.clientHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
new ResizeObserver(resize).observe(canvas.parentElement);
resize();

let frames = 0, last = performance.now();
renderer.setAnimationLoop(() => {
  controls.update();
  renderer.render(scene, camera);
  frames++;
  const now = performance.now();
  if (now - last > 1000) {
    const el = document.getElementById('fps');
    if (el) el.textContent = `${Math.round((frames * 1000) / (now - last))} fps`;
    frames = 0; last = now;
  }
});

setupInstall($('btn-install'), toast);
bindMatProps();
renderLibrary();
loadDemo('chair1');

// expose for automated checks in development
window.__editor = { state, uvView, countIslands, runUnwrap, selectFrom, assignSelection, setSlotMaterial, exportGLB, loadDemo, undo, addSlot, createDialog };
