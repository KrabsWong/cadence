/**
 * The chevron on the history handle.
 *
 * Its box is square and centers the glyph, so a turn happens about the glyph's
 * own middle: the open list's arrow points up in place, and closing flips it
 * back down, both on a short eased transition.
 *
 * The style is a plain factory, apart from the view, so the rotation and its
 * transition can be asserted directly: the test harness reads a view's
 * background, never its transform.
 */

import type { ViewStyle } from "nsh";

/** How long the chevron takes to turn, in milliseconds. */
export const HISTORY_CHEVRON_TURN_MS = 180;

/** The chevron's square: down at rest, turned right over when the list is open. */
export function historyChevronStyle(open: boolean): ViewStyle {
  return {
    width: 16,
    height: 16,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    transform: [{ rotate: open ? "180deg" : "0deg" }],
    transitionProperty: "transform",
    transitionDuration: HISTORY_CHEVRON_TURN_MS,
    transitionTimingFunction: "ease-out",
  };
}
