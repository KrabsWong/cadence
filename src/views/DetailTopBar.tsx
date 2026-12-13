/**
 * The fixed header of a routine's page, in two tight rows: the way back, the
 * title and its natural-language time first, then the history stepper beside
 * the flat row of light-outline actions (`运行`, `暂停/开启`, `设置`) and
 * the settings sheet behind `设置`.
 *
 * It is the first child of the detail page, outside the reading Scroll, so
 * the title, history and quick actions stay anchored while a long result
 * scrolls. The header keeps the view's weight low: every action is the same
 * quiet outline, and the sheet — the only floating layer here — uses
 * `overlay` + a hairline + a shadow. Inside the sheet there are no nested
 * boxes and no extra rules; plain paragraphs, a regular rhythm and
 * whitespace do the grouping.
 *
 * The component body runs once; every changing value is read inside JSX so
 * each binding follows the store on its own.
 */

import { Clipboard, Scroll, Text, View, signal } from "nsh";
import type { JSX, TextStyle, ViewStyle } from "nsh";
import { Button, Popover, Switch } from "nsh/base";
import { t } from "nsh/i18n";
import * as api from "../api/chrono";
import type { TaskItem } from "../api/chrono";
import {
  askDeleteTask,
  askEditTask,
  closeTaskDetail,
  palette,
  refreshTasks,
  requestDetailRefresh,
  runningTaskIds,
  selectedTaskId,
  settings,
  showToast,
  tasks,
} from "../state/appStore";
import { lineHeights, radii, typography } from "../theme/tokens";
import TitleTooltip from "./TitleTooltip";

/** How many upcoming triggers the sheet lists. */
const NEXT_RUN_COUNT = 3;

export default function DetailTopBar(props: { history?: JSX.Element }) {
  const running = signal(false);
  const toggling = signal(false);
  const webhookBusy = signal(false);
  const sheetOpen = signal(false);
  const confirmingDelete = signal(false);
  const deleting = signal(false);

  function currentId(): string {
    return selectedTaskId() ?? "";
  }

  function currentTask(): TaskItem | undefined {
    const id = currentId();
    return tasks().find((task) => task.id === id);
  }

  function currentTitle(): string {
    return currentTask()?.title ?? "";
  }

  function currentSchedule(): string {
    const task = currentTask();
    if (task === undefined) return "";
    const english = task.scheduleHumanEn.trim();
    const chinese = task.scheduleHumanZh.trim();
    return settings()?.locale === "en" ? english || chinese : chinese || english;
  }

  /** The user's original document: what the routine does in their own words.
   *  The polished plan never replaces it, and the internal task prompt handed
   *  to OpenCode never reaches the sheet. */
  function currentDescription(): string {
    const task = currentTask();
    if (task === undefined) return "";
    const plan = (task.whatItDoes ?? "").trim();
    if (plan.length > 0) return plan;
    const input = task.userInput.trim();
    return input.length > 0 ? input : task.title.trim();
  }

  /** The assistant's polished, execution-ready plan for the routine, or an
   *  empty string when there is none yet (a task made before the two-part
   *  plan existed). */
  function currentExpectedResult(): string {
    return (currentTask()?.expectedResult ?? "").trim();
  }

  function isEnabled(): boolean {
    return currentTask()?.enabled === true;
  }

  /** The next three scheduled moments, never more than the sheet shows. */
  function nextRunTimes(): number[] {
    return (currentTask()?.nextRuns ?? []).slice(0, NEXT_RUN_COUNT);
  }

  function isRunning(): boolean {
    return running() || runningTaskIds().includes(currentId());
  }

  async function runNow(): Promise<void> {
    const id = currentId();
    if (running() || id.length === 0) return;
    running.set(true);
    try {
      const result = await api.runTaskNow(id);
      if (!result.ok) {
        showToast(t("runNowFailed"));
        return;
      }
      showToast(result.alreadyRunning ? t("runNowAlready") : t("runNowStarted"));
      await refreshTasks();
      requestDetailRefresh();
    } catch {
      showToast(t("runNowFailed"));
    } finally {
      running.set(false);
    }
  }

  async function toggleEnabled(): Promise<void> {
    const id = currentId();
    const task = currentTask();
    if (toggling() || id.length === 0 || task === undefined) return;
    const enabled = !task.enabled;
    const title = task.title;
    toggling.set(true);
    try {
      const result = await api.toggleTask(id, enabled);
      if (!result.ok) {
        showToast(t("taskToggleFailed"));
        return;
      }
      await refreshTasks();
      showToast(
        enabled
          ? t("taskToggleOnToast", { title })
          : t("taskToggleOffToast", { title }),
      );
    } catch {
      showToast(t("taskToggleFailed"));
    } finally {
      toggling.set(false);
    }
  }

  async function toggleWebhook(enabled: boolean): Promise<void> {
    const id = currentId();
    if (webhookBusy() || id.length === 0) return;
    const title = currentTitle();
    webhookBusy.set(true);
    try {
      const result = await api.toggleTaskWebhook(id, enabled);
      if (!result.ok) {
        showToast(t("triggerToggleFailed"));
        return;
      }
      await refreshTasks();
      showToast(
        enabled
          ? t("triggerToggleOnToast", { title })
          : t("triggerToggleOffToast", { title }),
      );
    } catch {
      showToast(t("triggerToggleFailed"));
    } finally {
      webhookBusy.set(false);
    }
  }

  async function copyLink(): Promise<void> {
    const url = currentTask()?.webhookUrl ?? "";
    if (url.length === 0) {
      showToast(t("triggerCopyFailed"));
      return;
    }
    try {
      const outcome = await Clipboard.writeText(url);
      showToast(outcome === "failed" ? t("triggerCopyFailed") : t("triggerCopied"));
    } catch {
      showToast(t("triggerCopyFailed"));
    }
  }

  async function resetLink(): Promise<void> {
    const id = currentId();
    if (webhookBusy() || id.length === 0) return;
    webhookBusy.set(true);
    try {
      const result = await api.resetTaskWebhookToken(id);
      if (!result.ok) {
        showToast(t("triggerResetFailed"));
        return;
      }
      await refreshTasks();
      showToast(t("triggerResetToast"));
    } catch {
      showToast(t("triggerResetFailed"));
    } finally {
      webhookBusy.set(false);
    }
  }

  async function removeTask(): Promise<void> {
    const id = currentId();
    if (deleting() || id.length === 0) return;
    const title = currentTitle();
    deleting.set(true);
    try {
      const result = await api.deleteTask(id);
      if (!result.ok) {
        showToast(t("deleteFailed"));
        return;
      }
      await refreshTasks();
      showToast(t("deleteToast", { title }));
      closeTaskDetail();
    } catch {
      showToast(t("deleteFailed"));
    } finally {
      deleting.set(false);
    }
  }

  return (
    <View testID="detail-top-bar" style={topBarStyle()}>
      {/* Row one is the page's headline: the way back, the title on one
          line, and the natural-language time resting quietly on the right. */}
      <View style={titleRowStyle()}>
        <View
          testID="detail-back"
          role="button"
          accessibilityLabel={t("detailBack")}
          onPress={closeTaskDetail}
          style={backButtonStyle()}
          hoverStyle={{ opacity: 0.7 }}
        >
          <Text style={backButtonTextStyle()}>‹</Text>
        </View>

        <Text
          testID="detail-title"
          style={detailTitleStyle()}
          tooltip={<TitleTooltip text={currentTitle} minUnits={16} />}
        >
          {currentTitle()}
        </Text>

        <Text
          testID="detail-schedule"
          style={detailScheduleStyle()}
          tooltip={<TitleTooltip text={currentSchedule} minUnits={18} />}
        >
          {currentSchedule()}
        </Text>
      </View>

      {/* Row two is the fixed toolbar: the history stepper on the left and
          the three quiet actions on the right, all 28 points tall. */}
      <View style={toolbarRowStyle()}>
        <View style={historySlotStyle()}>{props.history}</View>

        <View style={actionGroupStyle()}>
          <Button
            testID="detail-run-now"
            accessibilityLabel={isRunning() ? t("detailRunning") : t("detailRunNow")}
            busy={isRunning()}
            disabled={isRunning()}
            onPress={() => {
              void runNow();
            }}
            style={barButtonStyle()}
            hoverStyle={{ backgroundColor: palette().cardHover }}
            disabledStyle={{ opacity: 0.55 }}
          >
            <Text style={barGlyphStyle()}>▷</Text>
            <Text style={barTextStyle()}>
              {isRunning() ? t("detailRunning") : t("detailRunShort")}
            </Text>
          </Button>

          <Button
            testID="detail-toggle"
            accessibilityLabel={isEnabled() ? t("detailPause") : t("detailResume")}
            busy={toggling()}
            disabled={toggling()}
            onPress={() => {
              void toggleEnabled();
            }}
            style={barButtonStyle()}
            hoverStyle={{ backgroundColor: palette().cardHover }}
            disabledStyle={{ opacity: 0.55 }}
          >
            <Text style={barTextStyle()}>
              {isEnabled() ? t("detailPause") : t("detailResume")}
            </Text>
          </Button>

          <Popover
            placement="bottom"
            align="end"
            offset={8}
            open={sheetOpen()}
            onOpenChange={(event) => {
              sheetOpen.set(event.open);
              if (!event.open) confirmingDelete.set(false);
            }}
            popupStyle={sheetStyle()}
            trigger={
              <View
                testID="detail-more"
                role="button"
                accessibilityLabel={t("detailSettings")}
                accessibilityState={{ expanded: sheetOpen() }}
                style={barButtonStyle()}
                hoverStyle={{ backgroundColor: palette().cardHover }}
              >
                <Text style={barTextStyle()}>{t("detailSettings")}</Text>
              </View>
            }
          >
            <TaskSettingsSheet
              title={currentTitle()}
              schedule={currentSchedule()}
              description={currentDescription()}
              expectedResult={currentExpectedResult()}
              enabled={isEnabled()}
              nextRuns={nextRunTimes()}
              webhookEnabled={currentTask()?.webhookEnabled === true}
              webhookBusy={webhookBusy()}
              confirming={confirmingDelete()}
              deleting={deleting()}
              onClose={() => sheetOpen.set(false)}
              onToggleWebhook={(enabled) => {
                void toggleWebhook(enabled);
              }}
              onCopy={() => {
                void copyLink();
              }}
              onReset={() => {
                void resetLink();
              }}
              onAskDelete={() => {
                const target = currentTask();
                sheetOpen.set(false);
                if (target !== undefined) askDeleteTask(target);
              }}
              onEdit={() => {
                const target = currentTask();
                sheetOpen.set(false);
                if (target !== undefined) askEditTask(target);
              }}
              onCancelDelete={() => confirmingDelete.set(false)}
              onConfirmDelete={() => {
                void removeTask();
              }}
            />
          </Popover>
        </View>
      </View>
    </View>
  );
}

/* ------------------------------------------------------------------ */
/* The settings sheet                                                  */
/* ------------------------------------------------------------------ */

function TaskSettingsSheet(props: {
  title: string;
  schedule: string;
  description: string;
  expectedResult: string;
  enabled: boolean;
  nextRuns: number[];
  webhookEnabled: boolean;
  webhookBusy: boolean;
  confirming: boolean;
  deleting: boolean;
  onClose: () => void;
  onToggleWebhook: (enabled: boolean) => void;
  onCopy: () => void;
  onReset: () => void;
  onAskDelete: () => void;
  onEdit: () => void;
  onCancelDelete: () => void;
  onConfirmDelete: () => void;
}) {
  return (
    <View testID="detail-settings-sheet" style={sheetBodyStyle()}>
      <View style={sheetHeaderStyle()}>
        <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
          <Text style={sheetTitleStyle()}>{t("detailSettings")}</Text>
          <Text style={sheetScheduleStyle()}>{props.schedule}</Text>
        </View>
        <Button
          testID="detail-settings-close"
          accessibilityLabel={t("settingsClose")}
          onPress={props.onClose}
          style={closeButtonStyle()}
          hoverStyle={{ backgroundColor: palette().cardHover }}
        >
          <Text style={closeButtonTextStyle()}>✕</Text>
        </Button>
      </View>

      {/* The middle scrolls; the header above and the actions below stay
          fixed, so even a very long routine can never push the footer off
          the window. The first line starts flush with the viewport and the
          top edge never bounces, so `它在做什么` is always fully readable.
          That first block is the user's own document; the polished plan
          rests right below it, never over it. */}
      <Scroll
        testID="detail-settings-scroll"
        style={{ maxHeight: 310, flexShrink: 1 }}
        contentStyle={{ gap: 18, paddingTop: 1, paddingBottom: 1 }}
        bounces={false}
        contentOffset={{ y: 0 }}
        scrollbar={false}
      >
        <SheetSection label={t("settingsWhatItDoes")}>
          <Text testID="detail-settings-prompt" style={sheetProseStyle()}>
            {props.description}
          </Text>
        </SheetSection>

        <If when={props.expectedResult.length > 0}>
          <SheetSection label={t("settingsExpectedResult")}>
            <Text testID="detail-settings-expected-result" style={sheetProseStyle()}>
              {props.expectedResult}
            </Text>
          </SheetSection>
        </If>

        <SheetSection label={t("settingsNextRuns")}>
          <View testID="detail-settings-next-runs" style={{ gap: 5 }}>
            <If when={!props.enabled}>
              <Text style={sheetProseStyle()}>{t("taskStatusPaused")}</Text>
            </If>
            <If when={props.enabled}>
              <If
                when={props.nextRuns.length > 0}
                else={<Text style={sheetProseStyle()}>{t("taskNoFutureTrigger")}</Text>}
              >
                <Each of={props.nextRuns} key="index">
                  {(ms) => <Text style={nextRunStyle()}>{formatNextRun(ms())}</Text>}
                </Each>
              </If>
            </If>
          </View>
        </SheetSection>

        <View style={{ gap: 8 }}>
          <View style={triggerRowStyle()}>
            <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
              <Text style={sheetRowTitleStyle()}>{t("triggerTitle")}</Text>
              <Text style={sheetHintStyle()}>{t("triggerDesc")}</Text>
            </View>
            <Switch
              testID="detail-webhook-switch"
              checked={props.webhookEnabled}
              accessibilityLabel={t("triggerTitle")}
              disabled={props.webhookBusy}
              onChange={(event) => props.onToggleWebhook(event.checked)}
              style={{ flexShrink: 0 }}
              trackStyle={switchTrackStyle(props.webhookEnabled)}
              thumbStyle={switchThumbStyle(props.webhookEnabled)}
            />
          </View>

          <If when={props.webhookEnabled}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Button
                testID="detail-copy-link"
                accessibilityLabel={t("triggerCopy")}
                onPress={props.onCopy}
                style={outlineButtonStyle()}
                hoverStyle={{ backgroundColor: palette().cardHover }}
              >
                <Text style={outlineButtonTextStyle()}>{t("triggerCopy")}</Text>
              </Button>

              <Button
                testID="detail-reset-link"
                accessibilityLabel={t("triggerReset")}
                disabled={props.webhookBusy}
                onPress={props.onReset}
                style={outlineButtonStyle()}
                hoverStyle={{ backgroundColor: palette().cardHover }}
                disabledStyle={{ opacity: 0.5 }}
              >
                <Text style={outlineButtonTextStyle()}>{t("triggerReset")}</Text>
              </Button>
            </View>
          </If>
        </View>
      </Scroll>

      <View style={sheetFooterStyle()}>
        <If when={props.confirming}>
          <View testID="delete-confirm" style={{ gap: 7 }}>
            <Text style={deleteConfirmTitleStyle()}>
              {t("deleteConfirmTitle", { title: props.title })}
            </Text>
            <Text style={deleteConfirmDescStyle()}>{t("deleteConfirmDesc")}</Text>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Button
                testID="detail-delete-confirm"
                accessibilityLabel={t("deleteConfirmAction")}
                busy={props.deleting}
                disabled={props.deleting}
                onPress={props.onConfirmDelete}
                style={deleteConfirmButtonStyle()}
                hoverStyle={{ backgroundColor: palette().warnSoft }}
                disabledStyle={{ opacity: 0.55 }}
              >
                <Text style={deleteConfirmButtonTextStyle()}>
                  {props.deleting ? t("deleteDeleting") : t("deleteConfirmAction")}
                </Text>
              </Button>
              <Button
                testID="detail-delete-cancel"
                accessibilityLabel={t("deleteCancel")}
                disabled={props.deleting}
                onPress={props.onCancelDelete}
                style={outlineButtonStyle()}
                hoverStyle={{ backgroundColor: palette().cardHover }}
                disabledStyle={{ opacity: 0.5 }}
              >
                <Text style={outlineButtonTextStyle()}>{t("deleteCancel")}</Text>
              </Button>
            </View>
          </View>
        </If>

        <View style={sheetActionRowStyle()}>
          <If when={!props.confirming}>
            <Button
              testID="detail-delete"
              accessibilityLabel={t("deleteTask")}
              onPress={props.onAskDelete}
              style={deleteLinkStyle()}
              hoverStyle={{ backgroundColor: palette().warnSoft }}
            >
              <Text style={deleteLinkTextStyle()}>{t("deleteTask")}</Text>
            </Button>
          </If>
          <View style={{ flex: 1 }} />
          <If when={!props.confirming}>
            <Button
              testID="detail-edit"
              accessibilityLabel={t("detailEdit")}
              onPress={props.onEdit}
              style={outlineButtonStyle()}
              hoverStyle={{ backgroundColor: palette().cardHover }}
            >
              <Text style={outlineButtonTextStyle()}>{t("detailEdit")}</Text>
            </Button>
          </If>
          <Button
            testID="detail-settings-close-bottom"
            accessibilityLabel={t("settingsClose")}
            onPress={props.onClose}
            style={outlineButtonStyle()}
            hoverStyle={{ backgroundColor: palette().cardHover }}
          >
            <Text style={outlineButtonTextStyle()}>{t("settingsClose")}</Text>
          </Button>
        </View>
      </View>
    </View>
  );
}

/** One plain section: a quiet label, then its content, separated by air. */
function SheetSection(props: { label: string; children?: JSX.Element }) {
  return (
    <View style={{ gap: 8 }}>
      <Text style={sheetLabelStyle()}>{props.label}</Text>
      {props.children}
    </View>
  );
}

/** The next trigger as a plain date, `YYYY-MM-DD HH:mm`. */
function formatNextRun(ms: number): string {
  const date = new Date(ms);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(
    date.getHours(),
  )}:${pad2(date.getMinutes())}`;
}

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

/* ------------------------------------------------------------------ */
/* Styles                                                              */
/* ------------------------------------------------------------------ */

function topBarStyle(): ViewStyle {
  return {
    flexShrink: 0,
    paddingHorizontal: 22,
    paddingTop: 2,
    paddingBottom: 10,
    gap: 8,
  };
}

/** Row one: back, the title on one line, and the time at the far right. */
function titleRowStyle(): ViewStyle {
  return {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  };
}

/** Row two: the history stepper, then the quiet actions at the right. */
function toolbarRowStyle(): ViewStyle {
  return {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  };
}

function historySlotStyle(): ViewStyle {
  return {
    flex: 1,
    minWidth: 0,
  };
}

function backButtonStyle(): ViewStyle {
  return {
    height: 24,
    paddingRight: 2,
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
  };
}

function backButtonTextStyle(): TextStyle {
  return {
    fontSize: 22,
    lineHeight: 22,
    fontWeight: 400,
    color: palette().textSecondary,
  };
}

/** The title takes every point between the back control and the time, and
 *  stays on one line, so the top of the page reads as its name. */
function detailTitleStyle(): TextStyle {
  return {
    flex: 1,
    minWidth: 0,
    fontSize: typography.title,
    lineHeight: lineHeights.title,
    fontWeight: 600,
    letterSpacing: -0.1,
    color: palette().textPrimary,
    numberOfLines: 1,
  };
}

/** The trigger time rests on the title's line, at the far right. */
function detailScheduleStyle(): TextStyle {
  return {
    flexShrink: 0,
    maxWidth: 168,
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: palette().textTertiary,
    numberOfLines: 1,
    textAlign: "right",
  };
}

/** The three actions share one quiet outline: transparent with a hairline. */
function actionGroupStyle(): ViewStyle {
  return {
    flexShrink: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  };
}

function barButtonStyle(): ViewStyle {
  return {
    height: 28,
    flexShrink: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 8,
    paddingVertical: 0,
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: palette().border,
    backgroundColor: "transparent",
  };
}

function barGlyphStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: palette().textTertiary,
  };
}

function barTextStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 550,
    color: palette().textPrimary,
    numberOfLines: 1,
  };
}

/** The only floating layer on the page: overlay, hairline and shadow. Its
 *  size is capped no matter how long the routine's words are. */
function sheetStyle(): ViewStyle {
  return {
    width: 340,
    maxHeight: 460,
    backgroundColor: palette().overlay,
    borderWidth: 1,
    borderColor: palette().border,
    borderRadius: radii.card,
    padding: 18,
    boxShadow: "0 18px 48px #00000052",
  };
}

function sheetBodyStyle(): ViewStyle {
  return {
    gap: 18,
    maxHeight: 424,
  };
}

function sheetHeaderStyle(): ViewStyle {
  return {
    flexShrink: 0,
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
  };
}

function sheetTitleStyle(): TextStyle {
  return {
    fontSize: typography.title,
    lineHeight: lineHeights.title,
    fontWeight: 600,
    letterSpacing: -0.1,
    color: palette().textPrimary,
  };
}

function sheetScheduleStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: palette().textTertiary,
    numberOfLines: 2,
  };
}

function closeButtonStyle(): ViewStyle {
  return {
    width: 26,
    height: 26,
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radii.control,
    backgroundColor: "transparent",
  };
}

function closeButtonTextStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 500,
    color: palette().textTertiary,
  };
}

function sheetLabelStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 550,
    color: palette().textSecondary,
  };
}

function sheetProseStyle(): TextStyle {
  return {
    fontSize: typography.body,
    lineHeight: lineHeights.body,
    color: palette().textPrimary,
  };
}

function nextRunStyle(): TextStyle {
  return {
    fontSize: typography.body,
    lineHeight: lineHeights.body,
    fontVariant: ["tabular-nums"],
    color: palette().textSecondary,
  };
}

function sheetRowTitleStyle(): TextStyle {
  return {
    fontSize: typography.body,
    lineHeight: lineHeights.body,
    fontWeight: 500,
    color: palette().textPrimary,
  };
}

function sheetHintStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: palette().textTertiary,
  };
}

function triggerRowStyle(): ViewStyle {
  return {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  };
}

function sheetFooterStyle(): ViewStyle {
  return {
    flexShrink: 0,
    gap: 12,
  };
}

function sheetActionRowStyle(): ViewStyle {
  return {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  };
}

function switchTrackStyle(checked: boolean): ViewStyle {
  return {
    width: 38,
    height: 22,
    borderRadius: 11,
    padding: 3,
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: checked ? palette().toggleOn : palette().toggleOff,
  };
}

function switchThumbStyle(checked: boolean): ViewStyle {
  return {
    width: 16,
    height: 16,
    borderRadius: 8,
    backgroundColor: "#FFFFFF",
    transform: checked ? "translateX(16px)" : "translateX(0px)",
  };
}

/** A light-outline control: transparent, one hairline, no second surface. */
function outlineButtonStyle(): ViewStyle {
  return {
    flexShrink: 0,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: palette().border,
    backgroundColor: "transparent",
  };
}

function outlineButtonTextStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 550,
    color: palette().textSecondary,
  };
}

function deleteLinkStyle(): ViewStyle {
  return {
    paddingHorizontal: 4,
    paddingVertical: 4,
    borderRadius: radii.control,
  };
}

function deleteLinkTextStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 550,
    color: "#D97777",
  };
}

function deleteConfirmTitleStyle(): TextStyle {
  return {
    fontSize: typography.body,
    lineHeight: lineHeights.body,
    fontWeight: 550,
    color: palette().textPrimary,
  };
}

function deleteConfirmDescStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: palette().textSecondary,
  };
}

function deleteConfirmButtonStyle(): ViewStyle {
  return {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: radii.control,
    backgroundColor: palette().warnSoft,
  };
}

function deleteConfirmButtonTextStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 600,
    color: palette().warnText,
  };
}
