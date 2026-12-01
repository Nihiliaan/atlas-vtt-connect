/**
 * The tool-call events of a remote view. The player's own: heard where the view's tools make them
 * (`measures.onLocal`), each told once, with its place in this player's run of numbers. Other
 * people's: only at the next number of their run — a run broken asks the GM for what it missed
 * (holding the events that arrived ahead of the gap until it is served), a stale one is dropped,
 * and the scene the view shows being another lets every open series of the old one go.
 */
import type { MeasuresApi, ViewId } from '@atlas-vtt/api-types';
import type { ToolEvent } from '../../tools/marksMessages';

export interface RemoteMarksLinkOptions {
  measures: Pick<MeasuresApi, 'onLocal' | 'apply' | 'interrupt' | 'restate' | 'setAudience'>;
  viewId: ViewId;
  sendEvent(seq: number, ev: ToolEvent): boolean;
  sendResend(from: string, after: number): boolean;
}

export class RemoteMarksLink {
  private readonly stops: Array<() => void> = [];
  /** This player's own run of numbers. */
  private seq = 0;
  /** The next number expected of each other sender, and the events that arrived ahead of a gap. */
  private readonly expected = new Map<string, number>();
  private readonly held = new Map<string, Array<{ seq: number; ev: ToolEvent }>>();
  /** The scene the events belong to, as the view shows it now. */
  private sceneId: string | null = null;

  constructor(private readonly options: RemoteMarksLinkOptions) {
    console.info('[e2e-link] marks link constructed for', options.viewId);
    this.stops.push(options.measures.onLocal(options.viewId, (ev) => {
      if (ev.action === 'clear') return;
      const sent = options.sendEvent(++this.seq, ev);
      console.info('[e2e-link] sendEvent', this.seq, ev.tool, ev.action, sent ? 'ok' : 'REFUSED');
    }));
  }

  /** The scene the view shows is another: every open series of the old one is let go. */
  scene(sceneId: string | null): void {
    if (sceneId === this.sceneId) return;
    this.sceneId = sceneId;
    if (sceneId !== null) this.options.measures.interrupt(this.options.viewId);
  }

  /** Someone else's event, at the next number of their run or not at all (yet). */
  event(message: { from: string; sceneId: string; seq: number; ev: ToolEvent; color?: string; tier?: 'owner' | 'write' | 'visible' }): void {
    if (message.sceneId !== this.sceneId) return;
    const from = message.from;
    const next = this.expected.get(from) ?? 1;
    if (message.seq < next) return; // A replay or a late straggler: what it said has been said.
    if (message.seq > next) {
      // The run broke: ask for the missing ones, and hold what arrived ahead of the gap.
      this.options.sendResend(from, next - 1);
      const held = this.held.get(from) ?? (this.held.set(from, []), this.held.get(from)!);
      held.push({ seq: message.seq, ev: message.ev });
      held.sort((a, b) => a.seq - b.seq);
      return;
    }
    this.expected.set(from, message.seq + 1);
    this.apply(from, message.color, message.ev, message.tier);
    // The gap may have been served: what was held, in order, goes now too.
    const held = this.held.get(from);
    while (held !== undefined && held.length > 0 && held[0]!.seq === this.expected.get(from)) {
      const told = held.shift()!;
      this.expected.set(from, told.seq + 1);
      this.apply(from, message.color, told.ev, message.tier);
    }
  }

  /** The GM says a sender's tool calls as they stand now: whatever was held of theirs is let go. */
  restatement(from: string): void {
    this.held.delete(from);
    this.expected.delete(from);
    this.options.measures.restate(this.options.viewId);
    void from;
  }

  dispose(): void {
    for (const stop of this.stops.splice(0)) stop();
  }

  private apply(from: string, color: string | undefined, ev: ToolEvent, tier?: 'owner' | 'write' | 'visible'): void {
    try {
      this.options.measures.apply(this.options.viewId, from, color, ev, tier);
    } catch (error) {
      // A malformed message from the network is dropped: it must not stop the session's other messages.
      console.error('[Atlas VTT Connect] A tool event could not be shown:', error);
    }
  }
}
