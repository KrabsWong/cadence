/**
 * The new-routine page: a quiet two-step form, not a conversation.
 *
 * Step one asks for the three things a person actually knows — a name (if
 * they have one), what needs doing, and what they hope to see. It sits
 * straight on the canvas: labelled fields with no outer card, one primary
 * action at the right.
 *
 * Step two restates the recognised schedule on a compact line, then hands
 * the same fields back for direct editing instead of showing a read-only
 * bubble. A light optional row can ask the engine to recalculate the time,
 * but it never takes focus away from the form. One final action creates the
 * routine.
 *
 * The component body runs once; every signal is read inside JSX so each
 * binding follows the store on its own.
 */

import { Text, View, signal } from "nsh";
import type { InputStyle, JSX, TextStyle, ViewStyle } from "nsh";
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

/** The internal instruction, kept in step when the user rewrites the plan. */
function promptFromPlan(summary: string, expected: string): string {
  if (expected.length === 0) return summary;
  return `${summary}\n\n${t("createExpectedResult")}: ${expected}`;
}

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

export default function CreateTaskView() {
  /** Step one's three answers, kept while step two is open. */
  const nameInput = signal("");
  const whatInput = signal("");
  const expectedInput = signal("");

  /** The recognised plan, edited directly on step two. */
  const draft = signal<TaskDraft | null>(null);
  /** The sentence the draft came from, kept for the final create. */
  const understoodInput = signal("");
  /** Whether the user has rewritten the name inside step two. */
  const titleTouched = signal(false);
  /** The plan as the engine first returned it, to notice manual edits. */
  const baseSummary = signal("");
  const baseExpected = signal("");

  const feedback = signal("");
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

  /** Joins the filled fields into one clear description for the engine. */
  function composedInput(): string {
    const segments: string[] = [];
    const name = nameInput().trim();
    if (name.length > 0) segments.push(`${t("intentNameLabel")}: ${name}`);
    segments.push(`${t("createWhatItDoes")}: ${whatInput().trim()}`);
    const expected = expectedInput().trim();
    if (expected.length > 0) {
      segments.push(`${t("createExpectedResult")}: ${expected}`);
    }
    return segments.join("\n");
  }

  /** Takes the engine's answer, honouring a name the user already wrote. */
  function acceptDraft(next: TaskDraft, keepCurrentTitle: boolean): void {
    const resolved: TaskDraft = { ...next };
    const typedName = nameInput().trim();
    if (typedName.length > 0 && !keepCurrentTitle) resolved.title = typedName;
    if (keepCurrentTitle) {
      const current = draft();
      if (current !== null && current.title.trim().length > 0) {
        resolved.title = current.title.trim();
      }
    }
    if ((resolved.summaryHuman ?? "").trim().length === 0) {
      resolved.summaryHuman = whatInput().trim();
    }
    if ((resolved.expectedResult ?? "").trim().length === 0) {
      resolved.expectedResult = expectedInput().trim();
    }
    draft.set(resolved);
    baseSummary.set((resolved.summaryHuman ?? "").trim());
    baseExpected.set((resolved.expectedResult ?? "").trim());
  }

  async function goToReview(): Promise<void> {
    if (parsing()) return;
    const what = whatInput().trim();
    if (what.length === 0) {
      notice.set(t("createNeedsInput"));
      return;
    }
    const text = composedInput();
    parsing.set(true);
    notice.set(null);
    const stopTimer = startTimer();
    try {
      const result = await api.parseIntent(text, localeTag());
      if (result.ok && result.draft !== null) {
        acceptDraft(result.draft, false);
        understoodInput.set(text);
        titleTouched.set(false);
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

  /** Returns to step one with everything the user typed still in place. */
  function backToEdit(): void {
    if (parsing() || refining() || creating()) return;
    notice.set(null);
    feedback.set("");
    draft.set(null);
  }

  function updateDraft(patch: Partial<TaskDraft>): void {
    const current = draft();
    if (current === null) return;
    draft.set({ ...current, ...patch });
  }

  async function reparse(): Promise<void> {
    const current = draft();
    if (current === null || refining()) return;
    const text = feedback().trim();
    if (text.length === 0) {
      notice.set(t("refineNeedsFeedback"));
      return;
    }
    const base: TaskDraft = {
      ...current,
      title: current.title.trim().length > 0 ? current.title : nameInput().trim(),
    };
    refining.set(true);
    notice.set(null);
    const stopTimer = startTimer();
    try {
      const result = await api.refineIntent(base, text, localeTag());
      if (result.ok && result.draft !== null) {
        // A name the user wrote themselves stays theirs; otherwise the
        // recalculated plan may rename the routine.
        const keepTitle = titleTouched() || nameInput().trim().length > 0;
        acceptDraft(result.draft, keepTitle);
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
    const summary = (current.summaryHuman ?? "").trim();
    if (summary.length === 0) {
      notice.set(t("createNeedsInput"));
      return;
    }
    const expected = (current.expectedResult ?? "").trim();
    const nextDraft: TaskDraft = {
      ...current,
      title: current.title.trim(),
      summaryHuman: summary,
      expectedResult: expected,
    };
    // Only a hand-edited plan rewrites the internal instruction; otherwise
    // the engine's own wording is left untouched.
    if (summary !== baseSummary() || expected !== baseExpected()) {
      nextDraft.taskPrompt = promptFromPlan(summary, expected);
    }

    creating.set(true);
    notice.set(null);
    try {
      const result = await api.createTask(nextDraft, understoodInput());
      if (result.ok) {
        await refreshTasks();
        draft.set(null);
        nameInput.set("");
        whatInput.set("");
        expectedInput.set("");
        feedback.set("");
        understoodInput.set("");
        baseSummary.set("");
        baseExpected.set("");
        titleTouched.set(false);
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
    <View testID="create-view" style={{ gap: 16, paddingTop: 4, paddingBottom: 28 }}>
      <If when={notice() !== null}>
        <View testID="create-notice" style={noticeStyle()}>
          <Text style={noticeTextStyle()}>{notice() ?? ""}</Text>
        </View>
      </If>

      <If when={draft() === null}>
        <View testID="create-step-form" style={formStyle()}>
          <Field label={t("createNameLabel")}>
            <Input
              testID="create-title-input"
              value={nameInput()}
              placeholder={t("createNamePlaceholder")}
              accessibilityLabel={t("createNameLabel")}
              onChange={(event) => nameInput.set(event.value)}
              style={singleLineInputStyle()}
            />
          </Field>

          <Field label={t("createWhatItDoes")}>
            <Input
              testID="create-input"
              value={whatInput()}
              placeholder={t("createInputPlaceholder")}
              accessibilityLabel={t("createWhatItDoes")}
              multiline
              onChange={(event) => whatInput.set(event.value)}
              style={multilineInputStyle(110)}
            />
          </Field>

          <Field label={t("createExpectedLabel")}>
            <Input
              testID="create-expected-input"
              value={expectedInput()}
              placeholder={t("createExpectedPlaceholder")}
              accessibilityLabel={t("createExpectedLabel")}
              multiline
              onChange={(event) => expectedInput.set(event.value)}
              style={multilineInputStyle(84)}
            />
          </Field>

          <View style={actionRowStyle()}>
            <Button
              testID="create-submit"
              accessibilityLabel={t("createNext")}
              busy={parsing()}
              disabled={parsing() || whatInput().trim().length === 0}
              onPress={() => {
                void goToReview();
              }}
              style={primaryButtonStyle()}
              hoverStyle={{ backgroundColor: palette().primaryButtonHover }}
              disabledStyle={{ opacity: 0.45 }}
            >
              <Text style={primaryButtonTextStyle()}>
                {parsing() ? busyLabel(t("createParsing")) : t("createNext")}
              </Text>
            </Button>
          </View>
        </View>
      </If>

      <If when={draft()}>
        {(current) => (
          <View testID="create-step-review" style={formStyle()}>
            <View style={reviewHeaderStyle()}>
              <Button
                testID="create-back-step"
                accessibilityLabel={t("createBackStep")}
                onPress={backToEdit}
                style={backButtonStyle()}
                hoverStyle={{ backgroundColor: palette().cardHover }}
              >
                <Text style={backButtonTextStyle()}>{t("createBackStep")}</Text>
              </Button>
              <Text testID="intent-schedule" style={scheduleStyle()}>
                {scheduleText(current())}
              </Text>
            </View>

            <Field label={t("intentNameLabel")}>
              <Input
                testID="intent-title-input"
                value={current().title}
                placeholder={t("intentNameLabel")}
                accessibilityLabel={t("intentNameLabel")}
                onChange={(event) => {
                  titleTouched.set(true);
                  updateDraft({ title: event.value });
                }}
                style={singleLineInputStyle()}
              />
            </Field>

            <Field label={t("createWhatItDoes")}>
              <Input
                testID="intent-what-it-does"
                value={current().summaryHuman}
                placeholder={t("createWhatItDoes")}
                accessibilityLabel={t("createWhatItDoes")}
                multiline
                onChange={(event) => updateDraft({ summaryHuman: event.value })}
                style={multilineInputStyle(96)}
              />
            </Field>

            <Field label={t("createExpectedResult")}>
              <Input
                testID="intent-expected-result"
                value={current().expectedResult ?? ""}
                placeholder={t("createExpectedPlaceholder")}
                accessibilityLabel={t("createExpectedResult")}
                multiline
                onChange={(event) => updateDraft({ expectedResult: event.value })}
                style={multilineInputStyle(74)}
              />
            </Field>

            <View style={refineBlockStyle()}>
              <Text style={refineHintStyle()}>{t("refineHint")}</Text>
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
                    void reparse();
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
            </View>

            <View style={actionRowStyle()}>
              <Button
                testID="confirm-create"
                accessibilityLabel={t("confirmCreate")}
                busy={creating()}
                disabled={creating()}
                onPress={() => {
                  void confirm();
                }}
                style={primaryButtonStyle()}
                hoverStyle={{ backgroundColor: palette().primaryButtonHover }}
                disabledStyle={{ opacity: 0.6 }}
              >
                <Text style={primaryButtonTextStyle()}>
                  {creating() ? busyLabel(t("creating")) : t("confirmCreate")}
                </Text>
              </Button>
            </View>
          </View>
        )}
      </If>
    </View>
  );
}

/** One labelled field: a quiet caption above, the field itself below. */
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

/** A single-line field sits in the same recessed well as the others. */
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

/** Long-form fields: comfortable air around the words, never a card. */
function multilineInputStyle(minHeight: number): InputStyle {
  return {
    minHeight,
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

function actionRowStyle(): ViewStyle {
  return {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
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

/** Step two's compact top line: a light way back, the time resting right. */
function reviewHeaderStyle(): ViewStyle {
  return {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  };
}

function backButtonStyle(): ViewStyle {
  return {
    flexShrink: 0,
    paddingHorizontal: 2,
    paddingVertical: 3,
    borderRadius: radii.control,
    backgroundColor: "transparent",
  };
}

function backButtonTextStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 500,
    color: palette().textSecondary,
  };
}

function scheduleStyle(): TextStyle {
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

/** The optional recalculation stays quiet: a whisper, a field, a hairline. */
function refineBlockStyle(): ViewStyle {
  return {
    gap: 7,
    paddingTop: 2,
  };
}

function refineHintStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: palette().textTertiary,
  };
}

function refineRowStyle(): ViewStyle {
  return {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  };
}

function refineInputStyle(): InputStyle {
  return {
    flex: 1,
    minWidth: 0,
    height: 32,
    paddingHorizontal: 10,
    paddingVertical: 0,
    borderRadius: radii.control,
    backgroundColor: palette().well,
    borderWidth: 1,
    borderColor: palette().wellBorder,
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: palette().textPrimary,
    placeholderColor: palette().textTertiary,
    caretColor: palette().accentText,
  };
}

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
