/**
 * Soldier-level melee: every soldier of a squad stands, swings and is struck on his own. His body is
 * a circle (the hitbox); a swing does harm only if, when the blade comes down, his foe's body is
 * still within the blade's reach. All lengths in tiles, times in seconds.
 */

/** a soldier's body: a circle of this radius (his hitbox) */
export const SOLDIER_R = 0.3;

/**
 * how far a blade reaches past its wielder's own body: a swing lands when, as it comes down, the
 * foe's body edge is within this of the wielder's centre (centres REACH + SOLDIER_R apart at most)
 */
export const REACH = 0.5;

/** a soldier in a fight steps up to his foe until their centres are this far apart */
export const STAND = 0.7;

/** a swing comes down this long after it starts (he winds up meanwhile and stands still) */
export const WIND = 0.3;

/** a soldier never strays farther than this from his place in his squad's ranks */
export const LEASH = 0.85;

/** a soldier looks for a foe to cross blades with this far around his place in the ranks */
export const FOE_LOOK = 1.6;

/** a soldier runs this many times his squad's pace (to his place, to his foe) */
export const SOLDIER_PACE = 1.6;

/** a soldier this far from his place is put back on it at once (a squad that was moved by fiat) */
export const SNAP = 8;

/** a blade that lands throws its victim back this far (he may then be out of the next one's reach) */
export const KNOCK = 0.06;

/** soldiers of foes never stand closer than this, centre to centre: bodies do not pass through */
export const BODY_GAP = 2 * SOLDIER_R;

/** soldiers of one squad keep at least this far apart */
export const MATE_GAP = 0.36;

/** a squad starts crossing blades with a foe squad whose centre is within its range plus this */
export const ENGAGE = 0.6;

/**
 * Where each soldier of a squad stands for every head count: [across, ahead] in the squad's own
 * frame (ahead = the way it faces). A tidy group facing forward: a front rank of three (two for
 * heavy troops), the rest behind; a squad that lost a soldier closes ranks.
 */
export const FORM: Record<
  'light' | 'heavy',
  readonly (readonly [number, number])[][]
> = {
  light: [
    [],
    [[0, 0]],
    [
      [-0.3, 0],
      [0.3, 0],
    ],
    [
      [-0.45, 0.1],
      [0, 0.15],
      [0.45, 0.1],
    ],
    [
      [-0.45, 0.15],
      [0, 0.2],
      [0.45, 0.15],
      [0, -0.3],
    ],
    [
      [-0.45, 0.15],
      [0, 0.2],
      [0.45, 0.15],
      [-0.25, -0.3],
      [0.25, -0.3],
    ],
  ],
  heavy: [
    [],
    [[0, 0.05]],
    [
      [-0.4, 0],
      [0.4, 0],
    ],
    [
      [-0.45, 0.15],
      [0.45, 0.15],
      [0, -0.35],
    ],
  ],
};

/** on a bridge a squad walks in single file, one soldier behind another this far apart */
export const FILE_STEP = 0.3;

/** bodies standing in each other part by this share of the overlap a tick (they ease apart) */
export const PUSH_SOFT = 0.35;

/** blows and the crowd together move a soldier at most this far in a tick, besides his own step */
export const PUSH_MAX = 0.07;
