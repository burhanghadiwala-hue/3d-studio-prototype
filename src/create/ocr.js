// Reads the text on a plan with Tesseract. core: its module factory; wasm and trained: bytes of its files.
export async function textReader(core, wasm, trained) {
  const T = await core({ wasmBinary: wasm, print: () => {}, printErr: () => {}, TesseractProgress: () => {} });
  T.FS.writeFile('/eng.traineddata', trained);
  const api = new T.TessBaseAPI();
  if (api.Init(null, 'eng', 1) === -1) throw new Error('The text reader could not start.');
  api.SetPageSegMode(T.PSM_SPARSE_TEXT ?? 11);
  api.SetVariable('user_defined_dpi', '200');

  // picture: { w, h, data } grey bytes. Returns whole lines and single words with their place (centre and size).
  return async ({ w, h, data }) => {
    const head = new TextEncoder().encode(`P5\n${w} ${h}\n255\n`), file = new Uint8Array(head.length + data.length);
    file.set(head); file.set(data, head.length);
    T.FS.writeFile('/input', file);
    if (api.SetImageFile(1, 0) === 1) throw new Error('The text reader did not accept the picture.');
    api.Recognize(null);
    const lines = new Map();
    for (const row of api.GetTSVText(0).split('\n')) {
      const c = row.split('\t');
      if (c[0] !== '5' || +c[10] < 40 || !c[11]?.trim()) continue;
      const key = c.slice(1, 5).join();
      if (!lines.has(key)) lines.set(key, []);
      lines.get(key).push({ str: c[11].trim(), x0: +c[6], y0: +c[7], x1: +c[6] + +c[8], y1: +c[7] + +c[9] });
    }
    const one = (ws) => {
      const x0 = Math.min(...ws.map((q) => q.x0)), x1 = Math.max(...ws.map((q) => q.x1)), y0 = Math.min(...ws.map((q) => q.y0)), y1 = Math.max(...ws.map((q) => q.y1));
      return { str: ws.map((q) => q.str).join(' '), x: (x0 + x1) / 2, y: (y0 + y1) / 2, w: x1 - x0, h: y1 - y0 };
    };
    return [...lines.values()].flatMap((ws) => (ws.length > 1 ? [one(ws), ...ws.map((q) => one([q]))] : [one(ws)]));
  };
}
