import { MapKind } from '@kingmap-rts/kingsmap-types';

const KINDS = new Set<string>(Object.values(MapKind));

/** a map kind a player sent (a vote, a statistics file), or null for anything else (KAN-120) */
export function cleanMapKind(x: unknown): MapKind | null {
  return typeof x === 'string' && KINDS.has(x) ? (x as MapKind) : null;
}
