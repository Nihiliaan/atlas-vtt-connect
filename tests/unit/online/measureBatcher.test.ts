import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MeasureBatcher } from '../../../src/app/online/tools/MeasureBatcher';
import type { WireMeasure } from '../../../src/app/online/tools/marksMessages';

const ruler = (pts: number[]): WireMeasure => ({ shape: 'ruler', pts });

describe('MeasureBatcher', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('sends the first measures at once, whole', () => {
    const sent: Array<{ measures: unknown; span?: number | undefined }> = [];
    const batcher = new MeasureBatcher((measures, span) => sent.push({ measures, span }));
    batcher.give({ live: ruler([0, 0, 1, 1]), kept: [ruler([2, 2, 3, 3])] });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.measures).toEqual({ live: ruler([0, 0, 1, 1]), kept: [ruler([2, 2, 3, 3])] });
    expect(sent[0]?.span).toBeUndefined();
  });

  it('holds the ones within the beat, and sends the newest when it opens', () => {
    const sent: unknown[] = [];
    const batcher = new MeasureBatcher((measures) => sent.push(measures));
    batcher.give({ live: ruler([0, 0, 1, 1]), kept: [] });
    batcher.give({ live: ruler([0, 0, 2, 2]), kept: [] });
    expect(sent).toHaveLength(1);
    vi.advanceTimersByTime(100);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual({ kept: [], live: ruler([0, 0, 2, 2]) });
  });

  it('times the live end since the last message that had one, never beyond its cap', () => {
    let now = 1000;
    const sent: Array<{ measures: unknown; span?: number | undefined }> = [];
    const batcher = new MeasureBatcher((measures, span) => sent.push({ measures, span }), () => now);
    batcher.give({ live: ruler([0, 0, 1, 1]), kept: [] });
    now += 250;
    batcher.give({ live: ruler([0, 0, 2, 2]), kept: [] });
    vi.advanceTimersByTime(100);
    expect(sent[1]?.span).toBe(250);
    now += 10_000;
    batcher.give({ live: ruler([0, 0, 3, 3]), kept: [] });
    vi.advanceTimersByTime(100);
    expect(sent[2]?.span).toBe(2000);
    batcher.give({ kept: [], live: null });
    vi.advanceTimersByTime(100);
    now += 500;
    batcher.give({ live: ruler([0, 0, 4, 4]), kept: [] });
    vi.advanceTimersByTime(100);
    expect(sent.at(-1)?.span).toBeUndefined();
  });

  it('sends nothing after dispose', () => {
    const sent: unknown[] = [];
    const batcher = new MeasureBatcher((measures) => sent.push(measures));
    batcher.dispose();
    batcher.give({ live: null, kept: [] });
    vi.advanceTimersByTime(1000);
    expect(sent).toHaveLength(0);
  });
});
