/**
 * The chevron on the history handle.
 *
 * Its box is square and centers the glyph, so a turn happens about the glyph's
 * own middle: the open list's arrow points up in place, and closing flips it
 * back down, both on a short eased transition.
 *
 * The glyph itself is drawn from two borders rather than set as a character:
 * a text arrow sits on a font baseline, and a turn about the box's middle then
 * swings it around a point above its ink, so it visibly rides up and down
 * instead of spinning in place. A six-point corner has no baseline — its
 * geometric middle is the middle of its box.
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
    transformOrigin: "50% 50%",
    transitionProperty: "transform",
    transitionDuration: HISTORY_CHEVRON_TURN_MS,
    transitionTimingFunction: "ease-out",
  };
}

/**
 * The chevron's ink: a six-point V from its right and bottom borders.
 *
 * The two hairlines meet at the corner, and a 45-degree turn stands the V on
 * its point. The -2 nudge lifts the corner off the square's lower edge, so the
 * V's visual middle lands on the 16-point box's own center — turn it 180 and it
 * flips over exactly where it stood.
 */
export function historyChevronStrokeStyle(color: string): ViewStyle {
  return {
    width: 6,
    height: 6,
    borderRightWidth: 1.5,
    borderBottomWidth: 1.5,
    borderRightColor: color,
    borderBottomColor: color,
    transformOrigin: "50% 50%",
    transform: [{ translateY: -2 }, { rotate: "45deg" }],
  };
}
