/**
 * Sends a view's measurements whole: at most one message every 100 ms (a sender's beat, 10 a
 * second), each the sender's state as it stands, with `span`, the milliseconds the end of the
 * live measurement moved since the message before (so receivers glide the end as it was dragged;
 * a message with no live one tells no span). Shared by the GM's relay (`MarksRelay`) and the
 * remote view's (`RemoteMarksLink`).
 */
import type { WireMeasures } from './marksMessages';
import { MEASURE_LIMITS } from './marksMessages';

export const MEASURE_INTERVAL_MS = 1000 / MEASURE_LIMITS.senderPerSecond;

export class MeasureBatcher {
  private pending: WireMeasures | null = null;
  private cooldown: number | null = null;
  private disposed = false;
  /** When the live end last went out, so the next message times its move. */
  private lastLiveAt: number | null = null;

  /** `clock`: milliseconds on any clock; tests pass their own. */
  constructor(
    private readonly output: (measures: WireMeasures, span?: number) => void,
    private readonly clock: () => number = () => performance.now(),
  ) {}

  /** The measures as they stand now; a message goes out within the beat. */
  give(measures: WireMeasures): void {
    if (this.disposed) return;
    this.pending = measures;
    if (this.cooldown === null) this.flush();
  }

  dispose(): void {
    this.disposed = true;
    if (this.cooldown !== null) window.clearTimeout(this.cooldown);
    this.cooldown = null;
    this.pending = null;
    this.lastLiveAt = null;
  }

  private flush(): void {
    const measures = this.pending;
    this.pending = null;
    if (measures === null) return;
    const now = this.clock();
    if (measures.live === null) {
      this.lastLiveAt = null;
      this.output(measures);
    } else {
      const last = this.lastLiveAt;
      const span = last === null ? undefined : Math.min(MEASURE_LIMITS.maxSpanMs, Math.max(0, Math.round(now - last)));
      this.lastLiveAt = now;
      this.output(measures, span);
    }
    this.cooldown = window.setTimeout(() => {
      this.cooldown = null;
      this.flush();
    }, MEASURE_INTERVAL_MS);
  }
}
