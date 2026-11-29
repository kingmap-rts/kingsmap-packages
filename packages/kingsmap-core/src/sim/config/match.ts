/** Victory by domination and difficulty levels. */

export const DOMINATION_SHARE = 0.4;

export const DOMINATION_HOLD = 30;

/** what a realm starts with (0.5: two posts' worth of wood and steel, was 90 / 25) */
export const START_WOOD = 150;
export const START_STEEL = 35;

/** a short match (0.5: bot games): a smaller share held for less time; bots alone get there in
 * 12–16 minutes, a player who builds well sooner */
export const SHORT_SHARE = 0.2;
export const SHORT_HOLD = 20;

export const DIFFICULTY: { mult: number; wave: number; cap: number }[] = [
  // the first wave of an attack, seconds (0.5: sooner, so the early game has a threat in it)
  { mult: 0.75, wave: 170, cap: 0.7 },
  { mult: 1, wave: 130, cap: 1 },
  { mult: 1.35, wave: 100, cap: 1.25 },
];
