/**
 * The marks of a remote view. The player's own: their measurements and drag ruler, heard where the
 * view makes them (`measures.onLocal`, `measures.onLocalDrag`), sent whole on the sender's beat,
 * with the time the end of the live one moved (`MeasureBatcher`'s `span`). Other people's, on the
 * scene the view shows: each sender's last word is kept, so the view is shown every sender's
 * measurements and drag rulers at once, in the colour the GM gave them (`measures.show`,
 * `measures.showDrags`).
 */
import type { MeasuresApi, ViewId } from '@atlas-vtt/api-types';
import { MeasureBatcher } from '../../tools/MeasureBatcher';
import { laserColor } from '../../tools/laserColors';
import type { WireDrag, WireMeasure } from '../../tools/marksMessages';

export interface RemoteMarksLinkOptions {
  measures: Pick<MeasuresApi, 'onLocal' | 'show' | 'onLocalDrag' | 'showDrags'>;
  viewId: ViewId;
  sendMeasures(measures: { live: WireMeasure | null; kept: readonly WireMeasure[]; span?: number }): boolean;
  sendDragRuler(drag: WireDrag): boolean;
  /** Tests pass their own clock. */
  clock?: () => number;
}

export class RemoteMarksLink {
  private readonly batcher: MeasureBatcher;
  private readonly stops: Array<() => void> = [];
  /** Every sender's measurements as they last stood, and every sender's drag, by session id. */
  private readonly measuresOf = new Map<string, { live: WireMeasure | null; kept: readonly WireMeasure[]; span?: number; color?: string }>();
  private readonly dragsOf = new Map<string, WireDrag>();

  constructor(private readonly options: RemoteMarksLinkOptions) {
    this.batcher = new MeasureBatcher((measures, span) => { options.sendMeasures({ ...measures, ...(span !== undefined ? { span } : {}) }); }, options.clock);
    this.stops.push(options.measures.onLocal(options.viewId, (measures) => this.batcher.give(measures)));
    this.stops.push(options.measures.onLocalDrag(options.viewId, (drag) => {
      if (drag === null) {
        // A drag that is over is told once with no path, so every reader lets go of it.
        const last = this.lastDrag;
        this.lastDrag = null;
        if (last) options.sendDragRuler({ key: last.key, path: [], cells: last.cells, snaps: last.snaps });
        return;
      }
      this.lastDrag = drag;
      options.sendDragRuler(drag);
    }));
  }

  /** Someone else's measurements; `order` is the session's players, whose places decide the colours. */
  measure(measure: { from: string; sceneId: string; live: WireMeasure | null; kept: readonly WireMeasure[]; span?: number; color?: string }, order: readonly string[]): void {
    this.measuresOf.set(measure.from, {
      live: measure.live, kept: measure.kept,
      ...(measure.span !== undefined ? { span: measure.span } : {}),
      ...(measure.color !== undefined ? { color: measure.color } : {}),
    });
    this.show(order);
  }

  /** Someone else's drag ruler; an empty `path` says it is done. */
  dragRuler(ruler: { from: string; sceneId: string; drag: WireDrag }): void {
    if (ruler.drag.path.length === 0) this.dragsOf.delete(ruler.from);
    else this.dragsOf.set(ruler.from, ruler.drag);
    this.showDrags();
  }

  dispose(): void {
    for (const stop of this.stops.splice(0)) stop();
    this.batcher.dispose();
  }

  private show(order: readonly string[]): void {
    try {
      this.options.measures.show(this.options.viewId, [...this.measuresOf.entries()].map(([who, told]) => ({
        who, color: told.color ?? laserColor(who, order),
        ...(told.span !== undefined ? { span: told.span } : {}), live: told.live, kept: told.kept,
      })));
    } catch (error) {
      // A malformed message from the network is dropped: it must not stop the session's other messages.
      console.error('[Atlas VTT Connect] Measurements could not be shown:', error);
    }
  }

  private showDrags(): void {
    try {
      this.options.measures.showDrags(this.options.viewId, [...this.dragsOf.values()]);
    } catch (error) {
      console.error('[Atlas VTT Connect] Drag rulers could not be shown:', error);
    }
  }

  /** The drag ruler last heard from this player's own view, so its end is told with a path. */
  private lastDrag: WireDrag | null = null;
}
