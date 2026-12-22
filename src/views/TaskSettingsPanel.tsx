/**
 * A routine's settings, flattened onto the detail page's `设置` tab.
 *
 * Everything that used to live behind two floating layers — the top-bar
 * popover sheet and the centered edit dialog — is one calm scrolling page:
 * the editable name, document, trigger time and plan; the schedule switch and
 * its next runs; the quick link; completion notifications for every available
 * channel; and the single danger action. Sections are separated by hairlines
 * and whitespace rather than nested frames.
 *
 * The component body runs once; the editable draft is local and resets only
 * when the selected routine changes, never when a background refresh updates
 * the task list.
 */

import { Clipboard, Image, Scroll, Text, View, effect, signal, untracked } from "nsh";
import type { ImageStyle, InputStyle, JSX, TextStyle, ViewStyle } from "nsh";
import { Button, Input, Switch, Tab, Tabs } from "nsh/base";
import { t } from "nsh/i18n";
import * as api from "../api/chrono";
import type {
  NotificationChannel,
  NotificationChannelKind,
  NotificationTriggerOn,
  TaskDraft,
  TaskItem,
  TaskNotificationBinding,
} from "../api/chrono";
import {
  askDeleteTask,
  notificationChannels,
  palette,
  refreshTasks,
  resolvedScheme,
  selectedTaskId,
  setActiveTab,
  settings,
  showToast,
  tasks,
  updateTaskNotifications,
} from "../state/appStore";
import {
  buildScheduleFromManual,
  createDefaultManualSchedule,
  parseCronToManual,
} from "../state/scheduleBuilder";
import type { ManualScheduleConfig } from "../state/scheduleBuilder";
import { lineHeights, radii, typography } from "../theme/tokens";
import { TASK_ICONS } from "../taskIcons";
import PlanStepsPreview from "./PlanStepsPreview";
import SchedulePicker from "./SchedulePicker";
import type { ScheduleMode } from "./SchedulePicker";
import { switchThumbStyle, switchTrackStyle } from "./switchStyle";

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const NEXT_RUN_COUNT = 3;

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
    icon: task.icon ?? null,
    summaryHuman: originalDocument(task),
    expectedResult: (task.expectedResult ?? "").trim(),
    steps: task.steps ?? [],
  };
}

function channelKindLabel(kind: NotificationChannelKind): string {
  if (kind === "discord_bot") return t("notificationKindBot");
  if (kind === "telegram_bot") return t("notificationKindTelegram");
  return t("notificationKindWebhook");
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

export default function TaskSettingsPanel() {
  /* -------------------- Task & plan draft -------------------- */
  const title = signal("");
  const whatInput = signal("");
  const syncedWhat = signal("");
  const plan = signal<TaskDraft | null>(null);
  const baselineTitle = signal("");
  const baselineWhat = signal("");
  const baselineIcon = signal<string | null>(null);
  const baselineScheduleMode = signal<ScheduleMode>("auto");
  const refreshing = signal(false);
  const saving = signal(false);
  const elapsedSec = signal(0);
  const spinFrame = signal(0);
  const notice = signal<string | null>(null);
  const scheduleMode = signal<ScheduleMode>("auto");
  const manualSchedule = signal<ManualScheduleConfig>(createDefaultManualSchedule());
  const manualTouched = signal(false);
  const planChanged = signal(false);

  /* -------------------- Schedule & quick link -------------------- */
  const toggling = signal(false);
  const webhookBusy = signal(false);

  /* -------------------- Notification bindings -------------------- */
  const targetDrafts = signal<Record<string, string>>({});
  const targetErrors = signal<Record<string, string>>({});
  const overrideTimers = new Map<string, number>();

  let lastTaskId = "";

  effect(() => {
    const id = selectedTaskId() ?? "";
    if (id === lastTaskId) return;
    lastTaskId = id;
    for (const timer of overrideTimers.values()) clearTimeout(timer);
    overrideTimers.clear();
    targetDrafts.set({});
    targetErrors.set({});

    const task = untracked(() => tasks().find((entry) => entry.id === id));
    if (task === undefined) return;
    const opening = draftFromTask(task);
    title.set(opening.title);
    whatInput.set(opening.summaryHuman);
    syncedWhat.set(opening.summaryHuman.trim());
    plan.set(opening);
    scheduleMode.set("auto");
    manualTouched.set(false);
    manualSchedule.set(parseCronToManual(opening.cronExpr));
    notice.set(null);
    refreshing.set(false);
    saving.set(false);
    planChanged.set(false);
    baselineTitle.set(opening.title);
    baselineWhat.set(opening.summaryHuman);
    baselineIcon.set(opening.icon ?? null);
    baselineScheduleMode.set("auto");
  });

  // Timers never outlive the panel (switching back to Runs unmounts it).
  effect(() => {
    return () => {
      for (const timer of overrideTimers.values()) clearTimeout(timer);
      overrideTimers.clear();
    };
  });

  function currentTask(): TaskItem | undefined {
    const id = selectedTaskId();
    return tasks().find((task) => task.id === id);
  }

  function currentId(): string {
    return selectedTaskId() ?? "";
  }

  /* -------------------- Task & plan -------------------- */

  /** Whether the document has diverged from the plan that is on screen. */
  function whatDirty(): boolean {
    return whatInput().trim() !== syncedWhat();
  }

  /** Whether anything on this form has unsaved changes. */
  function formDirty(): boolean {
    return (
      title() !== baselineTitle() ||
      whatInput() !== baselineWhat() ||
      (plan()?.icon ?? null) !== baselineIcon() ||
      scheduleMode() !== baselineScheduleMode() ||
      (scheduleMode() === "manual" && manualTouched()) ||
      planChanged()
    );
  }

  /** The icon currently chosen in the draft, or null for plain text. */
  function selectedIcon(): string | null {
    return plan()?.icon ?? null;
  }

  function setTaskIcon(icon: string | null): void {
    const current = plan();
    if (current === null) return;
    plan.set({ ...current, icon });
  }

  /** The manual rule as a person would say it, in the current language. */
  function manualScheduleText(): string {
    const built = buildScheduleFromManual(manualSchedule());
    return localeTag() === "en" ? built.scheduleHumanEn : built.scheduleHumanZh;
  }

  /** The trigger time shown in the panel: the manual rule wins when active. */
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

  function resetDraftFromTask(task: TaskItem): void {
    const opening = draftFromTask(task);
    title.set(opening.title);
    whatInput.set(opening.summaryHuman);
    syncedWhat.set(opening.summaryHuman.trim());
    plan.set(opening);
    scheduleMode.set("auto");
    manualTouched.set(false);
    manualSchedule.set(parseCronToManual(opening.cronExpr));
    notice.set(null);
    planChanged.set(false);
    baselineTitle.set(opening.title);
    baselineWhat.set(opening.summaryHuman);
    baselineIcon.set(opening.icon ?? null);
    baselineScheduleMode.set("auto");
  }

  function discardChanges(): void {
    const task = currentTask();
    if (task === undefined || saving() || refreshing()) return;
    resetDraftFromTask(task);
  }

  async function refreshPlan(): Promise<void> {
    const target = currentTask();
    if (target === undefined || refreshing() || saving()) return;
    const what = whatInput().trim();
    if (what.length === 0) {
      notice.set(t("createNeedsInput"));
      return;
    }
    const targetId = target.id;
    const keptIcon = selectedIcon();
    refreshing.set(true);
    notice.set(null);
    const stopTimer = startTimer();
    try {
      const result = await api.parseIntent(composedDocument(), localeTag());
      // A panel that moved on to another task never takes this answer.
      if (currentId() !== targetId) return;
      if (result.ok && result.draft !== null) {
        // The plan is new; the user's name and document stay theirs.
        const next: TaskDraft = {
          ...result.draft,
          title: title().trim() || result.draft.title,
          summaryHuman: what,
          icon: keptIcon,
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
        planChanged.set(true);
      } else {
        notice.set(result.errorMessage || t("editFailed"));
      }
    } catch {
      if (currentId() === targetId) notice.set(t("editFailed"));
    } finally {
      stopTimer();
      refreshing.set(false);
    }
  }

  async function save(): Promise<void> {
    const target = currentTask();
    const current = plan();
    if (target === null || target === undefined || current === null || saving() || whatDirty()) {
      return;
    }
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
      icon: current.icon ?? null,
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
      title.set(nextTitle);
      whatInput.set(what);
      syncedWhat.set(what);
      plan.set(nextDraft);
      scheduleMode.set("auto");
      manualTouched.set(false);
      manualSchedule.set(parseCronToManual(nextDraft.cronExpr));
      notice.set(null);
      planChanged.set(false);
      baselineTitle.set(nextTitle);
      baselineWhat.set(what);
      baselineIcon.set(nextDraft.icon ?? null);
      baselineScheduleMode.set("auto");
      await refreshTasks();
      showToast(t("editUpdatedToast", { title: savedTitle }));
    } catch {
      notice.set(t("editFailed"));
    } finally {
      saving.set(false);
    }
  }

  /* -------------------- Schedule state -------------------- */

  function isEnabled(): boolean {
    return currentTask()?.enabled === true;
  }

  function nextRunTimes(): number[] {
    return (currentTask()?.nextRuns ?? []).slice(0, NEXT_RUN_COUNT);
  }

  async function toggleEnabled(enabled: boolean): Promise<void> {
    const task = currentTask();
    if (toggling() || task === undefined) return;
    const id = task.id;
    const titleText = task.title;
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
          ? t("taskToggleOnToast", { title: titleText })
          : t("taskToggleOffToast", { title: titleText }),
      );
    } catch {
      showToast(t("taskToggleFailed"));
    } finally {
      toggling.set(false);
    }
  }

  /* -------------------- Quick link trigger -------------------- */

  /** The link is live only when the routine's switch and the global one agree. */
  function webhookActive(): boolean {
    return (
      settings()?.webhookGlobalEnabled !== false &&
      currentTask()?.webhookEnabled === true
    );
  }

  async function toggleWebhook(enabled: boolean): Promise<void> {
    if (settings()?.webhookGlobalEnabled === false) return;
    const task = currentTask();
    if (webhookBusy() || task === undefined) return;
    const id = task.id;
    const titleText = task.title;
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
          ? t("triggerToggleOnToast", { title: titleText })
          : t("triggerToggleOffToast", { title: titleText }),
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
    const task = currentTask();
    if (webhookBusy() || task === undefined) return;
    webhookBusy.set(true);
    try {
      const result = await api.resetTaskWebhookToken(task.id);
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

  /* -------------------- Completion notifications -------------------- */

  function taskBindings(): TaskNotificationBinding[] {
    return currentTask()?.notifications ?? [];
  }

  function bindingFor(channelId: string): TaskNotificationBinding | undefined {
    return taskBindings().find((binding) => binding.channelId === channelId);
  }

  function isBound(channelId: string): boolean {
    return taskBindings().some((binding) => binding.channelId === channelId);
  }

  function upsertBinding(
    channelId: string,
    patch: Partial<Omit<TaskNotificationBinding, "channelId">>,
  ): TaskNotificationBinding[] {
    const current = taskBindings();
    const existing = current.find((binding) => binding.channelId === channelId);
    const next: TaskNotificationBinding = {
      channelId,
      triggerOn: patch.triggerOn ?? existing?.triggerOn ?? "always",
      targetOverride: patch.targetOverride ?? existing?.targetOverride ?? "",
    };
    if (existing !== undefined) {
      return current.map((binding) => (binding.channelId === channelId ? next : binding));
    }
    return [...current, next];
  }

  function clearChannelDraft(channelId: string): void {
    const timer = overrideTimers.get(channelId);
    if (timer !== undefined) {
      clearTimeout(timer);
      overrideTimers.delete(channelId);
    }
    targetDrafts.update((current) => {
      if (!Object.prototype.hasOwnProperty.call(current, channelId)) return current;
      const next = { ...current };
      delete next[channelId];
      return next;
    });
    targetErrors.update((current) => {
      if (!Object.prototype.hasOwnProperty.call(current, channelId)) return current;
      const next = { ...current };
      delete next[channelId];
      return next;
    });
  }

  function toggleChannelBinding(channel: NotificationChannel, enabled: boolean): void {
    const task = currentTask();
    if (task === undefined) return;
    // A channel turned off in Settings can never be switched back on here.
    if (enabled && !channel.enabled) return;
    const current = taskBindings();
    if (enabled) {
      if (current.some((binding) => binding.channelId === channel.id)) return;
      void updateTaskNotifications(task.id, [
        ...current,
        { channelId: channel.id, triggerOn: "always", targetOverride: "" },
      ]);
      return;
    }
    clearChannelDraft(channel.id);
    void updateTaskNotifications(
      task.id,
      current.filter((binding) => binding.channelId !== channel.id),
    );
  }

  function setBindingTrigger(channelId: string, triggerOn: NotificationTriggerOn): void {
    const id = currentId();
    if (id.length === 0 || bindingFor(channelId) === undefined) return;
    void updateTaskNotifications(id, upsertBinding(channelId, { triggerOn }));
  }

  function overrideValue(channelId: string, stored: string): string {
    const drafts = targetDrafts();
    return Object.prototype.hasOwnProperty.call(drafts, channelId) ? drafts[channelId] : stored;
  }

  function channelKind(channelId: string): string {
    return notificationChannels().find((channel) => channel.id === channelId)?.kind ?? "";
  }

  function isValidTargetOverride(channelId: string, raw: string): boolean {
    if (raw.length === 0) return true;
    if (channelKind(channelId) === "telegram_bot") {
      return /^-?[0-9]+$/.test(raw) || /^@[A-Za-z0-9_]{3,64}$/.test(raw);
    }
    return /^[0-9]+$/.test(raw);
  }

  function targetInvalidMessage(channelId: string): string {
    return channelKind(channelId) === "telegram_bot"
      ? t("taskTargetTelegramInvalid")
      : t("taskTargetInvalid");
  }

  function commitOverride(channelId: string): void {
    const id = currentId();
    if (id.length === 0) return;
    const drafts = targetDrafts();
    if (!Object.prototype.hasOwnProperty.call(drafts, channelId)) return;
    const raw = drafts[channelId].trim();
    if (!isValidTargetOverride(channelId, raw)) {
      targetErrors.update((current) => ({
        ...current,
        [channelId]: targetInvalidMessage(channelId),
      }));
      return;
    }
    targetErrors.update((current) => {
      const next = { ...current };
      delete next[channelId];
      return next;
    });
    const existing = bindingFor(channelId);
    if (existing === undefined || existing.targetOverride === raw) return;
    void updateTaskNotifications(id, upsertBinding(channelId, { targetOverride: raw }));
  }

  function scheduleOverrideSave(channelId: string): void {
    const previous = overrideTimers.get(channelId);
    if (previous !== undefined) clearTimeout(previous);
    const timer = setTimeout(() => {
      overrideTimers.delete(channelId);
      commitOverride(channelId);
    }, 60);
    overrideTimers.set(channelId, timer);
  }

  function changeOverride(channelId: string, raw: string): void {
    targetDrafts.update((current) => ({ ...current, [channelId]: raw }));
    const trimmed = raw.trim();
    if (!isValidTargetOverride(channelId, trimmed)) {
      targetErrors.update((current) => ({
        ...current,
        [channelId]: targetInvalidMessage(channelId),
      }));
      return;
    }
    targetErrors.update((current) => {
      const next = { ...current };
      delete next[channelId];
      return next;
    });
    scheduleOverrideSave(channelId);
  }

  function flushOverride(channelId: string): void {
    const timer = overrideTimers.get(channelId);
    if (timer !== undefined) {
      clearTimeout(timer);
      overrideTimers.delete(channelId);
    }
    commitOverride(channelId);
  }

  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <Scroll
        testID="detail-scroll"
        style={{ flex: 1 }}
        contentStyle={{ paddingHorizontal: 22, paddingTop: 12, paddingBottom: 28 }}
        scrollbar={false}
      >
        <View testID="task-settings-panel" style={panelStyle()}>
          {/* -------------------- 任务与计划 -------------------- */}
      <SettingsSection title={t("settingsSectionPlan")}>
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
          <Text style={fieldLabelStyle()}>{t("taskSettingsIconLabel")}</Text>
          <View testID="task-settings-icon-picker" style={iconPickerStyle()}>
            <View
              testID="task-settings-icon-none"
              role="button"
              accessibilityLabel={t("taskSettingsIconNone")}
              accessibilityState={{ selected: selectedIcon() === null }}
              onPress={() => setTaskIcon(null)}
              style={iconNoneOptionStyle(selectedIcon() === null)}
              hoverStyle={{ backgroundColor: palette().cardHover }}
            >
              <Text style={iconNoneTextStyle(selectedIcon() === null)}>
                {t("taskSettingsIconNone")}
              </Text>
            </View>
            <Each of={TASK_ICONS} key={(option) => option.id}>
              {(option) => {
                const active = () => selectedIcon() === option().id;
                return (
                  <View
                    testID={`task-settings-icon-${option().id}`}
                    role="button"
                    accessibilityLabel={option().id}
                    accessibilityState={{ selected: active() }}
                    onPress={() => setTaskIcon(option().id)}
                    style={iconOptionStyle(active())}
                    hoverStyle={{
                      backgroundColor: active()
                        ? palette().accentSoft
                        : palette().cardHover,
                    }}
                  >
                    <Image src={option().asset} style={iconOptionImageStyle()} />
                  </View>
                );
              }}
            </Each>
          </View>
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
            thing the user edits, and the page itself scrolls when it is long. */}
        <View testID="edit-expected-preview" style={expectedPreviewStyle()}>
          <View style={expectedHeaderStyle()}>
            <View style={expectedHeaderInfoStyle()}>
              <Text style={fieldLabelStyle()}>{t("createExpectedResult")}</Text>
              <Text testID="edit-preview-schedule" style={expectedScheduleStyle()}>
                {currentScheduleText()}
              </Text>
            </View>
            <Button
              testID="edit-refresh-button"
              accessibilityLabel={t("editRefreshPlan")}
              busy={refreshing()}
              disabled={refreshing() || saving() || whatInput().trim().length === 0}
              onPress={() => {
                void refreshPlan();
              }}
              style={refreshButtonStyle(whatDirty())}
              hoverStyle={{
                backgroundColor: whatDirty()
                  ? `${palette().warnText}1F`
                  : palette().cardHover,
                borderColor: whatDirty()
                  ? palette().warnText
                  : palette().wellBorder,
              }}
              disabledStyle={{ opacity: 0.45 }}
            >
              <Text style={refreshButtonTextStyle(whatDirty())}>
                {refreshing() ? busyLabel(t("editRefreshPlan")) : t("editRefreshPlan")}
              </Text>
            </Button>
          </View>
          <Text style={expectedBodyStyle()}>
            {(plan()?.expectedResult ?? "").trim().length > 0
              ? (plan()?.expectedResult ?? "").trim()
              : t("editExpectedEmpty")}
          </Text>
          <If when={(plan()?.steps?.length ?? 0) >= 2}>
            <PlanStepsPreview testID="edit-plan-steps" steps={plan()?.steps ?? []} />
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
      </SettingsSection>

      <SectionDivider />

      {/* -------------------- 调度状态 -------------------- */}
      <SettingsSection title={t("settingsSectionSchedule")}>
        <View style={triggerRowStyle()}>
          <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
            <Text style={rowTitleStyle()}>{t("scheduleToggleTitle")}</Text>
            <Text style={hintStyle()}>{t("scheduleToggleDesc")}</Text>
          </View>
          <Switch
            testID="detail-schedule-switch"
            checked={isEnabled()}
            accessibilityLabel={t("scheduleToggleTitle")}
            disabled={toggling()}
            onChange={(event) => {
              void toggleEnabled(event.checked);
            }}
            style={{ flexShrink: 0 }}
            trackStyle={switchTrackStyle(isEnabled())}
            thumbStyle={switchThumbStyle(isEnabled())}
          />
        </View>

        <View style={{ gap: 8 }}>
          <Text style={fieldLabelStyle()}>{t("settingsNextRuns")}</Text>
          <View testID="detail-settings-next-runs" style={{ gap: 5 }}>
            <If when={!isEnabled()}>
              <Text style={proseStyle()}>{t("taskStatusPaused")}</Text>
            </If>
            <If when={isEnabled()}>
              <If
                when={nextRunTimes().length > 0}
                else={<Text style={proseStyle()}>{t("taskNoFutureTrigger")}</Text>}
              >
                <Each of={nextRunTimes()} key="index">
                  {(ms) => <Text style={nextRunStyle()}>{formatNextRun(ms())}</Text>}
                </Each>
              </If>
            </If>
          </View>
        </View>
      </SettingsSection>

      <SectionDivider />

      {/* -------------------- Webhook 触发器 -------------------- */}
      <View style={triggerRowStyle()}>
        <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
          <Text style={sectionTitleStyle()}>{t("triggerTitle")}</Text>
          <Text style={hintStyle()}>
            {settings()?.webhookGlobalEnabled === false
              ? t("triggerGlobalOffDesc")
              : t("triggerDesc")}
          </Text>
        </View>

        {/* The two link actions rest right beside the switch, as light glyphs. */}
        <If when={webhookActive()}>
          <View style={linkIconGroupStyle()}>
            <Button
              testID="detail-copy-link"
              accessibilityLabel={t("triggerCopy")}
              onPress={() => {
                void copyLink();
              }}
              style={linkIconButtonStyle()}
              hoverStyle={{ backgroundColor: palette().cardHover }}
            >
              <Text style={copyIconTextStyle()}>⧉</Text>
            </Button>

            <Button
              testID="detail-reset-link"
              accessibilityLabel={t("triggerReset")}
              disabled={webhookBusy()}
              onPress={() => {
                void resetLink();
              }}
              style={linkIconButtonStyle()}
              hoverStyle={{ backgroundColor: palette().cardHover }}
              disabledStyle={{ opacity: 0.45 }}
            >
              <Text style={resetIconTextStyle()}>↻</Text>
            </Button>
          </View>
        </If>

        <Switch
          testID="detail-webhook-switch"
          checked={webhookActive()}
          accessibilityLabel={t("triggerTitle")}
          disabled={settings()?.webhookGlobalEnabled === false || webhookBusy()}
          onChange={(event) => {
            void toggleWebhook(event.checked);
          }}
          style={{
            flexShrink: 0,
            ...(settings()?.webhookGlobalEnabled === false ? { opacity: 0.45 } : {}),
          }}
          trackStyle={switchTrackStyle(webhookActive())}
          thumbStyle={switchThumbStyle(webhookActive())}
        />
      </View>

      <SectionDivider />

      {/* -------------------- 消息通知 -------------------- */}
      <SettingsSection title={t("taskNotificationsTitle")}>
        <Text style={hintStyle()}>{t("taskNotificationsDesc")}</Text>

        <If when={notificationChannels().length === 0}>
          <View testID="task-notifications-empty" style={{ gap: 8 }}>
            <Text style={proseStyle()}>{t("taskNotificationsEmpty")}</Text>
            <Button
              testID="task-notifications-open-settings"
              accessibilityLabel={t("taskNotificationsOpenSettings")}
              onPress={() => setActiveTab("settings")}
              style={outlineButtonStyle()}
              hoverStyle={{ backgroundColor: palette().cardHover }}
            >
              <Text style={outlineButtonTextStyle()}>
                {t("taskNotificationsOpenSettings")}
              </Text>
            </Button>
          </View>
        </If>

        <If when={notificationChannels().length > 0}>
          <View testID="task-notification-channels" style={{ gap: 12 }}>
            <Each of={notificationChannels()} key={(channel) => channel.id}>
              {(channel) => {
                const live = () => channel().enabled;
                const checked = () => live() && isBound(channel().id);
                const binding = () => (live() ? bindingFor(channel().id) : undefined);
                const trigger = () => binding()?.triggerOn ?? "always";
                const targetError = () => targetErrors()[channel().id];
                const targetLabel = () =>
                  channel().kind === "discord_bot"
                    ? t("taskTargetBotLabel")
                    : channel().kind === "telegram_bot"
                      ? t("taskTargetTelegramLabel")
                      : t("taskTargetWebhookLabel");
                const targetPlaceholder = () =>
                  channel().kind === "discord_bot"
                    ? t("taskTargetBotPlaceholder")
                    : channel().kind === "telegram_bot"
                      ? t("taskTargetTelegramPlaceholder")
                      : t("taskTargetWebhookPlaceholder");
                return (
                  <View
                    testID={`task-notification-channel-${channel().id}`}
                    style={channelCardStyle(live())}
                  >
                    <View style={channelHeaderStyle()}>
                      <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                        <Text style={channelTitleStyle(live())}>{channel().name}</Text>
                        <Text style={live() ? hintStyle() : warnStyle()}>
                          {channelKindLabel(channel().kind)}
                          {live() ? "" : ` · ${t("taskNotificationsChannelDisabled")}`}
                        </Text>
                      </View>
                      <Switch
                        testID={`task-notification-switch-${channel().id}`}
                        checked={checked()}
                        disabled={!live()}
                        accessibilityLabel={channel().name}
                        onChange={(event) =>
                          toggleChannelBinding(channel(), event.checked)
                        }
                        style={{ flexShrink: 0 }}
                        trackStyle={switchTrackStyle(checked())}
                        thumbStyle={switchThumbStyle(checked())}
                      />
                    </View>

                    <If when={binding() !== undefined}>
                      <View style={{ gap: 10 }}>
                        <View style={{ gap: 6 }}>
                          <Text style={fieldLabelStyle()}>
                            {t("taskNotificationsTriggerLabel")}
                          </Text>
                          <TaskTriggerPicker
                            channelId={channel().id}
                            value={trigger()}
                            onPick={(next) => setBindingTrigger(channel().id, next)}
                          />
                        </View>
                        <View style={{ gap: 6 }}>
                          <Text style={fieldLabelStyle()}>{targetLabel()}</Text>
                          <Input
                            testID={`task-notification-target-${channel().id}`}
                            value={overrideValue(
                              channel().id,
                              binding()?.targetOverride ?? "",
                            )}
                            placeholder={targetPlaceholder()}
                            accessibilityLabel={targetLabel()}
                            onChange={(event) =>
                              changeOverride(channel().id, event.value)
                            }
                            onSubmit={() => flushOverride(channel().id)}
                            onBlur={() => flushOverride(channel().id)}
                            style={fieldInputStyle()}
                          />
                          <If when={targetError() !== undefined}>
                            <Text
                              testID={`task-notification-target-error-${channel().id}`}
                              style={warnStyle()}
                            >
                              {targetError() ?? ""}
                            </Text>
                          </If>
                        </View>
                      </View>
                    </If>
                  </View>
                );
              }}
            </Each>
          </View>
        </If>
      </SettingsSection>

      <SectionDivider />

      {/* -------------------- 危险操作 -------------------- */}
      <SettingsSection title={t("settingsSectionDanger")}>
        <View>
          <Button
            testID="detail-delete"
            accessibilityLabel={t("deleteTask")}
            onPress={() => {
              const target = currentTask();
              if (target !== undefined) askDeleteTask(target);
            }}
            style={deleteButtonStyle()}
            hoverStyle={{ backgroundColor: deleteHoverBackground() }}
          >
            <Text style={deleteButtonTextStyle()}>{t("deleteTask")}</Text>
          </Button>
        </View>
      </SettingsSection>
        </View>
      </Scroll>

      <If when={formDirty() || saving()}>
        <View testID="edit-footer" style={footerStyle()}>
          <Text style={unsavedChangesStyle()}>{t("editUnsavedChanges")}</Text>
          <View style={footerActionsStyle()}>
            <Button
              testID="edit-discard"
              accessibilityLabel={t("editDiscard")}
              disabled={saving() || refreshing()}
              onPress={discardChanges}
              style={outlineButtonStyle()}
              hoverStyle={{ backgroundColor: palette().cardHover }}
              disabledStyle={{ opacity: 0.5 }}
            >
              <Text style={outlineButtonTextStyle()}>{t("editDiscard")}</Text>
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
      </If>
    </View>
  );
}

/* ------------------------------------------------------------------ */
/* Small shared pieces                                                 */
/* ------------------------------------------------------------------ */

function SettingsSection(props: { title: string; children?: JSX.Element }) {
  return (
    <View style={sectionStyle()}>
      <Text style={sectionTitleStyle()}>{props.title}</Text>
      {props.children}
    </View>
  );
}

function SectionDivider() {
  return <View style={sectionDividerStyle()} />;
}

const TRIGGER_OPTIONS: Array<{ value: NotificationTriggerOn; key: string }> = [
  { value: "always", key: "taskNotificationsTriggerAlways" },
  { value: "success", key: "taskNotificationsTriggerSuccess" },
  { value: "failed", key: "taskNotificationsTriggerFailed" },
];

function TaskTriggerPicker(props: {
  channelId: string;
  value: NotificationTriggerOn;
  onPick: (value: NotificationTriggerOn) => void;
}) {
  return (
    <Tabs
      orientation="horizontal"
      accessibilityLabel={t("taskNotificationsTriggerLabel")}
      style={{
        flexDirection: "row",
        alignItems: "center",
        alignSelf: "flex-start",
        padding: 2,
        borderRadius: radii.control,
        backgroundColor: palette().segment,
      }}
      indicatorStyle={{
        top: 2,
        bottom: 2,
        borderRadius: 5,
        backgroundColor:
          resolvedScheme() === "light" ? palette().card : palette().cardSelected,
        boxShadow: "0 1px 2px #0000001F",
      }}
    >
      <Each of={TRIGGER_OPTIONS} key={(option) => option.value}>
        {(option) => {
          const selected = () => props.value === option().value;
          const label = () => t(option().key as "taskNotificationsTriggerAlways");
          return (
            <Tab
              testID={`task-notification-trigger-${props.channelId}-${option().value}`}
              selected={selected()}
              accessibilityLabel={label()}
              onPress={() => props.onPick(option().value)}
              style={{
                paddingHorizontal: 8,
                paddingVertical: 4,
                borderRadius: 5,
                backgroundColor: "transparent",
              }}
              hoverStyle={selected() ? undefined : { opacity: 0.85 }}
            >
              <Text
                style={{
                  fontSize: typography.caption,
                  lineHeight: lineHeights.caption,
                  fontWeight: selected() ? 600 : 500,
                  color: selected()
                    ? palette().textPrimary
                    : palette().textSecondary,
                }}
              >
                {label()}
              </Text>
            </Tab>
          );
        }}
      </Each>
    </Tabs>
  );
}

/* ------------------------------------------------------------------ */
/* Styles                                                              */
/* ------------------------------------------------------------------ */

function panelStyle(): ViewStyle {
  return {
    gap: 18,
  };
}

function sectionStyle(): ViewStyle {
  return {
    gap: 10,
  };
}

function sectionDividerStyle(): ViewStyle {
  return {
    height: 1,
    backgroundColor: palette().divider,
  };
}

function sectionTitleStyle(): TextStyle {
  return {
    fontSize: typography.body,
    lineHeight: lineHeights.body,
    fontWeight: 600,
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

function iconPickerStyle(): ViewStyle {
  return {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 6,
  };
}

function iconOptionStyle(active: boolean): ViewStyle {
  return {
    width: 32,
    height: 32,
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: active ? palette().accent : palette().wellBorder,
    backgroundColor: active ? palette().accentSoft : palette().well,
    alignItems: "center",
    justifyContent: "center",
  };
}

function iconOptionImageStyle(): ImageStyle {
  return {
    width: 18,
    height: 18,
    flexShrink: 0,
  };
}

function iconNoneOptionStyle(active: boolean): ViewStyle {
  return {
    height: 32,
    paddingHorizontal: 10,
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: active ? palette().accent : palette().wellBorder,
    backgroundColor: active ? palette().accentSoft : palette().well,
    alignItems: "center",
    justifyContent: "center",
  };
}

function iconNoneTextStyle(active: boolean): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: active ? 600 : 500,
    color: active ? palette().accentText : palette().textSecondary,
    numberOfLines: 1,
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

function fieldInputStyle(): InputStyle {
  return {
    height: 28,
    paddingHorizontal: 8,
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

function expectedPreviewStyle(): ViewStyle {
  return {
    gap: 8,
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

function expectedHeaderInfoStyle(): ViewStyle {
  return {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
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
    flexShrink: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 22,
    paddingVertical: 10,
    borderTopWidth: 1,
    borderTopColor: palette().divider,
    backgroundColor: palette().card,
  };
}

function unsavedChangesStyle(): TextStyle {
  return {
    flex: 1,
    minWidth: 0,
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: palette().textSecondary,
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

function outlineButtonStyle(): ViewStyle {
  return {
    flexShrink: 0,
    height: 32,
    paddingHorizontal: 12,
    paddingVertical: 0,
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: palette().border,
    backgroundColor: palette().card,
    alignItems: "center",
    justifyContent: "center",
  };
}

function outlineButtonTextStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 500,
    color: palette().textPrimary,
    numberOfLines: 1,
  };
}

/** Refreshing overwrites the expected result, so it turns amber when the
 *  document has unsaved changes; otherwise it stays a quiet outline. */
function refreshButtonStyle(dirty: boolean): ViewStyle {
  return {
    height: 28,
    paddingHorizontal: 10,
    paddingVertical: 0,
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: dirty ? `${palette().warnText}55` : palette().border,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    backgroundColor: dirty ? palette().warnSoft : "transparent",
  };
}

function refreshButtonTextStyle(dirty: boolean): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: dirty ? 550 : 500,
    color: dirty ? palette().warnText : palette().textSecondary,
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

function nextRunStyle(): TextStyle {
  return {
    fontSize: typography.body,
    lineHeight: lineHeights.body,
    fontVariant: ["tabular-nums"],
    color: palette().textSecondary,
  };
}

function rowTitleStyle(): TextStyle {
  return {
    fontSize: typography.body,
    lineHeight: lineHeights.body,
    fontWeight: 500,
    color: palette().textPrimary,
  };
}

function hintStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: palette().textTertiary,
  };
}

function proseStyle(): TextStyle {
  return {
    fontSize: typography.body,
    lineHeight: lineHeights.body,
    color: palette().textPrimary,
  };
}

function warnStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: palette().warnText,
  };
}

function triggerRowStyle(): ViewStyle {
  return {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  };
}

/** One soft well per channel, no nested frames. */
function channelCardStyle(live: boolean): ViewStyle {
  return {
    backgroundColor: palette().well,
    borderRadius: radii.control,
    padding: 12,
    gap: 10,
    opacity: live ? 1 : 0.65,
  };
}

function channelHeaderStyle(): ViewStyle {
  return {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  };
}

function channelTitleStyle(live: boolean): TextStyle {
  return {
    fontSize: typography.caption + 1,
    lineHeight: lineHeights.caption + 2,
    fontWeight: 550,
    color: live ? palette().textPrimary : palette().textSecondary,
  };
}

function linkIconGroupStyle(): ViewStyle {
  return {
    flexShrink: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  };
}

function linkIconButtonStyle(): ViewStyle {
  return {
    width: 26,
    height: 26,
    flexShrink: 0,
    borderRadius: radii.control,
    backgroundColor: "transparent",
    alignItems: "center",
    justifyContent: "center",
  };
}

function copyIconTextStyle(): TextStyle {
  return {
    fontSize: 13,
    lineHeight: 16,
    color: palette().textSecondary,
  };
}

function resetIconTextStyle(): TextStyle {
  return {
    fontSize: 14,
    lineHeight: 16,
    color: palette().textSecondary,
  };
}

function deleteHoverBackground(): string {
  return resolvedScheme() === "light" ? "#C53B35" : "#E05B54";
}

/** Delete is a solid danger button, the same height as the other actions. */
function deleteButtonStyle(): ViewStyle {
  return {
    alignSelf: "flex-start",
    height: 30,
    paddingHorizontal: 12,
    paddingVertical: 0,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radii.control,
    backgroundColor: palette().errorBg,
    borderWidth: 0,
  };
}

function deleteButtonTextStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 600,
    color: palette().errorText,
  };
}
