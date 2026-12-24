import test from "node:test";
import assert from "node:assert/strict";
import { isTimelineScrollLocked, nextLockedScrollTop } from "../web/src/lib/timelineScroll.ts";

test("R105 timeline locks when user scrolls away from top and preserves reading position when new steps prepend", () => {
  assert.equal(isTimelineScrollLocked(0), false);
  assert.equal(isTimelineScrollLocked(32), false);
  assert.equal(isTimelineScrollLocked(160), true);

  // New steps added at top grow scrollHeight from 1200 -> 1420 (+220px):
  // scrollTop shifts from 320 -> 540 so the user's visible row stays completely stationary!
  assert.equal(nextLockedScrollTop(320, 1200, 1420, true), 540);

  // When not locked (user is watching newest at top), scrollTop is not shifted
  assert.equal(nextLockedScrollTop(0, 1200, 1420, false), 0);
});
