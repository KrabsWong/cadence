/**
 * A quiet macOS-style tooltip for single-line truncated titles and schedules.
 *
 * Uses `nsh/base`'s native `Tooltip` and stays disabled for short strings that
 * never clip, so only overflowing text reveals a bubble on hover.
 */

import { Text } from "nsh";
import { Tooltip } from "nsh/base";
import { palette } from "../state/appStore";
import { lineHeights, radii, typography } from "../theme/tokens";

/** Rough visual width in half-width units (CJK = 2, ASCII = 1). */
function visualUnits(text: string): number {
  let units = 0;
  for (const ch of text) {
    units += ch.charCodeAt(0) > 0x7f ? 2 : 1;
  }
  return units;
}

export default function TitleTooltip(props: {
  text: () => string;
  /** Minimum visual units before the tooltip activates (default 18). */
  minUnits?: number;
  /** Keep the tooltip on even for short strings. */
  always?: boolean;
}) {
  const threshold = props.minUnits ?? 18;
  return (
    <Tooltip
      placement="bottom"
      align="start"
      offset={6}
      delay={260}
      disabled={props.always !== true && visualUnits(props.text().trim()) < threshold}
      style={{
        maxWidth: 360,
        paddingHorizontal: 10,
        paddingVertical: 6,
        borderRadius: radii.control,
        backgroundColor: palette().overlay,
        borderWidth: 1,
        borderColor: palette().border,
        boxShadow: "0 10px 28px #00000052",
      }}
    >
      <Text
        style={{
          fontSize: typography.caption,
          lineHeight: lineHeights.caption,
          color: palette().textPrimary,
        }}
      >
        {props.text()}
      </Text>
    </Tooltip>
  );
}
