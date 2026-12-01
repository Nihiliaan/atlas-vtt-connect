/**
 * Follows players' drags live on the GM's map (`token-drag`): each message carries the token towards
 * where the player's pointer has it, through Atlas's `tokens.drag` — the first takes the token, every
 * one moves it wall-stopped on a lit scene, and the drop arrives as `token-move`, which ends the
 * follow. Only a token the sender controls, on the scene the sender has and the GM's view shows now;
 * more than `DRAGS_PER_SECOND` from one player in a second are ignored. A `GmSession` handler;
 * `GmSession` delivers only admitted players' messages.
 */
import type { ResourceDefinition, TokensApi } from '@atlas-vtt/api-types';
import type { SessionHandler, SessionPlayer } from '../GmSession';
import { sceneWorldBounds, type PreviewRect } from '../preview/previewLayout';
import type { ControlMessage } from '../protocol';
import { RateLimit } from '../rateLimit';
import type { SceneSession } from '../scene/sceneSources';
import type { ScenePoint } from '../scene/sceneTypes';
import type { SlotProjection } from '../scene/slotViews';
import type { TokenControl } from './TokenControl';
import { movesOutOfTurn } from './turnHold';

/** At most `DRAGS_PER_SECOND` drag messages per player in any one-second window; the browser sends about 30. */
export const DRAGS_PER_SECOND = 40;

/** Which of a player's drags the GM is following: ended by the drop (`token-move`), a refusal or a cancel. */
export class LiveDrags {
  private readonly live = new Set<string>();

  private static key(playerId: string, tokenId: string): string {
    return `${playerId}\n${tokenId}`;
  }

  add(playerId: string, tokenId: string): void {
    this.live.add(LiveDrags.key(playerId, tokenId));
  }

  remove(playerId: string, tokenId: string): void {
    this.live.delete(LiveDrags.key(playerId, tokenId));
  }

  has(playerId: string, tokenId: string): boolean {
    return this.live.has(LiveDrags.key(playerId, tokenId));
  }
}

type TokenDrag = Extract<ControlMessage, { type: 'token-drag' }>;

export interface TokenDragHandlerOptions {
  session: SceneSession;
  /** The scene each player has, and the one the GM's view shows: drags are checked against both. */
  projection: Pick<SlotProjection, 'slotOf' | 'shownSnapshot'>;
  control: TokenControl;
  /** Atlas's live drag follow: the hold, the wall stop and the undo step are its. */
  tokens: Pick<TokensApi, 'drag'>;
  /** Whether the GM lets players move only on their turn; asked when a drag starts. Without it they may move at any time. */
  movesOnTurn?: () => boolean;
  /** The resources of a map's collection (`movesOutOfTurn`): who is defeated holds no turn by sides. */
  resources?: (mapPath: string | null) => readonly ResourceDefinition[];
}

/** The drags under way, shared with the move handler: the drop (`token-move`) ends one. */
export class TokenDragHandler implements SessionHandler {
  readonly drags = new LiveDrags();
  private readonly limit = new RateLimit(DRAGS_PER_SECOND);
  private stopSession: (() => void) | null = null;

  constructor(private readonly options: TokenDragHandlerOptions) {}

  start(): void {
    if (!this.stopSession) this.stopSession = this.options.session.use(this);
  }

  stop(): void {
    this.stopSession?.();
    this.stopSession = null;
  }

  onMessage(player: SessionPlayer, message: ControlMessage): void {
    if (message.type !== 'token-drag' || !this.limit.allow(player.playerId, Date.now())) return;
    if (this.apply(player.playerId, message)) return;
    // A refusal ends the player's drag (`RemoteTokenMoves.refused`): nothing more arrives for it.
    this.options.session.send(player.playerId, { v: 1, type: 'token-move-refused', tokenId: message.tokenId });
  }

  /** Players who left the session forget their rate windows and their drags end. */
  retainPlayers(known: ReadonlySet<string>): void {
    this.limit.retain(known);
  }

  /** Whether the drag phase passed every check and Atlas wrote it. */
  private apply(playerId: string, drag: TokenDrag): boolean {
    const { control, projection, tokens } = this.options;
    if (!tokens.drag) return false;
    if (!control.controls(playerId, drag.tokenId)) return false;
    const slot = projection.slotOf(playerId);
    const scene = slot?.lastSent;
    if (!slot || !scene || scene.sceneId !== drag.sceneId) return false;
    // Checked before the clamp: a clamp would turn an infinite coordinate into a point on the map's edge.
    if (!Number.isFinite(drag.x) || !Number.isFinite(drag.y)) return false;
    const { x, y } = TokenDragHandler.clampTo({ x: drag.x, y: drag.y }, sceneWorldBounds(scene));
    // Read right before the write: the GM may have switched tabs since the player's scene was read (P2).
    const snapshot = projection.shownSnapshot(slot.sceneId);
    if (!snapshot || !Object.hasOwn(scene.tokens, drag.tokenId) || !Object.hasOwn(snapshot.objects.tokens, drag.tokenId)) return false;
    if (drag.phase === 'start' && this.options.movesOnTurn?.() === true && movesOutOfTurn(snapshot, this.options.resources?.(slot.mapPath) ?? [], drag.tokenId)) return false;
    const answer = tokens.drag(slot.tab.viewId, drag.tokenId, x, y, drag.phase);
    if (answer.ok) {
      if (drag.phase === 'start') this.drags.add(playerId, drag.tokenId);
      return true;
    }
    // A drag Atlas never took (a start it refused) is not being followed: nothing to unmark.
    if (drag.phase !== 'start') this.drags.remove(playerId, drag.tokenId);
    return false;
  }

  private static clampTo(point: ScenePoint, bounds: PreviewRect | null): ScenePoint {
    if (!bounds) return point;
    return {
      x: Math.min(bounds.x + bounds.width, Math.max(bounds.x, point.x)),
      y: Math.min(bounds.y + bounds.height, Math.max(bounds.y, point.y)),
    };
  }
}
