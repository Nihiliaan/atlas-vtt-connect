/**
 * The hosted session's roster, kept in Obsidian's local storage: who was admitted to the last hosting of this
 * table (by their session key and name), and the tokens each was allowed to move. A reload of Obsidian or Atlas
 * comes back to it: hosting starts again under the same host id, and a player who rejoins with their old key
 * takes their old place (their id, so their tokens) without asking. Never in `data.json`, which may sync — the
 * roster is this device's memory of the table, like the table key itself.
 */
import type { DeviceProof } from './protocol';
import type { KeyValueStore } from './sharing/identity/deviceKeys';

/** Where the roster is kept on this device. */
export const HOST_ROSTER_STORAGE = 'atlas-vtt-connect:host-roster';
/** Where the resume mark is kept: the table id to start hosting again for, or nothing. */
export const HOST_RESUME_STORAGE = 'atlas-vtt-connect:host-resume';

/** A player of a past hosting, as their entry saves: the fields a rejoin is matched and admitted by. */
export interface SavedPlayer {
  playerId: string;
  name: string;
  /** The session key the GM knows this client by: a join with it takes this entry over (`gmSessionAdmission`). */
  playerKey: string;
  /** The person the GM admitted them as (Obsidian players with a verified device); absent otherwise. */
  personId?: string;
  /** Whether the player joined from Obsidian; absent for the web page. */
  client?: 'obsidian';
  /** The device proof of their last join, so a same-device return is checked rather than denied. */
  device?: DeviceProof;
}

/** What one hosting saves of itself, so the next one can bring its players and their tokens back. */
export interface SavedRoster {
  version: 1;
  tableId: string;
  /** The host id the roster was made under; `stableHostId` keeps it the same across hostings of a table. */
  hostId: string;
  players: SavedPlayer[];
  /** Which tokens each player could move (`TokenControl`), by the player id their entry keeps. */
  tokens: Array<{ playerId: string; tokenIds: string[] }>;
}

const isString = (value: unknown, max: number): value is string => typeof value === 'string' && 0 < value.length && value.length <= max;
const isProof = (value: unknown): value is DeviceProof => {
  if (typeof value !== 'object' || value === null) return false;
  const proof = value as Partial<DeviceProof>;
  return isString(proof.table, 64) && isString(proof.key, 200) && isString(proof.nonce, 64) && isString(proof.sig, 512);
};

/** A saved player of the right shape; null for anything else. */
export function validSavedPlayer(value: unknown): SavedPlayer | null {
  if (typeof value !== 'object' || value === null) return null;
  const player = value as Partial<SavedPlayer>;
  if (!isString(player.playerId, 64) || !isString(player.name, 200) || !isString(player.playerKey, 64)) return null;
  if (player.personId !== undefined && !isString(player.personId, 64)) return null;
  if (player.client !== undefined && player.client !== 'obsidian') return null;
  if (player.device !== undefined && !isProof(player.device)) return null;
  return {
    playerId: player.playerId, name: player.name, playerKey: player.playerKey,
    ...(player.personId !== undefined ? { personId: player.personId } : {}),
    ...(player.client !== undefined ? { client: player.client } : {}),
    ...(player.device !== undefined ? { device: player.device } : {}),
  };
}

/** A saved roster of the right shape; null for anything else (another version, garbage, a cut-off write). */
export function validHostRoster(value: unknown): SavedRoster | null {
  if (typeof value !== 'object' || value === null) return null;
  const roster = value as Partial<SavedRoster>;
  if (roster.version !== 1 || !isString(roster.tableId, 64) || !isString(roster.hostId, 128)) return null;
  if (!Array.isArray(roster.players)) return null;
  const players = roster.players.flatMap((entry) => {
    const saved = validSavedPlayer(entry);
    return saved ? [saved] : [];
  });
  if (!Array.isArray(roster.tokens)) return null;
  const tokens = roster.tokens.flatMap((entry) => {
    if (typeof entry !== 'object' || entry === null || !isString((entry as { playerId?: unknown }).playerId, 64)) return [];
    const tokenIds = (entry as { tokenIds?: unknown }).tokenIds;
    if (!Array.isArray(tokenIds) || !tokenIds.every((id) => typeof id === 'string' && 0 < id.length && id.length <= 64)) return [];
    return [{ playerId: (entry as { playerId: string }).playerId, tokenIds }];
  });
  return { version: 1, tableId: roster.tableId, hostId: roster.hostId, players, tokens };
}

/** The roster kept for `tableId`, or null when nothing (or another table's) is kept. */
export function loadHostRoster(store: KeyValueStore, tableId: string): SavedRoster | null {
  const roster = validHostRoster(store.get(HOST_ROSTER_STORAGE));
  return roster && roster.tableId === tableId ? roster : null;
}

export function saveHostRoster(store: KeyValueStore, roster: SavedRoster): void {
  store.set(HOST_ROSTER_STORAGE, roster);
}

/** The table id the resume mark points at — the next load starts hosting for it again — or null. */
export function resumeTableId(store: KeyValueStore): string | null {
  const value = store.get(HOST_RESUME_STORAGE);
  return typeof value === 'string' && 0 < value.length && value.length <= 64 ? value : null;
}

/** Marks (or clears) the resume mark: a hosting that ran when the plugin went down comes back on the next load. */
export function markResumeTable(store: KeyValueStore, tableId: string | null): void {
  store.set(HOST_RESUME_STORAGE, tableId);
}

/** The roster ports a session uses: everything above behind one object. */
export interface HostRosterStore {
  /** The kept roster for `tableId`, or null when nothing (or another table's) is kept. */
  load(tableId: string): SavedRoster | null;
  save(roster: SavedRoster): void;
  /** The table id the resume mark points at, or null. */
  resume(): string | null;
  /** Marks (or clears) the resume mark. */
  markResume(tableId: string | null): void;
}

/** The ports over Obsidian's local storage (`obsidianLocalStore`); tests pass their own object. */
export function localHostRosterStore(store: KeyValueStore): HostRosterStore {
  return {
    load: (tableId) => loadHostRoster(store, tableId),
    save: (roster) => saveHostRoster(store, roster),
    resume: () => resumeTableId(store),
    markResume: (tableId) => markResumeTable(store, tableId),
  };
}
