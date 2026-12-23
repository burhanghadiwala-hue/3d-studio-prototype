// Reads CAD files off the main thread. Each parser is loaded only when a file needs it.
import dwgWasm from '../../node_modules/@mlightcad/libredwg-web/wasm/libredwg-web.wasm?url';
import occtWasm from 'occt-import-js/dist/occt-import-js.wasm?url';
import Hatch from './dxfhatch.js';
import { drawingFromDxf, drawingFromDwg } from './drawing.js';

async function viaLibreDwg(buffer, kind) {
  if (kind === 'DWG' && !/^AC\d/.test(new TextDecoder('latin1').decode(new Uint8Array(buffer, 0, Math.min(6, buffer.byteLength))))) throw new Error('This is not a valid DWG file.');
  const { LibreDwg, createModule, Dwg_File_Type } = await import('@mlightcad/libredwg-web');
  const lib = LibreDwg.createByWasmInstance(await createModule({ locateFile: () => dwgWasm }));
  const data = lib.dwg_read_data(buffer, Dwg_File_Type[kind]);
  if (data == null) throw new Error(`This ${kind} file could not be read. It may be damaged or password protected. Try saving it again as DXF or an older DWG version (2018 or 2013).`);
  const drawing = drawingFromDwg(lib.convert(data));
  lib.dwg_free(data);
  return drawing;
}

async function readDxf(buffer) {
  const bytes = new Uint8Array(buffer);
  if (new TextDecoder().decode(bytes.subarray(0, 18)).startsWith('AutoCAD Binary DXF')) throw new Error('This is a binary DXF. Save it as an ASCII (text) DXF or as DWG.');
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { text = new TextDecoder('windows-1252').decode(bytes); }
  try {
    const { default: DxfParser } = await import('dxf-parser');
    const parser = new DxfParser();
    parser.registerEntityHandler(Hatch);
    return drawingFromDxf(parser.parseSync(text));
  } catch (err) {
    console.warn('dxf-parser failed, trying LibreDWG', err);
    return viaLibreDwg(buffer, 'DXF');
  }
}

async function readSolid(buffer, kind) {
  const { default: occtimportjs } = await import('occt-import-js');
  const occt = await occtimportjs({ locateFile: () => occtWasm });
  const read = { step: 'ReadStepFile', iges: 'ReadIgesFile', brep: 'ReadBrepFile' }[kind];
  const res = occt[read](new Uint8Array(buffer), { linearUnit: 'meter', linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.0008, angularDeflection: 0.35 });
  if (!res.success || !res.meshes.length) throw new Error('No solid geometry could be read from this file.');
  return res.meshes.map((m) => ({
    name: m.name, color: m.color ?? null,
    position: new Float32Array(m.attributes.position.array),
    normal: m.attributes.normal ? new Float32Array(m.attributes.normal.array) : null,
    index: new Uint32Array(m.index.array),
  }));
}

self.onmessage = async ({ data: { buffer, kind } }) => {
  try {
    const result = kind === 'dwg' ? await viaLibreDwg(buffer, 'DWG') : kind === 'dxf' ? await readDxf(buffer) : await readSolid(buffer, kind);
    self.postMessage({ result });
  } catch (err) {
    self.postMessage({ error: err?.message || String(err) });
  }
};
