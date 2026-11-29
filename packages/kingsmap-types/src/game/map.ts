/** What a tile is made of; soldiers walk and posts stand on plains and forests. */
export enum Terrain {
  Water = 0,
  Plain = 1,
  Forest = 2,
  Mountain = 3,
}

/** What lies in a tile and feeds the post whose land covers it. */
export enum Deposit {
  None = 0,
  Ore = 1,
  Grain = 2,
  Crystal = 3,
}

/**
 * The shape of the land a match is played on (KAN-120); players vote for it in the lobby. The
 * value is what crosses the wire and goes into a match's statistics file (a replay needs it).
 */
export enum MapKind {
  /** one land with rivers and mountains (the map before map kinds; the default) */
  Continent = 'continent',
  /** many islands joined by bridges */
  Archipelago = 'archipelago',
  /** two mountain walls crossing (down and across) with passes, an open valley of crystals where
   * they meet */
  Cross = 'cross',
  /** a ring of land round an inland sea */
  Inland = 'inland',
  /** a wall of mountains across the map with a few passes */
  Ridge = 'ridge',
}
