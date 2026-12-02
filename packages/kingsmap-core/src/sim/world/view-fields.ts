// The map's water, mountains and forests as a renderer reads them (rules.waterOf and friends).
// The fields are kept per terrain array, so a map painted over in place (the scene sandbox fills a
// generated map with plain and paints its own) kept the generator's old fields until the match was
// next touched through Game: the painted coast and the realms' wash took the old map's water, as
// flat patches and unwashed wedges on dry land (KAN-169). Here the codes are checked first; a real
// match never paints its map, so this only costs one pass over the codes.
import { terrainMap } from '../state';
import {
  checkNav,
  forestOf as forest,
  mountainOf as mountain,
  waterOf as water,
} from './navmesh';
import type { Field } from './field';
import { terrainChanged } from './terrain';

/** drops what was worked out from these codes if they changed (the active match's: everything) */
function fresh(terrain: ArrayLike<number> & object) {
  if (terrain === terrainMap) terrainChanged();
  else checkNav(terrain);
}

/** the water of a map (see navmesh: waterOf), from its codes as they are now */
export function waterOf(terrain: ArrayLike<number> & object): Field {
  fresh(terrain);
  return water(terrain);
}

/** the mountains of a map, from its codes as they are now */
export function mountainOf(terrain: ArrayLike<number> & object): Field {
  fresh(terrain);
  return mountain(terrain);
}

/** the forests of a map, from its codes as they are now */
export function forestOf(terrain: ArrayLike<number> & object): Field {
  fresh(terrain);
  return forest(terrain);
}
