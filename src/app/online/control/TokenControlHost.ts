/**
 * Everything one online session needs to let players move, inspect, edit, and see through tokens:
 * the in-session grant table (`TokenControl`), each player's list (`ControlLists`), moves/drags
 * (`TokenMoveHandler`, `TokenDragHandler`), O(1) lock/key persistence (`tokenLock.ts`), and
 * player-side token edits (`token-edit`).
 */
import type { ResourceDefinition, TokenEntity, TokensApi } from '@atlas-vtt/api-types';
import type { SessionHandler, SessionPlayer } from '../GmSession';
import type { ControlMessage } from '../protocol';
import type { SceneSession } from '../scene/sceneSources';
import type { SlotProjection } from '../scene/slotViews';
import { ControlLists } from './ControlLists';
import { watchDeletedTokens } from './deletedTokens';
import { TokenControl } from './TokenControl';
import { TokenDragHandler } from './TokenDragHandler';
import { TokenMoveHandler } from './TokenMoveHandler';
import {
  createTokenLock,
  derivePermissionKey,
  isTokenLock,
  rotateLockEpoch,
  verifyPermissionKey,
  type TokenPermissionLock,
} from './tokenLock';
import { TOKEN_PERMISSIONS, type TokenPermission } from './tokenPermissions';

export interface ExtTokensApi extends Pick<TokensApi, 'move' | 'drag'> {
  setLock?(viewId: string, tokenId: string, lock: TokenPermissionLock | undefined): boolean;
  patchToken?(viewId: string, tokenId: string, changes: Record<string, unknown>): boolean;
}

export interface TokenControlHostOptions {
  session: SceneSession;
  /** The scene each player has (the scene hub): lists and moves are worked out against it. */
  projection: SlotProjection;
  tokens: ExtTokensApi;
  /** Whether players move only on their turn (`TokenMoveHandler`); without it they move at any time. */
  movesOnTurn?: () => boolean;
  /** Optional reader for a token's current `lock` on a GM viewId (falls back to `projection.shownSnapshot`). */
  readTokenLock?: (viewId: string, tokenId: string) => TokenPermissionLock | null;
  /** The resources of a map's collection (`TokenMoveHandler`): who is defeated holds no turn by sides. */
  resources?: (mapPath: string | null) => readonly ResourceDefinition[];
  /** Whether a cutscene runs (`TokenMoveHandler`). */
  cutscene?: { running(): boolean };
}

/** What the GM reads when this Atlas cannot land players' moves (no `tokens` capability): nobody can drag. */
export const TOKENS_UNAVAILABLE_NOTICE = 'Update Atlas VTT to let players move tokens.';

export class TokenControlHost implements SessionHandler {
  readonly control = new TokenControl();
  private readonly lists: ControlLists;
  private readonly moves: TokenMoveHandler;
  private readonly dragFollow: TokenDragHandler;
  private stopWatching: (() => void) | null = null;
  private stopSession: (() => void) | null = null;

  constructor(private readonly options: TokenControlHostOptions) {
    this.lists = new ControlLists({ session: options.session, control: this.control, projection: options.projection });
    const dragFollow = new TokenDragHandler({ ...options, control: this.control });
    this.dragFollow = dragFollow;
    this.moves = new TokenMoveHandler({ ...options, control: this.control, drags: dragFollow.drags });
  }

  start(): void {
    if (this.stopWatching) return;
    this.stopSession = this.options.session.use(this);
    this.lists.start();
    this.moves.start();
    this.dragFollow.start();
    this.stopWatching = watchDeletedTokens(this.options.projection, this.control);
  }

  stop(): void {
    this.stopSession?.();
    this.stopSession = null;
    this.stopWatching?.();
    this.stopWatching = null;
    this.lists.stop();
    this.moves.stop();
    this.dragFollow.stop();
  }

  onMessage(player: SessionPlayer, message: ControlMessage): void {
    if (message.type === 'token-claim') {
      this.handleClaim(player.playerId, message.keys);
    } else if (message.type === 'token-edit') {
      this.handleEdit(player.playerId, message);
    }
  }

  /** Grants or revokes a single orthogonal permission, issuing or rotating the token's O(1) lock key. */
  grantPermission(viewId: string, tokenId: string, playerId: string, perm: TokenPermission, granted: boolean): void {
    let lock = this.lockOf(viewId, tokenId);
    if (granted) {
      if (!lock) {
        lock = createTokenLock();
        this.options.tokens.setLock?.(viewId, tokenId, lock);
      }
      this.control.setPermission(tokenId, playerId, perm, true);
      const key = derivePermissionKey(lock, tokenId, perm);
      this.options.session.send(playerId, { v: 1, type: 'token-keys', keys: [{ tokenId, perm, key }] });
      return;
    }

    this.control.setPermission(tokenId, playerId, perm, false);
    if (!lock) return;
    lock = rotateLockEpoch(lock, perm);
    this.options.tokens.setLock?.(viewId, tokenId, lock);
    const newKey = derivePermissionKey(lock, tokenId, perm);
    for (const holderId of this.control.playersWithPermission(tokenId, perm)) {
      this.options.session.send(holderId, { v: 1, type: 'token-keys', keys: [{ tokenId, perm, key: newKey }] });
    }
  }

  /** Grants or revokes all 4 orthogonal permissions ("Full control" preset). */
  grantAllPermissions(viewId: string, tokenId: string, playerId: string, granted: boolean): void {
    for (const perm of TOKEN_PERMISSIONS) {
      this.grantPermission(viewId, tokenId, playerId, perm, granted);
    }
  }

  private handleClaim(playerId: string, keys: ReadonlyArray<{ tokenId: string; perm: TokenPermission; key: string }>): void {
    const slot = this.options.projection.slotOf(playerId);
    const snapshot = this.options.projection.shownSnapshot(playerId);
    if (!slot || !snapshot) return;
    for (const { tokenId, perm, key } of keys) {
      const token = Object.hasOwn(snapshot.objects.tokens, tokenId) ? snapshot.objects.tokens[tokenId] : undefined;
      const lock = this.extractLock(token) ?? this.options.readTokenLock?.(slot.tab.viewId, tokenId) ?? null;
      if (lock && verifyPermissionKey(lock, tokenId, perm, key)) {
        this.control.setPermission(tokenId, playerId, perm, true);
      }
    }
  }

  private handleEdit(playerId: string, message: Extract<ControlMessage, { type: 'token-edit' }>): void {
    if (!this.control.hasPermission(playerId, message.tokenId, 'edit')) return;
    const slot = this.options.projection.slotOf(playerId);
    const snapshot = this.options.projection.shownSnapshot(playerId);
    if (!slot || !snapshot || slot.sceneId !== message.sceneId) return;
    const token = Object.hasOwn(snapshot.objects.tokens, message.tokenId) ? snapshot.objects.tokens[message.tokenId] : undefined;
    if (!token || token.isHidden) return;
    this.options.tokens.patchToken?.(slot.tab.viewId, message.tokenId, message.changes);
  }

  private lockOf(viewId: string, tokenId: string): TokenPermissionLock | null {
    const fromReader = this.options.readTokenLock?.(viewId, tokenId);
    if (fromReader) return fromReader;
    for (const player of this.options.session.getPlayers()) {
      const slot = this.options.projection.slotOf(player.playerId);
      if (slot?.tab.viewId !== viewId) continue;
      const snap = this.options.projection.shownSnapshot(player.playerId);
      const token = snap && Object.hasOwn(snap.objects.tokens, tokenId) ? snap.objects.tokens[tokenId] : undefined;
      const extracted = this.extractLock(token);
      if (extracted) return extracted;
    }
    return null;
  }

  private extractLock(token: TokenEntity | undefined): TokenPermissionLock | null {
    if (!token) return null;
    const candidate = (token as TokenEntity & { lock?: unknown }).lock;
    return isTokenLock(candidate) ? candidate : null;
  }

  /** The session's players changed: a removed (kicked) player loses their tokens; one who is only gone keeps them. Their rate windows and drags end. */
  playersChanged(players: readonly SessionPlayer[]): void {
    this.dragFollow.retainPlayers(new Set(players.map((player) => player.playerId)));
    const known = new Set(players.map((player) => player.playerId));
    this.control.retainPlayers(known);
    this.moves.retainPlayers(known);
  }
}
