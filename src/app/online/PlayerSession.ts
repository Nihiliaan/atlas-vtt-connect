/**
 * The player's side of an online session: join a GM, wait for approval, keep
 * the player list, and reconnect after a drop. Shared with the web player page,
 * so it imports nothing from Obsidian.
 */
import type { DiceSelection } from '@atlas-vtt/shared/rules';
import { decodeControl, encodeControl, type DeviceProof, type PresencePlayer, type TableProof, type ControlMessage } from './protocol';
import { loadTokenKeys, saveTokenKeys } from './control/tokenKeyVault';
import { PlayerSceneInbox } from './playerSessionScene';
import type { BoardCamera, BoardCutscene, BoardExtras, CutsceneCamera } from './scene/boardTypes';
import { CutsceneExtrasInbox, mergeBoardExtras } from './scene/cutsceneExtrasInbox';
import type { SceneCamera } from './scene/sceneCamera';
import type { TokenDragWirePhase } from './protocol';
import type { PlayerNativeLighting, PlayerScene, ScenePoint } from './scene/sceneTypes';
import type { DiceLogEntry, OfferedDiceRules, PhysicalRoll, PlayerLaser } from './tools/toolMessages';
import type { ToolEvent } from './tools/marksMessages';
import type { AdvantageSide, SheetRollRef, TokenSheet } from '../../../packages/atlas-host/src/sheets/sheets';
import type { PinNoteAnswer } from './tools/pinNotes';
import type { PlayerPing } from './tools/pings';
import type { MapTemplate } from './tools/templates';
import type { MapSpell, SpellChange, SpellRequest } from './tools/spells';
import { isCastName, isSpellAbout, type SpellAbout, isSpellRules, type SpellRules, joinAsks } from './tools/spells';
import type { TemplateChange } from './view/tools/PlayerTools';
import type { ArPose } from './tools/arViews';
import type { ArSurvey } from './tools/arTable';
import { channelPort } from './transport/channelPort';
import type { ChannelPort, ClientTransport, PeerLink } from './transport/types';
import { FUSION_PROTOCOL } from './scene/boardTypes';
import { SceneMarks } from './tools/sceneMarks';

export type PlayerStatus = 'connecting' | 'waiting' | 'admitted' | 'denied' | 'lost';

export interface PlayerSessionState {
  status: PlayerStatus;
  playerId: string | null;
  title: string | null;
  players: PresencePlayer[];
  /**
   * Why the session is denied or lost: a deny reason, `ended`, `replaced`,
   * `unreachable` (never got in) or `connection-lost` (was in, retrying gave up).
   */
  reason: string | null;
}

export const RECONNECT_DELAYS_MS = [1000, 2000, 4000, 8000, 15000] as const;
export const RECONNECT_GIVE_UP_MS = 300_000;
/** How long a resuming join retries before it gives up: the GM's Obsidian may be reloading or rebuilding for a while. */
export const RESUME_GIVE_UP_MS = 600_000;

/** The image loader's view of the session: the session only passes assets-channel data through. */
export interface PlayerAssetHandler {
  /** Admitted on a link: `send` reaches the GM's assets channel on that link until `disconnected`. */
  connected(send: (data: string) => void): void;
  receive(data: unknown): void;
  disconnected(): void;
}

/** Sharing between Obsidian clients: gets the assets channel while admitted, beside the image loader. */
export interface PlayerShareHandler {
  connected(port: ChannelPort): void;
  receive(data: unknown): void;
  disconnected(): void;
}

export interface PlayerSessionOptions {
  hostId: string;
  name: string;
  playerKey: string;
  clientVersion: string;
  /** The app that joins: the web page (the default) or Atlas in Obsidian. */
  clientKind?: 'web' | 'obsidian';
  transport: ClientTransport;
  onChange(state: PlayerSessionState): void;
  /** The presented scene changed: a snapshot or patch applied, or null when the GM shows none. */
  onScene?(scene: PlayerScene | null): void;
  /** The scene's raw lighting inputs arrived (`scene-lighting`), or null (the scene shows unlit); scoped to the scene it names. */
  onLighting?(lighting: PlayerNativeLighting | null, sceneId: string): void;
  /** The GM's latest camera, whatever its scene: the map view uses it once that scene is shown. */
  onCamera?(camera: SceneCamera): void;
  /** The tokens this player may move, see by, and per-token 4-bit permissions; empty once the session is over. */
  onControl?(tokenIds: readonly string[], sightIds?: readonly string[], permissions?: Readonly<Record<string, number>>): void;
  /** The GM refused this player's move of the token; `reason` where the GM gave one (`not-held`: its Atlas is on another map). */
  onMoveRefused?(tokenId: string, reason?: 'not-held' | 'limit' | 'full'): void;
  /** The scene shown was paused (the GM is on another scene) or is live again. */
  onSceneState?(paused: boolean): void;
  /** The dice look the GM's collection throws in for the scene shown (a full look id), or null; the web page ignores it. */
  onDiceLook?(look: string | null): void;
  /** Dice log entries from the GM, newest first; `replay` replaces the log (sent on every admission). */
  onDiceLog?(entries: readonly DiceLogEntry[], replay: boolean): void;
  /** Native `TableLog` snapshot, entry delta, presence, or refusal payload from the GM. */
  onTableLog?(payload: unknown): void;
  /** Someone else's laser: its new points, for the scene `sceneId`. */
  onLaser?(laser: PlayerLaser): void;
  /** Someone else's tool call, at its place in their run of numbers, for the scene `sceneId`. */
  onToolEvent?(event: { from: string; sceneId: string; seq: number; ev: ToolEvent; color?: string; tier?: 'owner' | 'write' | 'visible' }): void;
  /** The GM asks this player to say their tool calls as they stand now (a reader's window no longer reached). */
  onToolRestatement?(): void;
  /** The sheets of the tokens this player controls (`token-sheets`): their exact numbers and stat blocks. */
  onSheets?(entries: readonly TokenSheet[]): void;
  /** Someone else's ping, for the scene `sceneId`. */
  onPing?(ping: PlayerPing): void;
  /**
   * The scene's measures flat on the map (Atlas's kept measures: areas, rulers, templates, spells), whenever they
   * change: worked out from the scene (`SceneMarks`), never sent as a list.
   */
  onTemplates?(sceneId: string, templates: readonly MapTemplate[]): void;
  /**
   * The scene's spells (those kept in its measures, and an instantaneous one while it goes off), whenever they change,
   * and the spells the GM asks of the player's tokens there.
   */
  onSpells?(sceneId: string, spells: readonly MapSpell[], asks: readonly SpellRequest[]): void;
  /** The player's own colour, sent on each admission (null: the one their place gives). */
  color?(): string | null;
  /** The GM's answer to a pin this player opened: its note, or null when it cannot be read. */
  onPinNote?(answer: PinNoteAnswer): void;
  /** Whether the GM can send the scene for Tabletop's 3D board (`board-offer`); `dice` when it also takes thrown dice (`diceResults`), with its rules (null for the default). */
  onBoardOffer?(available: boolean, dice?: BoardDiceOffer): void;
  /** The scene's board extras, whole once every part of one `seq` is here; null for none. */
  onBoardExtras?(extras: BoardExtras | null): void;
  /** The GM's 3D camera of the scene, or null. */
  onBoardCamera?(camera: BoardCamera | null): void;
  /** The cutscene running now (again whenever it changes); null when it ends, the link drops, the GM says bye or the player leaves. */
  onCutscene?(cutscene: BoardCutscene | null): void;
  /** The revealed scene of the run's map `key`. */
  onCutsceneScene?(runId: string, key: string, scene: PlayerScene): void;
  /** The board extras of the run's map `key`, whole once every part of one `seq` is here. */
  onCutsceneExtras?(runId: string, key: string, extras: BoardExtras): void;
  /** The GM's camera in a live run. */
  onCutsceneCamera?(runId: string, camera: CutsceneCamera): void;
  /** An Obsidian player's device proof for the link's table, sent with every join of this session. */
  device?: DeviceProof;
  /**
   * A join that resumes a session this device was admitted to before (an Atlas reload, the GM's hosting coming
   * back): retries go on from the first failure too, the GM's side may just not be up yet, and for longer.
   */
  resume?: boolean;
  /** Gets the assets channel while admitted (the join page's image loader). */
  assets?: PlayerAssetHandler;
  /** Sharing's end of the assets channel (Obsidian clients only). */
  share?: PlayerShareHandler;
}

/** The GM takes dice thrown on Tabletop's board (`dice-result`), judged by these rules; null for Atlas's defaults. */
export interface BoardDiceOffer {
  rules: OfferedDiceRules | null;
}

export class PlayerSession {
  state: PlayerSessionState = { status: 'connecting', playerId: null, title: null, players: [], reason: null };
  private link: PeerLink | null = null;
  private started = false;
  private finished = false;
  private wasAdmitted = false;
  private attempt = 0;
  private droppedAt = 0;
  private retryTimer: number | null = null;
  private assetLink: PeerLink | null = null;
  private controlled: readonly string[] = [];
  private sightIds: readonly string[] = [];
  private permissions: Readonly<Record<string, number>> = {};
  private tableProof: TableProof | null = null;
  /** The latest board offer took `dice-result`. */
  private takesDiceResults = false;
  /** A cutscene was announced and not yet ended: the next end tells the view. */
  private cutsceneOn = false;
  /** The client asked for the revealed scenes (`cutscene-ready`): asked again on every admission. */
  private cutsceneReady = false;
  private readonly cutsceneExtras = new CutsceneExtrasInbox();

  private readonly inbox: PlayerSceneInbox;
  /** What the views draw of the scene's measures, worked out from each scene as it arrives. */
  private readonly marks = new SceneMarks({
    templates: (sceneId, templates) => this.options.onTemplates?.(sceneId, templates),
    spells: (sceneId, spells, asks) => this.options.onSpells?.(sceneId, spells, asks),
  });

  constructor(private readonly options: PlayerSessionOptions) {
    this.inbox = new PlayerSceneInbox({
      sendResync: (seq) => this.link?.send('control', encodeControl({ v: 1, type: 'scene-resync', seq })),
      onScene: (scene) => { this.options.onScene?.(scene); this.marks.scene(scene); },
      onLighting: (lighting, sceneId) => this.options.onLighting?.(lighting, sceneId),
      onCamera: (camera) => this.options.onCamera?.(camera),
      onPaused: (paused) => this.options.onSceneState?.(paused),
      onDiceLook: (look) => this.options.onDiceLook?.(look),
    });
  }

  /** Whether the scene shown is paused: the GM is on another scene, so moves are refused. */
  get paused(): boolean {
    return this.inbox.paused;
  }

  /** The presented scene as this player has it; null while the GM shows none. */
  get scene(): PlayerScene | null {
    return this.inbox.scene;
  }

  /** The GM's table proof from the latest admission; null before one or from a GM without a table. */
  get table(): TableProof | null {
    return this.tableProof;
  }

  /** The GM's latest camera; null before the first. */
  get camera(): SceneCamera | null {
    return this.inbox.camera;
  }

  /**
   * Sends one drop of a token for the scene this player has. False when it cannot go
   * (not admitted, no link, no scene), so the drag sends nothing. The GM checks it.
   */
  sendTokenMove(tokenId: string, x: number, y: number): boolean {
    const scene = this.inbox.scene;
    if (this.finished || this.state.status !== 'admitted' || !this.link || !scene) return false;
    this.link.send('control', encodeControl({ v: 1, type: 'token-move', sceneId: scene.sceneId, tokenId, x, y }));
    return true;
  }

  /**
   * Says where the player's pointer has a token of theirs while a drag lasts (`token-drag`): the GM follows
   * the drag live on its own map. False when it cannot go (not admitted, no link, no scene). The drop still
   * goes as `sendTokenMove`, which ends the follow.
   */
  sendTokenDrag(tokenId: string, x: number, y: number, phase: TokenDragWirePhase): boolean {
    const scene = this.inbox.scene;
    if (this.finished || this.state.status !== 'admitted' || !this.link || !scene) return false;
    this.link.send('control', encodeControl({ v: 1, type: 'token-drag', sceneId: scene.sceneId, tokenId, x, y, phase }));
    return true;
  }

  /** Asks the GM to roll; false when it cannot go (not admitted, no link). */
  sendDiceRoll(dice: DiceSelection, modifier: number, advantage?: AdvantageSide): boolean {
    if (this.finished || this.state.status !== 'admitted' || !this.link) return false;
    this.link.send('control', encodeControl({ v: 1, type: 'dice-roll', dice, modifier, ...(advantage ? { advantage } : {}) }));
    return true;
  }

  /** Sends a native `TableLog` action (`chat`, `chat-edit`, `chat-remove`, `react`, or `log-roll`) to the GM. */
  sendTableLogAction(action: Record<string, unknown>): boolean {
    if (this.finished || this.state.status !== 'admitted' || !this.link) return false;
    this.link.send('control', encodeControl({ v: 1, type: 'table-log-action', action }));
    return true;
  }

  /** Sends dice thrown on Tabletop's board; false when it cannot go (not admitted, no link, or a GM that takes none). */
  sendDiceResult(result: PhysicalRoll): boolean {
    if (this.finished || this.state.status !== 'admitted' || !this.link || !this.takesDiceResults) return false;
    const { rolls, modifier, label, sheet } = result;
    this.link.send('control', encodeControl({
      v: 1, type: 'dice-result', rolls, modifier, ...(label !== undefined ? { label } : {}), ...(sheet ? { sheet } : {}),
    }));
    return true;
  }

  /** Asks the GM to add a template on the scene the player has, remove one of their own or clear theirs; false when it cannot go. */
  sendTemplate(change: TemplateChange): boolean {
    const scene = this.inbox.scene;
    if (this.finished || this.state.status !== 'admitted' || !this.link || !scene) return false;
    this.link.send('control', encodeControl({ v: 1, type: 'map-template', sceneId: scene.sceneId, ...('add' in change ? { add: change.add } : 'remove' in change ? { remove: change.remove } : { clear: true as const }) }));
    return true;
  }

  /** The player picked their colour: the GM is told (it colours their laser, pings, templates and spells). */
  sendColor(color: string): boolean {
    if (this.finished || this.state.status !== 'admitted' || !this.link) return false;
    this.link.send('control', encodeControl({ v: 1, type: 'player-color', color }));
    return true;
  }

  /** Asks the GM to cast a spell on the scene the player has, take one of theirs off or clear theirs; false when it cannot go. */
  sendSpell(change: SpellChange): boolean {
    const scene = this.inbox.scene;
    if (this.finished || this.state.status !== 'admitted' || !this.link || !scene) return false;
    this.link.send('control', encodeControl({ v: 1, type: 'map-spell', sceneId: scene.sceneId, ...spellParts(change) }));
    return true;
  }

  /** Sends a ping at a world point of the scene the player has; false when it cannot go. */
  sendPing(x: number, y: number): boolean {
    const scene = this.inbox.scene;
    if (this.finished || this.state.status !== 'admitted' || !this.link || !scene) return false;
    this.link.send('control', encodeControl({ v: 1, type: 'map-ping', sceneId: scene.sceneId, x, y }));
    return true;
  }

  /** Asks the GM for the note of a readable pin of the scene the player has; false when it cannot go. */
  sendNoteRequest(pinId: string): boolean {
    const scene = this.inbox.scene;
    if (this.finished || this.state.status !== 'admitted' || !this.link || !scene) return false;
    this.link.send('control', encodeControl({ v: 1, type: 'note-request', sceneId: scene.sceneId, pinId }));
    return true;
  }

  /** Asks the GM to roll something on the player's own sheet, by where it is on it; false when it cannot go. */
  sendSheetRoll(tokenId: string, roll: SheetRollRef): boolean {
    if (this.finished || this.state.status !== 'admitted' || !this.link) return false;
    this.link.send('control', encodeControl({ v: 1, type: 'sheet-roll', tokenId, roll }));
    return true;
  }

  /** Sends new points of this player's laser for the scene they have; false when it cannot go. */
  sendLaser(points: readonly ScenePoint[], lifted: boolean, dt?: readonly number[], color?: string, size?: number): boolean {
    const scene = this.inbox.scene;
    if (this.finished || this.state.status !== 'admitted' || !this.link || !scene) return false;
    this.link.send('control', encodeControl({
      v: 1, type: 'laser', sceneId: scene.sceneId, points: [...points], lifted, ...(dt ? { dt: [...dt] } : {}), ...(color ? { color } : {}), ...(size !== undefined ? { size } : {}),
    }));
    return true;
  }

  /** Sends one of this player's tool calls for the scene they have, at its place in their run; false when it cannot go. */
  sendToolEvent(seq: number, ev: ToolEvent): boolean {
    const scene = this.inbox.scene;
    if (this.finished || this.state.status !== 'admitted' || !this.link || !scene) {
      console.info('[e2e-link] sendToolEvent REFUSED: finished', this.finished, 'status', this.state.status, 'link', !!this.link, 'scene', !!scene);
      return false;
    }
    this.link.send('control', encodeControl({ v: 1, type: 'tool-event', sceneId: scene.sceneId, seq, ev }));
    return true;
  }

  /** Asks the GM for someone's events after a number of their run; false when it cannot go. */
  sendToolResend(from: string, after: number): boolean {
    if (this.finished || this.state.status !== 'admitted' || !this.link) return false;
    this.link.send('control', encodeControl({ v: 1, type: 'tool-resend', from, after }));
    return true;
  }

  /**
   * This client can draw cutscenes: asks the GM to send (or stop sending) the revealed scenes of the run. Remembered, and
   * asked again on every admission (a reconnect's GM has forgotten it); false when it cannot go now.
   */
  sendCutsceneReady(on: boolean): boolean {
    this.cutsceneReady = on;
    if (this.finished || this.state.status !== 'admitted' || !this.link) return false;
    this.link.send('control', encodeControl({ v: 1, type: 'cutscene-ready', on }));
    return true;
  }

  /** The cutscene is over for this client (it ended, the link dropped, the GM left or the player did): the view is told once. */
  private endCutscene(): void {
    this.cutsceneExtras.clear();
    if (!this.cutsceneOn) return;
    this.cutsceneOn = false;
    this.options.onCutscene?.(null);
  }
  start(): void {
    if (this.started) return;
    this.started = true;
    this.update({ status: 'connecting' });
    void this.connect();
  }

  stop(): void {
    this.finished = true;
    if (this.retryTimer !== null) window.clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.inbox.dispose();
    this.marks.dispose();
    this.endCutscene();
    this.leaveAssets();
    this.link?.send('control', encodeControl({ v: 1, type: 'bye', reason: 'left' }));
    this.link?.close();
  }

  /**
   * The player asks to connect again at once (the page's Reconnect): the link in use, which may look open while carrying
   * nothing, is let go and a new one made now, without waiting for the next retry. False once the session has ended or
   * before the player was ever let in.
   */
  reconnect(): boolean {
    if (this.finished || !this.started || !this.wasAdmitted) return false;
    if (this.retryTimer !== null) window.clearTimeout(this.retryTimer);
    this.retryTimer = null;
    const old = this.link;
    this.link = null;
    this.endCutscene();
    if (old && this.assetLink === old) this.leaveAssets();
    old?.close();
    this.attempt = 0;
    this.droppedAt = Date.now();
    this.update({ status: 'connecting' });
    void this.connect();
    return true;
  }

  private async connect(): Promise<void> {
    let link: PeerLink;
    try {
      link = await this.options.transport.connect(this.options.hostId);
    } catch {
      this.dropped();
      return;
    }
    if (this.finished) {
      link.close();
      return;
    }
    this.link = link;
    link.onMessage((channel, data) => {
      if (channel === 'control') this.receive(link, data);
      else if (this.assetLink === link && !this.finished) {
        this.options.assets?.receive(data);
        this.options.share?.receive(data);
      }
    });
    link.onClose(() => {
      if (this.assetLink === link) this.leaveAssets();
      if (this.link === link) { this.link = null; this.endCutscene(); this.dropped(); }
    });
    link.send('control', encodeControl({
      v: 1, type: 'join', fusion: FUSION_PROTOCOL, name: this.options.name, playerKey: this.options.playerKey,
      client: { kind: this.options.clientKind ?? 'web', version: this.options.clientVersion },
      ...(this.options.device ? { device: this.options.device } : {}),
    }));
    if (!this.wasAdmitted && this.state.status === 'connecting') this.update({ status: 'waiting' });
  }

  private receive(link: PeerLink, data: unknown): void {
    if (this.finished || this.link !== link) return;
    const decoded = decodeControl(data);
    this.inbox.invalid(decoded);
    if (decoded.kind !== 'message') return;
    const message = decoded.message;
    if (this.inbox.receive(message)) return;
    switch (message.type) {
      case 'admitted':
        this.wasAdmitted = true;
        this.attempt = 0;
        // A new admission takes no thrown dice until the GM offers them again (it does right after).
        this.takesDiceResults = false;
        if (this.cutsceneReady) link.send('control', encodeControl({ v: 1, type: 'cutscene-ready', on: true }));
        this.tableProof = message.table ?? null;
        this.update({ status: 'admitted', playerId: message.playerId, title: message.session.title, reason: null });
        {
          const color = this.options.color?.() ?? null;
          if (color) link.send('control', encodeControl({ v: 1, type: 'player-color', color }));
          const cachedKeys = loadTokenKeys(this.options.hostId);
          if (cachedKeys.length > 0) link.send('control', encodeControl({ v: 1, type: 'token-claim', keys: cachedKeys }));
        }
        if (this.assetLink !== link) {
          // A repeated admission on the same link must not start the handler over.
          this.assetLink = link;
          this.options.assets?.connected((data) => link.send('assets', data));
          this.options.share?.connected(channelPort(link, 'assets'));
        }
        break;
      case 'denied':
        this.finish('denied', message.reason);
        link.close();
        break;
      case 'presence':
        this.update({ players: message.players });
        break;
      case 'ping':
        link.send('control', encodeControl({ v: 1, type: 'pong', t: message.t }));
        break;
      case 'bye':
        // A newer tab of this player took over, or the GM ended the session.
        this.finish('lost', message.reason === 'replaced' ? 'replaced' : 'ended');
        link.close();
        break;
      case 'token-control':
        this.setControlled(message.tokenIds, message.sightIds ?? message.tokenIds, message.permissions);
        break;
      case 'token-keys':
        saveTokenKeys(this.options.hostId, message.keys);
        break;
      case 'token-move-refused':
        this.options.onMoveRefused?.(message.tokenId, message.reason);
        break;
      case 'dice-log':
        this.options.onDiceLog?.(message.entries, message.replay);
        break;
      case 'table-log':
        this.options.onTableLog?.(message.payload);
        break;
      case 'token-sheets':
        this.options.onSheets?.(message.entries);
        break;
      case 'spell-asks':
        this.marks.asks(message.sceneId, joinAsks(message.asks, message.askWords, message.askRules));
        break;
      case 'spell-flash':
        this.marks.flash(message.sceneId, message.cast);
        break;
      case 'map-refused':
        // Said as a refused move is, with the reason's own words: Atlas is on another map, a limit, a full level.
        this.options.onMoveRefused?.('', message.reason);
        break;
      case 'pin-note':
        this.options.onPinNote?.({ sceneId: message.sceneId, pinId: message.pinId, note: message.note });
        break;
      case 'map-ping':
        // Only the GM's relays carry `from` and a colour.
        if (message.from !== undefined && message.color !== undefined) {
          this.options.onPing?.({ from: message.from, sceneId: message.sceneId, x: message.x, y: message.y, color: message.color });
        }
        break;
      case 'board-offer':
        // Offered on every admission: a GM hosting anew counts its board from 1 again.
        this.board = null;
        this.takesDiceResults = message.diceResults === true;
        this.options.onBoardOffer?.(message.available, message.diceResults === true ? { rules: message.diceRules ?? null } : undefined);
        break;
      case 'board-extras':
        this.boardPart(message.seq, message.part, message.parts, message.extras);
        break;
      case 'board-camera':
        this.options.onBoardCamera?.(message.camera);
        break;
      case 'cutscene':
        if (message.cutscene === null) this.endCutscene();
        else {
          this.cutsceneOn = true;
          this.options.onCutscene?.(message.cutscene);
        }
        break;
      case 'cutscene-scene':
        this.options.onCutsceneScene?.(message.runId, message.key, message.scene);
        break;
      case 'cutscene-extras': {
        const whole = this.cutsceneExtras.part(message.runId, message.key, message.seq, message.part, message.parts, message.extras);
        if (whole) this.options.onCutsceneExtras?.(message.runId, message.key, whole);
        break;
      }
      case 'cutscene-camera':
        this.options.onCutsceneCamera?.(message.runId, { eye: message.eye, target: message.target });
        break;
      case 'laser':
        // Only the GM's relays carry `from`.
        if (message.from !== undefined) {
          this.options.onLaser?.({
            from: message.from, sceneId: message.sceneId, points: message.points, lifted: message.lifted,
            ...(message.dt ? { dt: message.dt } : {}), ...(message.color ? { color: message.color } : {}), ...(message.size !== undefined ? { size: message.size } : {}),
          });
        }
        break;
      case 'tool-event':
        // Only the GM's relays carry `from`.
        if (message.from !== undefined) {
          this.options.onToolEvent?.({
            from: message.from, sceneId: message.sceneId, seq: message.seq, ev: message.ev,
            ...(message.color ? { color: message.color } : {}),
            ...(message.tier ? { tier: message.tier } : {}),
          });
        }
        break;
      case 'tool-restatement':
        this.options.onToolRestatement?.();
        break;
      default:
        break;
    }
  }

  /** Tells the GM where this phone's camera is in augmented reality over the scene the player has (null: not tracking); false when it cannot go. */
  sendArView(pose: ArPose | null): boolean {
    const scene = this.inbox.scene;
    if (this.finished || this.state.status !== 'admitted' || !this.link || !scene) return false;
    this.link.send('control', encodeControl({ v: 1, type: 'ar-view', sceneId: scene.sceneId, pose }));
    return true;
  }

  /** Sends the GM this phone's survey of the table's marker sheets, for the scene the player has; false when it cannot go. */
  sendArSurvey(survey: ArSurvey): boolean {
    const scene = this.inbox.scene;
    if (this.finished || this.state.status !== 'admitted' || !this.link || !scene) return false;
    this.link.send('control', encodeControl({ v: 1, type: 'ar-survey', sceneId: scene.sceneId, survey }));
    return true;
  }

  /** Asks the GM to send (or stop sending) the board extras of this player's scene; false while not admitted. */
  sendBoardRequest(on: boolean): boolean {
    if (this.finished || this.state.status !== 'admitted' || !this.link) return false;
    this.link.send('control', encodeControl({ v: 1, type: 'board-request', on }));
    return true;
  }

  /** The parts of the newest board seen; an older seq's parts are dropped. */
  private board: { seq: number; parts: Array<BoardExtras | null | undefined> } | null = null;

  private boardPart(seq: number, part: number, parts: number, extras: BoardExtras | null): void {
    if (this.board && seq < this.board.seq) return;
    if (!this.board || seq > this.board.seq) this.board = { seq, parts: new Array<BoardExtras | null | undefined>(parts).fill(undefined) };
    if (this.board.parts.length !== parts || part >= parts) return;
    this.board.parts[part] = extras;
    if (this.board.parts.some((entry) => entry === undefined)) return;
    const [first, ...rest] = this.board.parts as Array<BoardExtras | null>;
    const whole = first ? mergeBoardExtras(first, rest.filter((next): next is BoardExtras => next !== null)) : null;
    this.options.onBoardExtras?.(whole);
  }

  /** The link closed or could not be made: retry if we were in (or are resuming), else stop. */
  private dropped(): void {
    if (this.finished) return;
    if (!this.wasAdmitted && !this.options.resume) {
      this.finish('lost', 'unreachable');
      return;
    }
    if (this.attempt === 0) this.droppedAt = Date.now();
    if (Date.now() - this.droppedAt >= (this.options.resume ? RESUME_GIVE_UP_MS : RECONNECT_GIVE_UP_MS)) {
      this.finish('lost', 'connection-lost');
      return;
    }
    const delay = RECONNECT_DELAYS_MS[Math.min(this.attempt, RECONNECT_DELAYS_MS.length - 1)]!;
    this.attempt++;
    this.update({ status: 'connecting' });
    this.retryTimer = window.setTimeout(() => void this.connect(), delay);
  }

  private finish(status: 'denied' | 'lost', reason: string): void {
    this.finished = true;
    if (this.retryTimer !== null) window.clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.inbox.dispose();
    this.marks.dispose();
    this.endCutscene();
    this.leaveAssets();
    this.setControlled([]);
    this.update({ status, reason });
  }

  private leaveAssets(): void {
    if (!this.assetLink) return;
    this.assetLink = null;
    this.options.assets?.disconnected();
    this.options.share?.disconnected();
  }

  /** Sends a player-initiated edit to a token with `edit` permission on the active scene. */
  sendTokenEdit(tokenId: string, changes: Extract<ControlMessage, { type: 'token-edit' }>['changes']): boolean {
    const sceneId = this.inbox.scene?.sceneId;
    if (!this.link || this.state.status !== 'admitted' || !sceneId || this.paused) return false;
    this.link.send('control', encodeControl({ v: 1, type: 'token-edit', sceneId, tokenId, changes }));
    return true;
  }

  /** Keeps the GM's list; an empty list after an empty one tells nobody. */
  private setControlled(
    tokenIds: readonly string[],
    sightIds: readonly string[] = tokenIds,
    permissions: Readonly<Record<string, number>> = {},
  ): void {
    const sameMove = tokenIds.length === this.controlled.length && tokenIds.every((id, i) => id === this.controlled[i]);
    const sameSight = sightIds.length === this.sightIds.length && sightIds.every((id, i) => id === this.sightIds[i]);
    const keysA = Object.keys(this.permissions);
    const keysB = Object.keys(permissions);
    const samePerms = keysA.length === keysB.length && keysB.every((k) => this.permissions[k] === permissions[k]);
    if (sameMove && sameSight && samePerms) return;
    this.controlled = tokenIds;
    this.sightIds = sightIds;
    this.permissions = permissions;
    this.options.onControl?.(tokenIds, sightIds, permissions);
  }

  private update(partial: Partial<PlayerSessionState>): void {
    this.state = { ...this.state, ...partial };
    this.options.onChange(this.state);
  }
}

/** A spell change as `map-spell` carries it. */
function spellParts(change: SpellChange): { add: MapSpell['spell']; request?: string; rules?: SpellRules; name?: string; about?: SpellAbout } | { remove: string } | { clear: true } | { decline: string } {
  if ('add' in change) {
    return {
      add: change.add, ...(change.request !== undefined ? { request: change.request } : {}), ...(change.rules !== undefined && isSpellRules(change.rules) ? { rules: change.rules } : {}),
      ...(isCastName(change.name) ? { name: change.name } : {}), ...(change.about !== undefined && isSpellAbout(change.about) ? { about: change.about } : {}),
    };
  }
  if ('remove' in change) return { remove: change.remove };
  if ('decline' in change) return { decline: change.decline };
  return { clear: true };
}
