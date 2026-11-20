/**
 * The marks relay over a fake measures namespace, built as the session service builds it: a
 * player's `measure` and `drag-ruler` to the others and the GM's view, the GM's own out from `gm`,
 * and none of what only the GM keeps coming back from a player.
 */
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import type { MeasuresApi, ViewId } from '@atlas-vtt/api-types';
import { marksRelayPart } from '../../../src/app/online/atlas/toolParts';
import type { WireDrag, WireMeasure } from '../../../src/app/online/tools/marksMessages';
import type { HostedContext } from '../../../src/app/online/hostedSession';
import { controlWorld, type ControlPlayer } from './controlFixtures';

/** A measures namespace the test drives: it records what it is asked to show and emits what the test tells. */
function fakeMeasures() {
  const shownMeasures: Array<Parameters<MeasuresApi['show']>[1]> = [];
  const shownDrags: Array<Parameters<MeasuresApi['showDrags']>[1]> = [];
  let measuresListener: ((measures: { live: WireMeasure | null; kept: readonly WireMeasure[] }) => void) | null = null;
  let dragListener: ((drag: WireDrag | null) => void) | null = null;
  const api: Pick<MeasuresApi, 'onLocal' | 'show' | 'onLocalDrag' | 'showDrags'> = {
    onLocal: (_viewId: ViewId, listener) => { measuresListener = listener; return () => { measuresListener = null; }; },
    onLocalDrag: (_viewId: ViewId, listener) => { dragListener = listener; return () => { dragListener = null; }; },
    show: (_viewId: ViewId, measures) => shownMeasures.push(measures),
    showDrags: (_viewId: ViewId, drags) => shownDrags.push(drags),
  };
  return {
    api,
    emitMeasures: (measures: { live: WireMeasure | null; kept: readonly WireMeasure[] }): void => measuresListener?.(measures),
    emitDrag: (drag: WireDrag | null): void => dragListener?.(drag),
    shownMeasures,
    shownDrags,
  };
}

const ruler = (pts: number[]): WireMeasure => ({ shape: 'ruler', pts });
const area = (pts: number[]): WireMeasure => ({ shape: 'square', pts });

describe('MarksRelay', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  function marksWorld() {
    const world = controlWorld({});
    const scene = world.scene!;
    const context: HostedContext = { session: world.gm, presented: scene.presented, projection: scene.broadcaster };
    const measures = fakeMeasures();
    const marks = marksRelayPart(measures.api, { get: ((key: string) => ({ laserPointer: { color: '#ff0000' } })[key]) as never })(context);
    marks.start();
    const viewId: ViewId = scene.view;
    return {
      ...world, ...scene, measures, marks,
      shown: (): Array<Parameters<MeasuresApi['show']>[1]> => measures.shownMeasures,
      dragsShown: (): Array<Parameters<MeasuresApi['showDrags']>[1]> => measures.shownDrags,
      emitMeasures: measures.emitMeasures,
      emitDrag: measures.emitDrag,
      measuresOf: (player: ControlPlayer) => player.received.filter((message): message is Extract<import('../../../src/app/online/protocol').ControlMessage, { type: 'measure' }> => message.type === 'measure'),
      dragsOf: (player: ControlPlayer) => player.received.filter((message): message is Extract<import('../../../src/app/online/protocol').ControlMessage, { type: 'drag-ruler' }> => message.type === 'drag-ruler'),
      sceneId: (): string => scene.broadcaster.currentProjection()?.sceneId ?? 'none',
      present: (): void => scene.presented.present(scene.view, scene.tavern),
      /** The GM removes the player from the session: the marks part hears the new list, as the hosted session tells it. */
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

  it("brings a player's measurements to the other players whole, and to the GM's view, never back to its sender", async () => {
    const w = marksWorld();
    w.present();
    const a = await w.join('A');
    const b = await w.join('B');
    a.session.sendMeasure({ live: ruler([0, 0, 10, 0]), kept: [area([0, 0, 5, 5])] });
    expect(w.measuresOf(b).at(-1)).toMatchObject({ from: a.playerId, live: ruler([0, 0, 10, 0]), kept: [area([0, 0, 5, 5])] });
    expect(w.measuresOf(a)).toEqual([]);
    expect(w.shown().at(-1)).toEqual([{ who: a.playerId, color: expect.any(String), live: ruler([0, 0, 10, 0]), kept: [area([0, 0, 5, 5])] }]);
    w.finish();
  });

  it("takes none of what only the GM keeps from a player's measurements", async () => {
    const w = marksWorld();
    w.present();
    const a = await w.join('A');
    const b = await w.join('B');
    const sneaky = { shape: 'square' as const, pts: [0, 0, 5, 5], color: '#123456', effect: 'fire', aura: { token: 'x', reach: 2 } };
    a.session.sendMeasure({ live: null, kept: [sneaky] });
    expect(w.measuresOf(b).at(-1)?.kept).toEqual([{ shape: 'square', pts: [0, 0, 5, 5] }]);
    w.finish();
  });

  it("sends the GM's own measurements from `gm` in the colour Atlas has set, and lets them go on the scene it leaves", async () => {
    const w = marksWorld();
    w.present();
    const a = await w.join('A');
    w.emitMeasures({ live: ruler([1, 2, 3, 4]), kept: [] });
    expect(w.measuresOf(a).at(-1)).toMatchObject({ from: 'gm', live: ruler([1, 2, 3, 4]), color: '#ff0000' });
    w.tabs.getState().setActiveTab(w.dungeon);
    expect(w.measuresOf(a).at(-1)).toMatchObject({ from: 'gm', live: null, kept: [] });
    w.finish();
  });

  it('times the end of the GM\'s live measurement since its last message', async () => {
    const w = marksWorld();
    w.present();
    const a = await w.join('A');
    w.emitMeasures({ live: ruler([0, 0, 5, 5]), kept: [] });
    await vi.advanceTimersByTimeAsync(250);
    w.emitMeasures({ live: ruler([0, 0, 8, 8]), kept: [] });
    const told = w.measuresOf(a).filter((message) => message.live !== null);
    expect(told).toHaveLength(2);
    expect(told[0]).not.toHaveProperty('span');
    expect(told[1]?.span).toBeGreaterThanOrEqual(100);
    w.finish();
  });

  it('keeps every sender\'s measurements in the GM\'s view, and drops them when their player goes', async () => {
    const w = marksWorld();
    w.present();
    const a = await w.join('A');
    const b = await w.join('B');
    a.session.sendMeasure({ live: ruler([0, 0, 1, 1]), kept: [] });
    b.session.sendMeasure({ live: ruler([2, 2, 3, 3]), kept: [] });
    expect(w.shown().at(-1)).toHaveLength(2);
    w.removePlayer(a);
    expect(w.shown().at(-1)).toHaveLength(1);
    expect(w.shown().at(-1)?.at(0)?.who).toBe(b.playerId);
    w.finish();
  });

  it('relays a drag ruler while it lasts and lets it go when the empty path says it is done', async () => {
    const w = marksWorld();
    w.present();
    const a = await w.join('A');
    const b = await w.join('B');
    const drag: WireDrag = { key: 'token-1', path: [{ x: 0, y: 0 }, { x: 5, y: 5 }], cells: 2, snaps: true };
    a.session.sendDragRuler(drag);
    expect(w.dragsOf(b).at(-1)).toMatchObject({ from: a.playerId, drag });
    expect(w.dragsShown().at(-1)).toEqual([drag]);
    a.session.sendDragRuler({ ...drag, path: [] });
    expect(w.dragsShown().at(-1)).toEqual([]);
    w.finish();
  });

  it('ignores a measurement for another scene, and drops more than its rate from one player', async () => {
    const w = marksWorld();
    w.present();
    const a = await w.join('A');
    const b = await w.join('B');
    for (let i = 0; i < 25; i += 1) a.session.sendMeasure({ live: ruler([i, 0, i + 1, 0]), kept: [] });
    expect(w.measuresOf(b).length).toBeLessThan(25);
    expect(w.measuresOf(b).length).toBeGreaterThan(0);
    const heard = w.measuresOf(b).length;
    const shownCount = w.shown().length;
    w.tabs.getState().setActiveTab(w.dungeon);
    a.session.sendMeasure({ live: ruler([9, 9, 9, 9]), kept: [] });
    // The held scene's players still hear it; the GM's other map shows none of it.
    expect(w.measuresOf(b).length).toBe(heard + 1);
    expect(w.shown()).toHaveLength(shownCount);
    w.finish();
  });
});
