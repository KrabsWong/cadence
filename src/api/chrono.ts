/**
 * The typed face of `ChronoCore` (`ext/chrono-native`).
 *
 * The Rust side answers every call with a JSON string; this module parses
 * those strings into the shapes the views read. The field names are exactly
 * the camelCase names `db.rs` and `env.rs` serialize.
 */

import { ChronoCore } from "chrono-native";

/* ------------------------------------------------------------------ */
/* Environment                                                         */
/* ------------------------------------------------------------------ */

/** What `ChronoCore.checkEnvironment()` found on this machine. */
export interface EnvironmentInfo {
  opencodeInstalled: boolean;
  /** The executable's path, when found. */
  opencodePath: string | null;
  egoLiteInstalled: boolean;
  /** The app bundle or executable's path, when found. */
  egoLitePath: string | null;
}

/* ------------------------------------------------------------------ */
/* Settings                                                            */
/* ------------------------------------------------------------------ */

/** What the user picked for the appearance. */
export type ThemePreference = "system" | "light" | "dark";

/** The language tags the app ships. */
export type LocaleTag = "zh-CN" | "en";

/** Every setting Cadence keeps, with the same names `db.rs` uses. */
export interface Settings {
  locale: string;
  theme: string;
  opencodeModel: string;
  browserBoostEnabled: boolean;
  hideOnClose: boolean;
  webhookGlobalEnabled: boolean;
  webhookPort: number;
  autoDownloadUpdates: boolean;
  installUpdatesOnQuit: boolean;
  notificationRelayUrl: string;
  notificationRelayKey: string;
  reportBaseUrl: string;
  deviceName: string;
  /** Present only when the read failed and the defaults came back instead. */
  errorMessage?: string;
}

/** A partial settings write: only the fields present are stored. */
export interface SettingsPatch {
  locale?: string;
  theme?: string;
  opencodeModel?: string;
  browserBoostEnabled?: boolean;
  hideOnClose?: boolean;
  webhookGlobalEnabled?: boolean;
  webhookPort?: number;
  autoDownloadUpdates?: boolean;
  installUpdatesOnQuit?: boolean;
  notificationRelayUrl?: string;
  notificationRelayKey?: string;
  reportBaseUrl?: string;
  deviceName?: string;
}

/** What Cadence shows before anything was saved (mirrors `Settings::default`). */
export const DEFAULT_SETTINGS: Settings = {
  locale: "zh-CN",
  theme: "dark",
  opencodeModel: "opencode-go/deepseek-v4.1-flash",
  browserBoostEnabled: true,
  hideOnClose: true,
  webhookGlobalEnabled: true,
  webhookPort: 19820,
  autoDownloadUpdates: true,
  installUpdatesOnQuit: true,
  notificationRelayUrl: "",
  notificationRelayKey: "",
  reportBaseUrl: "",
  deviceName: "",
};

/* ------------------------------------------------------------------ */
/* Tasks                                                               */
/* ------------------------------------------------------------------ */

/** One sequential stage of a multi-step task. */
export interface TaskStep {
  title: string;
  instruction: string;
}

/** The notification providers Cadence can deliver through. */
export type NotificationChannelKind = "discord_webhook" | "discord_bot" | "telegram_bot";

/** When a bound task should notify. */
export type NotificationTriggerOn = "always" | "success" | "failed";

/** One task-to-channel notification binding. */
export interface TaskNotificationBinding {
  channelId: string;
  triggerOn: NotificationTriggerOn;
  targetOverride: string;
}

/** The provider config accepted when creating or updating a channel. */
export interface NotificationChannelConfigInput {
  webhookUrl?: string;
  threadId?: string;
  botToken?: string;
  defaultChannelId?: string;
  defaultChatId?: string;
}

/** The create/update payload for a notification channel. */
export interface NotificationChannelInput {
  name: string;
  kind: NotificationChannelKind;
  enabled?: boolean;
  config?: NotificationChannelConfigInput;
}

/** A notification channel as the core returns it (secrets masked). */
export interface NotificationChannel {
  id: string;
  name: string;
  kind: NotificationChannelKind;
  enabled: boolean;
  threadId: string;
  defaultChannelId: string;
  defaultChatId: string;
  hasSecret: boolean;
  secretPreview: string;
  createdAt: number;
  updatedAt: number;
}

/** One recorded step execution of a task run. */
export interface TaskRunStep {
  id: string;
  runId: string;
  stepIndex: number;
  title: string;
  status: string;
  startedAt: number;
  finishedAt: number | null;
  durationMs: number | null;
  outputText: string | null;
}

/** A task as the task list shows it. */
export interface TaskItem {
  id: string;
  title: string;
  /** What the user asked for, in their own words. */
  userInput: string;
  /** The instruction handed to OpenCode: the polished plan when there is
   *  one, otherwise the user's own wording. Never shown to the user. */
  taskPrompt: string;
  /** The user's original document — what the routine does, in their own
   *  words. It is never rewritten by the assistant. */
  whatItDoes?: string;
  /** The polished, execution-ready plan derived from `whatItDoes`; this is
   *  the spec a run follows. */
  expectedResult?: string;
  /** The schedule rule; never shown to the user. */
  cronExpr: string;
  /** The schedule in Chinese, e.g. `每天 上午 10:00`. */
  scheduleHumanZh: string;
  /** The schedule in English, e.g. `Daily at 10:00`. */
  scheduleHumanEn: string;
  /** `table`, `report`, or `summary`. */
  outputMode: string;
  /** `amber`, `sage`, or `slate`. */
  iconType: string;
  /** Optional colorful task icon id selected by the user. */
  icon?: string | null;
  enabled: boolean;
  webhookEnabled: boolean;
  webhookToken: string;
  webhookUrl: string;
  lastFiredMinute: string | null;
  /** The latest run's status, if it ever ran. */
  lastStatus: string | null;
  /** When the latest run started (epoch milliseconds), if it ever ran. */
  lastRunAt: number | null;
  /** Upcoming scheduled trigger timestamps (epoch milliseconds). */
  nextRuns?: number[];
  /** Sequential execution steps; empty for simple single-step tasks. */
  steps?: TaskStep[];
  /** Notification channels bound to this task's finished runs. */
  notifications?: TaskNotificationBinding[];
  createdAt: number;
  updatedAt: number;
}

/** The editable draft a confirmed task is made from. */
export interface TaskDraft {
  title: string;
  cronExpr: string;
  scheduleHumanZh: string;
  scheduleHumanEn: string;
  taskPrompt: string;
  /** `table`, `report`, or `summary`. */
  outputMode: string;
  /** `amber`, `sage`, or `slate`. */
  iconType: string;
  /** Optional colorful task icon id selected by the user. */
  icon?: string | null;
  /** The user's original document: what the task does, in their own words.
   *  Stored verbatim and never rewritten. */
  summaryHuman: string;
  /** The polished, execution-ready plan derived from `summaryHuman`; it
   *  becomes the task's instruction. */
  expectedResult?: string;
  /** Sequential execution steps; empty for simple single-step tasks. */
  steps?: TaskStep[];
}

/** One run as a history row shows it. */
export interface TaskRunSummary {
  id: string;
  taskId: string;
  /** `schedule`, `manual`, or `webhook`. */
  triggerType: string;
  /** `running`, `success`, `failed`, or `interrupted`. */
  status: string;
  startedAt: number;
  finishedAt: number | null;
  durationMs: number | null;
  /** `table`, `report`, `markdown`, or `error`. */
  resultType: string | null;
  summaryLine: string | null;
}

/** One run with everything it produced. */
export interface TaskRunDetail extends TaskRunSummary {
  taskTitle: string;
  /** A JSON document (`table`/`report`) or plain text. */
  resultPayload: string | null;
  /** The step executions of a multi-step run, in order. */
  steps?: TaskRunStep[];
}

/* ------------------------------------------------------------------ */
/* Responses                                                           */
/* ------------------------------------------------------------------ */

export interface InitRuntimeResult {
  ok: boolean;
  webhookPort: number;
  dbPath: string;
  errorMessage?: string;
}

export interface ModelsResult {
  ok: boolean;
  models: string[];
  errorMessage?: string;
}

export interface TasksResult {
  ok: boolean;
  tasks: TaskItem[];
  errorMessage?: string;
}

export interface CreateTaskResult {
  ok: boolean;
  task: TaskItem | null;
  errorMessage?: string;
}

export interface TaskRunsResult {
  ok: boolean;
  total: number;
  runs: TaskRunSummary[];
  errorMessage?: string;
}

export interface RunDetailResult {
  ok: boolean;
  run: TaskRunDetail | null;
  errorMessage?: string;
}

export interface IntentResult {
  ok: boolean;
  draft: TaskDraft | null;
  errorMessage: string | null;
}

export interface RunNowResult {
  ok: boolean;
  runId: string | null;
  alreadyRunning: boolean;
  errorMessage?: string;
}

export interface WebhookUrlResult {
  ok: boolean;
  webhookUrl: string | null;
  errorMessage?: string;
}

/** The reply of the calls that only report success. */
export interface ActionResult {
  ok: boolean;
  errorMessage?: string;
}

export interface NotificationChannelsResult {
  ok: boolean;
  channels: NotificationChannel[];
  errorMessage?: string;
}

export interface NotificationChannelResult {
  ok: boolean;
  channel: NotificationChannel | null;
  errorMessage?: string;
}

export interface NotificationChannelSecretResult {
  ok: boolean;
  webhookUrl?: string;
  botToken?: string;
  errorMessage?: string;
}

export interface TaskNotificationBindingsResult {
  ok: boolean;
  bindings: TaskNotificationBinding[];
  errorMessage?: string;
}

export interface NotificationTestResult {
  ok: boolean;
  errorMessage?: string | null;
}

/** One Telegram chat found by the setup helper through getUpdates. */
export interface TelegramChatCandidate {
  chatId: string;
  title: string;
  chatType: string;
  username: string;
}

/** The result of auto-detecting Telegram chats for a bot token. */
export interface TelegramChatDetectResult {
  ok: boolean;
  candidates: TelegramChatCandidate[];
  errorMessage?: string | null;
}

/** What changed in the background since the last look. */
export interface PollEvents {
  changedTaskIds: string[];
  runningTaskIds: string[];
}

/* ------------------------------------------------------------------ */
/* Parsing                                                             */
/* ------------------------------------------------------------------ */

/**
 * Reads one JSON answer. `await` also covers the promise a test stand-in
 * hands back in place of a synchronous Rust return.
 */
async function readJson<T>(pending: string | Promise<string>): Promise<T> {
  const raw = await pending;
  return JSON.parse(raw) as T;
}

/* ------------------------------------------------------------------ */
/* Calls                                                               */
/* ------------------------------------------------------------------ */

/** Opens the database and recovers runs a previous launch left running. */
export async function initRuntime(): Promise<InitRuntimeResult> {
  return readJson<InitRuntimeResult>(ChronoCore.initRuntime());
}

/** Finds OpenCode and Ego Lite on this machine. */
export async function checkEnvironment(): Promise<EnvironmentInfo> {
  return readJson<EnvironmentInfo>(ChronoCore.checkEnvironment());
}

/** The models OpenCode offers; `forceRefresh` asks it again. */
export async function listModels(forceRefresh = false): Promise<ModelsResult> {
  return readJson<ModelsResult>(ChronoCore.listModels(forceRefresh));
}

/** Every setting, with defaults for the ones never changed. */
export async function getSettings(): Promise<Settings> {
  return readJson<Settings>(ChronoCore.getSettings());
}

/** Writes the fields `patch` names and returns every setting. */
export async function updateSettings(patch: SettingsPatch): Promise<Settings> {
  return readJson<Settings>(ChronoCore.updateSettings(JSON.stringify(patch)));
}

/** Every task, newest first. */
export async function listTasks(): Promise<TasksResult> {
  return readJson<TasksResult>(ChronoCore.listTasks());
}

/** Stores a confirmed draft as a task. */
export async function createTask(draft: TaskDraft, userInput: string): Promise<CreateTaskResult> {
  return readJson<CreateTaskResult>(ChronoCore.createTask(JSON.stringify(draft), userInput));
}

/** Updates an existing task in place, preserving its history and quick link. */
export async function updateTask(
  taskId: string,
  draft: TaskDraft,
  userInput: string,
): Promise<CreateTaskResult> {
  return readJson<CreateTaskResult>(
    ChronoCore.updateTask(taskId, JSON.stringify(draft), userInput),
  );
}

/** Turns a task's schedule on or off. */
export async function toggleTask(taskId: string, enabled: boolean): Promise<ActionResult> {
  return readJson<ActionResult>(ChronoCore.toggleTask(taskId, enabled));
}

/** Turns a task's quick-link trigger on or off. */
export async function toggleTaskWebhook(taskId: string, enabled: boolean): Promise<ActionResult> {
  return readJson<ActionResult>(ChronoCore.toggleTaskWebhook(taskId, enabled));
}

/** Replaces a task's quick-link token and returns the new link. */
export async function resetTaskWebhookToken(taskId: string): Promise<WebhookUrlResult> {
  return readJson<WebhookUrlResult>(ChronoCore.resetTaskWebhookToken(taskId));
}

/** Deletes a task and its history. */
export async function deleteTask(taskId: string): Promise<ActionResult> {
  return readJson<ActionResult>(ChronoCore.deleteTask(taskId));
}

/** A task's history, newest first. `filter` is `all` or `failed`. */
export async function listTaskRuns(
  taskId: string,
  filter: "all" | "failed",
  limit: number,
  offset: number,
): Promise<TaskRunsResult> {
  return readJson<TaskRunsResult>(ChronoCore.listTaskRuns(taskId, filter, limit, offset));
}

/** One run's full result. */
export async function getRunDetail(runId: string): Promise<RunDetailResult> {
  return readJson<RunDetailResult>(ChronoCore.getRunDetail(runId));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForIntentJob(jobId: string): Promise<IntentResult> {
  const core = ChronoCore as unknown as {
    pollIntentJob?: (id: string) => string | Promise<string>;
  };
  if (typeof core.pollIntentJob !== "function") {
    return { ok: false, draft: null, errorMessage: null };
  }
  while (true) {
    await sleep(180);
    const poll = await readJson<{
      status: "running" | "done" | "missing";
      result?: IntentResult;
    }>(core.pollIntentJob(jobId));
    if (poll.status === "done" && poll.result) {
      return poll.result;
    }
    if (poll.status === "missing") {
      return { ok: false, draft: null, errorMessage: null };
    }
  }
}

/** Turns the user's sentence into a task draft without blocking the UI thread. */
export async function parseIntent(userInput: string, locale: string): Promise<IntentResult> {
  const core = ChronoCore as unknown as {
    startParseIntent?: (input: string, loc: string) => string | Promise<string>;
  };
  if (typeof core.startParseIntent === "function") {
    const started = await readJson<{ ok: boolean; jobId?: string }>(
      core.startParseIntent(userInput, locale),
    );
    if (started.ok && started.jobId) {
      return waitForIntentJob(started.jobId);
    }
  }
  return readJson<IntentResult>(ChronoCore.parseIntent(userInput, locale));
}

/** Applies the user's feedback to a draft without blocking the UI thread. */
export async function refineIntent(
  draft: TaskDraft,
  feedback: string,
  locale: string,
): Promise<IntentResult> {
  const core = ChronoCore as unknown as {
    startRefineIntent?: (draftJson: string, fb: string, loc: string) => string | Promise<string>;
  };
  const serialized = JSON.stringify(draft);
  if (typeof core.startRefineIntent === "function") {
    const started = await readJson<{ ok: boolean; jobId?: string }>(
      core.startRefineIntent(serialized, feedback, locale),
    );
    if (started.ok && started.jobId) {
      return waitForIntentJob(started.jobId);
    }
  }
  return readJson<IntentResult>(ChronoCore.refineIntent(serialized, feedback, locale));
}

/** Every configured notification channel, with secrets masked. */
export async function listNotificationChannels(): Promise<NotificationChannelsResult> {
  return readJson<NotificationChannelsResult>(ChronoCore.listNotificationChannels());
}

/** The stored secret of one channel, fetched only when editing its form. */
export async function getNotificationChannelSecret(
  channelId: string,
): Promise<NotificationChannelSecretResult> {
  return readJson<NotificationChannelSecretResult>(
    ChronoCore.getNotificationChannelSecret(channelId),
  );
}

/** Creates a notification channel. */
export async function createNotificationChannel(
  input: NotificationChannelInput,
): Promise<NotificationChannelResult> {
  return readJson<NotificationChannelResult>(
    ChronoCore.createNotificationChannel(JSON.stringify(input)),
  );
}

/** Updates a notification channel in place; an empty secret keeps the stored one. */
export async function updateNotificationChannel(
  channelId: string,
  input: NotificationChannelInput,
): Promise<NotificationChannelResult> {
  return readJson<NotificationChannelResult>(
    ChronoCore.updateNotificationChannel(channelId, JSON.stringify(input)),
  );
}

/** Deletes a notification channel and its task bindings. */
export async function deleteNotificationChannel(channelId: string): Promise<ActionResult> {
  return readJson<ActionResult>(ChronoCore.deleteNotificationChannel(channelId));
}

/** Replaces a task's notification bindings. */
export async function setTaskNotifications(
  taskId: string,
  bindings: TaskNotificationBinding[],
): Promise<TaskNotificationBindingsResult> {
  return readJson<TaskNotificationBindingsResult>(
    ChronoCore.setTaskNotifications(taskId, JSON.stringify(bindings)),
  );
}

async function waitForNotificationTestJob(jobId: string): Promise<NotificationTestResult> {
  const core = ChronoCore as unknown as {
    pollNotificationTest?: (id: string) => string | Promise<string>;
  };
  if (typeof core.pollNotificationTest !== "function") {
    return { ok: false, errorMessage: null };
  }
  while (true) {
    await sleep(150);
    const poll = await readJson<{
      status: "running" | "done" | "missing";
      result?: NotificationTestResult;
    }>(core.pollNotificationTest(jobId));
    if (poll.status === "done" && poll.result) {
      return poll.result;
    }
    if (poll.status === "missing") {
      return { ok: false, errorMessage: null };
    }
  }
}

/** Sends a bilingual test Embed through one channel without blocking the UI thread. */
export async function testNotificationChannel(
  channelId: string,
  targetOverride: string,
  locale: string,
): Promise<NotificationTestResult> {
  const core = ChronoCore as unknown as {
    startTestNotificationChannel?: (
      id: string,
      target: string,
      loc: string,
    ) => string | Promise<string>;
  };
  if (typeof core.startTestNotificationChannel !== "function") {
    return { ok: false, errorMessage: null };
  }
  const started = await readJson<{ ok: boolean; jobId?: string; errorMessage?: string }>(
    core.startTestNotificationChannel(channelId, targetOverride, locale),
  );
  if (started.ok && started.jobId) {
    return waitForNotificationTestJob(started.jobId);
  }
  return { ok: false, errorMessage: started.errorMessage ?? null };
}

async function waitForTelegramChatDetectJob(jobId: string): Promise<TelegramChatDetectResult> {
  const core = ChronoCore as unknown as {
    pollTelegramChatDetect?: (id: string) => string | Promise<string>;
  };
  if (typeof core.pollTelegramChatDetect !== "function") {
    return { ok: false, candidates: [], errorMessage: null };
  }
  while (true) {
    await sleep(150);
    const poll = await readJson<{
      status: "running" | "done" | "missing";
      result?: TelegramChatDetectResult;
    }>(core.pollTelegramChatDetect(jobId));
    if (poll.status === "done" && poll.result) {
      return poll.result;
    }
    if (poll.status === "missing") {
      return { ok: false, candidates: [], errorMessage: null };
    }
  }
}

/**
 * Auto-detects Telegram chats that have messaged the bot, without blocking
 * the UI thread. When `botToken` is blank and `channelId` names a saved
 * channel, the Rust core reuses that channel's stored token.
 */
export async function detectTelegramChats(
  botToken: string,
  channelId: string,
  locale: string,
): Promise<TelegramChatDetectResult> {
  const core = ChronoCore as unknown as {
    startDetectTelegramChats?: (
      token: string,
      channel: string,
      loc: string,
    ) => string | Promise<string>;
  };
  if (typeof core.startDetectTelegramChats !== "function") {
    return { ok: false, candidates: [], errorMessage: null };
  }
  const started = await readJson<{ ok: boolean; jobId?: string; errorMessage?: string }>(
    core.startDetectTelegramChats(botToken, channelId, locale),
  );
  if (started.ok && started.jobId) {
    return waitForTelegramChatDetectJob(started.jobId);
  }
  return { ok: false, candidates: [], errorMessage: started.errorMessage ?? null };
}

/** Runs a task right away. */
export async function runTaskNow(taskId: string): Promise<RunNowResult> {
  return readJson<RunNowResult>(ChronoCore.runTaskNow(taskId));
}

/** Incremental state changes from the scheduler and the executor. */
export async function pollEvents(): Promise<PollEvents> {
  return readJson<PollEvents>(ChronoCore.pollEvents());
}
