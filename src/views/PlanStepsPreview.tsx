/**
 * A quiet, read-only preview of the stages a task was automatically split into.
 *
 * It never edits anything: each stage is one calm row with its ordinal, title
 * and a short glimpse of its instruction. Shared by the New page, the edit
 * dialog and the detail settings sheet so all three speak the same way.
 */

import { Text, View } from "nsh";
import type { TextStyle, ViewStyle } from "nsh";
import { t } from "nsh/i18n";
import type { TaskStep } from "../api/chrono";
import { palette } from "../state/appStore";
import { lineHeights, typography } from "../theme/tokens";

function shortInstruction(text: string): string {
  return text.trim().replace(/\s+/g, " ");
}

export default function PlanStepsPreview(props: { testID: string; steps: TaskStep[] }) {
  return (
    <View testID={props.testID} style={listStyle()}>
      <View style={dividerStyle()} />
      <Text style={headerStyle()}>
        {t("planStepsHeader", { count: props.steps.length })}
      </Text>
      <View style={rowsStyle()}>
        <Each of={props.steps} key="index">
          {(step, index) => (
            <View style={rowStyle()}>
              <Text style={numberStyle()}>{`${index() + 1}.`}</Text>
              <View style={rowTextStyle()}>
                <Text style={titleStyle()}>{step().title}</Text>
                <If when={shortInstruction(step().instruction).length > 0}>
                  <Text style={instructionStyle()}>
                    {shortInstruction(step().instruction)}
                  </Text>
                </If>
              </View>
            </View>
          )}
        </Each>
      </View>
    </View>
  );
}

function listStyle(): ViewStyle {
  return {
    gap: 8,
  };
}

function dividerStyle(): ViewStyle {
  return {
    height: 1,
    flexShrink: 0,
    backgroundColor: palette().divider,
  };
}

function headerStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 550,
    color: palette().textSecondary,
  };
}

function rowsStyle(): ViewStyle {
  return {
    gap: 8,
  };
}

function rowStyle(): ViewStyle {
  return {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 6,
  };
}

function numberStyle(): TextStyle {
  return {
    flexShrink: 0,
    minWidth: 16,
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontVariant: ["tabular-nums"],
    color: palette().textTertiary,
  };
}

function rowTextStyle(): ViewStyle {
  return {
    flex: 1,
    minWidth: 0,
    gap: 1,
  };
}

function titleStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 550,
    color: palette().textPrimary,
  };
}

function instructionStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: palette().textTertiary,
    numberOfLines: 2,
  };
}
