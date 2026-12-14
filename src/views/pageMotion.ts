/**
 * The page-change fade: a page arrives by its own opacity alone.
 *
 * Moving between the board, a task's detail and Settings is a change of
 * place, not a movement, so nothing slides: the incoming page fades in over
 * a short ease-out. The spec is a plain value, apart from the view, so a test
 * can assert exactly what plays, and the factory keeps each page's motion its
 * own: it starts as soon as the page mounts.
 */

import { createMotion } from "nsh";
import type { Motion, MotionSpec } from "nsh";

/** How long a page takes to fade in, in milliseconds. */
export const PAGE_FADE_MS = 150;

/** A page's entrance: opacity alone, over a short ease-out, zero movement. */
export const pageEnterMotion: MotionSpec = {
  keyframes: { opacity: [0, 1] },
  duration: PAGE_FADE_MS,
  easing: "easeOut",
};

/** A fresh entrance for one page, playing as soon as it mounts. */
export function createPageEnterMotion(): Motion {
  return createMotion({ enter: pageEnterMotion });
}
