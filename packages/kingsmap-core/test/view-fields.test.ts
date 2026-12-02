// A map painted over in place (the scene sandbox) must not keep the generator's old fields for the
// renderer: the painted coast and the realms' wash took the old map's water on dry land (KAN-169).
import { describe, expect, it } from 'vitest';
import { MapKind, Terrain } from '@kingmap-rts/kingsmap-types';
import { createGame, rules } from '../src/index';
import { FIELD_ONE } from '../src/sim/world/field';

const wet = (f: ArrayLike<number>) => {
  let n = 0;
  for (let i = 0; i < f.length; i++) if (f[i] >= FIELD_ONE / 2) n++;
  return n;
};

describe('fields of a painted map (KAN-169)', () => {
  it('rules.waterOf follows the codes after the map is painted over', () => {
    const game = createGame({
      seed: 3,
      map: MapKind.Archipelago,
      headless: true,
      humans: {},
    });
    const t = game.map.terrain;
    expect(wet(rules.waterOf(t))).toBeGreaterThan(0);
    t.fill(Terrain.Plain);
    expect(wet(rules.waterOf(t))).toBe(0);
    expect(wet(rules.mountainOf(t))).toBe(0);
  });
});
