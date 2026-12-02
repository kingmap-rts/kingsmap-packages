/**
 * Buildings in the tests (KAN-169): the tests name a building's place by its tile, as they did
 * when buildings stood on tiles; a building now stands at a point, its centre. A whole-number
 * place is a tile and the building goes on its centre (x + 0.5, y + 0.5); any other is a point
 * already (a castle's centre plus an offset, say) and is kept.
 */
import type { BuildingType } from '../../src/sim/world/types';
import { addBuilding } from '../../src/sim/world/entities';

const centre = (v: number) => (Number.isInteger(v) ? v + 0.5 : v);

export const addPost = (
  type: BuildingType,
  owner: number,
  x: number,
  y: number,
) => addBuilding(type, owner, centre(x), centre(y));
