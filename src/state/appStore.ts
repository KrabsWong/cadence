/**
 * Cadence's shared state: the reactive signals every view reads and the
 * actions that talk to the Rust core.
 *
 * Everything here is a plain module-level signal, so views stay free of
 * their own copies and the window keeps one truth.
 */

import { colorScheme, computed, signal } from "nsh";
import { setColorScheme } from "nsh";
import { setLocale, t } from "nsh/i18n";
import * as api from "../api/chrono";
import type {
  EnvironmentInfo,
  NotificationChannel,
  NotificationChannelInput,
  Settings,
  SettingsPatch,
  TaskItem,
  TaskNotificationBinding,
  TelegramChatCandidate,
} from "../api/chrono";
import { DEFAULT_SETTINGS } from "../api/chrono";
import { paletteFor } from "../theme/tokens";
import type { Palette, ResolvedScheme, ThemePreference } from "../theme/tokens";

/* ------------------------------------------------------------------ */
/* Signals                                                             */
/* ------------------------------------------------------------------ */

/** What the machine looks like: OpenCode and Ego Lite. `null` before the first check. */
export const env = signal<EnvironmentInfo | null>(null);

/** The stored settings; `null` until they load. */
export const settings = signal<Settings | null>(null);

/** The models OpenCode offers. */
export const models = signal<string[]>([]);

/** Every task, newest first. */
export const tasks = signal<TaskItem[]>([]);

/** Every configured completion-notification channel, secrets masked. */
export const notificationChannels = signal<NotificationChannel[]>([]);

/** The tasks running right now, as the background scheduler reports them. */
export const runningTaskIds = signal<string[]>([]);

/** Which top-level section shows. */
export type TabKey = "tasks" | "create" | "settings";

export const activeTab = signal<TabKey>("tasks");

/**
 * The section that showed before Settings opened. Settings is a full-canvas
 * page, so leaving it returns to the board or the composer the user came
 * from rather than always landing on Tasks.
 */
export const lastTabBeforeSettings = signal<"tasks" | "create">("tasks");

/** The task whose detail is open, if any. */
export const selectedTaskId = signal<string | null>(null);

/** A short message at the bottom of the window; `null` when none shows. */
export const toast = signal<string | null>(null);

/**
 * Bumped when the open detail page should reload its history and show the
 * newest run (a manual run started from the fixed top bar).
 */
export const detailRefreshTick = signal(0);

/**
 * Bumped when the open detail page should refresh its current run in place
 * (live step progress) without jumping away from the selected run.
 */
export const detailKeepRefreshTick = signal(0);

/** The first load is running: show the quiet loading canvas, not preflight. */
export const booting = signal(true);

/** A re-check from the preflight view is running. */
export const checking = signal(false);

/** The model list is being refreshed. */
export const refreshingModels = signal(false);

/** Whether the main tabs may show. */
export const opencodeInstalled = computed(() => env()?.opencodeInstalled === true);

/** The appearance actually showing: the stored choice, or the system's. */
export const resolvedScheme = computed<ResolvedScheme>(() => {
  const preference = settings()?.theme;
  return preference === "light" || preference === "dark" ? preference : colorScheme();
});

/** The colors for the appearance showing right now. */
export const palette = computed<Palette>(() => paletteFor(resolvedScheme()));

/* ------------------------------------------------------------------ */
/* Appearance and language                                             */
/* ------------------------------------------------------------------ */

/** Applies a stored appearance preference to the whole surface. */
export function applyAppearance(preference: string | undefined): void {
  const value: ThemePreference =
    preference === "light" || preference === "dark" ? preference : "system";
  setColorScheme(value);
}

/** Applies a stored language tag; anything unusual falls back to Chinese. */
export function applyLocale(locale: string | undefined): void {
  setLocale(locale === "en" ? "en" : "zh-CN");
}

/* ------------------------------------------------------------------ */
/* Toasts                                                              */
/* ------------------------------------------------------------------ */

let toastTimer: number | undefined;

/** Shows `message` for a moment. */
export function showToast(message: string): void {
  clearTimeout(toastTimer);
  toast.set(message);
  toastTimer = setTimeout(() => {
    toast.set(null);
    toastTimer = undefined;
  }, 2600);
}

/** Hides the toast now. */
export function clearToast(): void {
  clearTimeout(toastTimer);
  toastTimer = undefined;
  toast.set(null);
}

/* ------------------------------------------------------------------ */
/* Navigation helpers                                                  */
/* ------------------------------------------------------------------ */

export function setActiveTab(tab: TabKey): void {
  // Entering Settings remembers where from; Settings itself is never the
  // section to come back to.
  if (tab === "settings") {
    const current = activeTab();
    if (current !== "settings") lastTabBeforeSettings.set(current);
  }
  activeTab.set(tab);
}

/** Leaves Settings for the section the user came from (`tasks` or `create`). */
export function exitSettings(): void {
  if (activeTab() !== "settings") return;
  setActiveTab(lastTabBeforeSettings());
}

export function selectTask(taskId: string | null): void {
  selectedTaskId.set(taskId);
}

/** Whether the centered About dialog is open. */
export const aboutOpen = signal(false);

/** Opens the About dialog from Settings or the macOS app menu. */
export function openAbout(): void {
  aboutOpen.set(true);
}

/** Closes the About dialog. */
export function closeAbout(): void {
  aboutOpen.set(false);
}

/* ------------------------------------------------------------------ */
/* Loading                                                             */
/* ------------------------------------------------------------------ */

function applySettings(next: Settings): void {
  settings.set(next);
  applyLocale(next.locale);
  applyAppearance(next.theme);
}

/** Loads the saved language and appearance, also while preflight shows. */
async function loadSettings(): Promise<void> {
  let loaded: Settings;
  try {
    loaded = await api.getSettings();
  } catch {
    loaded = DEFAULT_SETTINGS;
  }
  applySettings(loaded);
}

/** Loads settings, models and tasks once OpenCode is known to be present. */
async function loadWorkspace(): Promise<void> {
  await loadSettings();

  const [modelResult, taskResult, channelResult] = await Promise.all([
    api.listModels(false).catch(() => null),
    api.listTasks().catch(() => null),
    api.listNotificationChannels().catch(() => null),
  ]);

  if (modelResult?.ok) models.set(modelResult.models);
  if (taskResult?.ok) tasks.set(taskResult.tasks);
  if (channelResult?.ok) notificationChannels.set(channelResult.channels);
}

let bootStarted = false;

/**
 * Prepares the database, checks the machine and loads what the first screen
 * needs. Safe to call more than once: only the first call does the work.
 */
export async function bootstrap(): Promise<void> {
  if (bootStarted) return;
  bootStarted = true;
  booting.set(true);

  try {
    try {
      await api.initRuntime();
    } catch {
      // The database opening is reported by the calls that need it; a
      // failure here must not hide the environment check.
    }

    let found: EnvironmentInfo;
    try {
      found = await api.checkEnvironment();
    } catch {
      found = {
        opencodeInstalled: false,
        opencodePath: null,
        egoLiteInstalled: false,
        egoLitePath: null,
      };
    }
    env.set(found);
    if (found.opencodeInstalled) {
      await loadWorkspace();
    } else {
      // The preflight screen still speaks the language the user saved.
      await loadSettings();
    }
  } finally {
    booting.set(false);
  }
}

/**
 * Checks the machine again from the preflight view. Resolves with whether
 * OpenCode was found; the main tabs appear on their own once it is.
 */
export async function recheckEnvironment(): Promise<boolean> {
  checking.set(true);
  try {
    let found: EnvironmentInfo;
    try {
      found = await api.checkEnvironment();
    } catch {
      found = {
        opencodeInstalled: false,
        opencodePath: null,
        egoLiteInstalled: false,
        egoLitePath: null,
      };
    }
    env.set(found);
    if (found.opencodeInstalled) {
      await loadWorkspace();
      return true;
    }
    showToast(t("recheckFailed"));
    return false;
  } finally {
    checking.set(false);
  }
}

/** Asks OpenCode for its model list again. */
export async function refreshModels(): Promise<void> {
  refreshingModels.set(true);
  try {
    const result = await api.listModels(true);
    if (result.ok) {
      models.set(result.models);
      showToast(t("modelsRefreshed"));
    }
  } catch {
    // Keep the old list; the refresh button stays usable.
  } finally {
    refreshingModels.set(false);
  }
}

/* ------------------------------------------------------------------ */
/* Settings writes                                                     */
/* ------------------------------------------------------------------ */

let settingsWriteSeq = 0;

/**
 * Writes the fields `patch` names. The UI changes at once and the stored
 * answer replaces it when it arrives, so switches never feel laggy.
 */
export async function updateSettings(patch: SettingsPatch): Promise<void> {
  const current = settings() ?? DEFAULT_SETTINGS;

  const optimistic: Settings = { ...current, ...patch };
  settings.set(optimistic);
  if (patch.locale !== undefined) applyLocale(patch.locale);
  if (patch.theme !== undefined) applyAppearance(patch.theme);

  const seq = ++settingsWriteSeq;
  try {
    const saved = await api.updateSettings(patch);
    if (seq !== settingsWriteSeq) return;
    if (saved.errorMessage) {
      showToast(t("settingsSaveFailed"));
      return;
    }
    applySettings({ ...optimistic, ...saved });
    if (patch.opencodeModel !== undefined) showToast(t("modelSaved"));
  } catch {
    if (seq !== settingsWriteSeq) return;
    showToast(t("settingsSaveFailed"));
  }
}

/** Reloads every task from the core. */
export async function refreshTasks(): Promise<void> {
  try {
    const result = await api.listTasks();
    if (result.ok) tasks.set(result.tasks);
  } catch {
    // Keep what the list already shows.
  }
}

/* ------------------------------------------------------------------ */
/* Task actions                                                        */
/* ------------------------------------------------------------------ */

/** Opens one task's detail page. */
export function openTaskDetail(taskId: string): void {
  selectedTaskId.set(taskId);
}

/** Returns from a task's detail page to the list. */
export function closeTaskDetail(): void {
  selectedTaskId.set(null);
}

/** Asks the detail page to reload its history and focus the newest run. */
export function requestDetailRefresh(): void {
  detailRefreshTick.update((value) => value + 1);
}

/** Asks the detail page to refresh the selected run in place. */
export function requestDetailKeepRefresh(): void {
  detailKeepRefreshTick.update((value) => value + 1);
}

/** Incremented when the main board scroll should jump back to the top. */
export const mainScrollTopTick = signal(0);

/** Scrolls the main canvas back to y = 0 (e.g. after switching steps). */
export function scrollMainToTop(): void {
  mainScrollTopTick.update((value) => value + 1);
}

/** The routine currently awaiting a delete confirmation dialog, if any. */
export const pendingDeleteTask = signal<TaskItem | null>(null);

/** True while the confirmed delete request is in flight. */
export const deletingTask = signal(false);

/** Opens the centered confirmation dialog for deleting `task`. */
export function askDeleteTask(task: TaskItem): void {
  pendingDeleteTask.set(task);
}

/** Closes the delete confirmation dialog without deleting anything. */
export function cancelDeleteTask(): void {
  if (deletingTask()) return;
  pendingDeleteTask.set(null);
}

/** Permanently deletes the routine shown in the confirmation dialog. */
export async function confirmDeleteTask(): Promise<void> {
  const target = pendingDeleteTask();
  if (target === null || deletingTask()) return;
  deletingTask.set(true);
  try {
    const result = await api.deleteTask(target.id);
    if (!result.ok) {
      showToast(t("deleteFailed"));
      return;
    }
    const wasSelected = selectedTaskId() === target.id;
    pendingDeleteTask.set(null);
    await refreshTasks();
    if (wasSelected) {
      closeTaskDetail();
    }
    showToast(t("deleteToast", { title: target.title }));
  } catch {
    showToast(t("deleteFailed"));
  } finally {
    deletingTask.set(false);
  }
}

/* ------------------------------------------------------------------ */
/* The centered run confirmation dialog                                */
/* ------------------------------------------------------------------ */

/** The routine currently awaiting a manual-run confirmation, if any. */
export const pendingRunTask = signal<TaskItem | null>(null);

/** True while the confirmed manual run request is in flight. */
export const startingRunTask = signal(false);

/** Opens the centered confirmation dialog for running `task` now. */
export function askRunTask(task: TaskItem): void {
  pendingRunTask.set(task);
}

/** Closes the run confirmation dialog without starting anything. */
export function cancelRunTask(): void {
  if (startingRunTask()) return;
  pendingRunTask.set(null);
}

/** Starts one manual run of the routine shown in the confirmation dialog. */
export async function confirmRunTask(): Promise<void> {
  const target = pendingRunTask();
  if (target === null || startingRunTask()) return;
  startingRunTask.set(true);
  try {
    const result = await api.runTaskNow(target.id);
    if (!result.ok) {
      showToast(t("runNowFailed"));
      return;
    }
    const wasSelected = selectedTaskId() === target.id;
    pendingRunTask.set(null);
    showToast(result.alreadyRunning ? t("runNowAlready") : t("runNowStarted"));
    await refreshTasks();
    if (wasSelected) {
      requestDetailRefresh();
    }
  } catch {
    showToast(t("runNowFailed"));
  } finally {
    startingRunTask.set(false);
  }
}

/* ------------------------------------------------------------------ */
/* The centered edit dialog                                            */
/* ------------------------------------------------------------------ */

/** The routine whose centered edit dialog is open, if any. */
export const pendingEditTask = signal<TaskItem | null>(null);

/** Opens the centered edit dialog for `task`. */
export function askEditTask(task: TaskItem): void {
  pendingEditTask.set(task);
}

/** Closes the edit dialog without saving anything. */
export function cancelEditTask(): void {
  pendingEditTask.set(null);
}

/** The title a toast names, with the stored task as the fallback. */
function taskTitle(taskId: string): string {
  return tasks().find((task) => task.id === taskId)?.title ?? "";
}

/**
 * Turns a task's schedule on or off. The card follows the press at once and
 * the stored answer only corrects it if the write failed.
 */
export async function toggleTask(taskId: string, enabled: boolean): Promise<void> {
  const before = tasks();
  tasks.set(before.map((task) => (task.id === taskId ? { ...task, enabled } : task)));
  const title = taskTitle(taskId);

  try {
    const result = await api.toggleTask(taskId, enabled);
    if (!result.ok) {
      tasks.set(before);
      showToast(t("taskToggleFailed"));
      return;
    }
    showToast(
      enabled
        ? t("taskToggleOnToast", { title })
        : t("taskToggleOffToast", { title }),
    );
  } catch {
    tasks.set(before);
    showToast(t("taskToggleFailed"));
  }
}

/* ------------------------------------------------------------------ */
/* Notification channels                                               */
/* ------------------------------------------------------------------ */

/** Reloads the notification channels from the core. */
export async function refreshNotificationChannels(): Promise<void> {
  try {
    const result = await api.listNotificationChannels();
    if (result.ok) notificationChannels.set(result.channels);
  } catch {
    // Keep what the Settings list already shows.
  }
}

/** Whether the centered channel dialog is open. */
export const notificationChannelDialogOpen = signal(false);

/** The channel being edited; `null` while creating a new one. */
export const editingNotificationChannel = signal<NotificationChannel | null>(null);

/** Loads one channel's stored secret for prefilling the edit dialog. */
export async function getNotificationChannelSecret(
  channelId: string,
): Promise<{ ok: boolean; webhookUrl: string; botToken: string; errorMessage?: string }> {
  try {
    const result = await api.getNotificationChannelSecret(channelId);
    return {
      ok: result.ok,
      webhookUrl: result.webhookUrl ?? "",
      botToken: result.botToken ?? "",
      errorMessage: result.errorMessage,
    };
  } catch {
    return {
      ok: false,
      webhookUrl: "",
      botToken: "",
      errorMessage: t("notificationUnknownError"),
    };
  }
}

/** Opens the dialog to add a notification channel. */
export function openCreateNotificationChannel(): void {
  editingNotificationChannel.set(null);
  notificationChannelDialogOpen.set(true);
}

/** Opens the dialog to edit an existing notification channel. */
export function openEditNotificationChannel(channel: NotificationChannel): void {
  editingNotificationChannel.set(channel);
  notificationChannelDialogOpen.set(true);
}

/** Closes the channel dialog without saving. */
export function closeNotificationChannelDialog(): void {
  notificationChannelDialogOpen.set(false);
  editingNotificationChannel.set(null);
}

/** Creates or updates a channel through the dialog; closes on success. */
export async function saveNotificationChannel(
  input: NotificationChannelInput,
): Promise<{ ok: boolean; errorMessage?: string }> {
  const editing = editingNotificationChannel();
  try {
    const result =
      editing === null
        ? await api.createNotificationChannel(input)
        : await api.updateNotificationChannel(editing.id, input);
    if (!result.ok || result.channel === null) {
      return {
        ok: false,
        errorMessage: result.errorMessage || t("notificationChannelSaveFailed"),
      };
    }
    await refreshNotificationChannels();
    closeNotificationChannelDialog();
    showToast(t("notificationChannelSavedToast", { name: result.channel.name }));
    return { ok: true };
  } catch {
    return { ok: false, errorMessage: t("notificationChannelSaveFailed") };
  }
}

/** Turns a channel's deliveries on or off. */
export async function toggleNotificationChannel(
  channel: NotificationChannel,
  enabled: boolean,
): Promise<void> {
  const before = notificationChannels();
  notificationChannels.set(
    before.map((item) => (item.id === channel.id ? { ...item, enabled } : item)),
  );
  const input: NotificationChannelInput = {
    name: channel.name,
    kind: channel.kind,
    enabled,
    config: {
      webhookUrl: "",
      threadId: channel.threadId,
      botToken: "",
      defaultChannelId: channel.defaultChannelId,
      defaultChatId: channel.defaultChatId,
    },
  };
  try {
    const result = await api.updateNotificationChannel(channel.id, input);
    if (!result.ok) {
      notificationChannels.set(before);
      showToast(t("notificationChannelToggleFailed"));
    }
  } catch {
    notificationChannels.set(before);
    showToast(t("notificationChannelToggleFailed"));
  }
}

/** Deletes a channel and refreshes tasks whose bindings cascaded away. */
export async function deleteNotificationChannel(channel: NotificationChannel): Promise<boolean> {
  try {
    const result = await api.deleteNotificationChannel(channel.id);
    if (!result.ok) {
      showToast(result.errorMessage || t("notificationChannelDeleteFailed"));
      return false;
    }
    await refreshNotificationChannels();
    await refreshTasks();
    showToast(t("notificationChannelDeletedToast", { name: channel.name }));
    return true;
  } catch {
    showToast(t("notificationChannelDeleteFailed"));
    return false;
  }
}

/** Sends a test message and reports the outcome with a toast. */
export async function testNotificationChannel(
  channelId: string,
  targetOverride = "",
): Promise<{ ok: boolean; errorMessage?: string | null }> {
  const locale = settings()?.locale === "en" ? "en" : "zh-CN";
  try {
    const result = await api.testNotificationChannel(channelId, targetOverride, locale);
    if (!result.ok) {
      showToast(
        t("notificationTestFailed", {
          message: result.errorMessage || t("notificationUnknownError"),
        }),
      );
      return result;
    }
    const telegram =
      notificationChannels().find((channel) => channel.id === channelId)?.kind === "telegram_bot";
    showToast(t(telegram ? "notificationTestSuccessTelegram" : "notificationTestSuccess"));
    return result;
  } catch {
    showToast(t("notificationTestFailed", { message: t("notificationUnknownError") }));
    return { ok: false, errorMessage: t("notificationUnknownError") };
  }
}

/** Auto-detects Telegram chats for the setup helper using the UI locale. */
export async function detectTelegramChats(
  botToken: string,
  channelId = "",
): Promise<{ ok: boolean; candidates: TelegramChatCandidate[]; errorMessage?: string | null }> {
  const locale = settings()?.locale === "en" ? "en" : "zh-CN";
  try {
    return await api.detectTelegramChats(botToken, channelId, locale);
  } catch {
    return {
      ok: false,
      candidates: [],
      errorMessage: t("notificationTelegramDetectFailed"),
    };
  }
}

/** Replaces one task's notification bindings, optimistic with rollback. */
export async function updateTaskNotifications(
  taskId: string,
  bindings: TaskNotificationBinding[],
): Promise<boolean> {
  const before = tasks();
  tasks.set(
    before.map((task) =>
      task.id === taskId ? { ...task, notifications: bindings } : task,
    ),
  );
  try {
    const result = await api.setTaskNotifications(taskId, bindings);
    if (!result.ok) {
      tasks.set(before);
      showToast(t("taskNotificationsFailedToast"));
      return false;
    }
    showToast(t("taskNotificationsSavedToast"));
    await refreshTasks();
    return true;
  } catch {
    tasks.set(before);
    showToast(t("taskNotificationsFailedToast"));
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* Background events                                                   */
/* ------------------------------------------------------------------ */

/** How often the quiet background refresh asks the core what changed. */
const EVENT_POLL_MS = 2500;

let eventPollTimer: number | undefined;

/** Asks for the background changes once and folds them into the store. */
async function pollEventsOnce(): Promise<void> {
  try {
    const events = await api.pollEvents();
    runningTaskIds.set(events.runningTaskIds ?? []);
    const changedTaskIds = events.changedTaskIds ?? [];
    if (changedTaskIds.length > 0) {
      await refreshTasks();
      const selected = selectedTaskId();
      if (selected !== null && changedTaskIds.includes(selected)) {
        requestDetailKeepRefresh();
      }
    }
  } catch {
    // The next tick tries again; a quiet window keeps the last good state.
  }
}

/**
 * Starts the background refresh. Returns a stop function so a view can tear
 * it down (the app does on unmount, and headless tests leave no timer).
 */
export function startEventPolling(): () => void {
  if (eventPollTimer !== undefined) return stopEventPolling;

  void pollEventsOnce();
  eventPollTimer = setInterval(() => {
    void pollEventsOnce();
  }, EVENT_POLL_MS);

  return stopEventPolling;
}

/** Stops the background refresh and forgets the running tasks. */
export function stopEventPolling(): void {
  if (eventPollTimer !== undefined) {
    clearInterval(eventPollTimer);
    eventPollTimer = undefined;
  }
  runningTaskIds.set([]);
}
