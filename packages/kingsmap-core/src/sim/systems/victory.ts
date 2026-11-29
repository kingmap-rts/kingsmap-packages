/** Victory by holding a share of the map. */
import type { Player } from '../world/types';
import { SEATS } from '../config/map';
import { DOMINATION_HOLD, DOMINATION_SHARE } from '../config/match';

/** the share to hold and for how long in this match (a short match asks less) */
export const winShare = () => G.winShare ?? DOMINATION_SHARE;
export const winHold = () => G.winHold ?? DOMINATION_HOLD;
import { G } from '../state';
import { logEvent, msg, notify } from '../world/events';

export function dominationTick(dt: number) {
  for (const p of G.players) {
    if (!p.alive) {
      p.domT = 0;
      continue;
    }
    if ((p.land || 0) >= winShare()) {
      const before = p.domT || 0;
      p.domT = before + dt;
      if (Math.floor(before / 10) !== Math.floor(p.domT / 10) || before === 0) {
        const left = Math.max(0, Math.ceil(winHold() - p.domT));
        for (let i = 0; i < SEATS; i++)
          notify(
            i,
            i === p.id
              ? msg('notice.dominationYou', {
                  percent: Math.round(p.land * 100),
                  seconds: left,
                })
              : msg('notice.domination', {
                  player: p.id,
                  percent: Math.round(p.land * 100),
                  seconds: left,
                }),
          );
      }
      if (p.domT >= winHold()) {
        dominate(p);
        return;
      }
    } else p.domT = 0;
  }
}

export function dominate(p: Player) {
  logEvent('domination', p.id);
  G.domWinner = p.id;
  G.over = true;
  G.winner = p.id;
  G.reason = 'domination';
}
