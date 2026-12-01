const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';

/**
 * Deterministically maps a Connect `playerId` (base64url) to Atlas's native `TableLog`
 * 20-char `[a-z2-7]` id (`PLAYER_ID_PATTERN`), keeping `atlas-vtt-ext`'s protocol intact.
 */
export function toLogPlayerId(playerId: string): string {
  if (playerId === 'gm') return 'gm';
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < playerId.length; i += 1) {
    const c = playerId.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
  }
  let out = '';
  for (let i = 0; i < 20; i += 1) {
    h1 = Math.imul(h1 ^ (h2 >>> (i % 16)), 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (h1 >>> (i % 13)), 0x27d4eb2f) >>> 0;
    out += BASE32[(h1 ^ h2) & 31];
  }
  return out;
}
