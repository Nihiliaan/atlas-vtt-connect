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
  measures: Pick<MeasuresApi, 'onLocal' | 'apply' | 'interrupt'>;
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
  /** The GM's own run of numbers. */
  private gmSeq = 0;
  private readonly gmCache: Array<{ seq: number; ev: ToolEvent }> = [];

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
    if (message.type === 'tool-event') this.onEvent(player, message);
    else if (message.type === 'tool-resend') this.onResend(player, message);
  }

  private onEvent(player: SessionPlayer, message: Extract<ControlMessage, { type: 'tool-event' }>): void {
    const { playerId } = player;
    if (!this.limit.allow(playerId, Date.now())) return;
    const slot = this.options.projection.slotOf(playerId);
    if (!slot?.lastSent || message.sceneId !== slot.sceneId) return;
    const run = this.runOf(playerId, slot.sceneId);
    // The next number of the sender's run, or nothing: a stale one is a replay or a late straggler.
    if (message.seq <= run.lastSeq) return;
    run.lastSeq = message.seq;
    // Field by field: a page may add keys to its event.
    const ev = JSON.parse(JSON.stringify(message.ev)) as ToolEvent;
    run.cache.push({ seq: message.seq, ev });
    if (run.cache.length > MARK_LIMITS.cachePerSender) run.cache.shift();
    const color = this.colorOf(playerId);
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

  /** The window's events after `after`, to the one that asked, in their sender's colour. */
  private serve(cache: Array<{ seq: number; ev: ToolEvent }>, from: string, after: number, to: string, sceneId: string): void {
    const color = from === GM_LASER_ID ? this.gmColor(this.order()) : this.colorOf(from);
    for (const { seq, ev } of cache) {
      if (seq <= after) continue;
      this.options.session.send(to, { v: 1, type: 'tool-event', sceneId, seq, ev, from, color });
    }
  }

  onGone(player: SessionPlayer): void {
    this.letGo(player.playerId);
  }

  /** The session's players changed: a removed player's marks go, and so does their rate window. */
  playersChanged(players: readonly SessionPlayer[]): void {
    const known = new Set(players.map((player) => player.playerId));
    this.limit.retain(known);
    for (const playerId of [...this.runs.keys()]) if (!known.has(playerId)) this.letGo(playerId);
  }

  /** A player gone: their everything is told gone once, so every reader lets go of it. */
  private letGo(playerId: string): void {
    const run = this.runs.get(playerId);
    if (run === undefined) return;
    this.runs.delete(playerId);
    const ev: ToolEvent = { k: 'clear' };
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
    if (target && target.sceneId === this.gm?.sceneId) return;
    this.unfollow();
    if (!target) return;
    const stop = this.options.measures.onLocal(target.tab.viewId, (ev) => this.gmEvent(target.sceneId, ev));
    this.gm = { sceneId: target.sceneId, viewId: target.tab.viewId, stop };
  }

  private unfollow(): void {
    const gm = this.gm;
    if (!gm) return;
    this.gm = null;
    gm.stop();
  }

  private gmEvent(sceneId: string, ev: ToolEvent): void {
    if (this.options.projection.shownSnapshot(sceneId) === null) return;
    const seq = ++this.gmSeq;
    this.gmCache.push({ seq, ev });
    if (this.gmCache.length > MARK_LIMITS.cachePerSender) this.gmCache.shift();
    const color = this.gmColor(this.order());
    for (const playerId of this.options.projection.audience(sceneId)) {
      this.options.session.send(playerId, { v: 1, type: 'tool-event', sceneId, seq, ev, from: GM_LASER_ID, color });
    }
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
