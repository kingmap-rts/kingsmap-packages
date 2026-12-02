/**
 * Lines traced on a terrain field (KAN-169): where it crosses a level (marching squares), chained
 * into polylines, and the areas such closed lines bound, each with its holes. Shared by the
 * simulation and the painted map, so both see one coast.
 */
import { FIELD_H, FIELD_SUB, FIELD_W, type Field } from '../world/field';

/** a polyline: x0, y0, x1, y1, ... */
export type Line = number[];

/** an area: its outline and the holes in it (a sea with its islands) */
export interface Area {
  outline: Line;
  holes: Line[];
}

type Seg = [number, number, number, number];

/** marching squares: segments in node units where the field crosses `iso` (inside: over it) */
function contour(f: Field, iso: number): Seg[] {
  const seg: Seg[] = [];
  const n = FIELD_W + 1;
  const lerp = (a: number, b: number) => (iso - a) / (b - a);
  for (let Y = 0; Y < FIELD_H; Y++)
    for (let X = 0; X < FIELD_W; X++) {
      const k = Y * n + X;
      const a = f[k];
      const b = f[k + 1];
      const c = f[k + n + 1];
      const d = f[k + n];
      const pts: number[] = [];
      if (a > iso !== b > iso) pts.push(X + lerp(a, b), Y);
      if (b > iso !== c > iso) pts.push(X + 1, Y + lerp(b, c));
      if (d > iso !== c > iso) pts.push(X + lerp(d, c), Y + 1);
      if (a > iso !== d > iso) pts.push(X, Y + lerp(a, d));
      if (pts.length >= 4) seg.push([pts[0], pts[1], pts[2], pts[3]]);
      if (pts.length === 8) seg.push([pts[4], pts[5], pts[6], pts[7]]);
    }
  return seg;
}

/**
 * the segments where a field crosses `iso`, `scale` units a tile: x0, y0, x1, y1 one after another
 * (unchained: what a nearest-edge search needs)
 */
export function contourSegments(f: Field, iso: number, scale = 1): number[] {
  const k = scale / FIELD_SUB;
  const out: number[] = [];
  for (const s of contour(f, iso))
    out.push(s[0] * k, s[1] * k, s[2] * k, s[3] * k);
  return out;
}

/** segments chained into polylines (endpoints shared by neighbouring cells), node units */
function chain(seg: Seg[]): Line[] {
  const key = (x: number, y: number) =>
    Math.round(x * 1024) + ',' + Math.round(y * 1024);
  const at = new Map<string, number[]>();
  seg.forEach(([x1, y1, x2, y2], i) => {
    for (const k of [key(x1, y1), key(x2, y2)]) {
      const l = at.get(k);
      if (l) l.push(i);
      else at.set(k, [i]);
    }
  });
  const used = new Uint8Array(seg.length);
  const next = (x: number, y: number) =>
    (at.get(key(x, y)) ?? []).find(j => !used[j]);
  const lines: Line[] = [];
  for (let i = 0; i < seg.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const [x1, y1, x2, y2] = seg[i];
    const pts = [x1, y1, x2, y2];
    // grow forwards from the tail, then backwards from the head
    for (let dir = 0; dir < 2; dir++) {
      for (;;) {
        const m = pts.length;
        const tx = dir ? pts[0] : pts[m - 2];
        const ty = dir ? pts[1] : pts[m - 1];
        const j = next(tx, ty);
        if (j === undefined) break;
        used[j] = 1;
        const [a, b, c, d] = seg[j];
        const far = key(a, b) === key(tx, ty) ? [c, d] : [a, b];
        if (dir) pts.unshift(far[0], far[1]);
        else pts.push(far[0], far[1]);
      }
    }
    lines.push(pts);
  }
  return lines;
}

/**
 * the polylines where a field crosses `iso` (a raw field value), `scale` units a tile (1: tiles,
 * TILE_PX: world px). On a field closed at the map's edge (closedField) every line is a loop.
 */
export function contourLines(f: Field, iso: number, scale = 1): Line[] {
  const k = scale / FIELD_SUB;
  return chain(contour(f, iso)).map(l => l.map(v => v * k));
}

/** the area a closed polyline bounds (its units squared) */
export function area(l: Line): number {
  let a = 0;
  for (let i = 0, j = l.length - 2; i < l.length; j = i, i += 2)
    a += l[j] * l[i + 1] - l[i] * l[j + 1];
  return Math.abs(a) / 2;
}

/** a point inside a closed polyline (ray casting) */
export function inside(l: Line, x: number, y: number): boolean {
  let c = false;
  for (let i = 0, j = l.length - 2; i < l.length; j = i, i += 2)
    if (
      l[i + 1] > y !== l[j + 1] > y &&
      x < ((l[j] - l[i]) * (y - l[i + 1])) / (l[j + 1] - l[i + 1]) + l[i]
    )
      c = !c;
  return c;
}

/**
 * the areas a closed field's zero contour bounds, each an outline with the holes inside it; `loops`
 * are the contour's closed polylines. What lies outside every loop is outside the areas (the field
 * is below 0 all along the map's edge), so nesting alone tells an area from a hole: a loop inside an
 * even number of others bounds an area (a sea, a pond on an island), inside an odd number a hole (an
 * island). Loops of a contour never cross, so one point of a loop tells where the whole loop is.
 */
export function regions(loops: Line[]): Area[] {
  const size = loops.map(area);
  const around = loops.map((l, i) =>
    loops.flatMap((o, j) => (j !== i && inside(o, l[0], l[1]) ? [j] : [])),
  );
  const out = new Map<number, Area>();
  loops.forEach((l, i) => {
    if (around[i].length % 2 === 0) out.set(i, { outline: l, holes: [] });
  });
  // a hole belongs to the smallest area around it
  loops.forEach((l, i) => {
    if (out.has(i)) return;
    let best = -1;
    for (const j of around[i])
      if (out.has(j) && (best < 0 || size[j] < size[best])) best = j;
    if (best >= 0) out.get(best)!.holes.push(l);
  });
  return [...out.values()];
}

/**
 * the land around `waters` (areas from regions()) on a `w` × `h` map, as areas with holes: the
 * map with every sea and lake cut out that no island holds, and each island with the ponds on it
 * cut out (however deep they nest). Each water is cut from exactly the piece of land around it, so
 * the holes of a piece never overlap or nest (triangulations need that).
 */
export function landPieces(waters: Area[], w: number, h: number): Area[] {
  const map: Area = { outline: [0, 0, w, 0, w, h, 0, h], holes: [] };
  const islands: Area[] = waters.flatMap(s =>
    s.holes.map(outline => ({ outline, holes: [] as Line[] })),
  );
  for (const s of waters) {
    let best = map;
    for (const i of islands)
      if (
        inside(i.outline, s.outline[0], s.outline[1]) &&
        (best === map || area(i.outline) < area(best.outline))
      )
        best = i;
    best.holes.push(s.outline);
  }
  return [map, ...islands];
}
