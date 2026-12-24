/**
 * Computes scroll-lock preservation for a newest-first execution timeline.
 * When the user has scrolled down past the threshold to inspect older steps,
 * incoming steps prepended at the top expand scrollHeight; offsetting scrollTop
 * by the positive height delta keeps the currently inspected step visually anchored.
 */
export function isTimelineScrollLocked(scrollTop: number, thresholdPx = 48): boolean {
  return scrollTop > thresholdPx;
}

export function nextLockedScrollTop(
  currentScrollTop: number,
  prevScrollHeight: number,
  nextScrollHeight: number,
  locked: boolean,
): number {
  if (!locked) return currentScrollTop;
  const delta = nextScrollHeight - prevScrollHeight;
  return delta > 0 ? currentScrollTop + delta : currentScrollTop;
}
