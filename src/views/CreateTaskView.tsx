/**
 * The natural-language composer: one sentence in, a confirmed routine out.
 *
 * The flow is deliberately narrow. The user writes (or picks) a sentence,
 * presses Understand, and reads a card that restates the plan in words —
 * never the schedule's internal rule. Feedback in the card refines the same
 * plan round by round, and one primary action turns it into a task.
 *
 * The composer sits straight on the canvas: the sentence is one recessed
 * `well` field with a hairline of its own, and the single action waits below
 * it, aligned to the right. Nothing wraps the input in a second surface, so
 * the page reads as one writing area. The confirmation below is the only
 * `card` on the page; inside it, inset hairlines separate the header band,
 * the recognised fields, the adjustment row and the final action.
 *
 * The component body runs once; every signal is read inside JSX so each
 * binding follows the store on its own.
 */

import { Text, View, signal } from "nsh";
import type { InputStyle, TextStyle, ViewStyle } from "nsh";
import { Button, Input } from "nsh/base";
import { t } from "nsh/i18n";
import * as api from "../api/chrono";
import type { TaskDraft } from "../api/chrono";
import {
  palette,
  refreshTasks,
  setActiveTab,
  settings,
  showToast,
} from "../state/appStore";
import { lineHeights, radii, typography } from "../theme/tokens";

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

/** `table`, `report` or `summary`, in the user's language. */
function outputText(mode: string): string {
  if (mode === "table") return t("outputTable");
  if (mode === "report" || mode === "markdown") return t("outputReport");
  return t("outputSummary");
}

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

export default function CreateTaskView() {
  const composer = signal("");
  const feedback = signal("");
  const draft = signal<TaskDraft | null>(null);
  /** The sentence the current draft came from, kept for the final create. */
  const understoodInput = signal("");
  const parsing = signal(false);
  const refining = signal(false);
  const creating = signal(false);
  const elapsedSec = signal(0);
  const spinFrame = signal(0);
  const notice = signal<string | null>(null);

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

  async function understand(): Promise<void> {
    const text = composer().trim();
    if (text.length === 0) {
      notice.set(t("understandNeedsInput"));
      return;
    }
    parsing.set(true);
    notice.set(null);
    const stopTimer = startTimer();
    try {
      const result = await api.parseIntent(text, localeTag());
      if (result.ok && result.draft !== null) {
        draft.set(result.draft);
        understoodInput.set(text);
        feedback.set("");
      } else {
        notice.set(result.errorMessage || t("createFailed"));
      }
    } catch {
      notice.set(t("createFailed"));
    } finally {
      stopTimer();
      parsing.set(false);
    }
  }

  async function refine(): Promise<void> {
    const current = draft();
    if (current === null || refining()) return;
    const text = feedback().trim();
    if (text.length === 0) {
      notice.set(t("refineNeedsFeedback"));
      return;
    }
    refining.set(true);
    notice.set(null);
    const stopTimer = startTimer();
    try {
      const result = await api.refineIntent(current, text, localeTag());
      if (result.ok && result.draft !== null) {
        draft.set(result.draft);
        feedback.set("");
      } else {
        notice.set(result.errorMessage || t("createFailed"));
      }
    } catch {
      notice.set(t("createFailed"));
    } finally {
      stopTimer();
      refining.set(false);
    }
  }

  async function confirm(): Promise<void> {
    const current = draft();
    if (current === null || creating()) return;
    creating.set(true);
    notice.set(null);
    try {
      const result = await api.createTask(current, understoodInput());
      if (result.ok) {
        await refreshTasks();
        draft.set(null);
        composer.set("");
        feedback.set("");
        understoodInput.set("");
        showToast(t("taskCreated"));
        setActiveTab("tasks");
      } else {
        notice.set(t("createFailed"));
      }
    } catch {
      notice.set(t("createFailed"));
    } finally {
      creating.set(false);
    }
  }

  return (
    <View testID="create-view" style={{ gap: 14, paddingTop: 4, paddingBottom: 28 }}>
      <View style={composerBlockStyle()}>
        <Input
          testID="create-input"
          value={composer()}
          placeholder={t("createComposerPlaceholder")}
          accessibilityLabel={t("createComposerLabel")}
          multiline
          onChange={(event) => composer.set(event.value)}
          style={composerStyle()}
        />

        <View style={composerFooterStyle()}>
          <Button
            testID="understand-action"
            accessibilityLabel={t("createUnderstand")}
            busy={parsing()}
            disabled={parsing() || composer().trim().length === 0}
            onPress={() => {
              void understand();
            }}
            style={understandButtonStyle(draft() !== null)}
            hoverStyle={
              draft() !== null
                ? { backgroundColor: palette().cardHover }
                : { backgroundColor: palette().primaryButtonHover }
            }
            disabledStyle={{ opacity: draft() !== null ? 0.45 : 0.4 }}
          >
            <Text style={understandTextStyle(draft() !== null)}>
              {parsing() ? busyLabel(t("createUnderstanding")) : t("createUnderstand")}
            </Text>
          </Button>
        </View>
      </View>

      <If when={notice() !== null}>
        <View testID="create-notice" style={noticeStyle()}>
          <Text style={noticeTextStyle()}>{notice() ?? ""}</Text>
        </View>
      </If>

      <If when={draft()}>
        {(current) => (
          <View testID="intent-card" style={intentCardStyle()}>
            <View style={intentFieldsStyle()}>
              <Detail label={t("intentNameLabel")} value={current().title} emphasis />
              <Detail label={t("intentScheduleLabel")} value={scheduleText(current())} />
              <Detail label={t("intentSummaryLabel")} value={current().summaryHuman} />
              <Detail label={t("intentOutputLabel")} value={outputText(current().outputMode)} />
            </View>

            <View style={refineRowStyle()}>
              <Input
                testID="refine-input"
                value={feedback()}
                placeholder={t("refinePlaceholder")}
                accessibilityLabel={t("refineLabel")}
                onChange={(event) => feedback.set(event.value)}
                style={refineInputStyle()}
              />
              <Button
                testID="refine-action"
                accessibilityLabel={t("refineAction")}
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
                  {refining() ? busyLabel(t("refining")) : t("refineAction")}
                </Text>
              </Button>
            </View>

            <View style={confirmRowStyle()}>
              <Button
                testID="confirm-create"
                accessibilityLabel={t("confirmCreate")}
                busy={creating()}
                disabled={creating()}
                onPress={() => {
                  void confirm();
                }}
                style={confirmButtonStyle()}
                hoverStyle={{ backgroundColor: palette().primaryButtonHover }}
                disabledStyle={{ opacity: 0.6 }}
              >
                <Text style={confirmButtonTextStyle()}>
                  {creating() ? t("creating") : t("confirmCreate")}
                </Text>
              </Button>
            </View>
          </View>
        )}
      </If>
    </View>
  );
}

/* ------------------------------------------------------------------ */
/* Pieces                                                              */
/* ------------------------------------------------------------------ */

/** One recognised field: a quiet 64pt label column and the value beside it. */
function Detail(props: { label: string; value: string; emphasis?: boolean }) {
  return (
    <View style={detailRowStyle()}>
      <Text style={detailLabelStyle()}>{props.label}</Text>
      <Text style={detailValueStyle(props.emphasis === true)}>{props.value}</Text>
    </View>
  );
}

/* ------------------------------------------------------------------ */
/* Styles                                                              */
/* ------------------------------------------------------------------ */

/** The writing area: field and its one action, with no shell around them. */
function composerBlockStyle(): ViewStyle {
  return {
    gap: 10,
  };
}

/** The sentence sits in a recessed well, so it reads as writable. */
function composerStyle(): InputStyle {
  return {
    minHeight: 112,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 8,
    backgroundColor: palette().well,
    borderWidth: 1,
    borderColor: palette().border,
    fontSize: typography.base,
    lineHeight: lineHeights.base,
    color: palette().textPrimary,
    placeholderColor: palette().textTertiary,
    caretColor: palette().accentText,
  };
}

function composerFooterStyle(): ViewStyle {
  return {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
  };
}

/** Before a draft exists this is the view's one solid action. */
function understandButtonStyle(outline: boolean): ViewStyle {
  if (!outline) {
    return {
      alignItems: "center",
      justifyContent: "center",
      paddingHorizontal: 16,
      paddingVertical: 7,
      borderRadius: radii.control,
      backgroundColor: palette().primaryButton,
    };
  }
  return {
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: palette().border,
    backgroundColor: "transparent",
  };
}

function understandTextStyle(outline: boolean): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 550,
    color: outline ? palette().textSecondary : palette().primaryButtonText,
  };
}

/** One single-layer card: plain rows and air, with no inner rules. */
function intentCardStyle(): ViewStyle {
  return {
    backgroundColor: palette().card,
    borderWidth: 1,
    borderColor: palette().border,
    borderRadius: radii.card,
    padding: 16,
    gap: 14,
  };
}

function intentFieldsStyle(): ViewStyle {
  return {
    gap: 10,
  };
}

function detailRowStyle(): ViewStyle {
  return {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
  };
}

function detailLabelStyle(): TextStyle {
  return {
    width: 64,
    flexShrink: 0,
    paddingTop: 2,
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: palette().textTertiary,
  };
}

function detailValueStyle(emphasis: boolean): TextStyle {
  return {
    flex: 1,
    minWidth: 0,
    fontSize: typography.base,
    lineHeight: lineHeights.base,
    fontWeight: emphasis ? 550 : 400,
    color: palette().textPrimary,
  };
}

function refineRowStyle(): ViewStyle {
  return {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  };
}

/** A very light inline field: the sentence stays the page's one well. */
function refineInputStyle(): InputStyle {
  return {
    flex: 1,
    minWidth: 0,
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: radii.control,
    backgroundColor: palette().well,
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: palette().textPrimary,
    placeholderColor: palette().textTertiary,
    caretColor: palette().accentText,
  };
}

/** The one solid action after a draft exists, aligned right, never full width. */
function confirmRowStyle(): ViewStyle {
  return {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
  };
}

function confirmButtonStyle(): ViewStyle {
  return {
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 18,
    paddingVertical: 9,
    borderRadius: radii.control,
    backgroundColor: palette().primaryButton,
  };
}

function confirmButtonTextStyle(): TextStyle {
  return {
    fontSize: typography.body,
    lineHeight: lineHeights.body,
    fontWeight: 550,
    color: palette().primaryButtonText,
  };
}

function outlineButtonStyle(): ViewStyle {
  return {
    flexShrink: 0,
    paddingHorizontal: 12,
    paddingVertical: 7,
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
