/**
 * The centered edit dialog: the same two documents as the new-routine page,
 * opened on an existing routine.
 *
 * The name and the user's original document (what it does) are editable. The
 * polished plan beneath them is read-only: pressing `刷新预期结果` asks the
 * assistant to rebuild it — and the natural-language trigger time — from the
 * document as it stands now.
 *
 * Like the delete confirmation and About dialogs, it is rendered at the
 * canvas root and owns no look of its own: a transparent full-window layer
 * centers one `overlay` card with a hairline and a shadow. Escape and a
 * backdrop press close it through the platform Dialog's defaults.
 */

import { Scroll, Text, View, effect, signal } from "nsh";
import type { InputStyle, TextStyle, ViewStyle } from "nsh";
import { Button, Dialog, Input } from "nsh/base";
import { t } from "nsh/i18n";
import * as api from "../api/chrono";
import type { TaskDraft, TaskItem } from "../api/chrono";
import {
  cancelEditTask,
  palette,
  pendingEditTask,
  refreshTasks,
  settings,
  showToast,
} from "../state/appStore";
import {
  buildScheduleFromManual,
  createDefaultManualSchedule,
  parseCronToManual,
} from "../state/scheduleBuilder";
import type { ManualScheduleConfig } from "../state/scheduleBuilder";
import { lineHeights, radii, typography } from "../theme/tokens";
import PlanStepsPreview from "./PlanStepsPreview";
import SchedulePicker from "./SchedulePicker";
import type { ScheduleMode } from "./SchedulePicker";

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

/** The language the core should answer in. */
function localeTag(): string {
  return settings()?.locale === "en" ? "en" : "zh-CN";
}

/** The schedule as a person would say it, never the underlying rule. */
function scheduleText(draft: TaskDraft | null): string {
  if (draft === null) return "";
  const english = draft.scheduleHumanEn.trim();
  const chinese = draft.scheduleHumanZh.trim();
  if (localeTag() === "en") return english.length > 0 ? english : chinese;
  return chinese.length > 0 ? chinese : english;
}

/** The user's original document: what they wrote, or the stored input. */
function originalDocument(task: TaskItem): string {
  const plan = (task.whatItDoes ?? "").trim();
  if (plan.length > 0) return plan;
  const input = task.userInput.trim();
  return input.length > 0 ? input : task.title;
}

/** The draft an edit starts from: the stored routine, its document and its
 *  polished plan. */
function draftFromTask(task: TaskItem): TaskDraft {
  return {
    title: task.title,
    cronExpr: task.cronExpr,
    scheduleHumanZh: task.scheduleHumanZh,
    scheduleHumanEn: task.scheduleHumanEn,
    taskPrompt: task.taskPrompt,
    outputMode: task.outputMode,
    iconType: task.iconType,
    summaryHuman: originalDocument(task),
    expectedResult: (task.expectedResult ?? "").trim(),
    steps: task.steps ?? [],
  };
}

export default function EditTaskDialog() {
  const title = signal("");
  /** The user's own document, editable and never overwritten by the assistant. */
  const whatInput = signal("");
  /** The document the current plan was built from; a refresh moves it forward. */
  const syncedWhat = signal("");
  /** The polished plan and the trigger time; replaced only by a refresh. */
  const plan = signal<TaskDraft | null>(null);
  const refreshing = signal(false);
  const saving = signal(false);
  const elapsedSec = signal(0);
  const spinFrame = signal(0);
  const notice = signal<string | null>(null);
  /** Trigger-time mode: follow the plan, or use the picker's own rule. */
  const scheduleMode = signal<ScheduleMode>("auto");
  const manualSchedule = signal<ManualScheduleConfig>(createDefaultManualSchedule());
  const manualTouched = signal(false);

  // Each open starts from the routine being edited, never from the last
  // dialog's leftovers. Reading only the pending task keeps typing local.
  effect(() => {
    const target = pendingEditTask();
    if (target === null) return;
    const opening = draftFromTask(target);
    title.set(opening.title);
    whatInput.set(opening.summaryHuman);
    syncedWhat.set(opening.summaryHuman.trim());
    plan.set(opening);
    scheduleMode.set("auto");
    manualTouched.set(false);
    manualSchedule.set(parseCronToManual(opening.cronExpr));
    notice.set(null);
  });

  /** Whether the document has diverged from the plan that is on screen. */
  function whatDirty(): boolean {
    return whatInput().trim() !== syncedWhat();
  }

  /** The manual rule as a person would say it, in the current language. */
  function manualScheduleText(): string {
    const built = buildScheduleFromManual(manualSchedule());
    return localeTag() === "en" ? built.scheduleHumanEn : built.scheduleHumanZh;
  }

  /** The trigger time shown in the dialog: the manual rule wins when active. */
  function currentScheduleText(): string {
    return scheduleMode() === "manual" ? manualScheduleText() : scheduleText(plan());
  }

  function changeScheduleMode(mode: ScheduleMode): void {
    if (scheduleMode() === mode) return;
    if (mode === "manual" && !manualTouched()) {
      const current = plan();
      if (current !== null) {
        manualSchedule.set(parseCronToManual(current.cronExpr));
      }
    }
    scheduleMode.set(mode);
  }

  function changeManualSchedule(patch: Partial<ManualScheduleConfig>): void {
    manualTouched.set(true);
    manualSchedule.update((current) => ({ ...current, ...patch }));
  }

  function startTimer(): () => void {
    elapsedSec.set(0);
    spinFrame.set(0);
    const secId = setInterval(() => {
      elapsedSec.update((s) => s + 1);
    }, 1000);
    const spinId = setInterval(() => {
      spinFrame.update((f) => (f + 1) % SPINNER_FRAMES.length);
    }, 120);
    return () => {
      clearInterval(secId);
      clearInterval(spinId);
    };
  }

  function busyLabel(base: string): string {
    const glyph = SPINNER_FRAMES[spinFrame()];
    const clean = base.replace(/[…\.]+$/, "");
    const sec = elapsedSec();
    return sec > 0 ? `${glyph} ${clean} ${sec}s` : `${glyph} ${clean}`;
  }

  /** The document handed to the assistant, with the typed name as a hint. */
  function composedDocument(): string {
    const what = whatInput().trim();
    const name = title().trim();
    return name.length > 0 ? `${name}\n${what}` : what;
  }

  async function refreshPlan(): Promise<void> {
    const target = pendingEditTask();
    if (target === null || refreshing() || saving()) return;
    const what = whatInput().trim();
    if (what.length === 0) {
      notice.set(t("createNeedsInput"));
      return;
    }
    const targetId = target.id;
    refreshing.set(true);
    notice.set(null);
    const stopTimer = startTimer();
    try {
      const result = await api.parseIntent(composedDocument(), localeTag());
      // A dialog that moved on to another task never takes this answer.
      if ((pendingEditTask()?.id ?? "") !== targetId) return;
      if (result.ok && result.draft !== null) {
        // The plan is new; the user's name and document stay theirs.
        const next: TaskDraft = {
          ...result.draft,
          title: title().trim() || result.draft.title,
          summaryHuman: what,
          steps: result.draft.steps ?? [],
        };
        // In manual mode the assistant still shapes the expected result and
        // metadata, but the trigger time stays exactly what the user picked.
        if (scheduleMode() === "manual") {
          const built = buildScheduleFromManual(manualSchedule());
          next.cronExpr = built.cronExpr;
          next.scheduleHumanZh = built.scheduleHumanZh;
          next.scheduleHumanEn = built.scheduleHumanEn;
        }
        plan.set(next);
        syncedWhat.set(what);
      } else {
        notice.set(result.errorMessage || t("editFailed"));
      }
    } catch {
      if ((pendingEditTask()?.id ?? "") === targetId) notice.set(t("editFailed"));
    } finally {
      stopTimer();
      refreshing.set(false);
    }
  }

  async function save(): Promise<void> {
    const target = pendingEditTask();
    const current = plan();
    if (target === null || current === null || saving() || whatDirty()) return;
    const nextTitle = title().trim();
    if (nextTitle.length === 0) return;
    const what = whatInput().trim();
    if (what.length === 0) return;
    const expected = (current.expectedResult ?? "").trim();

    // The document and the plan stay apart: the plan is the instruction a run
    // follows, the document is kept verbatim for later edits.
    const nextDraft: TaskDraft = {
      ...current,
      title: nextTitle,
      summaryHuman: what,
      expectedResult: expected,
      taskPrompt: expected.length > 0 ? expected : what,
      steps: current.steps ?? [],
    };
    if (scheduleMode() === "manual") {
      const built = buildScheduleFromManual(manualSchedule());
      nextDraft.cronExpr = built.cronExpr;
      nextDraft.scheduleHumanZh = built.scheduleHumanZh;
      nextDraft.scheduleHumanEn = built.scheduleHumanEn;
    }
    saving.set(true);
    notice.set(null);
    try {
      const result = await api.updateTask(target.id, nextDraft, what);
      if (!result.ok) {
        notice.set(result.errorMessage || t("editFailed"));
        return;
      }
      const savedTitle = result.task?.title ?? nextTitle;
      cancelEditTask();
      await refreshTasks();
      showToast(t("editUpdatedToast", { title: savedTitle }));
    } catch {
      notice.set(t("editFailed"));
    } finally {
      saving.set(false);
    }
  }

  return (
    <Dialog
      testID="edit-task-dialog"
      open={pendingEditTask() !== null}
      role="dialog"
      animation="fade"
      accessibilityLabel={t("editTaskTitle")}
      onOpenChange={(event) => {
        if (!event.open && !saving()) cancelEditTask();
      }}
      backdropStyle={{
        backgroundColor: "#00000080",
      }}
      style={dialogLayerStyle()}
    >
      <View style={dialogCardStyle()}>
        <Text style={dialogTitleStyle()}>{t("editTaskTitle")}</Text>

        {/* The form scrolls inside the card when the dialog is taller than
            the window; the title and footer stay fixed. */}
        <Scroll
          testID="edit-form-scroll"
          style={{ flexShrink: 1 }}
          contentStyle={{ gap: 16 }}
          bounces={false}
          scrollbar={false}
        >
          <View style={{ gap: 6 }}>
            <Text style={fieldLabelStyle()}>{t("createNameLabel")}</Text>
            <Input
              testID="edit-title-input"
              value={title()}
              placeholder={t("createNamePlaceholder")}
              accessibilityLabel={t("createNameLabel")}
              onChange={(event) => title.set(event.value)}
              style={singleLineInputStyle()}
            />
          </View>

          <View style={{ gap: 6 }}>
            <Text style={fieldLabelStyle()}>{t("createWhatItDoes")}</Text>
            <Input
              testID="edit-what-input"
              value={whatInput()}
              placeholder={t("createInputPlaceholder")}
              accessibilityLabel={t("createWhatItDoes")}
              multiline
              onChange={(event) => whatInput.set(event.value)}
              style={multilineInputStyle()}
            />
          </View>

          <View style={{ gap: 6 }}>
            <Text style={fieldLabelStyle()}>{t("createTriggerTime")}</Text>
            <SchedulePicker
              mode={scheduleMode()}
              manual={manualSchedule()}
              scheduleText={currentScheduleText()}
              onModeChange={changeScheduleMode}
              onManualChange={changeManualSchedule}
              testIdPrefix="edit-"
            />
          </View>

          {/* The refreshed plan stays read-only: the document above is the only
              thing the user edits, and it scrolls inside the card when long. */}
          <View testID="edit-expected-preview" style={expectedCardStyle()}>
            <View style={expectedHeaderStyle()}>
              <Text style={expectedLabelStyle()}>{t("createExpectedResult")}</Text>
              <Text testID="edit-preview-schedule" style={expectedScheduleStyle()}>
                {currentScheduleText()}
              </Text>
            </View>
            <Scroll
              style={{ maxHeight: 180, flexShrink: 1 }}
              contentStyle={{ paddingBottom: 2 }}
              bounces={false}
              contentOffset={{ y: 0 }}
              scrollbar={false}
            >
              <Text style={expectedBodyStyle()}>
                {(plan()?.expectedResult ?? "").trim().length > 0
                  ? (plan()?.expectedResult ?? "").trim()
                  : t("editExpectedEmpty")}
              </Text>
            </Scroll>
            <If when={(plan()?.steps?.length ?? 0) >= 2}>
              <PlanStepsPreview
                testID="edit-plan-steps"
                steps={plan()?.steps ?? []}
              />
            </If>
          </View>

          <If when={whatDirty()}>
            <View testID="edit-sync-warning" style={syncWarningStyle()}>
              <Text style={syncWarningTextStyle()}>{t("editNeedsRefresh")}</Text>
            </View>
          </If>

          <If when={notice() !== null}>
            <View testID="edit-notice" style={noticeStyle()}>
              <Text style={noticeTextStyle()}>{notice() ?? ""}</Text>
            </View>
          </If>
        </Scroll>

        <View style={{ height: 1, flexShrink: 0, backgroundColor: palette().divider }} />

        {/* One action bar, as on the new-routine page: Cancel on the left,
            the plan request and the save together on the right. */}
        <View testID="edit-footer" style={footerStyle()}>
          <Button
            testID="edit-cancel"
            accessibilityLabel={t("editCancel")}
            disabled={saving()}
            onPress={cancelEditTask}
            style={cancelButtonStyle()}
            hoverStyle={{ backgroundColor: palette().cardHover }}
            disabledStyle={{ opacity: 0.5 }}
          >
            <Text style={cancelButtonTextStyle()}>{t("editCancel")}</Text>
          </Button>

          <View style={footerActionsStyle()}>
            <Button
              testID="edit-refresh-button"
              accessibilityLabel={t("editRefreshPlan")}
              busy={refreshing()}
              disabled={refreshing() || saving() || whatInput().trim().length === 0}
              onPress={() => {
                void refreshPlan();
              }}
              style={warnOutlineButtonStyle()}
              hoverStyle={{
                backgroundColor: `${palette().warnText}1F`,
                borderColor: palette().warnText,
              }}
              disabledStyle={{ opacity: 0.45 }}
            >
              <Text style={warnOutlineButtonTextStyle()}>
                {refreshing() ? busyLabel(t("editRefreshPlan")) : t("editRefreshPlan")}
              </Text>
            </Button>

            <Button
              testID="edit-save"
              accessibilityLabel={t("editSave")}
              busy={saving()}
              disabled={
                saving() ||
                refreshing() ||
                title().trim().length === 0 ||
                whatInput().trim().length === 0 ||
                whatDirty()
              }
              onPress={() => {
                void save();
              }}
              style={saveButtonStyle()}
              hoverStyle={{ backgroundColor: palette().primaryButtonHover }}
              disabledStyle={{ opacity: 0.55 }}
            >
              <Text style={saveButtonTextStyle()}>
                {saving() ? t("editSaving") : t("editSave")}
              </Text>
            </Button>
          </View>
        </View>
      </View>
    </Dialog>
  );
}

/* ------------------------------------------------------------------ */
/* Styles                                                              */
/* ------------------------------------------------------------------ */

function dialogLayerStyle(): ViewStyle {
  return {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 24,
    backgroundColor: "transparent",
  };
}

function dialogCardStyle(): ViewStyle {
  return {
    width: 416,
    maxWidth: "100%",
    maxHeight: "90%",
    padding: 22,
    gap: 16,
    borderRadius: radii.card,
    backgroundColor: palette().overlay,
    borderWidth: 1,
    borderColor: palette().border,
    boxShadow: "0 24px 64px #00000070",
  };
}

function dialogTitleStyle(): TextStyle {
  return {
    fontSize: typography.heading,
    lineHeight: lineHeights.heading,
    fontWeight: 600,
    letterSpacing: -0.2,
    color: palette().textPrimary,
  };
}

function fieldLabelStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 550,
    color: palette().textSecondary,
  };
}

function singleLineInputStyle(): InputStyle {
  return {
    height: 32,
    paddingHorizontal: 10,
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

/** The document field shares the same recessed well as the name. */
function multilineInputStyle(): InputStyle {
  return {
    minHeight: 88,
    maxHeight: 160,
    paddingHorizontal: 10,
    paddingVertical: 8,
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

function actionRowStyle(): ViewStyle {
  return {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
  };
}

function expectedCardStyle(): ViewStyle {
  return {
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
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
    gap: 10,
  };
}

function expectedLabelStyle(): TextStyle {
  return {
    flexShrink: 0,
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 550,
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

function syncWarningStyle(): ViewStyle {
  return {
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 8,
    backgroundColor: palette().warnSoft,
    borderWidth: 1,
    borderColor: `${palette().warnText}55`,
  };
}

function syncWarningTextStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: palette().warnText,
  };
}

function noticeStyle(): ViewStyle {
  return {
    paddingHorizontal: 12,
    paddingVertical: 9,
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

function footerStyle(): ViewStyle {
  return {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  };
}

/** The right-hand pair: the plan request, then the commit. */
function footerActionsStyle(): ViewStyle {
  return {
    flexShrink: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  };
}

/** Refreshing overwrites the expected result, so it reads as a warning action. */
function warnOutlineButtonStyle(): ViewStyle {
  return {
    height: 32,
    paddingHorizontal: 12,
    paddingVertical: 0,
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: `${palette().warnText}55`,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    backgroundColor: palette().warnSoft,
  };
}

function warnOutlineButtonTextStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 550,
    color: palette().warnText,
    numberOfLines: 1,
  };
}

function cancelButtonStyle(): ViewStyle {
  return {
    height: 32,
    paddingHorizontal: 12,
    paddingVertical: 0,
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: palette().border,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    backgroundColor: palette().card,
  };
}

function cancelButtonTextStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 500,
    color: palette().textPrimary,
    numberOfLines: 1,
  };
}

function saveButtonStyle(): ViewStyle {
  return {
    height: 32,
    paddingHorizontal: 12,
    paddingVertical: 0,
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: "transparent",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    backgroundColor: palette().primaryButton,
  };
}

function saveButtonTextStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 600,
    color: palette().primaryButtonText,
    numberOfLines: 1,
  };
}
