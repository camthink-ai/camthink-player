import { describe, expect, it } from 'vitest';
import { DrawTiming } from './draw-timing';

describe('draw timing', () => {
  it('measures recent completed gaps, ongoing gap and stalls without counting pauses', () => {
    const timing = new DrawTiming();
    expect(timing.snapshot(0)).toEqual({ currentGapMs: null, p95GapMs: null, stalls: 0 });
    timing.record(0); timing.record(40); timing.record(80); timing.record(330);
    expect(timing.snapshot(430)).toEqual({ currentGapMs: 100, p95GapMs: 250, stalls: 1 });
    expect(timing.snapshot(6000)).toEqual({ currentGapMs: 5670, p95GapMs: null, stalls: 1 });
    timing.pause(); timing.record(10000); timing.record(10040);
    expect(timing.snapshot(10040)).toEqual({ currentGapMs: 0, p95GapMs: 40, stalls: 1 });
  });
});
