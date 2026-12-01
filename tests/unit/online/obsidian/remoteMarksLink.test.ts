/**
 * The tool-call link of a remote view: the player's own events out at their place in their run,
 * other people's in at the next number of theirs, a broken run asking and holding, and the scene
 * being another letting every open series go.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RemoteMarksLink } from '../../../../src/app/online/obsidian/remote/RemoteMarksLink';
import type { MeasuresApi, ViewId } from '@atlas-vtt/api-types';
import type { ToolEvent } from '../../../../src/app/online/tools/marksMessages';

const start = (series: number, x: number, y: number): ToolEvent => ({ tool: 'measure', action: 'start', series, shape: 'ruler', x, y });
const move = (series: number, x: number, y: number): ToolEvent => ({ tool: 'measure', action: 'move', series, x, y });

describe('RemoteMarksLink - tool calls at their place in their run', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  function link() {
    const sent: Array<{ seq: number; ev: ToolEvent }> = [];
    const resends: Array<{ from: string; after: number }> = [];
    const applied: Array<{ sender: string; ev: ToolEvent }> = [];
    const interrupts: number[] = [];
    const restates: number[] = [];
    let localListener: ((ev: ToolEvent) => void) | null = null;
    const measures: Pick<MeasuresApi, 'onLocal' | 'apply' | 'interrupt' | 'restate'> = {
      onLocal: (_viewId: ViewId, tell) => { localListener = tell; return () => { localListener = null; }; },
      apply: (_viewId: ViewId, sender, _color, ev) => applied.push({ sender, ev }),
      interrupt: () => interrupts.push(interrupts.length + 1),
      restate: () => restates.push(restates.length + 1),
    };
    const remote = new RemoteMarksLink({
      measures, viewId: 'view-1',
      sendEvent: (seq, ev) => { sent.push({ seq, ev }); return true; },
      sendResend: (from, after) => { resends.push({ from, after }); return true; },
    });
    return {
      remote, sent, resends, applied, interrupts, restates,
      hear: (ev: ToolEvent): void => localListener?.(ev),
      scene: (sceneId: string | null): void => remote.scene(sceneId),
      event: (message: { from: string; sceneId: string; seq: number; ev: ToolEvent; color?: string }): void => remote.event(message),
    };
  }

  it("the view's own tool calls go out once each, at their place in the run", () => {
    const l = link();
    l.hear(start(1, 0, 0));
    l.hear(move(1, 1, 1));
    expect(l.sent.map((told) => told.seq)).toEqual([1, 2]);
    expect(l.sent.at(-1)?.ev).toEqual(move(1, 1, 1));
  });

  it("other people's events go in at the next number of their run; a stale one is dropped", () => {
    const l = link();
    l.scene('scene-1');
    expect(l.interrupts).toHaveLength(1);
    l.event({ from: 'p1', sceneId: 'scene-1', seq: 1, ev: start(1, 0, 0) });
    l.event({ from: 'p1', sceneId: 'scene-1', seq: 3, ev: move(1, 5, 5) });
    // 3 arrived ahead of 2: it is held, and 2 is asked for.
    expect(l.applied.map((told) => told.ev)).toEqual([start(1, 0, 0)]);
    expect(l.resends).toEqual([{ from: 'p1', after: 1 }]);
    l.event({ from: 'p1', sceneId: 'scene-1', seq: 2, ev: move(1, 3, 3) });
    // The gap served: what was held goes in order.
    expect(l.applied.map((told) => told.ev)).toEqual([start(1, 0, 0), move(1, 3, 3), move(1, 5, 5)]);
    l.event({ from: 'p1', sceneId: 'scene-1', seq: 2, ev: move(1, 9, 9) });
    expect(l.applied).toHaveLength(3);
  });

  it("a run broken past holding is restated; the scene being another lets the open series go", () => {
    const l = link();
    l.scene('scene-1');
    l.event({ from: 'p1', sceneId: 'scene-1', seq: 5, ev: move(1, 1, 1) });
    l.remote.restatement('gm');
    expect(l.restates).toHaveLength(1);
    l.scene('scene-2');
    expect(l.interrupts).toHaveLength(2);
    l.event({ from: 'p1', sceneId: 'scene-1', seq: 6, ev: move(1, 2, 2) });
    expect(l.applied).toHaveLength(0);
  });
});
