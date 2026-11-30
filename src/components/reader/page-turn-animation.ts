/**
 * page-turn-animation.ts — pure geometry and decision rules for the mobile
 * Kindle-style page-turn animation (interactive 1:1 drag, snap-back, margin tap
 * transitions, and synchronized page-edge cast shadow).
 *
 * Kept free of DOM and epub.js so every rule is unit tested in
 * src/components/reader/page-turn-animation.test.ts.
 */

import { SWIPE_MIN_PX, type PageDirection } from '@/components/reader/reader-gestures';

export const MOBILE_VIEWPORT_MAX_PX = 767;
export const PAGE_TURN_EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';
export const TURN_MIN_MS = 160;
export const TURN_MAX_MS = 280;
export const SNAP_BACK_MS = 200;
export const CHAPTER_OUT_MS = 140;
export const CHAPTER_IN_MS = 210;

/** Horizontal drag threshold ratio (18% of page width, capped at SWIPE_MIN_PX). */
const SWIPE_WIDTH_RATIO = 0.18;
/** A quick flick commits the turn even over a shorter distance. */
export const FLICK_VELOCITY_PX_PER_MS = 0.45;
export const FLICK_MIN_PX = 28;
/** If the finger rests this long before lifting, release velocity decays to 0 (not a flick). */
export const FLICK_PAUSE_MS = 80;

const CHAPTER_DAMPING = 0.4;
const CHAPTER_MAX_RATIO = 0.35;
const BOUNDARY_DAMPING = 0.16;
const BOUNDARY_MAX_PX = 48;

export interface EligibilityInput {
  coarsePointer: boolean;
  narrowViewport: boolean;
  reducedMotion: boolean;
}

/** Mobile/touch devices animate page turns automatically unless reduced motion is requested. */
export function isMobilePageTurnEligible({
  coarsePointer,
  narrowViewport,
  reducedMotion,
}: EligibilityInput): boolean {
  if (reducedMotion) return false;
  return coarsePointer || narrowViewport;
}

export interface DragOffsetInput {
  /** Raw horizontal touch delta (`currentX - startX`). Negative = turning forward. */
  dx: number;
  pageWidth: number;
  /** True when the target page already lives in the current section's iframe. */
  canTurnInSection: boolean;
  /** True when dragging past the first page (backward) or last page (forward) of the book. */
  atBookBoundary: boolean;
}

/**
 * Translates raw finger movement into visual page offset:
 * - Within the current chapter: true 1:1 finger tracking up to one page width.
 * - At a chapter boundary: soft damped resistance indicating a chapter fold.
 * - At book start/end: tight rubber-band feedback.
 */
export function computeDragOffset({
  dx,
  pageWidth,
  canTurnInSection,
  atBookBoundary,
}: DragOffsetInput): number {
  if (!Number.isFinite(dx) || !Number.isFinite(pageWidth) || pageWidth <= 0) return 0;
  if (atBookBoundary) {
    return Math.max(-BOUNDARY_MAX_PX, Math.min(BOUNDARY_MAX_PX, dx * BOUNDARY_DAMPING));
  }
  if (!canTurnInSection) {
    const limit = pageWidth * CHAPTER_MAX_RATIO;
    return Math.max(-limit, Math.min(limit, dx * CHAPTER_DAMPING));
  }
  return Math.max(-pageWidth, Math.min(pageWidth, dx));
}

export interface SwipeTurnInput {
  /** Raw horizontal touch delta (`endX - startX`). Negative = next page (+1). */
  dx: number;
  /** Horizontal release velocity in px/ms (same sign as `dx`). */
  velocityPxPerMs: number;
  pageWidth: number;
  /** False at the start/end of the book for the dragged direction. */
  canTurnBook: boolean;
}

/** Decides whether releasing a drag commits a page turn or snaps back to the current page. */
export function decideSwipeTurn({
  dx,
  velocityPxPerMs,
  pageWidth,
  canTurnBook,
}: SwipeTurnInput): PageDirection | null {
  if (!canTurnBook || pageWidth <= 0 || dx === 0) return null;
  const distance = Math.abs(dx);
  const threshold = Math.min(SWIPE_MIN_PX, pageWidth * SWIPE_WIDTH_RATIO);
  const sameDirectionFlick =
    Math.sign(velocityPxPerMs) === Math.sign(dx) &&
    Math.abs(velocityPxPerMs) >= FLICK_VELOCITY_PX_PER_MS &&
    distance >= FLICK_MIN_PX;
  if (distance >= threshold || sameDirectionFlick) {
    return dx < 0 ? 1 : -1;
  }
  return null;
}

/** Scales completion duration proportionally to remaining travel distance so releases feel natural. */
export function computeTurnDurationMs(remainingPx: number, pageWidth: number): number {
  if (pageWidth <= 0 || remainingPx <= 0) return TURN_MIN_MS;
  const ratio = Math.min(1, Math.max(0, remainingPx / pageWidth));
  return Math.round(TURN_MIN_MS + (TURN_MAX_MS - TURN_MIN_MS) * ratio);
}

export interface TurnOverlayMetrics {
  /** Horizontal position (px from left of the page stage) of the moving page seam. */
  seamX: number;
  /** 0..1 intensity of the cast page-edge shadow (peaks smoothly mid-turn). */
  shadowOpacity: number;
  /** 0..1 intensity of the subtle ambient shade over the incoming/outgoing side. */
  shadeOpacity: number;
  /** Direction of turn implied by the offset. */
  direction: PageDirection;
}

/**
 * Computes geometry for the Kindle-style moving page-edge shadow and ambient depth shade
 * given the current horizontal visual offset of `.epub-view`.
 */
export function computeTurnOverlayMetrics(offsetX: number, pageWidth: number): TurnOverlayMetrics {
  const direction: PageDirection = offsetX <= 0 ? 1 : -1;
  if (pageWidth <= 0) {
    return { seamX: 0, shadowOpacity: 0, shadeOpacity: 0, direction };
  }
  const progress = Math.min(1, Math.abs(offsetX) / pageWidth);
  const seamX = direction === 1 ? pageWidth + offsetX : offsetX;
  // Bell curve: 0 at rest, peaks cleanly mid-turn, vanishes seamlessly as the sheet lands.
  const arc = Math.sin(progress * Math.PI);
  const shadowOpacity = progress < 0.005 ? 0 : Math.min(1, Math.max(0.25 * (1 - progress), arc));
  const shadeOpacity = progress < 0.005 ? 0 : (1 - progress) * Math.min(1, progress * 3.5);
  return { seamX, shadowOpacity, shadeOpacity, direction };
}

export interface LandingScrollInput {
  /** Current `scrollLeft` of the epub.js scroller (`.epub-container`). */
  scrollLeft: number;
  /** One page turn of scroll (epub.js `layout.delta`). */
  delta: number;
  direction: PageDirection;
  /** `offsetWidth` of the scroller (what epub.js compares against). */
  viewportWidth: number;
  scrollWidth: number;
}

/**
 * The `scrollLeft` a page turn lands on when the target page lives in the current section's
 * iframe, or `null` when it does not (chapter boundary). Mirrors epub.js 0.3.93
 * `DefaultViewManager.next()` / `prev()` for paginated left-to-right books, so the reader can
 * scroll and clear the slide transform in the same task: waiting for `rendition.next()` leaves
 * one or two painted frames with the scroll moved but the view still shifted (a flash of the
 * page after the destination).
 */
export function computeLandingScrollLeft({
  scrollLeft,
  delta,
  direction,
  viewportWidth,
  scrollWidth,
}: LandingScrollInput): number | null {
  const values = [scrollLeft, delta, viewportWidth, scrollWidth];
  if (!values.every(Number.isFinite) || delta <= 0 || viewportWidth <= 0) return null;
  if (direction === 1) {
    return scrollLeft + viewportWidth + delta <= scrollWidth ? scrollLeft + delta : null;
  }
  return scrollLeft > 0 ? Math.max(0, scrollLeft - delta) : null;
}
