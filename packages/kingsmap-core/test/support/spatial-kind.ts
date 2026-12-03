// KAN-209 spike: SPATIAL=kdbush|flatbush|grid runs the whole suite on that point index,
// FOE_SEARCH=index|cache the soldiers' foe search through it.
import { setSpatialKind, type SpatialKind } from '../../src/sim/world/spatial';

const kind = process.env.SPATIAL as SpatialKind | undefined;
if (kind) setSpatialKind(kind);

import { setFoeSearch, type FoeSearch } from '../../src/sim/systems/soldiers';

const foes = process.env.FOE_SEARCH as FoeSearch | undefined;
if (foes) setFoeSearch(foes);
