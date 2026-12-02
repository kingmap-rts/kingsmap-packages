/**
 * Off the ground itself (KAN-169): over the water or a mountain, past the ground's own edge as
 * troops stand on it. A building's footprint is ground (onLand also keeps troops out of those).
 */
import { NAV_R } from '../../src/sim/world/navmesh';
import { clearAt } from '../../src/sim/world/terrain';

export const offGround = (x: number, y: number) => clearAt(x, y) < NAV_R - 0.05;
