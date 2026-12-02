// An open map for a test (KAN-169): every tile plain, no units, no roads (and so no bridges), and
// everything worked out from the old map (the mesh, the routes, the lanes) forgotten.
import type { Game } from '../../src/index';
import { Terrain } from '../../src/sim/config/map';
import { terrainMap } from '../../src/sim/state';
import { terrainChanged } from '../../src/sim/world/terrain';

export function blankMap(
  game: Game,
  paint?: (x: number, y: number) => boolean,
) {
  game.world.units = [];
  game.world.links = [];
  terrainMap.fill(Terrain.Plain);
  if (paint)
    for (let k = 0; k < terrainMap.length; k++)
      if (paint(k % 120, (k / 120) | 0)) terrainMap[k] = Terrain.Water;
  terrainChanged();
  return game;
}
