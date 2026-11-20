/**
 * Measurements and drag rulers in an online session, per scene (the laser's ruling, P6, again). A
 * player's `measure` or `drag-ruler` is accepted only for the scene the sender has, goes to the
 * other players of that scene with `from`, the sender's session id (anything the player put there
 * is ignored), and their colour, and shows in the GM's view while it shows that scene. The GM's
 * own measurements and drag ruler in that view go to the shown scene's players only, from `gm`.
 * A sender's measurements a message carries whole: what they show now replaces what they showed
 * before, so a reader keeps nothing of a sender who stops sending but their last word. More than
 * 20 messages a second from one player are dropped, and nothing is stored.
 */
import type { Disposer, MeasuresApi, ViewId } from '@atlas-vtt/api-types';
import type { SessionHandler, SessionPlayer } from '../GmSession';
import type { ControlMessage } from '../protocol';
import { RateLimit } from '../rateLimit';
import type { SceneSession } from '../scene/sceneSources';
import type { SlotProjection } from '../scene/slotViews';
import { GM_LASER_ID, laserColor } from './laserColors';
import { MEASURE_LIMITS } from './marksMessages';
import { isLaserColor } from './toolMessages';
import type { WireDrag, WireMeasure } from './marksMessages';
import { MeasureBatcher } from './MeasureBatcher';

export interface MarksRelayOptions {
  session: SceneSession;
  /** A player's colour (their pick); their place's without it. */
  colorOf?(playerId: string): string;
  /** Each player's scene, and the one the GM's view shows: marks of any other are dropped. */
  projection: Pick<SlotProjection, 'slotOf' | 'audience' | 'shownSlot' | 'shownSnapshot' | 'onSlotChange'>;
  /** The GM's own marks heard in its view, and other people's shown in it (`MeasuresApi`). */
  measures: Pick<MeasuresApi, 'onLocal' | 'show' | 'onLocalDrag' | 'showDrags'>;
  /** The GM's colour in Atlas, read for every message so a change applies from the next one. */
  gmColor?: () => string;
}

/** The GM's marks on one scene: heard in its view, batched for its players only. */
interface GmMarks {
  sceneId: string;
  viewId: ViewId;
  measures: MeasureBatcher;
  stop: Disposer;
}

/** One sender's measurements as they last stood, and the scene they stand on. */
interface SenderMeasures {
  sceneId: string;
  live: WireMeasure | null;
  kept: WireMeasure[];
  span?: number;
}

/** One sender's drag as it last stood, and the scene it stands on. */
interface SenderDrag {
  sceneId: string;
  drag: WireDrag;
}

export class MarksRelay implements SessionHandler {
  private readonly limit = new RateLimit(MEASURE_LIMITS.perSecond);
  private readonly stops: Array<() => void> = [];
  /** The GM's marks on the scene the GM's view shows. */
  private gm: GmMarks | null = null;
  /** Each player's measurements as they last stood, by session id. */
  private readonly measuresOf = new Map<string, SenderMeasures>();
  /** Each player's drag as it last stood, by session id; gone when their drag is done. */
  private readonly dragsOf = new Map<string, SenderDrag>();

  constructor(private readonly options: MarksRelayOptions) {}

  start(): void {
    if (this.stops.length > 0) return;
    this.stops.push(this.options.session.use(this), this.options.projection.onSlotChange(() => this.follow()));
    this.follow();
  }

  stop(): void {
    this.unfollow();
    this.stops.splice(0).forEach((stop) => stop());
  }

  onMessage(player: SessionPlayer, message: ControlMessage): void {
    if (message.type === 'measure') this.onMeasures(player, message);
    else if (message.type === 'drag-ruler') this.onDrag(player, message);
  }

  private onMeasures(player: SessionPlayer, message: Extract<ControlMessage, { type: 'measure' }>): void {
    const { playerId } = player;
    if (!this.limit.allow(playerId, Date.now())) return;
    const slot = this.options.projection.slotOf(playerId);
    if (!slot?.lastSent || message.sceneId !== slot.sceneId) return;
    // Field by field: a player's are their measurements alone, none of what only the GM keeps.
    this.measuresOf.set(playerId, {
      sceneId: slot.sceneId,
      live: plainMeasure(message.live),
      kept: message.kept.slice(0, MEASURE_LIMITS.kept).flatMap((measure) => { const plain = plainMeasure(measure); return plain ? [plain] : []; }),
      ...(message.span !== undefined ? { span: message.span } : {}),
    });
    this.relayMeasures(playerId, slot.sceneId, slot.tab.viewId);
  }

  private onDrag(player: SessionPlayer, message: Extract<ControlMessage, { type: 'drag-ruler' }>): void {
    const { playerId } = player;
    if (!this.limit.allow(playerId, Date.now())) return;
    const slot = this.options.projection.slotOf(playerId);
    if (!slot?.lastSent || message.sceneId !== slot.sceneId) return;
    // Field by field: a page may add keys to its drag. An empty path says the drag is done.
    const told: WireDrag = { key: message.drag.key, path: message.drag.path.map(({ x, y }) => ({ x, y })), cells: message.drag.cells, snaps: message.drag.snaps };
    if (told.path.length === 0) this.dragsOf.delete(playerId);
    else this.dragsOf.set(playerId, { sceneId: slot.sceneId, drag: told });
    this.relayDrags(playerId, told, slot.sceneId, slot.tab.viewId);
  }

  onGone(player: SessionPlayer): void {
    this.letGo(player.playerId);
  }

  /** The session's players changed: a removed player's marks go, and so does their rate window. */
  playersChanged(players: readonly SessionPlayer[]): void {
    const known = new Set(players.map((player) => player.playerId));
    this.limit.retain(known);
    for (const playerId of [...this.measuresOf.keys()]) if (!known.has(playerId)) this.letGo(playerId);
  }

  /** A player gone: their last word is told empty once, so every reader lets go of their marks. */
  private letGo(playerId: string): void {
    const measures = this.measuresOf.get(playerId);
    if (measures) {
      this.measuresOf.delete(playerId);
      for (const target of this.options.projection.audience(measures.sceneId)) {
        if (target === playerId) continue;
        this.options.session.send(target, { v: 1, type: 'measure', sceneId: measures.sceneId, live: null, kept: [], from: playerId });
      }
      this.feedMeasures(measures.sceneId);
    }
    const drag = this.dragsOf.get(playerId);
    if (drag) {
      this.dragsOf.delete(playerId);
      this.relayDrags(playerId, { key: drag.drag.key, path: [], cells: drag.drag.cells, snaps: drag.drag.snaps }, drag.sceneId, null);
    }
  }

  /** Hears the GM's own measurements and drag ruler in the view of the scene it shows, once its players have it. */
  private follow(): void {
    const shown = this.options.projection.shownSlot();
    const target = shown?.lastSent ? shown : null;
    if (target && target.sceneId === this.gm?.sceneId) return;
    this.unfollow();
    if (!target) return;
    const batcher = new MeasureBatcher((measures, span) => this.gmMeasures(target.sceneId, measures, span));
    const stopMeasures = this.options.measures.onLocal(target.tab.viewId, (measures) => batcher.give(measures));
    const stopDrags = this.options.measures.onLocalDrag(target.tab.viewId, (drag) => this.gmDrag(target.sceneId, drag));
    this.gm = { sceneId: target.sceneId, viewId: target.tab.viewId, measures: batcher, stop: () => { stopMeasures(); stopDrags(); } };
  }

  private unfollow(): void {
    const gm = this.gm;
    if (!gm) return;
    this.gm = null;
    gm.stop();
    gm.measures.dispose();
    // The GM's measurements of the scene it leaves are let go there.
    for (const playerId of this.options.projection.audience(gm.sceneId)) {
      this.options.session.send(playerId, { v: 1, type: 'measure', sceneId: gm.sceneId, live: null, kept: [], from: GM_LASER_ID });
    }
  }

  private gmMeasures(sceneId: string, measures: { live: WireMeasure | null; kept: readonly WireMeasure[] }, span?: number): void {
    if (this.options.projection.shownSnapshot(sceneId) === null) return;
    const color = this.gmColor(this.order());
    for (const playerId of this.options.projection.audience(sceneId)) {
      this.options.session.send(playerId, { v: 1, type: 'measure', sceneId, live: measures.live, kept: measures.kept, ...(span !== undefined ? { span } : {}), from: GM_LASER_ID, color });
    }
  }

  private gmDrag(sceneId: string, drag: WireDrag | null): void {
    if (this.options.projection.shownSnapshot(sceneId) === null) return;
    const told: WireDrag = drag ?? { key: '', path: [], cells: 1, snaps: true };
    for (const playerId of this.options.projection.audience(sceneId)) {
      this.options.session.send(playerId, { v: 1, type: 'drag-ruler', sceneId, drag: told, from: GM_LASER_ID });
    }
  }

  /** The GM's colour from Atlas's settings; a player's from their pick or else their place in the session. */
  private gmColor(order: readonly string[]): string {
    const own = this.options.gmColor?.();
    return isLaserColor(own) ? own : laserColor(GM_LASER_ID, order);
  }

  private order(): readonly string[] {
    return this.options.session.getPlayers().filter((player) => player.status !== 'pending').map((player) => player.playerId);
  }

  /** A player's measurements to the other players of their scene, and into the GM's view while it shows the scene. */
  private relayMeasures(from: string, sceneId: string, viewId: ViewId | null): void {
    const told = this.measuresOf.get(from);
    if (!told) return;
    const color = this.options.colorOf?.(from) ?? laserColor(from, this.order());
    for (const playerId of this.options.projection.audience(sceneId)) {
      if (playerId === from) continue;
      this.options.session.send(playerId, {
        v: 1, type: 'measure', sceneId, live: told.live, kept: told.kept, ...(told.span !== undefined ? { span: told.span } : {}), from, color,
      });
    }
    if (viewId === null || this.options.projection.shownSnapshot(sceneId) === null) return;
    this.feedMeasures(sceneId, viewId);
  }

  /** A player's drag to the other players of their scene, and into the GM's view while it shows the scene. */
  private relayDrags(from: string, drag: WireDrag, sceneId: string, viewId: ViewId | null): void {
    for (const playerId of this.options.projection.audience(sceneId)) {
      if (playerId === from) continue;
      this.options.session.send(playerId, { v: 1, type: 'drag-ruler', sceneId, drag, from });
    }
    if (viewId === null || this.options.projection.shownSnapshot(sceneId) === null) return;
    this.feedDrags(sceneId, viewId);
  }

  /** The GM's view shows every sender's measurements of the scene it shows; a sender missing from them has none. */
  private feedMeasures(sceneId: string, viewId?: ViewId): void {
    const target = viewId ?? this.gm?.viewId;
    if (!target) return;
    const told = [...this.measuresOf.entries()]
      .filter(([, entry]) => entry.sceneId === sceneId)
      .map(([who, entry]) => ({
        who, color: this.options.colorOf?.(who) ?? laserColor(who, this.order()),
        ...(entry.span !== undefined ? { span: entry.span } : {}), live: entry.live, kept: entry.kept,
      }));
    try {
      this.options.measures.show(target, told);
    } catch (error) {
      console.error('[Atlas VTT Connect] Measurements could not be shown:', error);
    }
  }

  /** The GM's view shows every sender's drag ruler of the scene it shows; a sender missing from them has none. */
  private feedDrags(sceneId: string, viewId?: ViewId): void {
    const target = viewId ?? this.gm?.viewId;
    if (!target) return;
    const drags = [...this.dragsOf.values()].filter((entry) => entry.sceneId === sceneId).map((entry) => entry.drag);
    try {
      this.options.measures.showDrags(target, drags);
    } catch (error) {
      console.error('[Atlas VTT Connect] Drag rulers could not be shown:', error);
    }
  }
}

/** A measurement a player sent, of what only a player may say: none of what only the GM keeps. */
function plainMeasure(measure: WireMeasure | null | undefined): WireMeasure | null {
  if (!measure) return null;
  return { shape: measure.shape, pts: [...measure.pts], ...(measure.width !== undefined ? { width: measure.width } : {}), ...(measure.free === true ? { free: true } : {}) };
}
