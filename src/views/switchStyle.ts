/**
 * The pill of a switch: a track that fades between its off and on tones, and a
 * white thumb that slides from one end to the other.
 *
 * The two boxes are plain factories, apart from the view, because the test
 * harness reads a view's background but never its transform: keeping the
 * colours, the slide and their transitions here lets one test assert exactly
 * what every switch in the app draws.
 */

import type { ViewStyle } from "nsh";
import { palette } from "../state/appStore";

/** How long the track fades and the thumb slides, in milliseconds. */
export const SWITCH_TRANSITION_MS = 180;

/** The track's pill: dim at rest, its live tone over a short color fade. */
export function switchTrackStyle(checked: boolean): ViewStyle {
  return {
    width: 38,
    height: 22,
    borderRadius: 11,
    padding: 3,
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: checked ? palette().toggleOn : palette().toggleOff,
    transitionProperty: "colors",
    transitionDuration: SWITCH_TRANSITION_MS,
    transitionTimingFunction: "ease-out",
  };
}

/** The thumb: a white dot resting left, slid to the far end when on. */
export function switchThumbStyle(checked: boolean): ViewStyle {
  return {
    width: 16,
    height: 16,
    borderRadius: 8,
    backgroundColor: "#FFFFFF",
    transform: [{ translateX: checked ? 16 : 0 }],
    transitionProperty: "transform",
    transitionDuration: SWITCH_TRANSITION_MS,
    transitionTimingFunction: "ease-out",
  };
}
