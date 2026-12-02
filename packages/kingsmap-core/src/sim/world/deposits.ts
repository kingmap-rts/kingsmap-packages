/**
 * The deposits as smooth patches (KAN-169): ore, grain and crystal are kept by tile as the
 * generator lays them (GameMap.deposits), and each kind gets a smooth field over the lattice the way
 * the forests and mountains do (field.ts), its level line the patch's edge. The land's yields are
 * measured by these patches (network.ts) and the map draws its stones, wheat and crystals inside
 * them, so neither shows the tiles. A lone deposit tile keeps a round patch (keepLand).
 */
import { Deposit, MAP_W } from '../config/map';
import {
  type Field,
  keepLand,
  keepWater,
  sampleField,
  softenField,
  tileField,
} from './field';

/**
 * a patch's edge: the level of its field, a share of FIELD_ONE. A little under the half, so a
 * patch covers as much ground as its tiles did (rounding the corners alone would take ~12% of it
 * away, and the yields with it)
 */
export const DEPOSIT_EDGE = 0.465;

/** the kinds a deposit can be, in the order a cell where two patches meet asks them */
export const DEPOSIT_KINDS = [Deposit.Ore, Deposit.Grain, Deposit.Crystal];

/** the fields of each map's deposits, with the checksum of the codes they were worked out from */
const fields = new WeakMap<object, { sum: number; f: Map<number, Field> }>();

function checksum(a: ArrayLike<number>) {
  let h = 0x811c9dc5;
  for (let i = 0; i < a.length; i++) {
    h ^= a[i];
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** the smooth patch of one kind of deposit of a map (deposit codes by tile), kept per array */
export function depositField(
  deposits: ArrayLike<number> & object,
  kind: number,
): Field {
  const sum = checksum(deposits);
  let e = fields.get(deposits);
  if (!e || e.sum !== sum) fields.set(deposits, (e = { sum, f: new Map() }));
  let f = e.f.get(kind);
  if (f) return f;
  const on = (x: number, y: number) => deposits[y * MAP_W + x] === kind;
  f = keepWater(
    keepLand(
      softenField(
        tileField((x, y) => (on(x, y) ? 1 : 0), 0.55),
        0.55,
      ),
      (x, y) => !on(x, y),
    ),
    on,
  );
  e.f.set(kind, f);
  return f;
}

/** the patches of every kind of a map's deposits, in DEPOSIT_KINDS order */
export const depositFields = (deposits: ArrayLike<number> & object) =>
  DEPOSIT_KINDS.map(k => depositField(deposits, k));

/**
 * the deposit at the point (x, y) (tiles) by the patches of depositFields: the kind whose patch
 * holds it most, or 0 none
 */
export function depositIn(fs: readonly Field[], x: number, y: number): number {
  let best = 0;
  let bv = DEPOSIT_EDGE;
  for (let i = 0; i < fs.length; i++) {
    const v = sampleField(fs[i], x, y);
    if (v >= bv) {
      bv = v;
      best = DEPOSIT_KINDS[i];
    }
  }
  return best;
}

/** the deposit at the point (x, y) (tiles) of a map: one look (for many, depositIn) */
export const depositAt = (
  deposits: ArrayLike<number> & object,
  x: number,
  y: number,
) => depositIn(depositFields(deposits), x, y);
