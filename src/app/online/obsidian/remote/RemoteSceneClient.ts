/**
 * The joined session in Atlas's remote view (`RemoteView`, API 1.12): the session's sink. It feeds the view the
 * scene and the player's part as Atlas records (`toRemoteScene.ts`), the status bar in the join page's words, the
 * shared dice log and the player's own rolls (thrown with their Atlas dice look), follows the GM's camera, sends
 * the player's token drops, laser and rolls, and draws other people's lasers. Only what the GM's projection sent
 * players reaches the view. Closing the view leaves the session; the session ending elsewhere closes the view.
 */
import type { Disposer, LasersApi, MeasuresApi, RemotePlayerState, RemoteSceneInput, RemoteView, UiApi } from '@atlas-vtt/api-types';
import type { ExtTableLogApi } from '../../../../connect/tableLogTypes';
import { toLogPlayerId } from '../../tools/logPlayerId';
import type { PlayerSessionState } from '../../PlayerSession';
import type { SceneCamera } from '../../scene/sceneCamera';
import type { PlayerNativeLighting, PlayerScene } from '../../scene/sceneTypes';
import { DICE_LIMITS, isDiceModifier, type DiceLogEntry, type PlayerLaser } from '../../tools/toolMessages';
import type { OnlineJoinService } from '../OnlineJoinService';
import type { OnlineSceneSink } from '../onlineJoinTypes';
import { diceLogResult, diceLogResults, traySelection } from '../onlineDice';
import { rollRefusal } from '../onlineRollRefusal';
import { onlineSceneStatus } from '../onlineSceneStatus';
import { PAUSED_BANNER } from '../../split/splitCopy';
import { SHARED_WITH_ME_BUTTON } from '../../ui/onlineCopy';
import { shownUrls } from '../objectUrlImages';
import { RemoteFollower } from './remoteFollower';
import { RemoteLaserLink } from './RemoteLaserLink';
import { RemoteMarksLink } from './RemoteMarksLink';
import type { ToolEvent } from '../../tools/marksMessages';
import { remoteToolbarItems } from './remoteToolbar';
import { RemoteTokenMoves } from './remoteTokenMoves';
import { sameValue } from '../../scene/sceneDiff';
import { RemoteSceneMemo, remotePlayerState } from './toRemoteScene';

export type RemoteSceneService = Pick<OnlineJoinService, 'attach' | 'images' | 'reconnect' | 'sendDiceRoll' | 'sendTokenMove' | 'sendTokenDrag' | 'sendLaser' | 'sendToolEvent' | 'sendToolResend' | 'leave' | 'scheduleLeave'>
  & Partial<Pick<OnlineJoinService, 'onTableLog' | 'sendTableLogAction' | 'playerId' | 'playerName'>>;

export const RECONNECT_LABEL = 'Reconnect';
/** The status bar's second button (API 1.15 `actions`): opens Shared with me, as the fork's bar did. */
export const SHARED_ACTION_ID = 'shared-with-me';
/** Why a pick of the wrong size is not sent; Atlas's tray already offers at most `maxDice` (the wire limit). */
export const ROLL_DICE_COUNT_TEXT = `Roll 1 to ${DICE_LIMITS.dicePerRoll} dice.`;

/** Why a modifier outside what the GM's Atlas rolls (a whole number within the wire's limit) is not sent. */
export const ROLL_MODIFIER_TEXT = `Use a whole modifier from -${DICE_LIMITS.modifier} to ${DICE_LIMITS.modifier}.`;

export interface Frames {
  request(draw: () => void): number;
  cancel(handle: number): void;
}

const ANIMATION_FRAMES: Frames = {
  request: (draw) => window.requestAnimationFrame(() => draw()),
  cancel: (handle) => window.cancelAnimationFrame(handle),
};

export interface RemoteSceneClientOptions {
  view: RemoteView;
  service: RemoteSceneService;
  /** Atlas's lasers, when this Atlas has them: the player's laser is sent and others' drawn. */
  lasers?: Pick<LasersApi, 'onLocal' | 'show'> | null;
  /** Atlas's `measures` (its superset), when it has them: the player's tool calls are sent, others' put into the view's own tools. */
  measures?: Pick<MeasuresApi, 'onLocal' | 'apply' | 'interrupt' | 'restate' | 'setAudience'> | null;
  /** Atlas's `tableLog` superset, when it has it: mounts the native `TableLogPanel` onto the player's remote view. */
  tableLog?: ExtTableLogApi | null;
  /** Atlas's toolbar, when this Atlas has it: Follow GM and Fit map. */
  ui?: Pick<UiApi, 'addToolbarItem' | 'invalidate'> | null;
  /** Opens the Shared with me dialog; without it the status bar offers no such button. */
  openShared?(): void;
  /** The player's Atlas laser colour, read for every batch sent. */
  laserColor(): string;
  /** Tests pass their own frames. */
  frames?: Frames;
}

/** Runs a call into Atlas that throws on input it refuses: logged, so the session's other messages still go; false when it threw. */
function guarded(what: string, call: () => void): boolean {
  try {
    call();
    return true;
  } catch (error) {
    console.error(`[Atlas VTT Connect] The online scene could not show ${what}:`, error);
    return false;
  }
}

function urlsOf(input: RemoteSceneInput | null): string[] {
  if (!input) return [];
  const urls = Object.values(input.tokenImages).filter((url): url is string => url !== null);
  return input.background.url !== null ? [...urls, input.background.url] : urls;
}

export class RemoteSceneClient implements OnlineSceneSink {
  private readonly view: RemoteView;
  private readonly memo = new RemoteSceneMemo();
  private readonly moves: RemoteTokenMoves;
  private readonly follower: RemoteFollower;
  private readonly laserLink: RemoteLaserLink | null;
  private readonly marksLink: RemoteMarksLink | null;
  private readonly logMount: { update(): void; close(): void; dispose(): void } | null = null;
  private readonly frames: Frames;
  private readonly stops: Disposer[] = [];
  private state: PlayerSessionState | null = null;
  private shown: PlayerScene | null = null;
  /** The scene's raw lighting inputs, scoped to the scene they name: used only while that scene is shown. */
  private nativeLighting: { sceneId: string; lighting: PlayerNativeLighting | null } | null = null;
  /** The drags being followed (`token-drag`): the first move of one is sent as its start. */
  private readonly liveDrags = new Set<string>();
  private controlled: readonly string[] = [];
  private sightIds: readonly string[] = [];
  private permissions: Readonly<Record<string, number>> = {};
  /** The player state Atlas has: the same again is not sent, so Atlas's initiative list keeps its element and scroll. */
  private sentPlayer: RemotePlayerState | null = null;
  private detachSession: (() => void) | null = null;
  private imagesFrame: number | null = null;
  private disposed = false;
  /** The scene shown is paused: the GM is on another scene. */
  private isPaused = false;
  /** The dice look Atlas has for this view: the same again is not sent. */
  private sentLook: string | null = null;

  constructor(private readonly options: RemoteSceneClientOptions) {
    const { view, service } = options;
    this.view = view;
    this.frames = options.frames ?? ANIMATION_FRAMES;
    this.moves = new RemoteTokenMoves({
      mayMove: (tokenId) => this.movable().includes(tokenId),
      send: (tokenId, x, y) => service.sendTokenMove(tokenId, x, y),
      cancelDrag: () => view.cancelDrag(),
      onChange: () => this.feedScene(),
      onNotice: () => this.showStatus(),
    });
    this.follower = new RemoteFollower(view, () => options.ui?.invalidate());
    this.laserLink = options.lasers ? new RemoteLaserLink({
      lasers: options.lasers, viewId: view.viewId,
      send: (points, lifted, dt, color) => service.sendLaser(points, lifted, dt, color),
      color: () => options.laserColor(),
    }) : null;
    this.marksLink = options.measures ? new RemoteMarksLink({
      measures: options.measures, viewId: view.viewId,
      sendEvent: (seq, ev) => service.sendToolEvent(seq, ev),
      sendResend: (from, after) => service.sendToolResend(from, after),
    }) : null;
    this.stops.push(
      view.onTokenDrop((move) => { if (!this.disposed) this.moves.drop(move.tokenId, move.x, move.y); }),
      // The GM follows the drag live (`token-drag`): the first move is its start, the drop is the move above.
      ...(view.onTokenDragMove ? [view.onTokenDragMove((move) => { if (!this.disposed) this.dragMove(move); })] : []),
      ...(view.onTokenDragCancel ? [view.onTokenDragCancel(() => { if (!this.disposed) this.dragCancel(); })] : []),
      view.onRoll((dice, modifier) => this.roll(dice, modifier)),
      // API 1.15; an older Atlas has no `onStatusAction` and the bar shows only Reconnect.
      ...(view.onStatusAction ? [view.onStatusAction((id) => { if (!this.disposed && id === SHARED_ACTION_ID) options.openShared?.(); })] : []),
      // Closing the view (the tab, Atlas or Connect unloading) leaves the session — a beat late, so the suspend a
      // binding teardown announces right after Atlas's views die still catches it (`OnlineJoinService`).
      view.onClose(() => {
        this.dispose();
        service.scheduleLeave();
      }),
    );
    for (const item of remoteToolbarItems(view.viewId, {
      isFollowing: () => this.follower.isFollowing, followGm: () => this.follower.followGm(), fitMap: () => this.follower.fitMap(),
    })) {
      if (options.ui) this.stops.push(options.ui.addToolbarItem(item));
    }
    if (options.tableLog && service.onTableLog && service.sendTableLogAction) {
      const logApi = options.tableLog;
      const sendAction = service.sendTableLogAction.bind(service);
      const viewerId = (): string | null => {
        const raw = this.state?.playerId ?? service.playerId?.() ?? null;
        return raw ? toLogPlayerId(raw) : null;
      };
      const logState = logApi.createClientState(viewerId);
      this.stops.push(service.onTableLog((payload) => logState.receive(payload)));
      const mount = logApi.mountView(view.viewId, {
        state: logState,
        actions: {
          say: (draft) => { sendAction({ t: 'chat', ...draft }); },
          roll: (draft) => { sendAction({ t: 'log-roll', ...draft }); },
          edit: (id, text) => { sendAction({ t: 'chat-edit', id, text }); },
          remove: (id) => { sendAction({ t: 'chat-delete', id }); },
          react: (id, emoji, on) => { sendAction({ t: 'react', id, emoji, on }); },
        },
        self: viewerId,
        moderator: false,
        canSend: () => this.state?.status === 'admitted',
        speakers: () => [{ key: 'self', name: service.playerName?.() ?? 'Player', kind: 'self', portrait: null }],
      });
      if (mount) {
        this.logMount = mount;
        this.stops.push(() => mount.dispose());
      }
    }
    this.showStatus();
  }

  /** Attaches to the joined session; false when there is none. */
  attach(): boolean {
    this.detachSession = this.options.service.attach(this);
    return this.detachSession !== null;
  }

  session(state: PlayerSessionState): void {
    this.state = state;
    // Only an admitted player drags tokens: Atlas ends a drag whose token may no longer move.
    this.feedPlayer();
    this.showStatus();
    // v4: who is at the table — GM plus other connected players the maker of a kept measurement grants to (never self).
    if (this.marksLink) {
      try {
        const others = state.players.filter((player) => player.connected && player.playerId !== state.playerId);
        const audience = [{ id: 'gm', name: 'GM' }, ...others.map((player) => ({ id: player.playerId, name: player.name }))];
        this.options.measures?.setAudience?.(this.view.viewId, audience, state.playerId ?? undefined);
      } catch (error) {
        console.error('[Atlas VTT Connect] The permission audience could not be set:', error);
      }
    }
  }

  scene(scene: PlayerScene | null): void {
    if (this.disposed) return;
    this.moves.setScene(scene);
    this.shown = scene;
    this.feedScene();
    this.feedPlayer();
    this.follower.setScene(scene);
    this.showStatus();
  }

  /**
   * The scene's raw lighting inputs (`scene-lighting`), or null (the scene shows unlit): the view lights
   * itself with Atlas's own engine, and the darkness fog stops riding its fog while it does. Held for the
   * scene it names, so a message for the next scene never lights this one.
   */
  lighting(lighting: PlayerNativeLighting | null, sceneId: string): void {
    if (this.disposed) return;
    this.nativeLighting = { sceneId, lighting };
    this.feedScene();
  }

  camera(camera: SceneCamera): void {
    if (!this.disposed) guarded('the GM camera', () => this.follower.setGmCamera(camera));
  }

  control(tokenIds: readonly string[], sightIds: readonly string[] = tokenIds, permissions: Readonly<Record<string, number>> = {}): void {
    this.controlled = [...tokenIds];
    this.sightIds = [...sightIds];
    this.permissions = { ...permissions };
    this.feedPlayer();
  }

  moveRefused(tokenId: string, reason?: 'not-held' | 'limit' | 'full'): void {
    if (!this.disposed) {
      this.liveDrags.delete(tokenId);
      this.moves.refused(tokenId, reason);
    }
  }

  /** One move of a drag in progress: its first is sent as the start of the follow (`token-drag`). */
  private dragMove(move: { tokenId: string; x: number; y: number }): void {
    const scene = this.shown;
    if (!scene) return;
    const phase = this.liveDrags.has(move.tokenId) ? 'move' as const : 'start' as const;
    this.liveDrags.add(move.tokenId);
    this.options.service.sendTokenDrag(move.tokenId, move.x, move.y, phase);
  }

  /** A drag ended without a drop: the GM puts the token back where it was taken from. */
  private dragCancel(): void {
    for (const tokenId of [...this.liveDrags]) {
      this.liveDrags.delete(tokenId);
      this.options.service.sendTokenDrag(tokenId, 0, 0, 'cancel');
    }
  }

  /** The scene is paused (the GM is on another scene) or live again: the status bar says so while paused. */
  paused(paused: boolean): void {
    if (this.disposed || paused === this.isPaused) return;
    this.isPaused = paused;
    this.showStatus();
  }

  /**
   * The GM's dice look for this scene: the view throws every roll in it (`RemoteView.setDiceLook`, API 1.18), and
   * Atlas shows the player's own look where it has not that look registered. An Atlas without the call keeps its own.
   */
  diceLook(look: string | null): void {
    if (this.disposed || look === this.sentLook || typeof this.view.setDiceLook !== 'function') return;
    const { view } = this;
    if (guarded('the dice look', () => view.setDiceLook?.(look))) this.sentLook = look;
  }

  diceLog(entries: readonly DiceLogEntry[]): void {
    if (!this.disposed) guarded('the dice log', () => this.view.setDiceLog(diceLogResults(entries)));
  }

  /** The player's own live roll: thrown with their Atlas dice look, a result card where WebGL is missing. */
  ownRoll(entry: DiceLogEntry): void {
    if (!this.disposed) guarded('a roll', () => this.view.throwRoll(diceLogResult(entry)));
  }

  /** Someone else's laser: drawn when it is on the scene this view shows. */
  laser(laser: PlayerLaser): void {
    if (this.disposed || laser.sceneId !== this.shown?.sceneId) return;
    this.laserLink?.show(laser, this.state?.players.map((player) => player.playerId) ?? []);
  }

  /** Someone else's tool call: put into the view's own tools when it is on the scene this view shows. */
  toolEvent(event: { from: string; sceneId: string; seq: number; ev: ToolEvent; color?: string; tier?: 'owner' | 'write' | 'visible' }): void {
    if (this.disposed) return;
    this.marksLink?.scene(this.shown?.sceneId ?? null);
    this.marksLink?.event(event);
  }

  /** The GM asks for this player's tool calls as they stand now. */
  toolRestatement(): void {
    if (this.disposed) return;
    this.marksLink?.restatement('gm');
  }

  /** Images arrive chunk by chunk: the view follows at most once a frame. */
  images(): void {
    if (this.disposed || this.imagesFrame !== null) return;
    this.imagesFrame = this.frames.request(() => {
      this.imagesFrame = null;
      this.feedScene();
    });
  }

  close(): void {
    this.view.close();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.detachSession?.();
    this.detachSession = null;
    if (this.imagesFrame !== null) this.frames.cancel(this.imagesFrame);
    this.imagesFrame = null;
    for (const stop of this.stops.splice(0)) stop();
    this.laserLink?.dispose();
    this.marksLink?.dispose();
    this.moves.dispose();
    this.follower.dispose();
    shownUrls.drop(this);
  }

  /** The tokens the player may drag: the GM's list, while they are in the session. */
  private movable(): readonly string[] {
    return this.state?.status === 'admitted' ? this.controlled : [];
  }

  private roll(dice: Readonly<Record<string, number>>, modifier: number): string | null {
    const picked = traySelection(dice);
    if (!picked) return ROLL_DICE_COUNT_TEXT;
    if (!isDiceModifier(modifier)) return ROLL_MODIFIER_TEXT;
    return this.options.service.sendDiceRoll(picked, modifier) ? null : rollRefusal(this.state);
  }

  private feedScene(): void {
    if (this.disposed) return;
    const scene = this.shown;
    const held = this.nativeLighting;
    const lighting = held && held.sceneId === scene?.sceneId ? held.lighting : null;
    const input = scene ? this.memo.input(scene, this.options.service.images, (tokenId) => this.moves.positionOf(tokenId), lighting) : null;
    // The images the previous scene showed may go now (`shownUrls`); a scene Atlas refused leaves them shown.
    if (guarded('the scene', () => this.view.setScene(input))) shownUrls.show(this, urlsOf(input));
  }

  private feedPlayer(): void {
    if (this.disposed) return;
    const sight = this.state?.status === 'admitted' ? this.sightIds : [];
    const perms = this.state?.status === 'admitted' ? this.permissions : {};
    const player = remotePlayerState(this.shown, this.movable(), sight, perms);
    if (this.sentPlayer && sameValue(player, this.sentPlayer)) return;
    if (guarded('the player state', () => this.view.setPlayer(player))) this.sentPlayer = player;
  }

  private showStatus(): void {
    if (this.disposed) return;
    this.logMount?.update();
    const status = onlineSceneStatus(this.state, this.shown !== null);
    const { service } = this.options;
    // Sent only where the view tells of a choice (`onStatusAction`): an older Atlas knows no `actions`.
    const actions = this.options.openShared && this.view.onStatusAction ? [{ id: SHARED_ACTION_ID, label: SHARED_WITH_ME_BUTTON, icon: 'inbox' }] : [];
    guarded('the status', () => this.view.setStatus({
      title: status.title,
      connection: status.connection,
      tone: status.tone,
      // Paused says why moves are refused, so a refusal adds nothing; otherwise a refused move says so for a while.
      message: this.isPaused && status.message === null ? PAUSED_BANNER : this.moves.notice ?? status.message,
      ...(status.reconnect ? { action: { label: RECONNECT_LABEL, run: (): void => { service.reconnect(); } } } : {}),
      ...(actions.length > 0 ? { actions } : {}),
    }));
  }
}
