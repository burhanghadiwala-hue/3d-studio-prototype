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

## Put it online

`npm run build` makes `dist/`, which works on any static web host and in any sub-folder. `npm run build:hosted` makes `dist-hosted/`, which also includes the AI depth model (73 MB in total), so the app loads nothing from other sites.

**Netlify:** import this repository at https://app.netlify.com/start. `netlify.toml` holds the build settings. Netlify then tests, builds and publishes `main` on every change.

**GitHub Pages (alternative):** turn it on under Settings > Pages > Source: **GitHub Actions**, then run the "Publish to GitHub Pages" workflow by hand from the Actions tab.

**Install it:** on the public site, press **Install app** in Chrome or Edge. In Safari on a Mac use File > Add to Dock, and on iPhone or iPad use Share > Add to Home Screen. The installed app opens without a connection; features that load extra files (DWG, STEP, PDF, the AI models) work offline once they have been used online.

## What you can do

| Area | Features |
| --- | --- |
| Create 3D | Turn an image, PDF, DWG or DXF into a 3D model, or open STEP / IGES / BREP solids (see below) |
| Load | GLB / glTF (embedded or Draco/Meshopt compressed), OBJ and STL files by button or drag-and-drop; built-in demo chair and 200k / 1M triangle stress models |
| Unwrap | One-click auto-unwrap and pack using our own xatlas WebAssembly build (32-bit indices, no vertex limit) in a Web Worker so the UI stays responsive; chart-size presets (fewer seams / balanced / fastest); Cancel; Repack keeps existing islands and repacks them |
| UV editor | Live UV layout; click an island to select it; drag to move; rotate 90°; scale up and down; zoom and pan |
| Material IDs | Create, rename and delete IDs; assign selected faces; "One ID per island"; IDs survive unwrapping |
| Selection | Face, element (connected part) or UV island; Shift adds, Ctrl removes; grow; select by ID |
| Materials | 14 procedural PBR library materials (wood, fabric, leather, stone, metal, plastic); edit colour, roughness, metalness and tiling; import Substance-style texture sets (`*_BaseColor`, `*_Roughness`, `*_Metallic`, `*_Normal`) |
| Views | Materials, UV checker, Material ID colours, wireframe |
| Export | GLB with one material per Material ID, named after the ID, so it imports into Unity or Unreal with the right slots |
| Undo | Ctrl+Z for unwraps, ID changes, material changes and UV moves |

Keyboard shortcuts: `1`, `2` and `3` switch views, `F` frames the model, `Esc` clears the selection.

## Create 3D from a file

Press **Create 3D…** or drop a file on the window. Files are read in the browser and are not uploaded.

| You have | You get |
| --- | --- |
| Floor plan as PDF, picture, DWG or DXF | **Layout**: walls raised to height, a floor with the drawing on it, and furniture from DWG/DXF layers |
| Logo, sign, bracket, 2D profile | **Flat part**: the outline with a thickness and optional rounded edges |
| Picture or half profile of a vase, bottle or leg | **Turned**: the outline spun around its axis |
| Photo of one object | **Full 3D**: AI cuts the object out and rebuilds the whole shape, with the photo as its texture |
| Photo of an object, without the large download | **Rounded**: the outline filled out into a solid with the photo on it |
| Any picture | **Relief**: a raised panel |
| STEP, IGES, BREP | The exact solid, opened directly with its colours |

The preview shows what was detected before anything is built. Use **Set scale** (click both ends of a known length), **Crop**, and **Remove** (click a shape to leave it out). Walls can be drawn filled in, as two lines or as one line. Exported GLBs are in real metres.

**How sizes are worked out**, most reliable first. The dialog always says which one was used, and shows the overall size and the width of each opening so they can be checked.

1. **Dimensions on a PDF.** Lines and text are read from the PDF itself, not from its picture. Each dimension gives a scale, and the one most of them agree on is used.
2. **Units in a DWG or DXF**, checked against the dimensions in the drawing and against door widths, because the saved unit is often wrong. Dimensions that do not match what is drawn are pointed out.
3. **Sizes written on a picture**: dimensions along a line, room sizes such as 3.2 × 4.1 m, or areas in m². At least two must agree.
4. **A scale note** such as 1:50, which only holds if the PDF was not resized.
5. **Door widths.** An estimate, often 5 to 10 percent off. Use **Set scale** for exact sizes.

Use **Doors & windows** above the preview to change an opening between door, window, open gap and solid wall.

Limits to know about:

- **Full 3D** uses BiRefNet lite and TripoSR, 583 MB together, downloaded from huggingface.co the first time and then kept by the browser. Everything runs on the device: on a graphics card where WebGPU works, otherwise on the processor (1.5 to 3 minutes). It needs about 2 GB of free memory, so phones start on **Rounded** instead. It works on one object at a time; for a photo of a room, crop to one piece. It is left out of `npm run build:hosted`.
- One photo does not show the back or sides of an object, so those are an estimate in every mode, not a scan. The front matches the photo's outline, and sizes are right only after the real size is entered. **Use AI depth** estimates the front from the photo with Depth Anything V2; it downloads a model from huggingface.co the first time.
- **Pictures of plans** are read by a small network that comes with the app (`src/create/plan-net.onnx`). It was trained only on plans drawn by our own generator, see `training/`. It can still miss or misread things on blurred or unusual drawings, so compare the preview with the plan. A DWG, DXF or PDF with real lines is always more exact than a picture.
- A DWG or DXF often holds several drawings. They are separated by the empty space between them, and **Which drawing?** picks one.
- Heights are not on a plan. Doors, window bottoms and tops, and walls use the heights set in the dialog.
- Doors and windows are found from gaps in walls, door swings and glass lines. Small or blurred pictures can miss some, and openings that were missed can't be added by hand yet.
- AutoCAD 3D solids inside a DWG use a closed format and are skipped. Export those as STEP.
- **Licence:** DWG reading uses LibreDWG (GPL-3.0), which is why the app is GPL-3.0 as a whole. A closed-source version would have to leave it out (it is isolated in `src/create/cad.worker.js`) or use a paid DWG library such as ODA. STEP/IGES reading uses Open CASCADE (LGPL-2.1).

Code: `src/create/`. `sources.js` opens files, `cad.worker.js` and `drawing.js` read CAD, `trace.js` finds outlines in pictures, `pdfvector.js` reads exact lines from PDFs, `scale.js` works out the real size, `shapes.js` finds walls and floors, `openings.js` finds doors and windows, `plans.js` separates the drawings in a CAD file, `plan.worker.js`, `planread.js` and `ocr.js` read pictures of plans, `build.js` makes the geometry, `model.js` ties them together and `dialog.js` is the interface. Run the geometry checks with `npm test`.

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
2. **Dense models are unwrapped in parallel.** Models over 40k triangles are split into one spatial part per CPU core (up to 8). The parts are unwrapped at the same time on a pool of Web Workers, then one fast final pass packs every island into a single atlas, keeping texture resolution even across parts. Two things made this work:
   - **Chart-size presets** cap each chart at roughly N triangles' worth of area. Unwrap time grows with chart size, so this keeps it close to linear.
   - **One shared compiled WebAssembly module.** Without it, each worker warmed up its own copy and four workers ran barely faster than one.

   Measured in the browser on this 4-core cloud machine (software rendering), Balanced preset:

   | Model | Triangles | Before (1 core) | Now (4 cores) |
   | --- | --- | --- | --- |
   | Dense chair | 98k | 5.9 s | 3.6 s |
   | Smooth torus knot | 200k | 45.6 s | 8.3 s |
   | Smooth torus knot | 1M | 117 s (Node) | 35.7 s |

   Every result is checked: same triangle order and Material IDs, UVs inside 0–1, under 0.1% of triangles distorted. Laptops with 8+ cores should be faster still. Known limit: on thin tube-like shapes, small charts become thin arcs that pack loosely (the 1M knot uses about 11% of the texture). Use "Fewer seams" for those, which gives about 43% on the 200k knot.
3. **Unwelded imports break everything.** Meshes stored without shared vertices made unwrapping hang and turned every triangle into its own island. The importer now welds vertices on load.
4. **Drawing the UV layout must be batched.** Drawing every edge as one canvas path took 28 s for 98k triangles; drawing in batches of 512 takes 0.17 s.

Benchmark the unwrapper without a browser: `npm run bench -- 200000`, with `PARTS=4` for parallel and `PRESET=4000` for chart size. It checks triangle order, UV range, shape distortion and packing.

## How it works

- `src/main.js`: editor state, scene, selection, Material IDs, unwrap pipeline, undo, export.
- `src/geometry.js`: merging imported meshes, welding, demo models and connectivity.
- `src/unwrap/`: the unwrap Web Worker and its API; `native/` holds the xatlas C++ source and the WebAssembly build script.
- `src/uvview.js`: the 2D UV editor canvas.
- `src/materials.js`: procedural material library and texture-set import.

The triangle order of the model never changes, so Material IDs are stored as one number per triangle. A sorted copy of the index is built for display, giving one draw call per Material ID.

## Not in this prototype

Manual seam marking with seam-based (LSCM) unwrapping, pin and relax, FBX import (planned through the server converter), the client viewer, real-time collaboration, and the backend. All of these are in the MVP plan in the spec.

## Licence

Copyright (C) 2026 the 3D Studio authors.

This program is free software: you can redistribute it and/or modify it under the terms of version 3 of the GNU General Public License as published by the Free Software Foundation. It comes with no warranty. See [LICENSE](LICENSE).

Third-party components keep their own licences, listed in [public/notices.txt](public/notices.txt).
