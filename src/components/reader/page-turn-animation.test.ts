import { describe, expect, it } from 'vitest';

import {
  FLICK_MIN_PX,
  FLICK_VELOCITY_PX_PER_MS,
  TURN_MAX_MS,
  TURN_MIN_MS,
  computeDragOffset,
  computeLandingScrollLeft,
  computeTurnDurationMs,
  computeTurnOverlayMetrics,
  decideSwipeTurn,
  isMobilePageTurnEligible,
} from '@/components/reader/page-turn-animation';

describe('mobile Kindle page-turn animation rules', () => {
  it('enables animation on coarse-pointer or narrow viewports, never with reduced motion', () => {
    expect(isMobilePageTurnEligible({ coarsePointer: true, narrowViewport: false, reducedMotion: false })).toBe(true);
    expect(isMobilePageTurnEligible({ coarsePointer: false, narrowViewport: true, reducedMotion: false })).toBe(true);
    expect(isMobilePageTurnEligible({ coarsePointer: false, narrowViewport: false, reducedMotion: false })).toBe(false);
    expect(isMobilePageTurnEligible({ coarsePointer: true, narrowViewport: true, reducedMotion: true })).toBe(false);
  });

  it('tracks 1:1 within a chapter, damps at chapter boundaries, and rubber-bands at book edges', () => {
    expect(computeDragOffset({ dx: -120, pageWidth: 390, canTurnInSection: true, atBookBoundary: false })).toBe(-120);
    expect(computeDragOffset({ dx: -600, pageWidth: 390, canTurnInSection: true, atBookBoundary: false })).toBe(-390);
    expect(computeDragOffset({ dx: 200, pageWidth: 390, canTurnInSection: true, atBookBoundary: false })).toBe(200);

    const chapterDrag = computeDragOffset({ dx: -200, pageWidth: 390, canTurnInSection: false, atBookBoundary: false });
    expect(chapterDrag).toBeLessThan(0);
    expect(Math.abs(chapterDrag)).toBeLessThan(200);
    expect(Math.abs(chapterDrag)).toBeCloseTo(80, 1);

    const boundaryDrag = computeDragOffset({ dx: 400, pageWidth: 390, canTurnInSection: false, atBookBoundary: true });
    expect(boundaryDrag).toBe(48);
  });

  it('commits a swipe by distance or fast flick, and snaps back otherwise', () => {
    expect(decideSwipeTurn({ dx: -60, velocityPxPerMs: -0.1, pageWidth: 390, canTurnBook: true })).toBe(1);
    expect(decideSwipeTurn({ dx: 60, velocityPxPerMs: 0.1, pageWidth: 390, canTurnBook: true })).toBe(-1);
    expect(decideSwipeTurn({ dx: -25, velocityPxPerMs: -0.1, pageWidth: 390, canTurnBook: true })).toBeNull();
    // Fast flick commits over shorter distance when velocity matches direction.
    expect(
      decideSwipeTurn({ dx: -FLICK_MIN_PX, velocityPxPerMs: -FLICK_VELOCITY_PX_PER_MS, pageWidth: 390, canTurnBook: true })
    ).toBe(1);
    // Opposing flick velocity does not commit a short drag.
    expect(
      decideSwipeTurn({ dx: -FLICK_MIN_PX, velocityPxPerMs: FLICK_VELOCITY_PX_PER_MS, pageWidth: 390, canTurnBook: true })
    ).toBeNull();
    // Never turns past book start/end.
    expect(decideSwipeTurn({ dx: -150, velocityPxPerMs: -1, pageWidth: 390, canTurnBook: false })).toBeNull();
  });

  it('scales turn duration proportionally to remaining distance', () => {
    expect(computeTurnDurationMs(0, 390)).toBe(TURN_MIN_MS);
    expect(computeTurnDurationMs(390, 390)).toBe(TURN_MAX_MS);
    const half = computeTurnDurationMs(195, 390);
    expect(half).toBeGreaterThan(TURN_MIN_MS);
    expect(half).toBeLessThan(TURN_MAX_MS);
  });

  it('positions the page-edge shadow along the moving seam and peaks mid-turn', () => {
    const rest = computeTurnOverlayMetrics(0, 400);
    expect(rest.shadowOpacity).toBe(0);
    expect(rest.shadeOpacity).toBe(0);

    const midForward = computeTurnOverlayMetrics(-200, 400);
    expect(midForward.direction).toBe(1);
    expect(midForward.seamX).toBe(200);
    expect(midForward.shadowOpacity).toBeCloseTo(1, 2);
    expect(midForward.shadeOpacity).toBeGreaterThan(0.3);

    const midBackward = computeTurnOverlayMetrics(120, 400);
    expect(midBackward.direction).toBe(-1);
    expect(midBackward.seamX).toBe(120);
    expect(midBackward.shadowOpacity).toBeGreaterThan(0.7);
  });

  it('lands exactly one page away inside the section, and defers to epub.js at its edges', () => {
    const page = { delta: 400, viewportWidth: 400, scrollWidth: 2000 };
    expect(computeLandingScrollLeft({ ...page, scrollLeft: 0, direction: 1 })).toBe(400);
    expect(computeLandingScrollLeft({ ...page, scrollLeft: 1200, direction: 1 })).toBe(1600);
    // Last page of the section: the next one is in another iframe.
    expect(computeLandingScrollLeft({ ...page, scrollLeft: 1600, direction: 1 })).toBeNull();

    expect(computeLandingScrollLeft({ ...page, scrollLeft: 800, direction: -1 })).toBe(400);
    expect(computeLandingScrollLeft({ ...page, scrollLeft: 300, direction: -1 })).toBe(0);
    // First page of the section.
    expect(computeLandingScrollLeft({ ...page, scrollLeft: 0, direction: -1 })).toBeNull();
  });

  it('refuses to compute a landing from an unmeasured layout', () => {
    const base = { scrollLeft: 0, direction: 1 as const, viewportWidth: 400, scrollWidth: 2000 };
    expect(computeLandingScrollLeft({ ...base, delta: 0 })).toBeNull();
    expect(computeLandingScrollLeft({ ...base, delta: Number.NaN })).toBeNull();
    expect(computeLandingScrollLeft({ ...base, delta: 400, viewportWidth: 0 })).toBeNull();
  });
});
