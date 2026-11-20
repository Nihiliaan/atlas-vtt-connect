import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RemoteMarksLink } from '../../../../src/app/online/obsidian/remote/RemoteMarksLink';
import type { MeasuresApi, ViewId } from '@atlas-vtt/api-types';
import type { WireDrag, WireMeasure } from '../../../../src/app/online/tools/marksMessages';

const ruler = (pts: number[]): WireMeasure => ({ shape: 'ruler', pts });
const drag = (path: Array<{ x: number; y: number }>): WireDrag => ({ key: 'token-1', path, cells: 1, snaps: true });

describe('RemoteMarksLink', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  type Shown = Array<Parameters<MeasuresApi['show']>[1]>;
  type DragsShown = Array<Parameters<MeasuresApi['showDrags']>[1]>;

  function link() {
    const sent: Array<{ live: WireMeasure | null; kept: readonly WireMeasure[]; span?: number }> = [];
    const dragsSent: WireDrag[] = [];
    const shown: Shown = [];
    const dragsShown: DragsShown = [];
    const marks: Pick<MeasuresApi, 'onLocal' | 'show' | 'onLocalDrag' | 'showDrags'> = {
      onLocal: (_viewId: ViewId, listener) => { localListener = listener; return () => { localListener = null; }; },
      onLocalDrag: (_viewId: ViewId, listener) => { dragListener = listener; return () => { dragListener = null; }; },
      show: (_viewId: ViewId, measures) => shown.push(measures),
      showDrags: (_viewId: ViewId, drags) => dragsShown.push(drags),
    };
    let localListener: ((measures: { live: WireMeasure | null; kept: readonly WireMeasure[] }) => void) | null = null;
    let dragListener: ((drag: WireDrag | null) => void) | null = null;
    const remote = new RemoteMarksLink({
      measures: marks, viewId: 'view-1',
      sendMeasures: (measures) => { sent.push(measures); return true; },
      sendDragRuler: (told) => { dragsSent.push(told); return true; },
      clock: () => 0,
    });
    return {
      remote, sent, dragsSent, shown, dragsShown,
      hear: (measures: { live: WireMeasure | null; kept: readonly WireMeasure[] }): void => localListener?.(measures),
      hearDrag: (told: WireDrag | null): void => dragListener?.(told),
      measure: (given: Parameters<RemoteMarksLink['measure']>[0], order?: readonly string[]): void => remote.measure(given, order ?? []),
      dragRuler: (given: Parameters<RemoteMarksLink['dragRuler']>[0]): void => remote.dragRuler(given),
    };
  }

  it('sends the view\'s own measurements whole on its beat, and the drag ruler as it changes', () => {
    const l = link();
    l.hear({ live: ruler([0, 0, 1, 1]), kept: [] });
    expect(l.sent).toEqual([{ kept: [], live: ruler([0, 0, 1, 1]) }]);
    l.hearDrag(drag([{ x: 0, y: 0 }, { x: 4, y: 4 }]));
    expect(l.dragsSent).toEqual([drag([{ x: 0, y: 0 }, { x: 4, y: 4 }])]);
  });

  it('tells the drag is done once with no path, when the view says the drag ended', () => {
    const l = link();
    l.hearDrag(drag([{ x: 0, y: 0 }, { x: 4, y: 4 }]));
    l.hearDrag(null);
    expect(l.dragsSent.at(-1)).toEqual({ key: 'token-1', path: [], cells: 1, snaps: true });
    // Nothing before a drag was ever heard.
    const fresh = link();
    fresh.hearDrag(null);
    expect(fresh.dragsSent).toEqual([]);
  });

  it('shows every sender\'s last word at once, and lets a done drag go', () => {
    const l = link();
    l.measure({ from: 'p1', sceneId: 's', live: ruler([0, 0, 1, 1]), kept: [] }, ['p1', 'p2']);
    l.measure({ from: 'p2', sceneId: 's', live: null, kept: [ruler([2, 2, 3, 3])] }, ['p1', 'p2']);
    expect(l.shown.at(-1)).toHaveLength(2);
    expect(l.shown.at(-1)?.map((entry) => entry.who)).toEqual(['p1', 'p2']);
    // A sender's colour the GM gave stands; one without takes their place's.
    expect(l.shown.at(-1)?.at(0)?.color).toMatch(/^#[0-9a-f]{6}$/i);
    l.dragRuler({ from: 'p2', sceneId: 's', drag: drag([{ x: 1, y: 1 }]) });
    expect(l.dragsShown.at(-1)).toEqual([drag([{ x: 1, y: 1 }])]);
    l.dragRuler({ from: 'p2', sceneId: 's', drag: { key: 'token-1', path: [], cells: 1, snaps: true } });
    expect(l.dragsShown.at(-1)).toEqual([]);
  });

  it('stops listening on dispose', () => {
    const l = link();
    l.remote.dispose();
    l.hear({ live: ruler([0, 0, 1, 1]), kept: [] });
    l.hearDrag(drag([{ x: 0, y: 0 }]));
    expect(l.sent).toEqual([]);
    expect(l.dragsSent).toEqual([]);
  });
});
