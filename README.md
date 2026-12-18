# 3D Studio: editor prototype

A two-week technical prototype for the 3D Studio platform. It answers the riskiest question in the spec: can a browser handle UV unwrapping, Material IDs and material swapping on real production models?

It is a throwaway proof of concept, not the start of the production codebase. There is no backend, accounts, collaboration or client viewer yet.

## Run it

You need Node.js 20 or newer.

```bash
npm install
npm run dev
```

Then open http://localhost:5173. A demo chair loads automatically.

## What you can do

| Area | Features |
| --- | --- |
| Load | GLB / glTF (embedded or Draco/Meshopt compressed) and OBJ files by button or drag-and-drop; built-in demo chair and 200k / 1M triangle stress models |
| Unwrap | One-click auto-unwrap and pack using our own xatlas WebAssembly build (32-bit indices, no vertex limit) in a Web Worker so the UI stays responsive; chart-size presets (fewer seams / balanced / fastest); Cancel; Repack keeps existing islands and repacks them |
| UV editor | Live UV layout; click an island to select it; drag to move; rotate 90°; scale up and down; zoom and pan |
| Material IDs | Create, rename and delete IDs; assign selected faces; "One ID per island"; IDs survive unwrapping |
| Selection | Face, element (connected part) or UV island; Shift adds, Ctrl removes; grow; select by ID |
| Materials | 14 procedural PBR library materials (wood, fabric, leather, stone, metal, plastic); edit colour, roughness, metalness and tiling; import Substance-style texture sets (`*_BaseColor`, `*_Roughness`, `*_Metallic`, `*_Normal`) |
| Views | Materials, UV checker, Material ID colours, wireframe |
| Export | GLB with one material per Material ID, named after the ID, so it imports into Unity or Unreal with the right slots |
| Undo | Ctrl+Z for unwraps, ID changes, material changes and UV moves |

Keyboard shortcuts: `1`, `2` and `3` switch views, `F` frames the model, `Esc` clears the selection.

## Findings

Measured in a headless cloud container using software rendering and a single CPU core, so treat these numbers as worst case. A normal artist laptop should be noticeably faster.

| Test | Triangles | Unwrap time | Result |
| --- | --- | --- | --- |
| Demo chair | 11,928 | 1.0 s | Correct, 52 islands |
| Dense chair | 97,944 | 6.0 s | Correct, 58 islands |
| Smooth torus knot | 200,000 | 58 s | Correct, 53 islands |
| Smooth torus knot | 1,000,000 | 245 s (old chunked build) | Correct, 412 islands |

The main findings:

1. **xatlas.js 0.2 has a 16-bit index limit.** Meshes over 65,535 vertices were silently corrupted. **Fixed:** the prototype now uses our own xatlas build (`native/`, MIT licence) with 32-bit indices, so models of any size unwrap in one piece with no chunk seams. Rebuild it with `npm run build:wasm` (needs the Emscripten SDK).
2. **Smooth, dense surfaces are the slow case.** Unwrap time grows with chart size, so the editor offers chart-size presets. Each preset caps a chart's area at roughly N triangles' worth. Measured on the 200k smooth test mesh in Node (single core):

   | Preset | Time | Charts | Notes |
   | --- | --- | --- | --- |
   | No cap | 228 s | fewest | Too slow for dense smooth meshes |
   | Fewer seams (4,000) | 99 s | about 50 | Best for texture painting |
   | Balanced (1,000, default) | 35 s | about 300 | 46 s in the browser |
   | 1M triangles, Balanced | 117 s | | Correct, one piece |

   Shape distortion is under 0.1% of triangles in every preset, so smaller charts are not worse UVs. They just mean more seams, which looks patchy in the checker view. Next: split work across several workers and repack the results into one atlas.
3. **Unwelded imports break everything.** Meshes stored without shared vertices made unwrapping hang and turned every triangle into its own island. The importer now welds vertices on load.
4. **Drawing the UV layout must be batched.** Drawing every edge as one canvas path took 28 s for 98k triangles; drawing in batches of 512 takes 0.17 s.

Benchmark the unwrapper without a browser: `npm run bench -- 200000`. It checks triangle order, UV range and shape distortion.

## How it works

- `src/main.js`: editor state, scene, selection, Material IDs, unwrap pipeline, undo, export.
- `src/geometry.js`: merging imported meshes, welding, demo models and connectivity.
- `src/unwrap/`: the unwrap Web Worker and its API; `native/` holds the xatlas C++ source and the WebAssembly build script.
- `src/uvview.js`: the 2D UV editor canvas.
- `src/materials.js`: procedural material library and texture-set import.

The triangle order of the model never changes, so Material IDs are stored as one number per triangle. A sorted copy of the index is built for display, giving one draw call per Material ID.

## Not in this prototype

Manual seam marking with seam-based (LSCM) unwrapping, pin and relax, FBX import (planned through the server converter), the client viewer, real-time collaboration, and the backend. All of these are in the MVP plan in the spec.
