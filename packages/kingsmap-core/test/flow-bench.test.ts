import { it } from 'vitest';
import {
  army100,
  army40,
  measure,
  type ClashStats,
} from './support/army-clash';

const SEEDS = [1, 2, 3, 4, 5, 6];

function avg(rows: ClashStats[]) {
  const out: Record<string, number> = {};
  for (const k of [
    'half',
    'p90',
    'all',
    'idle',
    'never',
    'shoves',
    'shoveMax',
    'jumpMax',
    'overlap',
    'deep',
  ] as const)
    out[k] = +(
      rows.reduce(
        (s, r) =>
          s +
          (['half', 'p90', 'all'].includes(k)
            ? Math.min(60, r[k] as number)
            : (r[k] as number)),
        0,
      ) / rows.length
    ).toFixed(3);
  return out;
}

it.skipIf(!process.env.FLOW_BENCH)(
  'flow bench',
  () => {
    console.log(
      '40v40',
      JSON.stringify(avg(SEEDS.map(s => measure(army40(s), 40)))),
    );
    console.log(
      '100v100',
      JSON.stringify(avg(SEEDS.map(s => measure(army100(s), 40)))),
    );
  },
  600000,
);
