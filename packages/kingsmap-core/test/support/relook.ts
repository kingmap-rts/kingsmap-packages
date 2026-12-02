import type { Game } from '../../src/index';

/**
 * Steps the game a little over a second: long enough for every unit told to look for its way again
 * (a bridge fell or rose, a road was built by its march) to have done so, as they are spread over
 * the ticks (movement.ts: relookSoon)
 */
export function relookTime(game: Game) {
  for (let i = 0; i < 11; i++) game.step();
}
