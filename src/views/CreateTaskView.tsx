/**
 * The new-routine page: one quiet form, straight on the canvas.
 *
 * It asks for the two things a person actually knows — a name (if they have
 * one) and what needs doing, in their own words. That document is theirs: it
 * is stored exactly as typed and never rewritten.
 *
 * One action asks the assistant to turn the document into a polished,
 * execution-ready plan (the expected result) with a natural-language trigger
 * time. The plan is shown read-only beneath the form; editing the document
 * and pressing the same action again refreshes it. One final action creates
 * the routine, keeping both documents apart.
 *
 * The draft itself lives in `createDraftStore` at module level, so switching
 * tabs keeps the text and a plan request finishes in the background. This view
 * is only the layout: it reads signals inside JSX and calls the store's
 * actions, so each binding follows the store on its own.
 */

import { Scroll, Text, View } from "nsh";
import type { InputStyle, JSX, TextStyle, ViewStyle } from "nsh";
import { Button, Input } from "nsh/base";
import { t } from "nsh/i18n";
import { palette } from "../state/appStore";
import {
  confirmCreateTask,
  createBusyLabel,
  createCreating,
  createExpectedText,
  createGenerating,
  createHasPlan,
  createManualSchedule,
  createName,
  createNotice,
  createPlanSteps,
  createScheduleMode,
  createScheduleText,
  createWhat,
  generateCreatePlan,
  setCreateScheduleMode,
  updateManualSchedule,
} from "../state/createDraftStore";
import { lineHeights, radii, typography } from "../theme/tokens";
import { createPageEnterMotion } from "./pageMotion";
import PlanStepsPreview from "./PlanStepsPreview";
import SchedulePicker from "./SchedulePicker";
import TitleTooltip from "./TitleTooltip";

export default function CreateTaskView() {
  // Every visit to the composer arrives by its own short fade, so switching
  // tabs feels like a change of place rather than an instant swap.
  const enterMotion = createPageEnterMotion();
  return (
    <View testID="create-view" style={{ flex: 1, ...enterMotion.style }}>
      <Scroll
        testID="create-scroll"
        style={{ flex: 1 }}
        contentStyle={{ paddingHorizontal: 22, paddingTop: 14, paddingBottom: 24, gap: 16 }}
        scrollbar={false}
      >
        <If when={createNotice() !== null}>
          <View testID="create-notice" style={noticeStyle()}>
            <Text style={noticeTextStyle()}>{createNotice() ?? ""}</Text>
          </View>
        </If>

        <View testID="create-form" style={formStyle()}>
          <Field label={t("createNameLabel")}>
            <Input
              testID="create-title-input"
              value={createName()}
              placeholder={t("createNamePlaceholder")}
              accessibilityLabel={t("createNameLabel")}
              onChange={(event) => createName.set(event.value)}
              style={singleLineInputStyle()}
            />
          </Field>

          <Field label={t("createWhatItDoes")}>
            <Input
              testID="create-input"
              value={createWhat()}
              placeholder={t("createInputPlaceholder")}
              accessibilityLabel={t("createWhatItDoes")}
              multiline
              onChange={(event) => createWhat.set(event.value)}
              style={multilineInputStyle(createHasPlan())}
            />
          </Field>

          <Field label={t("createTriggerTime")}>
            <SchedulePicker
              mode={createScheduleMode()}
              manual={createManualSchedule()}
              scheduleText={createScheduleText()}
              onModeChange={setCreateScheduleMode}
              onManualChange={updateManualSchedule}
            />
          </Field>

          <If when={createHasPlan()}>
            {/* The polished plan is read-only: the user's document above is the
                only thing they edit, and a refresh replaces this preview. */}
            <View testID="intent-expected-result" style={expectedCardStyle()}>
              <Text style={expectedLabelStyle()}>{t("createExpectedResult")}</Text>
              <Text style={expectedBodyStyle()}>{createExpectedText()}</Text>
              <If when={createPlanSteps().length >= 2}>
                <PlanStepsPreview
                  testID="create-plan-steps"
                  steps={createPlanSteps()}
                />
              </If>
            </View>
          </If>
        </View>
      </Scroll>

      {/* Fixed bottom action bar: always visible regardless of how long the
          plan grows, with compact button copy and strict busy/empty states. */}
      <View style={{ height: 1, flexShrink: 0, backgroundColor: palette().divider }} />
      <View testID="create-footer" style={footerBarStyle()}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <If when={createHasPlan() || createScheduleMode() === "manual"}>
            <Text
              testID="intent-schedule"
              style={footerScheduleStyle()}
              tooltip={<TitleTooltip text={() => createScheduleText()} minUnits={20} />}
            >
              {createScheduleText()}
            </Text>
          </If>
        </View>

        <View style={footerActionsStyle()}>
          <Button
            testID="create-submit"
            accessibilityLabel={
              createHasPlan() ? t("createRefreshPlan") : t("createGeneratePlan")
            }
            busy={createGenerating()}
            disabled={createGenerating() || createCreating() || createWhat().trim().length === 0}
            onPress={() => {
              void generateCreatePlan();
            }}
            style={createHasPlan() ? outlineButtonStyle() : primaryButtonStyle()}
            hoverStyle={{
              backgroundColor: createHasPlan()
                ? palette().cardHover
                : palette().primaryButtonHover,
            }}
            disabledStyle={{ opacity: 0.45 }}
          >
            <Text style={createHasPlan() ? outlineButtonTextStyle() : primaryButtonTextStyle()}>
              {createGenerating()
                ? createBusyLabel(
                    createHasPlan() ? t("createRefreshPlan") : t("createGeneratePlan"),
                  )
                : createHasPlan()
                  ? t("createRefreshPlan")
                  : t("createGeneratePlan")}
            </Text>
          </Button>

          <If when={createHasPlan()}>
            <Button
              testID="confirm-create"
              accessibilityLabel={t("confirmCreate")}
              busy={createCreating()}
              disabled={createGenerating() || createCreating()}
              onPress={() => {
                void confirmCreateTask();
              }}
              style={primaryButtonStyle()}
              hoverStyle={{ backgroundColor: palette().primaryButtonHover }}
              disabledStyle={{ opacity: 0.5 }}
            >
              <Text style={primaryButtonTextStyle()}>
                {createCreating() ? createBusyLabel(t("creating")) : t("confirmCreate")}
              </Text>
            </Button>
          </If>
        </View>
      </View>
    </View>
  );
}

/** One labelled field: a quiet caption above, then the field below. */
function Field(props: { label: string; children?: JSX.Element }) {
  return (
    <View style={fieldStyle()}>
      <Text style={fieldLabelStyle()}>{props.label}</Text>
      {props.children}
    </View>
  );
}

/* ------------------------------------------------------------------ */
/* Styles                                                              */
/* ------------------------------------------------------------------ */

function formStyle(): ViewStyle {
  return {
    gap: 18,
  };
}

function fieldStyle(): ViewStyle {
  return {
    gap: 7,
  };
}

function fieldLabelStyle(): TextStyle {
  return {
    paddingHorizontal: 1,
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 550,
    letterSpacing: 0.1,
    color: palette().textSecondary,
  };
}

/** A single-line field sits in the same recessed well as the long one. */
function singleLineInputStyle(): InputStyle {
  return {
    height: 36,
    paddingHorizontal: 12,
    paddingVertical: 0,
    borderRadius: radii.control,
    backgroundColor: palette().well,
    borderWidth: 1,
    borderColor: palette().wellBorder,
    fontSize: typography.body,
    lineHeight: lineHeights.body,
    color: palette().textPrimary,
    placeholderColor: palette().textTertiary,
    caretColor: palette().accentText,
  };
}

/** The document: comfortable air around the words, capped so the form stays
 *  a form rather than a page of text. */
function multilineInputStyle(compact: boolean): InputStyle {
  return {
    minHeight: compact ? 84 : 132,
    maxHeight: compact ? 140 : 220,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: radii.control,
    backgroundColor: palette().well,
    borderWidth: 1,
    borderColor: palette().wellBorder,
    fontSize: typography.body,
    lineHeight: lineHeights.body,
    color: palette().textPrimary,
    placeholderColor: palette().textTertiary,
    caretColor: palette().accentText,
  };
}

function footerBarStyle(): ViewStyle {
  return {
    flexShrink: 0,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingHorizontal: 22,
    paddingVertical: 11,
    backgroundColor: palette().background,
  };
}

function footerScheduleStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: palette().textTertiary,
    numberOfLines: 1,
  };
}

function footerActionsStyle(): ViewStyle {
  return {
    flexShrink: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  };
}

/** The plan preview: one clean card, a hairline, a label and the time. */
function expectedCardStyle(): ViewStyle {
  return {
    gap: 9,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: radii.card,
    backgroundColor: palette().card,
    borderWidth: 1,
    borderColor: palette().border,
  };
}

function expectedHeaderStyle(): ViewStyle {
  return {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  };
}

function expectedLabelStyle(): TextStyle {
  return {
    flexShrink: 0,
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 550,
    letterSpacing: 0.1,
    color: palette().textSecondary,
  };
}

function expectedScheduleStyle(): TextStyle {
  return {
    flex: 1,
    minWidth: 0,
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: palette().textTertiary,
    numberOfLines: 1,
    textAlign: "right",
  };
}

function expectedBodyStyle(): TextStyle {
  return {
    fontSize: typography.body,
    lineHeight: lineHeights.body,
    color: palette().textBody,
  };
}

function primaryButtonStyle(): ViewStyle {
  return {
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 18,
    paddingVertical: 9,
    borderRadius: radii.control,
    backgroundColor: palette().primaryButton,
  };
}

function primaryButtonTextStyle(): TextStyle {
  return {
    fontSize: typography.body,
    lineHeight: lineHeights.body,
    fontWeight: 550,
    color: palette().primaryButtonText,
  };
}

/** The plan action is an outline: it asks for work, it does not commit. */
function outlineButtonStyle(): ViewStyle {
  return {
    flexShrink: 0,
    height: 32,
    paddingHorizontal: 12,
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: palette().border,
    backgroundColor: "transparent",
    alignItems: "center",
    justifyContent: "center",
  };
}

function outlineButtonTextStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 550,
    color: palette().textSecondary,
    numberOfLines: 1,
  };
}

function noticeStyle(): ViewStyle {
  return {
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderRadius: 8,
    backgroundColor: palette().warnSoft,
  };
}

function noticeTextStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: palette().warnText,
  };
}
