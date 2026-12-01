/**
 * Player-side local cache for token capability keys, keyed by `tableId` so a player who
 * disconnects or rejoins with a new identity can automatically reclaim their token permissions
 * without the GM storing a growing player roster on every token.
 */
import type { TokenPermission } from './tokenPermissions';

export interface StoredTokenKey {
  readonly tokenId: string;
  readonly perm: TokenPermission;
  readonly key: string;
}

const STORAGE_PREFIX = 'atlas-vtt-connect:token-keys:';

function storageOf(): Storage | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

function readMap(tableId: string): Record<string, Partial<Record<TokenPermission, string>>> {
  const storage = storageOf();
  if (!storage || !tableId) return {};
  try {
    const raw = storage.getItem(`${STORAGE_PREFIX}${tableId}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, Partial<Record<TokenPermission, string>>>)
      : {};
  } catch {
    return {};
  }
}

function writeMap(tableId: string, map: Record<string, Partial<Record<TokenPermission, string>>>): void {
  const storage = storageOf();
  if (!storage || !tableId) return;
  try {
    if (Object.keys(map).length === 0) storage.removeItem(`${STORAGE_PREFIX}${tableId}`);
    else storage.setItem(`${STORAGE_PREFIX}${tableId}`, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors; in-session permissions still work.
  }
}

export function saveTokenKeys(tableId: string, entries: readonly StoredTokenKey[]): void {
  if (!tableId || entries.length === 0) return;
  const map = readMap(tableId);
  for (const { tokenId, perm, key } of entries) {
    const existing = map[tokenId] ?? {};
    existing[perm] = key;
    map[tokenId] = existing;
  }
  writeMap(tableId, map);
}

export function dropTokenKey(tableId: string, tokenId: string, perm: TokenPermission): void {
  if (!tableId) return;
  const map = readMap(tableId);
  const existing = map[tokenId];
  if (!existing || !(perm in existing)) return;
  delete existing[perm];
  if (Object.keys(existing).length === 0) delete map[tokenId];
  writeMap(tableId, map);
}

export function loadTokenKeys(tableId: string): StoredTokenKey[] {
  const map = readMap(tableId);
  const result: StoredTokenKey[] = [];
  for (const [tokenId, perms] of Object.entries(map)) {
    if (!perms || typeof perms !== 'object') continue;
    for (const perm of ['sight', 'inspect', 'edit', 'move'] as const) {
      const key = perms[perm];
      if (typeof key === 'string' && key.length > 0) result.push({ tokenId, perm, key });
    }
  }
  return result;
}
