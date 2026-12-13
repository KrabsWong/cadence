/**
 * The centered edit dialog: rename a routine, or adjust its plan in one
 * sentence, then save it in place.
 *
 * Like the delete confirmation and About dialogs, it is rendered at the
 * canvas root and owns no look of its own: a transparent full-window layer
 * centers one `overlay` card with a hairline and a shadow. Escape and a
 * backdrop press close it through the platform Dialog's defaults.
 *
 * The card is a single surface: plain labels, a recessed `well` field for
 * each input, and a two-line preview. Nothing is nested in a second shell,
 * so a rename stays one quiet step.
 */

import { Text, View, effect, signal } from "nsh";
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
import { lineHeights, radii, typography } from "../theme/tokens";

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

/** The language the core should answer in. */
function localeTag(): string {
  return settings()?.locale === "en" ? "en" : "zh-CN";
}

/** The schedule as a person would say it, never the underlying rule. */
function scheduleText(draft: TaskDraft): string {
  const english = draft.scheduleHumanEn.trim();
  const chinese = draft.scheduleHumanZh.trim();
  if (localeTag() === "en") return english.length > 0 ? english : chinese;
  return chinese.length > 0 ? chinese : english;
}

/** What the routine will do, in one plain line. */
function summaryText(draft: TaskDraft): string {
  const summary = draft.summaryHuman.trim();
  return summary.length > 0 ? summary : draft.title.trim();
}

/** The draft an edit starts from: the stored task, with its own sentence
 *  standing in for the plain-language summary the task does not keep. */
function draftFromTask(task: TaskItem): TaskDraft {
  const input = task.userInput.trim();
  return {
    title: task.title,
    cronExpr: task.cronExpr,
    scheduleHumanZh: task.scheduleHumanZh,
    scheduleHumanEn: task.scheduleHumanEn,
    taskPrompt: task.taskPrompt,
    outputMode: task.outputMode,
    iconType: task.iconType,
    summaryHuman: input.length > 0 ? input : task.title,
  };
}

export default function EditTaskDialog() {
  const title = signal("");
  const feedback = signal("");
  const draft = signal<TaskDraft | null>(null);
  const refining = signal(false);
  const saving = signal(false);
  const elapsedSec = signal(0);
  const spinFrame = signal(0);
  const notice = signal<string | null>(null);

  // Each open starts from the routine being edited, never from the last
  // dialog's leftovers. Reading only the pending task keeps typing local.
  effect(() => {
    const target = pendingEditTask();
    if (target === null) return;
    title.set(target.title);
    feedback.set("");
    draft.set(draftFromTask(target));
    notice.set(null);
  });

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

  function previewSchedule(): string {
    const current = draft();
    return current === null ? "" : scheduleText(current);
  }

  function previewSummary(): string {
    const current = draft();
    return current === null ? "" : summaryText(current);
  }

  async function refine(): Promise<void> {
    const current = draft();
    if (current === null || refining()) return;
    const text = feedback().trim();
    if (text.length === 0) return;

    const targetId = pendingEditTask()?.id ?? "";
    const base: TaskDraft = { ...current, title: title().trim() || current.title };
    refining.set(true);
    notice.set(null);
    const stopTimer = startTimer();
    try {
      const result = await api.refineIntent(base, text, localeTag());
      // A dialog that moved on to another task never takes this answer.
      if ((pendingEditTask()?.id ?? "") !== targetId) return;
      if (result.ok && result.draft !== null) {
        draft.set(result.draft);
        title.set(result.draft.title);
        feedback.set("");
      } else {
        notice.set(result.errorMessage || t("editFailed"));
      }
    } catch {
      if ((pendingEditTask()?.id ?? "") === targetId) notice.set(t("editFailed"));
    } finally {
      stopTimer();
      refining.set(false);
    }
  }

  async function save(): Promise<void> {
    const target = pendingEditTask();
    const current = draft();
    if (target === null || current === null || saving()) return;
    const nextTitle = title().trim();
    if (nextTitle.length === 0) return;

    const nextDraft: TaskDraft = { ...current, title: nextTitle };
    saving.set(true);
    notice.set(null);
    try {
      // The user's original sentence stays the routine's plain-language
      // description; only the plan and the name change here.
      const result = await api.updateTask(target.id, nextDraft, target.userInput);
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

        <View style={{ gap: 6 }}>
          <Text style={fieldLabelStyle()}>{t("intentNameLabel")}</Text>
          <Input
            testID="edit-title-input"
            value={title()}
            placeholder={t("intentNameLabel")}
            accessibilityLabel={t("intentNameLabel")}
            onChange={(event) => title.set(event.value)}
            style={singleLineInputStyle()}
          />
        </View>

        <View style={{ gap: 6 }}>
          <Text style={fieldLabelStyle()}>{t("editFeedbackLabel")}</Text>
          <View style={refineRowStyle()}>
            <Input
              testID="edit-feedback-input"
              value={feedback()}
              placeholder={t("editFeedbackPlaceholder")}
              accessibilityLabel={t("editFeedbackLabel")}
              onChange={(event) => feedback.set(event.value)}
              style={feedbackInputStyle()}
            />
            <Button
              testID="edit-refine-button"
              accessibilityLabel={t("editRefine")}
              busy={refining()}
              disabled={refining() || feedback().trim().length === 0}
              onPress={() => {
                void refine();
              }}
              style={outlineButtonStyle()}
              hoverStyle={{ backgroundColor: palette().cardHover }}
              disabledStyle={{ opacity: 0.45 }}
            >
              <Text style={outlineButtonTextStyle()}>
                {refining() ? busyLabel(t("editRefining")) : t("editRefine")}
              </Text>
            </Button>
          </View>
        </View>

        <View style={previewStyle()}>
          <PreviewRow
            testID="edit-preview-schedule"
            label={t("intentScheduleLabel")}
            value={previewSchedule()}
          />
          <PreviewRow
            testID="edit-preview-summary"
            label={t("intentSummaryLabel")}
            value={previewSummary()}
          />
        </View>

        <If when={notice() !== null}>
          <View testID="edit-notice" style={noticeStyle()}>
            <Text style={noticeTextStyle()}>{notice() ?? ""}</Text>
          </View>
        </If>

        <View style={footerStyle()}>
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
          <Button
            testID="edit-save"
            accessibilityLabel={t("editSave")}
            busy={saving()}
            disabled={saving() || title().trim().length === 0}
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
    </Dialog>
  );
}

/** One plain preview line: a quiet label and the value beside it. */
function PreviewRow(props: { testID: string; label: string; value: string }) {
  return (
    <View style={previewRowStyle()}>
      <Text style={previewLabelStyle()}>{props.label}</Text>
      <Text testID={props.testID} style={previewValueStyle()}>
        {props.value}
      </Text>
    </View>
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
    width: 390,
    maxWidth: "100%",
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
    borderColor: palette().border,
    fontSize: typography.body,
    lineHeight: lineHeights.body,
    color: palette().textPrimary,
    placeholderColor: palette().textTertiary,
    caretColor: palette().accentText,
  };
}

function refineRowStyle(): ViewStyle {
  return {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  };
}

function feedbackInputStyle(): InputStyle {
  return {
    flex: 1,
    minWidth: 0,
    height: 32,
    paddingHorizontal: 10,
    paddingVertical: 0,
    borderRadius: radii.control,
    backgroundColor: palette().well,
    borderWidth: 1,
    borderColor: palette().border,
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: palette().textPrimary,
    placeholderColor: palette().textTertiary,
    caretColor: palette().accentText,
  };
}

function previewStyle(): ViewStyle {
  return {
    gap: 7,
    paddingTop: 2,
  };
}

function previewRowStyle(): ViewStyle {
  return {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
  };
}

function previewLabelStyle(): TextStyle {
  return {
    width: 72,
    flexShrink: 0,
    paddingTop: 1,
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: palette().textTertiary,
  };
}

function previewValueStyle(): TextStyle {
  return {
    flex: 1,
    minWidth: 0,
    fontSize: typography.body,
    lineHeight: lineHeights.body,
    color: palette().textPrimary,
    numberOfLines: 4,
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
    marginTop: 2,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 8,
  };
}

function outlineButtonStyle(): ViewStyle {
  return {
    flexShrink: 0,
    height: 30,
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

function cancelButtonStyle(): ViewStyle {
  return {
    height: 30,
    paddingHorizontal: 12,
    borderRadius: radii.control,
    backgroundColor: palette().card,
    borderWidth: 1,
    borderColor: palette().border,
    alignItems: "center",
    justifyContent: "center",
  };
}

function cancelButtonTextStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 500,
    color: palette().textPrimary,
  };
}

function saveButtonStyle(): ViewStyle {
  return {
    height: 30,
    paddingHorizontal: 14,
    borderRadius: radii.control,
    backgroundColor: palette().primaryButton,
    alignItems: "center",
    justifyContent: "center",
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
