/**
 * The tool-event relay over a fake measures namespace, built as the session service builds it: a
 * player's events to the others and the GM's view at their place in their run, the GM's own out
 * from `gm`, a broken run served from the window or restated, and a gone player's everything gone.
 */
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import type { MeasuresApi, ViewId } from '@atlas-vtt/api-types';
import { marksRelayPart } from '../../../src/app/online/atlas/toolParts';
import type { ControlMessage } from '../../../src/app/online/protocol';
import type { ToolEvent } from '../../../src/app/online/tools/marksMessages';
import type { HostedContext } from '../../../src/app/online/hostedSession';
import { controlWorld, type ControlPlayer } from './controlFixtures';

/** A measures namespace the test drives: it records what it is asked to apply and emits what the test tells. */
function fakeMeasures() {
  const applied: Array<{ sender?: string; ev?: ToolEvent; made?: { by: string; measure?: unknown }; removed?: string }> = [];
  let listener: ((ev: ToolEvent) => void) | null = null;
  const api: Pick<MeasuresApi, 'onLocal' | 'apply' | 'interrupt' | 'create' | 'removeById' | 'createDrawing'> = {
    onLocal: (_viewId: ViewId, tell) => { listener = tell; return () => { listener = null; }; },
    apply: (_viewId: ViewId, sender, _color, ev) => applied.push({ sender, ev }),
    interrupt: () => undefined,
    create: (_viewId: ViewId, by, measure) => { applied.push({ made: { by, measure } }); return `made-${applied.length}`; },
    removeById: (_viewId: ViewId, id) => { applied.push({ removed: id }); },
    createDrawing: (_viewId: ViewId, by, _drawing) => { applied.push({ made: { by } }); return `drawn-${applied.length}`; },
  };
  return {
    api,
    emit: (ev: ToolEvent): void => listener?.(ev),
    applied,
  };
}

const start = (series: number, x: number, y: number): ToolEvent => ({ tool: 'measure', action: 'start', series, shape: 'ruler', x, y });
const move = (series: number, x: number, y: number): ToolEvent => ({ tool: 'measure', action: 'move', series, x, y });
const end = (series: number, x: number, y: number): ToolEvent => ({ tool: 'measure', action: 'end', series, x, y });

type ToolEventMessage = Extract<ControlMessage, { type: 'tool-event' }>;

describe('MarksRelay - tool calls to the whole table', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  function marksWorld() {
    const world = controlWorld({});
    const scene = world.scene!;
    const context: HostedContext = { session: world.gm, presented: scene.presented, projection: scene.broadcaster };
    const measures = fakeMeasures();
    const marks = marksRelayPart(measures.api, { get: ((key: string) => ({ laserPointer: { color: '#ff0000' } })[key]) as never })(context);
    marks.start();
    return {
      ...world, ...scene, measures, marks,
      applied: (): Array<{ sender?: string; ev?: ToolEvent; made?: { by: string; measure?: unknown }; removed?: string }> => measures.applied,
      emit: measures.emit,
      eventsOf: (player: ControlPlayer): ToolEventMessage[] => player.received.filter((message): message is ToolEventMessage => message.type === 'tool-event'),
      resendsOf: (player: ControlPlayer): number[] => player.received.filter((message): message is Extract<ControlMessage, { type: 'tool-restatement' }> => message.type === 'tool-restatement').map((m) => m.after),
      sceneId: (): string => scene.broadcaster.currentProjection()?.sceneId ?? 'none',
      present: (): void => scene.presented.present(scene.view, scene.tavern),
      removePlayer(player: ControlPlayer): void {
        const players = world.gm.getPlayers().filter((entry) => entry.playerId !== player.playerId);
        marks.playersChanged?.(players);
      },
      finish(): void {
        marks.stop();
        world.finish();
      },
    };
  }

  it("brings a player's events to the other players and the GM's view, at their place in their run, never back to its sender", async () => {
    const w = marksWorld();
    w.present();
    const a = await w.join('A');
    const b = await w.join('B');
    a.session.sendToolEvent(1, start(1, 0, 0));
    a.session.sendToolEvent(2, move(1, 10, 0));
    expect(w.eventsOf(b).map((m) => m.seq)).toEqual([1, 2]);
    expect(w.eventsOf(b).at(-1)).toMatchObject({ from: a.playerId, ev: move(1, 10, 0) });
    expect(w.eventsOf(a)).toEqual([]);
    expect(w.applied().at(-1)).toEqual({ sender: a.playerId, ev: move(1, 10, 0) });
    w.finish();
  });

  it("drops a stale number of a run, and shows none on the GM's other map", async () => {
    const w = marksWorld();
    w.present();
    const a = await w.join('A');
    const b = await w.join('B');
    a.session.sendToolEvent(2, start(1, 0, 0));
    const heard = w.eventsOf(b).length;
    a.session.sendToolEvent(1, move(1, 1, 1));
    expect(w.eventsOf(b)).toHaveLength(heard);
    w.tabs.getState().setActiveTab(w.dungeon);
    a.session.sendToolEvent(3, move(1, 2, 2));
    // The held scene's players still hear it; the GM's other map shows none of it.
    expect(w.eventsOf(b).length).toBe(heard + 1);
    expect(w.applied().at(-1)?.ev).toEqual(start(1, 0, 0));
    w.finish();
  });

  it("sends the GM's own tool calls from `gm` in the colour Atlas has set", async () => {
    const w = marksWorld();
    w.present();
    const a = await w.join('A');
    w.emit(start(1, 1, 2));
    expect(w.eventsOf(a).at(-1)).toMatchObject({ from: 'gm', ev: start(1, 1, 2), color: '#ff0000' });
    w.emit(end(1, 3, 4));
    expect(w.eventsOf(a).at(-1)).toMatchObject({ from: 'gm', seq: 2, ev: end(1, 3, 4) });
    w.finish();
  });

  it('serves a broken run from its window, and asks the sender to restate when the window no longer reaches', async () => {
    const w = marksWorld();
    w.present();
    const a = await w.join('A');
    const b = await w.join('B');
    for (let seq = 1; seq <= 5; seq += 1) a.session.sendToolEvent(seq, move(1, seq, 0));
    // B's run broke after 2, and says so: the window re-serves 3, 4 and 5 after the live ones.
    b.sendRaw(JSON.stringify({ v: 1, type: 'tool-resend', from: a.playerId, after: 2 }));
    expect(w.eventsOf(b).map((m) => m.seq).slice(-3)).toEqual([3, 4, 5]);
    // A run broken where the window holds nothing (after 5): the sender is asked to say it as it stands now.
    b.sendRaw(JSON.stringify({ v: 1, type: 'tool-resend', from: a.playerId, after: 5 }));
    expect(w.resendsOf(a)).toEqual([5]);
    w.finish();
  });

  it('tells a gone player everything gone, on the table and in the GM view', async () => {
    const w = marksWorld();
    w.present();
    const a = await w.join('A');
    const b = await w.join('B');
    a.session.sendToolEvent(1, start(1, 0, 0));
    w.removePlayer(a);
    expect(w.eventsOf(b).at(-1)).toMatchObject({ from: a.playerId, ev: { action: 'clear' } });
    expect(w.applied().at(-1)).toEqual({ sender: a.playerId, ev: { action: 'clear' } });
    w.finish();
  });

  it("a player's keep becomes a scene fact here (by its maker), not a relayed picture; their remove takes the fact away", async () => {
    const w = marksWorld();
    w.present();
    const a = await w.join('A');
    const b = await w.join('B');
    const keep: ToolEvent = { tool: 'measure', action: 'keep', series: 3, measure: { shape: 'ruler', pts: [0, 0, 30, 0], color: '#00ff00' } };
    a.session.sendToolEvent(1, keep);
    const made = w.applied().at(-1)?.made;
    expect(made).toMatchObject({ by: a.playerId, measure: { shape: 'ruler' } });
    expect(w.applied().some((entry) => entry.ev?.action === 'keep')).toBe(false);
    expect(w.eventsOf(b).some((m) => m.ev.action === 'keep')).toBe(false);
    a.session.sendToolEvent(2, { tool: 'measure', action: 'remove', series: 3 });
    expect(w.applied().at(-1)?.removed).toMatch(/made-/);
    w.finish();
  });
});
