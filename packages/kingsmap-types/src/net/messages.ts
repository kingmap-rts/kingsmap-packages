/** Wire protocol between the game server and the browser: JSON over one WebSocket. */
import type { Intent } from '../game/intent';
import type { Difficulty } from '../game/vocabulary';
import type { MapKind } from '../game/map';

/** [seat, intent]: what one player did in a turn */
export type SeatIntent = [seat: number, intent: Intent];

export interface LobbyPlayer {
  nick: string;
  host: boolean;
  you: boolean;
  online: boolean;
}

/**
 * A public room in the list of open lobbies (KAN-128): not started, seats free, not private.
 * Only what the start page shows: no session tokens, account ids or other players' names.
 * `code` is the room's public join code (a private room never appears in any list).
 */
export interface OpenLobby {
  code: string;
  /** the host's nickname */
  host: string;
  /** players in the room now */
  n: number;
  /** players the room takes (a quick match starts by itself at this many) */
  max: number;
  /** a quick-match room (starts by itself) */
  quick?: boolean;
  /** the map kind leading the vote; absent with no vote yet or a tie */
  map?: MapKind;
}

/**
 * Why the server refused a lobby action; the client shows the text in the player's language.
 * `update_required`: the client's core (`hello.core`) is not the server's major.minor, or it sent
 * none; the server lets it in nowhere and the client should load the new build.
 * `server_updating`: this server instance is shutting down for an update (drain): it starts no new
 * rooms or matches; the client should reconnect in a moment (it reaches the new instance).
 * `server_restart`: sent to players of a running match while the server drains: the match goes on,
 * but the server stops in `secs` seconds at the latest (the match is then cut off).
 */
export type ServerError =
  | 'hello_first'
  | 'room_not_found'
  | 'room_started'
  | 'room_full'
  /** too many joins by a code that matched no room: wait a few minutes (KAN-128) */
  | 'too_many_tries'
  | 'update_required'
  | 'server_updating'
  | 'server_restart';

/** what a started match is doing before its first turn (see the `prestart` message) */
export type PrestartPhase = 'waiting' | 'countdown';

/** client → server */
export type ClientMsg =
  | {
      t: 'hello';
      nick: string;
      token?: string;
      /**
       * the client's `@kingmap-rts/kingsmap-core` version (`CORE_VERSION`). Optional only so old
       * clients still parse: the server answers a missing or different major.minor with
       * `{ t: 'err', code: 'update_required' }`.
       */
      core?: string;
      /**
       * reconnecting to a running match the client already holds: its room code and how many
       * turns from 0 it has without a gap. The catch-up `turns` then starts at `n` instead of 0
       * (the server ignores it for another room and clamps `n` to the turns it has).
       */
      have?: { code: string; n: number };
    }
  /**
   * open a room; `private: true` keeps it out of every list (joined by its code only).
   * Absent or false: public, listed among the open lobbies (KAN-128).
   */
  | { t: 'create'; private?: boolean }
  /** quick match: join an open public game or open one that starts by itself */
  | { t: 'quick' }
  | { t: 'join'; code: string }
  | { t: 'diff'; d: Difficulty }
  /** in a room before the match: this player's vote for the map kind (again = change it) */
  | { t: 'vote'; m: MapKind }
  /** the host, before the start: make the room private (`true`) or public (KAN-128) */
  | { t: 'private'; on: boolean }
  | { t: 'start' }
  | { t: 'leave' }
  /** one `list` answer with the open lobbies (the start page polls GET /api/lobbies instead) */
  | { t: 'list' }
  /** after `start`: the match world is built on this client and the map is on screen */
  | { t: 'ready' }
  | { t: 'i'; i: Intent }
  | { t: 'hash'; n: number; h: string }
  /** the game ended on this client at turn n (sent once) */
  | { t: 'result'; n: number; winner: number | null; reason: string | null };

/** server → client */
export type ServerMsg =
  | { t: 'welcome'; token: string }
  | {
      t: 'lobby';
      code: string;
      host: boolean;
      diff: Difficulty;
      players: LobbyPlayer[];
      quick?: boolean;
      startIn?: number;
      /** the map vote so far: votes per kind (kinds nobody voted for left out) */
      votes?: Partial<Record<MapKind, number>>;
      /** this player's vote */
      vote?: MapKind;
      /** the room is private: out of every list, joined by its code only (absent: public) */
      private?: boolean;
    }
  | { t: 'left' }
  | {
      t: 'start';
      seed: number;
      diff: Difficulty;
      humans: Record<number, string>;
      seat: number;
      code: string;
      /** the map kind the vote chose (absent from an older server: continent) */
      map?: MapKind;
    }
  /**
   * Between `start` and turn 0. `waiting`: the server waits until every player sends `ready`, at
   * most until `at`; seats still not ready then go to bots. `countdown`: turn 0 starts at `at`.
   * `at` and `now` are the server's clock (ms): a client counts down `at - now` from the moment the
   * message arrived, so its own clock does not matter. Intents sent before `at` are dropped.
   */
  | {
      t: 'prestart';
      phase: PrestartPhase;
      /** players who sent `ready` / human seats of the match */
      ready: number;
      total: number;
      at: number;
      now: number;
    }
  /** turn n: intents to apply (in this order) before simulating tick n */
  | { t: 'turn'; n: number; i: SeatIntent[] }
  /** catch-up after reconnect: turns from..from+list.length-1 */
  | { t: 'turns'; from: number; list: SeatIntent[][] }
  | {
      t: 'list';
      /** public lobbies only, never a private room */
      rooms: OpenLobby[];
      online?: number;
    }
  | { t: 'desync'; n: number }
  /** `secs`: with `server_restart`, seconds until the server stops at the latest */
  | {
      t: 'err';
      code: ServerError;
      secs?: number;
      /** with `update_required` (0.5): the server's own core version. A client newer than the
       * server (a release where the page came out before the server) waits and reconnects
       * instead of reloading into the same build. */
      core?: string;
    };
