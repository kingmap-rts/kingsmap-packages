/**
 * Realm territory as circles (KAN-169): every linked post (and the castle) claims a disc round its
 * centre; a point belongs to the realm of the oldest post whose disc holds it (first come, first
 * kept: a younger foreign post never takes land an older one holds), and, within that realm, to
 * the nearest of its posts that hold it (the castle counting nearer). No tiles: the border is the
 * union of the realm's circles less the older foreign ones, true arcs.
 *
 * The claims are taken when the network is recomputed (network.ts) and kept in the world
 * (World.claims: owner, post id, x, y, radius for each, oldest first), so between two recomputes
 * every question about the land gets the answer of the last one, as the tile map used to give.
 * Pure functions of that list: the front end draws the same shapes from it.
 */
import type { World } from './types';

/** numbers per claim in World.claims: owner, post id, x, y, radius, castle (1) or post (0) */
export const CLAIM = 6;

/** the castle counts this much nearer when its land and a post's overlap (squared distances) */
const HQ_NEAR = 0.55;

/** the claims' discs filed by the tiles they cover (a lookup, rebuilt per list) */
const filed = new WeakMap<readonly number[], Map<number, number[]>>();

/** a 4-tile bucket's key */
const bucket = (x: number, y: number) =>
  (Math.floor(y / 4) + 1) * 4096 + Math.floor(x / 4) + 1;

function index(c: readonly number[]) {
  let m = filed.get(c);
  if (m) return m;
  m = new Map();
  for (let i = 0; i < c.length; i += CLAIM) {
    const x = c[i + 2];
    const y = c[i + 3];
    const r = c[i + 4];
    for (let by = Math.floor((y - r) / 4); by <= Math.floor((y + r) / 4); by++)
      for (
        let bx = Math.floor((x - r) / 4);
        bx <= Math.floor((x + r) / 4);
        bx++
      ) {
        const k = (by + 1) * 4096 + bx + 1;
        const a = m.get(k);
        if (a) a.push(i);
        else m.set(k, [i]);
      }
  }
  filed.set(c, m);
  return m;
}

/** the claims (offsets into the list) whose discs may hold (x, y), oldest first */
const near = (c: readonly number[], x: number, y: number) =>
  index(c).get(bucket(x, y)) ?? [];

/** does claim i of c hold (x, y) */
const holds = (c: readonly number[], i: number, x: number, y: number) => {
  const dx = x - c[i + 2];
  const dy = y - c[i + 3];
  return dx * dx + dy * dy <= c[i + 4] * c[i + 4];
};

/**
 * Who holds the point (x, y): the realm (-1 nobody) and the post whose land it is (0 none), from a
 * list of claims (World.claims)
 */
export function claimAt(
  c: readonly number[],
  x: number,
  y: number,
): { owner: number; dep: number } {
  let owner = -1;
  let dep = 0;
  let best = Infinity;
  for (const i of near(c, x, y)) {
    if (!holds(c, i, x, y)) continue;
    const o = c[i];
    if (owner >= 0 && o !== owner) continue;
    owner = o;
    const dx = x - c[i + 2];
    const dy = y - c[i + 3];
    const d = (dx * dx + dy * dy) * (c[i + 5] ? HQ_NEAR : 1);
    if (d < best) {
      best = d;
      dep = c[i + 1];
    }
  }
  return { owner, dep };
}

/** the realm holding (x, y) in this world (-1 nobody) */
export const ownerAt = (G: World, x: number, y: number) =>
  claimAt(G.claims, x, y).owner;

/**
 * How far inside realm o's land (x, y) lies, tiles (below 0 outside): over the realm's discs, the
 * depth inside the disc less the depth inside any older foreign disc. Its zero line is the realm's
 * border (arcs of the circles), so a renderer traces it as finely as it likes.
 */
export function claimDepth(
  c: readonly number[],
  o: number,
  x: number,
  y: number,
): number {
  let best = -Infinity;
  // the deepest any older foreign disc holds the point so far
  let foreign = -Infinity;
  // the claims oldest first: a foreign disc only matters to the realm's younger ones
  for (let i = 0; i < c.length; i += CLAIM) {
    const dx = x - c[i + 2];
    const dy = y - c[i + 3];
    const inside = c[i + 4] - Math.sqrt(dx * dx + dy * dy);
    if (c[i] === o) {
      const v = Math.min(inside, -foreign);
      if (v > best) best = v;
    } else if (inside > foreign) foreign = inside;
  }
  return best;
}
