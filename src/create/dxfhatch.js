// Reads HATCH, which dxf-parser leaves out. Same shape as LibreDWG's result; see hatchRings in drawing.js.
const RAD = Math.PI / 180;

export default class Hatch {
  constructor() { this.ForEntityName = 'HATCH'; }

  parseEntity(scanner, curr) {
    const e = { type: 'HATCH', boundaryPaths: [] }, pairs = [];
    for (curr = scanner.next(); curr.code !== 0 && !scanner.isEOF(); curr = scanner.next()) pairs.push([curr.code, curr.value]);
    let i = 0;
    const num = () => +pairs[i++][1], take = (code) => (pairs[i]?.[0] === code ? num() : undefined);
    const need = (code) => { while (i < pairs.length && pairs[i][0] !== code) i++; return i < pairs.length ? num() : 0; };
    const point = (c) => ({ x: need(c), y: need(c + 10) });
    for (; i < pairs.length && pairs[i][0] !== 91; i++) {
      const [c, v] = pairs[i];
      if (c === 8) e.layer = v;
      if (c === 60) e.visible = +v === 0;
      if (c === 67) e.inPaperSpace = +v !== 0;
      if (c === 230) e.extrusionDirectionZ = +v;
      if (c === 70) e.solidFill = +v;
    }
    const count = need(91);
    for (let p = 0; p < count && i < pairs.length; p++) {
      const flag = need(92);
      if (flag & 2) {
        const bulges = need(72); need(73);
        const n = need(93), vertices = [];
        for (let k = 0; k < n && i < pairs.length; k++) { const v = point(10); if (bulges) v.bulge = take(42) ?? 0; vertices.push(v); }
        e.boundaryPaths.push({ vertices });
        continue;
      }
      const edges = [], n = need(93);
      for (let k = 0; k < n && i < pairs.length; k++) {
        const type = need(72);
        if (type === 1) edges.push({ type, start: point(10), end: point(11) });
        else if (type === 2) edges.push({ type, center: point(10), radius: need(40), startAngle: need(50) * RAD, endAngle: need(51) * RAD, isCCW: !!need(73) });
        else if (type === 3) edges.push({ type, center: point(10), end: point(11), lengthOfMinorAxis: need(40), startAngle: need(50) * RAD, endAngle: need(51) * RAD, isCCW: !!need(73) });
        else if (type === 4) {
          const degree = need(94), rational = need(73); need(74);
          const nk = need(95), nc = need(96), knots = Array.from({ length: nk }, () => need(40));
          edges.push({ type, degree, knots, controlPoints: Array.from({ length: nc }, () => { const q = point(10); if (rational) take(42); return q; }) });
        } else break;
      }
      e.boundaryPaths.push({ edges });
    }
    return e;
  }
}
