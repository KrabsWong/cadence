/**
 * The new-routine draft: the signals the New tab reads and the actions that
 * turn one sentence into a stored task.
 *
 * The draft lives here, at module level, rather than in the view, so leaving
 * the New tab — which unmounts the page — never loses what the user typed, and
 * a plan request still in flight finishes into the store even while another
 * tab shows. The two busy clocks live here for the same reason: switching tabs
 * neither resets the elapsed time nor leaves a timer behind.
 */

import { computed, signal } from "nsh";
import { t } from "nsh/i18n";
import * as api from "../api/chrono";
import type { TaskDraft } from "../api/chrono";
import { refreshTasks, setActiveTab, settings, showToast } from "./appStore";
import {
  buildScheduleFromManual,
  createDefaultManualSchedule,
  parseCronToManual,
} from "./scheduleBuilder";
import type { ManualScheduleConfig } from "./scheduleBuilder";

/* ------------------------------------------------------------------ */
/* Signals                                                             */
/* ------------------------------------------------------------------ */

/** The name the user typed; optional, and always theirs when present. */
export const createName = signal("");

/** The user's own document — what the routine does, in their own words. */
export const createWhat = signal("");

/** The polished plan, replaced only by an explicit refresh. */
export const createPlan = signal<TaskDraft | null>(null);

/** Whether the trigger time comes from the document (`auto`) or the picker. */
export type CreateScheduleMode = "auto" | "manual";
export const createScheduleMode = signal<CreateScheduleMode>("auto");

/** The manual trigger-time configuration, kept across mode switches. */
export const createManualSchedule = signal<ManualScheduleConfig>(
  createDefaultManualSchedule(),
);

/**
 * Whether the user has changed the manual schedule by hand since the draft
 * started. Until they do, switching from auto to manual may prefill it from
 * the plan's Crontab.
 */
let manualScheduleEdited = false;

/** A plan request is in flight. */
export const createGenerating = signal(false);

/** The confirmed task is being stored. */
export const createCreating = signal(false);

/** Seconds the running plan request has taken. */
export const createElapsedSec = signal(0);

/** The busy label's spinner frame. */
export const createSpinFrame = signal(0);

/** A short problem shown above the form; `null` when none shows. */
export const createNotice = signal<string | null>(null);

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

/* ------------------------------------------------------------------ */
/* Busy clocks                                                         */
/* ------------------------------------------------------------------ */

let elapsedTimer: number | undefined;
let spinTimer: number | undefined;

/** Starts both clocks from zero, replacing any timer already running. */
function startCreateTimer(): void {
  stopCreateTimer();
  createElapsedSec.set(0);
  createSpinFrame.set(0);
  elapsedTimer = setInterval(() => {
    createElapsedSec.update((seconds) => seconds + 1);
  }, 1000);
  spinTimer = setInterval(() => {
    createSpinFrame.update((frame) => (frame + 1) % SPINNER_FRAMES.length);
  }, 120);
}

/**
 * Stops the busy clocks; safe to call when none runs. The app calls this on
 * unmount, and generation and `resetCreateDraft` call it as they finish, so no
 * timer outlives the work it describes.
 */
export function stopCreateTimer(): void {
  if (elapsedTimer !== undefined) {
    clearInterval(elapsedTimer);
    elapsedTimer = undefined;
  }
  if (spinTimer !== undefined) {
    clearInterval(spinTimer);
    spinTimer = undefined;
  }
}

/* ------------------------------------------------------------------ */
/* Derived values                                                      */
/* ------------------------------------------------------------------ */

/** The language the core should answer in. */
function localeTag(): string {
  return settings()?.locale === "en" ? "en" : "zh-CN";
}

/** The plan preview's body, trimmed; empty when no plan shows. */
export const createExpectedText = computed(() =>
  (createPlan()?.expectedResult ?? "").trim(),
);

/** Whether a plan worth confirming shows. */
export const createHasPlan = computed(
  () => createPlan() !== null && createExpectedText().length > 0,
);

/** The automatically split stages of the current plan, if any. */
export const createPlanSteps = computed(() => createPlan()?.steps ?? []);

/** The schedule as a person would say it, never the underlying rule. */
export const createScheduleText = computed(() => {
  if (createScheduleMode() === "manual") {
    const built = buildScheduleFromManual(createManualSchedule());
    return localeTag() === "en" ? built.scheduleHumanEn : built.scheduleHumanZh;
  }
  const draft = createPlan();
  if (draft === null) return "";
  const english = draft.scheduleHumanEn.trim();
  const chinese = draft.scheduleHumanZh.trim();
  if (localeTag() === "en") return english.length > 0 ? english : chinese;
  return chinese.length > 0 ? chinese : english;
});

/** A busy button's label: a spinner, the action's name and the seconds spent. */
export function createBusyLabel(base: string): string {
  const glyph = SPINNER_FRAMES[createSpinFrame()];
  const clean = base.replace(/[…\.]+$/, "");
  const sec = createElapsedSec();
  return sec > 0 ? `${glyph} ${clean} ${sec}s` : `${glyph} ${clean}`;
}

/* ------------------------------------------------------------------ */
/* Actions                                                             */
/* ------------------------------------------------------------------ */

/** The document handed to the assistant, with the typed name as a hint. */
function composedDocument(): string {
  const what = createWhat().trim();
  const name = createName().trim();
  return name.length > 0 ? `${name}\n${what}` : what;
}

/**
 * Switches between assistant-recognized and manually set trigger time. The
 * first switch to manual after a plan exists prefills from that plan's rule
 * unless the user has already edited the manual time.
 */
export function setCreateScheduleMode(mode: CreateScheduleMode): void {
  if (createScheduleMode() === mode) return;
  if (mode === "manual" && !manualScheduleEdited) {
    const draft = createPlan();
    if (draft !== null) {
      createManualSchedule.set(parseCronToManual(draft.cronExpr));
    }
  }
  createScheduleMode.set(mode);
}

/** Applies a partial manual-schedule edit and marks the time user-owned. */
export function updateManualSchedule(patch: Partial<ManualScheduleConfig>): void {
  manualScheduleEdited = true;
  createManualSchedule.update((current) => ({ ...current, ...patch }));
}

/** Takes the assistant's plan while keeping the user's own document and name. */
function acceptPlan(next: TaskDraft): void {
  const typed = createName().trim();
  const resolved: TaskDraft = { ...next };
  if (typed.length > 0) resolved.title = typed;
  // The user's document is theirs: the assistant's restatement never
  // replaces what they wrote.
  resolved.summaryHuman = createWhat().trim();
  resolved.steps = next.steps ?? [];
  // In manual mode the assistant still shapes the expected result and
  // metadata, but the trigger time stays exactly what the user picked.
  if (createScheduleMode() === "manual") {
    const built = buildScheduleFromManual(createManualSchedule());
    resolved.cronExpr = built.cronExpr;
    resolved.scheduleHumanZh = built.scheduleHumanZh;
    resolved.scheduleHumanEn = built.scheduleHumanEn;
  }
  createPlan.set(resolved);
}

/**
 * Draft generation, bumped by every reset: an answer that arrives after the
 * draft was cleared is stale and must not repopulate it.
 */
let draftEpoch = 0;

/** Asks the assistant to turn the document into a polished plan. */
export async function generateCreatePlan(): Promise<void> {
  if (createGenerating() || createCreating()) return;
  if (createWhat().trim().length === 0) {
    createNotice.set(t("createNeedsInput"));
    return;
  }
  const epoch = draftEpoch;
  createGenerating.set(true);
  createNotice.set(null);
  startCreateTimer();
  try {
    const result = await api.parseIntent(composedDocument(), localeTag());
    // The draft was reset while the assistant thought: drop the answer.
    if (epoch !== draftEpoch) return;
    if (result.ok && result.draft !== null) {
      acceptPlan(result.draft);
    } else {
      createNotice.set(result.errorMessage || t("createFailed"));
    }
  } catch {
    if (epoch !== draftEpoch) return;
    createNotice.set(t("createFailed"));
  } finally {
    if (epoch === draftEpoch) {
      stopCreateTimer();
      createGenerating.set(false);
    }
  }
}

/** Stores the confirmed draft as a task and returns to the task board. */
export async function confirmCreateTask(): Promise<void> {
  const current = createPlan();
  if (current === null || createCreating()) return;
  const what = createWhat().trim();
  const expected = (current.expectedResult ?? "").trim();
  if (what.length === 0) {
    createNotice.set(t("createNeedsInput"));
    return;
  }
  if (expected.length === 0) {
    createNotice.set(t("createNeedsPlan"));
    return;
  }
  // A name the user typed always wins; otherwise the plan's own title.
  const typed = createName().trim();
  const title = typed.length > 0 ? typed : current.title.trim();
  if (title.length === 0) {
    createNotice.set(t("createFailed"));
    return;
  }
  // The original document and the polished plan travel side by side: the
  // plan becomes the instruction a run follows, the document stays for
  // later edits.
  const nextDraft: TaskDraft = {
    ...current,
    title,
    summaryHuman: what,
    expectedResult: expected,
    taskPrompt: expected,
    steps: current.steps ?? [],
  };
  if (createScheduleMode() === "manual") {
    const built = buildScheduleFromManual(createManualSchedule());
    nextDraft.cronExpr = built.cronExpr;
    nextDraft.scheduleHumanZh = built.scheduleHumanZh;
    nextDraft.scheduleHumanEn = built.scheduleHumanEn;
  }

  createCreating.set(true);
  createNotice.set(null);
  try {
    const result = await api.createTask(nextDraft, what);
    if (result.ok) {
      await refreshTasks();
      resetCreateDraft();
      showToast(t("taskCreated"));
      setActiveTab("tasks");
    } else {
      createNotice.set(t("createFailed"));
    }
  } catch {
    createNotice.set(t("createFailed"));
  } finally {
    createCreating.set(false);
  }
}

/**
 * Clears the whole draft and stops any busy clock, so the New tab opens empty
 * after a task is stored (or whenever the flow must start over).
 */
export function resetCreateDraft(): void {
  draftEpoch += 1;
  stopCreateTimer();
  createName.set("");
  createWhat.set("");
  createPlan.set(null);
  createScheduleMode.set("auto");
  createManualSchedule.set(createDefaultManualSchedule());
  manualScheduleEdited = false;
  createGenerating.set(false);
  createCreating.set(false);
  createElapsedSec.set(0);
  createSpinFrame.set(0);
  createNotice.set(null);
}
