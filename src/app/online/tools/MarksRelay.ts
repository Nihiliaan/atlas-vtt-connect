/**
 * Tool-call events in an online session, per scene (the laser's ruling, P6, again). A player's
 * `tool-event` is accepted only for the scene the sender has, only at the next number of that
 * sender's run (a stale one is dropped), and goes to the other players of that scene with `from`,
 * the sender's session id (anything the player put there is ignored), and their colour — and into
 * the GM's view while it shows that scene. The GM's own tool calls, heard where Atlas makes them,
 * go out from `gm` the same way. Each sender's recent events are kept in a window, so a reader
 * whose run broke asks (`tool-resend`) and is served from it; one whose break reaches past the
 * window is told (`tool-restatement`) to say its tool calls as they stand now. A player gone has
 * their everything told gone. More than 60 messages a second from one player are dropped, and
 * nothing outlives the session.
 */
import type { Disposer, MeasuresApi, ViewId } from '@atlas-vtt/api-types';
import type { SessionHandler, SessionPlayer } from '../GmSession';
import type { ControlMessage } from '../protocol';
import { RateLimit } from '../rateLimit';
import type { SceneSession } from '../scene/sceneSources';
import type { SlotProjection } from '../scene/slotViews';
import { GM_LASER_ID, laserColor } from './laserColors';
import { MARK_LIMITS } from './marksMessages';
import type { ToolEvent } from './marksMessages';
import { isLaserColor } from './toolMessages';

export interface MarksRelayOptions {
  session: SceneSession;
  /** A player's colour (their pick); their place's without it. */
  colorOf?(playerId: string): string;
  /** Each player's scene, and the one the GM's view shows: events of any other are dropped. */
  projection: Pick<SlotProjection, 'slotOf' | 'audience' | 'shownSlot' | 'shownSnapshot' | 'onSlotChange'>;
  /** The GM's own tool calls heard in its view, and other people's put into it (`MeasuresApi`). */
  measures: Pick<MeasuresApi, 'onLocal' | 'apply' | 'interrupt' | 'create' | 'removeById' | 'createDrawing' | 'createText' | 'updateAnnotations' | 'removeAnnotations' | 'updateById' | 'idOfContent' | 'setAudience'>;
  /** The GM's colour in Atlas, read for every message so a change applies from the next one. */
  gmColor?: () => string;
}

/** One sender's run: the last number told, and the recent events, oldest first. */
interface SenderRun {
  sceneId: string;
  lastSeq: number;
  cache: Array<{ seq: number; ev: ToolEvent }>;
}

export class MarksRelay implements SessionHandler {
  private readonly limit = new RateLimit(60);
  private readonly stops: Array<() => void> = [];
  /** The GM's tool calls on the scene the GM's view shows. */
  private gm: { sceneId: string; viewId: ViewId; stop: Disposer } | null = null;
  /** Each player's run of numbers, by session id. */
  private readonly runs = new Map<string, SenderRun>();
  /** Each player's kept measurement as a scene fact here, by their run's series (`player:series` to the fact's id). */
  private readonly booked = new Map<string, string>();
  /** The GM's own run of numbers. */
  private gmSeq = 0;
  private readonly gmCache: Array<{ seq: number; ev: ToolEvent }> = [];

  constructor(private readonly options: MarksRelayOptions) {}

  start(): void {
    if (this.stops.length > 0) return;
    this.stops.push(this.options.session.use(this), this.options.projection.onSlotChange(() => this.follow()));
    console.info('[e2e-relay] marks part started');
    this.follow();
  }

  stop(): void {
    this.unfollow();
    this.stops.splice(0).forEach((stop) => stop());
  }

  onMessage(player: SessionPlayer, message: ControlMessage): void {
    if (message.type === 'tool-event') this.onEvent(player, message);
    else if (message.type === 'tool-resend') this.onResend(player, message);
  }

  private onEvent(player: SessionPlayer, message: Extract<ControlMessage, { type: 'tool-event' }>): void {
    console.info('[e2e-relay] onEvent from', player.playerId, 'tool' in message.ev ? message.ev.tool : '(all)', message.ev.action, 'seq', message.seq);
    const { playerId } = player;
    if (!this.limit.allow(playerId, Date.now())) return;
    const slot = this.options.projection.slotOf(playerId);
    if (!slot?.lastSent || message.sceneId !== slot.sceneId) { console.info('[e2e-relay] onEvent: dropped (no slot/scene mismatch)'); return; }
    const run = this.runOf(playerId, slot.sceneId);
    // The next number of the sender's run, or nothing: a stale one is a replay or a late straggler.
    if (message.seq <= run.lastSeq) return;
    run.lastSeq = message.seq;
    // Field by field: a page may add keys to its event.
    const ev = JSON.parse(JSON.stringify(message.ev)) as ToolEvent;
    run.cache.push({ seq: message.seq, ev });
    if (run.cache.length > MARK_LIMITS.cachePerSender) run.cache.shift();
    const color = this.colorOf(playerId);
    // A player's keep and remove are requests to this scene: the entity is made here (by its
    // maker), and the GM's own tool calls broadcast it to everyone - the player's side never
    // makes the entity, and the relay need not pass the request on.
    if (ev.action === 'clear') return;
    if (ev.tool === 'measure' && ev.action === 'keep') {
      const key = `${playerId}:${ev.series}`;
      // v4: global entity id — a keep re-told under a booked series updates the same entity.
      const known = this.booked.get(key);
      if (known !== undefined) {
        this.options.measures.updateById?.(slot.tab.viewId, known, ev.measure, color);
        return;
      }
      // A reload of Atlas renumbers the sender's series: the same measurement, found by its maker
      // and content, is updated rather than made twice.
      const rematch = this.options.measures.idOfContent?.(slot.tab.viewId, playerId, ev.measure.shape, ev.measure.pts) ?? null;
      if (rematch !== null) {
        this.booked.set(key, rematch);
        this.options.measures.updateById?.(slot.tab.viewId, rematch, ev.measure, color);
        return;
      }
      const id = this.options.measures.create(slot.tab.viewId, playerId, ev.measure, color);
      if (id !== null) this.booked.set(key, id);
      return;
    }
    if (ev.tool === 'measure' && ev.action === 'remove') {
      const key = `${playerId}:${ev.series}`;
      const id = this.booked.get(key) ?? ev.id;
      if (id !== undefined) {
        this.booked.delete(key);
        this.options.measures.removeById(slot.tab.viewId, id);
      }
      return;
    }
    if (ev.tool === 'draw' && ev.action === 'keep') {
      const id = this.options.measures.createDrawing?.(slot.tab.viewId, playerId, ev.drawing) ?? null;
      if (id !== null) this.booked.set(`${playerId}:${ev.series}`, id);
      return;
    }
    if (ev.tool === 'draw' && ev.action === 'keep-text') {
      this.options.measures.createText?.(slot.tab.viewId, playerId, ev.text);
      return;
    }
    if (ev.tool === 'draw' && ev.action === 'update') {
      this.options.measures.updateAnnotations?.(slot.tab.viewId, playerId, ev.ids, ev.changes, ev.places);
      return;
    }
    if (ev.tool === 'draw' && ev.action === 'remove') {
      this.options.measures.removeAnnotations?.(slot.tab.viewId, playerId, ev.ids);
      return;
    }
    for (const target of this.options.projection.audience(slot.sceneId)) {
      if (target === playerId) continue;
      this.options.session.send(target, { v: 1, type: 'tool-event', sceneId: slot.sceneId, seq: message.seq, ev, from: playerId, color });
    }
    if (this.options.projection.shownSnapshot(slot.sceneId) !== null) {
      try {
        this.options.measures.apply(slot.tab.viewId, playerId, color, ev);
      } catch (error) {
        console.error('[Atlas VTT Connect] A tool event could not be shown:', error);
      }
    }
  }

  /** A reader's run broke: serve what the window still has; past it, ask the sender to restate. */
  private onResend(player: SessionPlayer, message: Extract<ControlMessage, { type: 'tool-resend' }>): void {
    const slot = this.options.projection.slotOf(player.playerId);
    if (!slot?.lastSent) return;
    const target = message.from;
    if (target === GM_LASER_ID) {
      const first = this.gmCache.some(({ seq }) => seq === message.after + 1);
      this.serve(this.gmCache, target, message.after, player.playerId, slot.sceneId);
      // The window does not hold the first missing event: the sender says its calls as they stand now.
      if (!first) this.options.session.send(player.playerId, { v: 1, type: 'tool-restatement', after: message.after });
      return;
    }
    const run = this.runs.get(target);
    if (run === undefined || run.sceneId !== slot.sceneId) return;
    const first = run.cache.some(({ seq }) => seq === message.after + 1);
    this.serve(run.cache, target, message.after, player.playerId, slot.sceneId);
    if (!first) {
      // The window does not hold the first missing event: the sender says its calls as they stand now.
      this.options.session.send(target, { v: 1, type: 'tool-restatement', after: message.after });
    }
  }

  /** The window's events after `after`, to the one that asked, in their sender's colour — each
   * stamped with what that reader may do with a keep (v4), and a hidden one told gone instead. */
  private serve(cache: Array<{ seq: number; ev: ToolEvent }>, from: string, after: number, to: string, sceneId: string): void {
    const color = from === GM_LASER_ID ? this.gmColor(this.order()) : this.colorOf(from);
    for (const { seq, ev } of cache) {
      if (seq <= after) continue;
      const keep = 'tool' in ev && ev.tool === 'measure' && ev.action === 'keep' ? ev : null;
      if (keep) {
        const tier = this.tierOf(keep.measure.by ?? from, keep.measure.grants, to);
        if (tier === 'hidden') { this.tellHiddenGone(to, sceneId, seq, keep, from); continue; }
        this.options.session.send(to, { v: 1, type: 'tool-event', sceneId, seq, ev: keep, from, color, tier });
        continue;
      }
      this.options.session.send(to, { v: 1, type: 'tool-event', sceneId, seq, ev, from, color });
    }
  }

  onGone(player: SessionPlayer): void {
    this.letGo(player.playerId);
  }

  /** The session's players changed: a removed player's marks go, their rate window with them, and
   * the permission editor's audience is told who is at the table (v4). */
  playersChanged(players: readonly SessionPlayer[]): void {
    const known = new Set(players.map((player) => player.playerId));
    this.limit.retain(known);
    for (const playerId of [...this.runs.keys()]) if (!known.has(playerId)) this.letGo(playerId);
    const shown = this.options.projection.shownSlot();
    if (shown?.lastSent) this.pushAudience(shown.tab.viewId, players);
  }

  private pushAudience(viewId: ViewId, players: readonly SessionPlayer[] = this.options.session.getPlayers()): void {
    try {
      const seated = players.filter((player) => player.status !== 'pending');
      this.options.measures.setAudience?.(viewId, seated.map((player) => ({ id: player.playerId, name: player.name })));
    } catch (error) {
      console.error('[Atlas VTT Connect] The permission audience could not be set:', error);
    }
  }

  /** A player gone: their everything is told gone once, so every reader lets go of it. */
  private letGo(playerId: string): void {
    const run = this.runs.get(playerId);
    if (run === undefined) return;
    this.runs.delete(playerId);
    for (const key of [...this.booked.keys()]) if (key.startsWith(`${playerId}:`)) this.booked.delete(key);
    const ev: ToolEvent = { action: 'clear' };
    for (const target of this.options.projection.audience(run.sceneId)) {
      if (target === playerId) continue;
      this.options.session.send(target, { v: 1, type: 'tool-event', sceneId: run.sceneId, seq: run.lastSeq + 1, ev, from: playerId });
    }
    const shown = this.options.projection.shownSlot();
    if (shown?.lastSent !== undefined && shown.sceneId === run.sceneId && this.options.projection.shownSnapshot(run.sceneId) !== null) {
      try {
        this.options.measures.apply(shown.tab.viewId, playerId, undefined, ev);
      } catch (error) {
        console.error('[Atlas VTT Connect] Marks could not be let go:', error);
      }
    }
  }

  /** Hears the GM's own tool calls in the view of the scene it shows, once its players have it. */
  private follow(): void {
    const shown = this.options.projection.shownSlot();
    const target = shown?.lastSent ? shown : null;
    console.info('[e2e-relay] follow: shownLastSent', shown?.lastSent ? 'yes' : 'no', 'target', target?.sceneId ?? null, 'targetView', target?.tab?.viewId ?? null);
    if (target && target.sceneId === this.gm?.sceneId) return;
    this.unfollow();
    if (!target) return;
    const stop = this.options.measures.onLocal(target.tab.viewId, (ev) => this.gmEvent(target.sceneId, ev));
    this.gm = { sceneId: target.sceneId, viewId: target.tab.viewId, stop };
    this.pushAudience(target.tab.viewId);
  }

  private unfollow(): void {
    const gm = this.gm;
    if (!gm) return;
    this.gm = null;
    gm.stop();
    try {
      this.options.measures.setAudience?.(gm.viewId, []);
    } catch {
      // View may already be closing.
    }
  }

  private gmEvent(sceneId: string, ev: ToolEvent): void {
    console.info('[e2e-relay] gmEvent', ev.action, 'scene', sceneId);
    if (this.options.projection.shownSnapshot(sceneId) === null) { console.info('[e2e-relay] gmEvent: no shown snapshot, dropped'); return; }
    const seq = ++this.gmSeq;
    this.gmCache.push({ seq, ev });
    if (this.gmCache.length > MARK_LIMITS.cachePerSender) this.gmCache.shift();
    const color = this.gmColor(this.order());
    // v4: the maker of a GM-kept measurement may be a player (their keep became a scene fact) —
    // their own echo is theirs to edit, and a grant may hide or write the entity per reader.
    const keep = 'tool' in ev && ev.tool === 'measure' && ev.action === 'keep' ? ev : null;
    for (const playerId of this.options.projection.audience(sceneId)) {
      if (keep) {
        const tier = this.tierOf(keep.measure.by ?? GM_LASER_ID, keep.measure.grants, playerId);
        if (tier === 'hidden') { this.tellHiddenGone(playerId, sceneId, seq, keep, GM_LASER_ID); continue; }
        this.options.session.send(playerId, { v: 1, type: 'tool-event', sceneId, seq, ev: keep, from: GM_LASER_ID, color, tier });
        continue;
      }
      this.options.session.send(playerId, { v: 1, type: 'tool-event', sceneId, seq, ev, from: GM_LASER_ID, color });
    }
  }

  /** What `target` may do with a measurement its maker and grant table speak of (v4). */
  private tierOf(maker: string, grants: Readonly<Record<string, 'hidden' | 'visible' | 'write' | 'owner'>> | undefined, target: string): 'owner' | 'write' | 'visible' | 'hidden' {
    const told = grants?.[target];
    if (told === 'hidden' || told === 'visible' || told === 'write' || told === 'owner') return told;
    return target === maker ? 'owner' : 'visible';
  }

  /** A grant that hides a measurement tells the reader it is gone: their mirror is let go (harmless
   * where none was told), and nothing further is sent until a grant shows it again. */
  private tellHiddenGone(target: string, sceneId: string, seq: number, ev: ToolEvent & { tool: 'measure' }, from: string): void {
    if (ev.action !== 'keep' && ev.action !== 'remove') return;
    const told: ToolEvent = { tool: 'measure', action: 'remove', series: ev.series, ...(ev.action === 'keep' && { id: ev.measure.id }) };
    this.options.session.send(target, { v: 1, type: 'tool-event', sceneId, seq, ev: told, from });
  }

  private colorOf(playerId: string): string {
    return this.options.colorOf?.(playerId) ?? laserColor(playerId, this.order());
  }

  private gmColor(order: readonly string[]): string {
    const own = this.options.gmColor?.();
    return isLaserColor(own) ? own : laserColor(GM_LASER_ID, order);
  }

  private order(): readonly string[] {
    return this.options.session.getPlayers().filter((player) => player.status !== 'pending').map((player) => player.playerId);
  }

  private runOf(playerId: string, sceneId: string): SenderRun {
    let run = this.runs.get(playerId);
    if (run === undefined || run.sceneId !== sceneId) {
      run = { sceneId, lastSeq: 0, cache: [] };
      this.runs.set(playerId, run);
    }
    return run;
  }
}
