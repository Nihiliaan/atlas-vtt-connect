/**
 * Which players hold which orthogonal permissions (`sight`, `inspect`, `edit`, `move`) on which
 * tokens for the running online session. Persistent lock secrets/epochs live on `TokenEntity.lock`;
 * this class tracks the live in-session grant table and keeps backwards-compatible `controls()` /
 * `tokensOf()` helpers for movement.
 */
import { MAX_CONTROLLED_TOKENS } from '../protocol';
import { isSceneId } from '../scene/sceneValidation';
import {
  ALL_CAPABILITIES,
  NO_CAPABILITIES,
  encodeCapabilitiesMask,
  hasAnyCapability,
  type TokenCapabilities,
  type TokenPermission,
} from './tokenPermissions';

export type ControlListener = (playerIds: readonly string[]) => void;

export class TokenControl {
  /** Token id → (playerId → capabilities); a token with no grants has no entry. */
  private readonly byToken = new Map<string, Map<string, TokenCapabilities>>();
  private readonly listeners = new Set<ControlListener>();

  capabilitiesOf(playerId: string, tokenId: string): TokenCapabilities {
    return this.byToken.get(tokenId)?.get(playerId) ?? NO_CAPABILITIES;
  }

  hasPermission(playerId: string, tokenId: string, perm: TokenPermission): boolean {
    return this.capabilitiesOf(playerId, tokenId)[perm];
  }

  controls(playerId: string, tokenId: string): boolean {
    return this.hasPermission(playerId, tokenId, 'move');
  }

  /** The player's movable tokens, in the order they were first assigned. */
  tokensOf(playerId: string): string[] {
    return this.tokensWithPermission(playerId, 'move');
  }

  sightTokensOf(playerId: string): string[] {
    return this.tokensWithPermission(playerId, 'sight');
  }

  inspectTokensOf(playerId: string): string[] {
    return this.tokensWithPermission(playerId, 'inspect');
  }

  editTokensOf(playerId: string): string[] {
    return this.tokensWithPermission(playerId, 'edit');
  }

  tokensWithPermission(playerId: string, perm: TokenPermission): string[] {
    const tokenIds: string[] = [];
    for (const [tokenId, players] of this.byToken) {
      if (players.get(playerId)?.[perm]) tokenIds.push(tokenId);
    }
    return tokenIds;
  }

  /** 4-bit capability mask per token for `playerId` (only non-zero masks). */
  permissionsOf(playerId: string): Record<string, number> {
    const result: Record<string, number> = {};
    for (const [tokenId, players] of this.byToken) {
      const caps = players.get(playerId);
      if (!caps) continue;
      const mask = encodeCapabilitiesMask(caps);
      if (mask !== 0) result[tokenId] = mask;
    }
    return result;
  }

  /** Every token someone has any permission on. */
  assignedTokens(): string[] {
    return [...this.byToken.keys()];
  }

  /** Grants or revokes full control (all 4 orthogonal permissions) for `playerId` on `tokenId`. */
  set(tokenId: string, playerId: string, controlled: boolean): void {
    this.setCapabilities(tokenId, playerId, controlled ? ALL_CAPABILITIES : NO_CAPABILITIES);
  }

  setPermission(tokenId: string, playerId: string, perm: TokenPermission, granted: boolean): void {
    const current = this.capabilitiesOf(playerId, tokenId);
    if (current[perm] === granted) return;
    this.setCapabilities(tokenId, playerId, { ...current, [perm]: granted });
  }

  setCapabilities(tokenId: string, playerId: string, next: TokenCapabilities): void {
    if (hasAnyCapability(next) && !isSceneId(tokenId)) return;
    const current = this.capabilitiesOf(playerId, tokenId);
    if (
      current.sight === next.sight
      && current.inspect === next.inspect
      && current.edit === next.edit
      && current.move === next.move
    ) {
      return;
    }
    if (hasAnyCapability(next)) {
      const hasEntry = this.byToken.get(tokenId)?.has(playerId) ?? false;
      if (!hasEntry && Object.keys(this.permissionsOf(playerId)).length >= MAX_CONTROLLED_TOKENS) return;
      const players = this.byToken.get(tokenId) ?? new Map<string, TokenCapabilities>();
      players.set(playerId, { ...next });
      this.byToken.set(tokenId, players);
    } else {
      const players = this.byToken.get(tokenId);
      players?.delete(playerId);
      if (players?.size === 0) this.byToken.delete(tokenId);
    }
    this.emit([playerId]);
  }

  /** The players holding any permission on `tokenId`, in the order they were given it. */
  playersOf(tokenId: string): string[] {
    return [...(this.byToken.get(tokenId)?.keys() ?? [])];
  }

  playersWithPermission(tokenId: string, perm: TokenPermission): string[] {
    const players = this.byToken.get(tokenId);
    if (!players) return [];
    const result: string[] = [];
    for (const [playerId, caps] of players) {
      if (caps[perm]) result.push(playerId);
    }
    return result;
  }

  /** Tokens deleted from the scene lose their controllers. */
  dropTokens(tokenIds: readonly string[]): void {
    const affected = new Set<string>();
    for (const tokenId of tokenIds) {
      const players = this.byToken.get(tokenId);
      if (!players) continue;
      for (const playerId of players.keys()) affected.add(playerId);
      this.byToken.delete(tokenId);
    }
    if (affected.size > 0) this.emit([...affected]);
  }

  /** Forgets every player not in `known`: a removed (kicked) player loses their tokens; one who is only gone keeps them. */
  retainPlayers(known: ReadonlySet<string>): void {
    const affected = new Set<string>();
    for (const [tokenId, players] of this.byToken) {
      for (const playerId of players.keys()) {
        if (known.has(playerId)) continue;
        players.delete(playerId);
        affected.add(playerId);
      }
      if (players.size === 0) this.byToken.delete(tokenId);
    }
    if (affected.size > 0) this.emit([...affected]);
  }

  onChange(listener: ControlListener): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private emit(playerIds: readonly string[]): void {
    for (const listener of [...this.listeners]) listener(playerIds);
  }
}
