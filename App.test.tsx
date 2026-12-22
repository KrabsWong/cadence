// `nsh test` runs this file headless. The machine's own OpenCode install
// must not decide what the UI test sees, so the `chrono-native` calls are
// replaced by a small stand-in that answers like the Rust core.
import { expect, open, test } from "nsh/test";
import { appVersionLabel } from "./src/appMeta";
import { palette } from "./src/state/appStore";
import {
  HISTORY_CHEVRON_TURN_MS,
  historyChevronStrokeStyle,
  historyChevronStyle,
} from "./src/views/historyChevron";
import {
  SWITCH_TRANSITION_MS,
  switchThumbStyle,
  switchTrackStyle,
} from "./src/views/switchStyle";
import { PAGE_FADE_MS, pageEnterMotion } from "./src/views/pageMotion";
import {
  buildScheduleFromManual,
  parseCronToManual,
} from "./src/state/scheduleBuilder";

/** One stored routine, shaped as the Rust core serializes it. */
function sampleTask(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "task-oil",
    title: "深圳与杭州每日油价查询",
    userInput: "每天早上十点，把深圳和杭州的油价整理成一张表",
    taskPrompt: "查询深圳与杭州当日油价并整理成表格",
    whatItDoes: "采集深圳、杭州两地当日最新的 92、95、98 号汽油价格，按油品标号逐行整理。",
    expectedResult: "① 一张两地油价对比表 ② 一句整体涨跌说明 ③ 数据更新时间",
    cronExpr: "0 10 * * *",
    scheduleHumanZh: "每天 上午 10:00",
    scheduleHumanEn: "Daily at 10:00",
    outputMode: "table",
    iconType: "amber",
    icon: null,
    enabled: true,
    webhookEnabled: false,
    webhookToken: "token-oil",
    webhookUrl: "http://127.0.0.1:19820/trigger/task-oil",
    lastFiredMinute: null,
    lastStatus: "success",
    lastRunAt: 1765000000000,
    createdAt: 1765000000000,
    updatedAt: 1765000000000,
    ...overrides,
  };
}

/** One stored run, with the result the detail page renders. */
function sampleRun(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const startedAt = Date.now() - 3_600_000;
  return {
    id: "run-oil-1",
    taskId: "task-oil",
    taskTitle: "深圳与杭州每日油价查询",
    triggerType: "schedule",
    status: "success",
    startedAt,
    finishedAt: startedAt + 12_000,
    durationMs: 12_000,
    resultType: "table",
    summaryLine: "共 4 行数据",
    resultPayload: JSON.stringify({
      columns: ["油品标号", "深圳 (元/升)", "杭州 (元/升)"],
      rows: [
        ["92# 汽油", "7.51", "7.46"],
        ["95# 汽油", "8.14", "7.94"],
        ["98# 汽油", "9.64", "8.72"],
        ["0# 柴油", "7.15", "7.12"],
      ],
      note: "两地油价整体保持平稳。",
    }),
    ...overrides,
  };
}

function reportRun(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return sampleRun({
    id: "run-stock-1",
    taskTitle: "美股收盘简报",
    resultType: "report",
    summaryLine: "隔夜大盘概览",
    resultPayload: JSON.stringify({
      kpis: [
        { label: "S&P 500", value: "+0.84%", trend: "+0.84%" },
        { label: "NASDAQ", value: "+1.12%", trend: "+1.12%" },
        { label: "NVDA", value: "+2.45%", trend: "+2.45%" },
      ],
      sections: [
        {
          heading: "隔夜大盘概览",
          body: "美股三大指数集体收涨，科技与半导体板块领跑。",
        },
        {
          heading: "重点标的简析",
          body: "成交额放大，数据中心交付节奏好于预期。",
        },
      ],
      note: "本次分析补充了最新资讯。",
    }),
    ...overrides,
  });
}

function failedRun(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return sampleRun({
    id: "run-fail-1",
    triggerType: "manual",
    status: "failed",
    resultType: "error",
    summaryLine: "这次没有顺利完成",
    resultPayload: "网络连接暂时不稳定，稍后再试一次就好。",
    ...overrides,
  });
}

/** One stored notification channel, shaped as the Rust core serializes it. */
function sampleWebhookChannel(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "channel-webhook",
    name: "团队提醒",
    kind: "discord_webhook",
    enabled: true,
    threadId: "",
    defaultChannelId: "",
    hasSecret: true,
    secretPreview: "…secret",
    createdAt: 1765000000000,
    updatedAt: 1765000000000,
    ...overrides,
  };
}

function sampleBotChannel(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "channel-bot",
    name: "机器人通知",
    kind: "discord_bot",
    enabled: true,
    threadId: "",
    defaultChannelId: "123456",
    defaultChatId: "",
    hasSecret: true,
    secretPreview: "…ttoken",
    createdAt: 1765000000000,
    updatedAt: 1765000000000,
    ...overrides,
  };
}

function sampleTelegramChannel(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "channel-telegram",
    name: "Telegram 提醒",
    kind: "telegram_bot",
    enabled: true,
    threadId: "",
    defaultChannelId: "",
    defaultChatId: "@team_channel",
    hasSecret: true,
    secretPreview: "…abcdef",
    createdAt: 1765000000000,
    updatedAt: 1765000000000,
    ...overrides,
  };
}

/** A report whose headline numbers count failures of their own. */
function alarmingReportRun(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return reportRun({
    resultPayload: JSON.stringify({
      kpis: [
        { label: "参数错误", value: "3", trend: "+2" },
        { label: "失败次数", value: "0" },
        { label: "执行次数", value: "12", trend: "+4" },
      ],
      sections: [
        {
          heading: "错误明细",
          body: "有 3 处参数错误，其余步骤顺利完成。",
        },
      ],
    }),
    ...overrides,
  });
}

/** A plan request the test answers by hand, to look at the New tab mid-flight. */
function holdPlan(): { running: () => boolean; release: () => void } {
  let ready = false;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  // The mock reads the flag synchronously; the promise makes the release the
  // one thing the test controls.
  void gate.then(() => {
    ready = true;
  });
  return { running: () => !ready, release };
}

/** One item of the application menu the app installed, as far as the test reads it. */
interface CapturedMenuItem {
  label?: string;
  submenu?: CapturedMenuItem[];
}

/** The application menu the last launched app installed; `null` before one did. */
let applicationMenu: CapturedMenuItem[] | null = null;

/** The app menu's About item, as `setupApplicationMenu` wrote it. */
function aboutMenuItem(): CapturedMenuItem {
  const appMenu = applicationMenu?.[0];
  const about = appMenu?.submenu?.find((item) => item.label?.startsWith("关于") === true);
  if (about === undefined) throw new Error("the app menu installed no About item");
  return about;
}

/** The app menu's Check for Updates item, right below About. */
function checkUpdatesMenuItem(): CapturedMenuItem {
  const appMenu = applicationMenu?.[0];
  const item = appMenu?.submenu?.find((entry) => entry.label?.startsWith("检查更新") === true);
  if (item === undefined) throw new Error("the app menu installed no Check for Updates item");
  return item;
}

/** Opens the About dialog alone, as the app menu does, and waits for it. */
async function openAboutDialog() {
  const app = await open("./AboutDialogHarness.tsx", {
    platform: "macos",
    width: 528,
    height: 740,
  });
  await app.waitFor("id:about-dialog");
  return app;
}

function launch(
  installed = true,
  seedTasks: Array<Record<string, unknown>> = [],
  seedRuns: Array<Record<string, unknown>> = [],
  options: {
    clock?: number;
    draft?: Record<string, unknown>;
    /** The interface language the stored settings start in. */
    locale?: "zh-CN" | "en";
    /** The appearance the stored settings start in. */
    theme?: "light" | "dark";
    /** The global quick-link switch the stored settings start in. */
    webhookGlobalEnabled?: boolean;
    /** What closing the main window does: hide it (true) or quit. */
    hideOnClose?: boolean;
    /** Whether found updates start downloading automatically. */
    autoDownloadUpdates?: boolean;
    /** Whether a downloaded update installs when the app quits. */
    installUpdatesOnQuit?: boolean;
    /** The device name the stored settings start in. */
    deviceName?: string;
    /** Overrides for the `nsh/updater` stand-in; `shellInfo` is a sync value. */
    updater?: {
      shellInfo?:
        | {
            version?: string | null;
            build?: number | null;
            nshVersion: string;
            packages: boolean;
          }
        | ((...args: any[]) => unknown);
      checkForUpdate?: (...args: any[]) => unknown;
      downloadUpdate?: (...args: any[]) => unknown;
      installAndRestart?: (...args: any[]) => unknown;
      installOnQuit?: (...args: any[]) => unknown;
    };
    /** Receives every settings patch the mock core persists. */
    onSettingsPatch?: (patch: Record<string, unknown>) => void;
    /** Keeps the plan job running until the test releases it. */
    holdIntent?: { running: () => boolean };
    /** Tasks the background poll reports as currently running. */
    runningTaskIds?: string[];
    /** Notification channels the store starts with. */
    channels?: Array<Record<string, unknown>>;
    /** Telegram chats the detection stand-in returns. */
    telegramChats?: Array<Record<string, unknown>>;
  } = {},
) {
  // The menu each launch installs replaces the last one's.
  applicationMenu = null;

  let stored: Record<string, unknown> = {
    locale: options.locale ?? "zh-CN",
    theme: options.theme ?? "dark",
    opencodeModel: "opencode-go/deepseek-v4.1-flash",
    browserBoostEnabled: true,
    hideOnClose: options.hideOnClose ?? true,
    webhookGlobalEnabled: options.webhookGlobalEnabled ?? true,
    webhookPort: 19820,
    autoDownloadUpdates: options.autoDownloadUpdates ?? true,
    installUpdatesOnQuit: options.installUpdatesOnQuit ?? true,
    deviceName: options.deviceName ?? "",
  };


  // The draft the stand-in "recognises" from any sentence.
  const draft = {
    title: "深圳与杭州每日油价查询",
    cronExpr: "0 10 * * *",
    scheduleHumanZh: "每天 上午 10:00",
    scheduleHumanEn: "Daily at 10:00",
    taskPrompt: "查询深圳与杭州当日油价并整理成表格",
    summaryHuman: "获取深圳、杭州两地当日最新油价，按标号逐行整理",
    expectedResult: "① 一张两地油价对比表 ② 一句整体涨跌说明 ③ 数据更新时间",
    outputMode: "table",
    iconType: "amber",
    icon: null,
    ...(options.draft ?? {}),
  };

  let createdTasks: Array<Record<string, unknown>> = [...seedTasks];
  let storedRuns: Array<Record<string, unknown>> = [...seedRuns];
  let manualRunSeq = 0;
  let pendingIntentResult: Record<string, unknown> | null = null;
  let storedChannels: Array<Record<string, unknown>> = [...(options.channels ?? [])];
  let storedSecrets: Record<string, { webhookUrl: string; botToken: string }> = {};
  let channelSeq = 0;
  let pendingNotificationTest: Record<string, unknown> | null = null;
  let pendingTelegramChatDetect: Record<string, unknown> | null = null;
  const detectedTelegramChats = options.telegramChats ?? [
    {
      chatId: "-1001234567890",
      title: "团队频道",
      chatType: "channel",
      username: "team_channel",
    },
    {
      chatId: "987654321",
      title: "Ada Lovelace",
      chatType: "private",
      username: "ada_l",
    },
  ];

  function previewFromSecret(secret: string): string {
    return secret.length === 0 ? "" : `…${secret.slice(-6)}`;
  }

  function channelFromInput(
    id: string,
    input: Record<string, unknown>,
    existing: Record<string, unknown> | null,
  ): Record<string, unknown> {
    const config = (input.config ?? {}) as Record<string, unknown>;
    const kind = String(input.kind ?? "discord_webhook");
    const secret =
      kind === "discord_webhook"
        ? String(config.webhookUrl ?? "").trim()
        : String(config.botToken ?? "").trim();
    return {
      id,
      name: String(input.name ?? "").trim(),
      kind,
      enabled: input.enabled === undefined ? existing?.enabled ?? true : Boolean(input.enabled),
      threadId:
        config.threadId === undefined
          ? existing?.threadId ?? ""
          : String(config.threadId).trim(),
      defaultChannelId:
        config.defaultChannelId === undefined
          ? existing?.defaultChannelId ?? ""
          : String(config.defaultChannelId).trim(),
      defaultChatId:
        config.defaultChatId === undefined
          ? existing?.defaultChatId ?? ""
          : String(config.defaultChatId).trim(),
      hasSecret: true,
      secretPreview:
        secret.length > 0 ? previewFromSecret(secret) : existing?.secretPreview ?? "",
      createdAt: existing?.createdAt ?? 1765000000000,
      updatedAt: 1765000000001,
    };
  }

  /** The stand-in plan the "assistant" derives from the user's document. */
  function planForDocument(input: string): Record<string, unknown> {
    const onlyNinetyFive = input.includes("95");
    return {
      ...draft,
      cronExpr: onlyNinetyFive ? "0 15 * * *" : "0 10 * * *",
      scheduleHumanZh: onlyNinetyFive ? "每天 下午 3:00" : "每天 上午 10:00",
      scheduleHumanEn: onlyNinetyFive ? "Daily at 15:00" : "Daily at 10:00",
      expectedResult: onlyNinetyFive
        ? "① 仅含 95 号汽油的两地价格表 ② 一句涨跌说明"
        : "① 一张两地油价对比表 ② 一句整体涨跌说明 ③ 数据更新时间",
    };
  }

  /** A run without its full result, as the history list receives it. */
  function summaryOf(run: Record<string, unknown>): Record<string, unknown> {
    return {
      id: run.id,
      taskId: run.taskId,
      triggerType: run.triggerType,
      status: run.status,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
      durationMs: run.durationMs,
      resultType: run.resultType,
      summaryLine: run.summaryLine,
    };
  }

  function runsFor(taskId: string, filter: string): Array<Record<string, unknown>> {
    return storedRuns
      .filter((run) => taskId.length === 0 || run.taskId === taskId)
      .filter(
        (run) =>
          filter !== "failed" || run.status === "failed" || run.status === "interrupted",
      )
      .sort((left, right) => Number(right.startedAt) - Number(left.startedAt));
  }

  return open("./App.tsx", {
    platform: "macos",
    width: 528,
    height: 740,
    clock: options.clock === undefined ? null : { time: options.clock },
    modules: {
      "nsh/desktop": {
        isAvailable: true,
        "Menu.setApplicationMenu": (items: unknown) => {
          applicationMenu = items as CapturedMenuItem[] | null;
        },
      },
      "nsh/updater": {
        shellInfo: options.updater?.shellInfo ?? {
          version: null,
          build: null,
          nshVersion: "0.10.0",
          packages: false,
        },
        checkForUpdate: options.updater?.checkForUpdate ?? (() => null),
        downloadUpdate: options.updater?.downloadUpdate ?? (() => undefined),
        installAndRestart: options.updater?.installAndRestart ?? (() => undefined),
        installOnQuit: options.updater?.installOnQuit ?? (() => undefined),
      },
      "chrono-native": {
        "ChronoCore.initRuntime": () =>
          JSON.stringify({ ok: true, webhookPort: 19820, dbPath: "/tmp/chrono-test.db" }),
        "ChronoCore.checkEnvironment": () =>
          JSON.stringify({
            opencodeInstalled: installed,
            opencodePath: installed ? "/usr/local/bin/opencode" : null,
            egoLiteInstalled: false,
            egoLitePath: null,
          }),
        "ChronoCore.listModels": (_forceRefresh: boolean) =>
          JSON.stringify({
            ok: true,
            models: ["opencode-go/deepseek-v4.1-flash", "opencode-go/claude-sonnet-4"],
          }),
        "ChronoCore.getSettings": () => JSON.stringify(stored),
        "ChronoCore.updateSettings": (patchJson: string) => {
          const patch = JSON.parse(patchJson) as Record<string, unknown>;
          stored = { ...stored, ...patch };
          options.onSettingsPatch?.(patch);
          return JSON.stringify(stored);
        },
        "ChronoCore.listTasks": () => JSON.stringify({ ok: true, tasks: createdTasks }),
        "ChronoCore.toggleTask": (taskId: string, enabled: boolean) => {
          createdTasks = createdTasks.map((task) =>
            task.id === taskId ? { ...task, enabled } : task,
          );
          return JSON.stringify({ ok: true });
        },
        "ChronoCore.pollEvents": () =>
          JSON.stringify({
            changedTaskIds: [],
            runningTaskIds: options.runningTaskIds ?? [],
          }),
        "ChronoCore.parseIntent": (userInput: string, _locale: string) =>
          JSON.stringify({ ok: true, draft: planForDocument(userInput), errorMessage: null }),
        "ChronoCore.startParseIntent": (userInput: string, _locale: string) => {
          pendingIntentResult = {
            ok: true,
            draft: planForDocument(userInput),
            errorMessage: null,
          };
          return JSON.stringify({ ok: true, jobId: "job-parse" });
        },
        "ChronoCore.refineIntent": (draftJson: string, feedback: string, _locale: string) => {
          const current = JSON.parse(draftJson) as Record<string, unknown>;
          return JSON.stringify({
            ok: true,
            draft: {
              ...current,
              title: "深圳与杭州每日油价查询（已调整）",
              scheduleHumanZh: "每天 下午 3:00",
              scheduleHumanEn: "Daily at 15:00",
              summaryHuman: `只保留 95 号汽油的当日价格（${feedback}）`,
              expectedResult: "① 仅含 95 号汽油的两地价格表 ② 一句涨跌说明",
            },
            errorMessage: null,
          });
        },
        "ChronoCore.startRefineIntent": (draftJson: string, feedback: string, _locale: string) => {
          const current = JSON.parse(draftJson) as Record<string, unknown>;
          pendingIntentResult = {
            ok: true,
            draft: {
              ...current,
              title: "深圳与杭州每日油价查询（已调整）",
              scheduleHumanZh: "每天 下午 3:00",
              scheduleHumanEn: "Daily at 15:00",
              summaryHuman: `只保留 95 号汽油的当日价格（${feedback}）`,
              expectedResult: "① 仅含 95 号汽油的两地价格表 ② 一句涨跌说明",
            },
            errorMessage: null,
          };
          return JSON.stringify({ ok: true, jobId: "job-refine" });
        },
        "ChronoCore.pollIntentJob": (_jobId: string) => {
          // A held plan reports itself still running until the test lets it
          // finish, as a real job the assistant has not answered yet does.
          if (options.holdIntent?.running()) {
            return JSON.stringify({ status: "running" });
          }
          const result = pendingIntentResult;
          pendingIntentResult = null;
          return JSON.stringify(
            result ? { status: "done", result } : { status: "missing" },
          );
        },
        "ChronoCore.createTask": (draftJson: string, userInput: string) => {
          const current = JSON.parse(draftJson) as Record<string, unknown>;
          const task = {
            id: "task-1",
            title: current.title,
            userInput,
            taskPrompt: current.taskPrompt,
            whatItDoes: current.summaryHuman,
            expectedResult: current.expectedResult,
            cronExpr: current.cronExpr,
            scheduleHumanZh: current.scheduleHumanZh,
            scheduleHumanEn: current.scheduleHumanEn,
            outputMode: current.outputMode,
            iconType: current.iconType,
            icon: current.icon ?? null,
            enabled: true,
            webhookEnabled: false,
            webhookToken: "token-1",
            webhookUrl: "http://127.0.0.1:19820/trigger/task-1",
            lastFiredMinute: null,
            lastStatus: null,
            lastRunAt: null,
            steps: current.steps ?? [],
            notifications: [],
            createdAt: 1765000000000,
            updatedAt: 1765000000000,
          };
          createdTasks = [task];
          return JSON.stringify({ ok: true, task });
        },
        "ChronoCore.updateTask": (taskId: string, draftJson: string, userInput: string) => {
          const current = JSON.parse(draftJson) as Record<string, unknown>;
          let updated: Record<string, unknown> | null = null;
          createdTasks = createdTasks.map((task) => {
            if (task.id !== taskId) return task;
            const next = {
              ...task,
              title: current.title,
              userInput,
              taskPrompt: current.taskPrompt,
              whatItDoes: current.summaryHuman,
              expectedResult: current.expectedResult,
              cronExpr: current.cronExpr,
              scheduleHumanZh: current.scheduleHumanZh,
              scheduleHumanEn: current.scheduleHumanEn,
              outputMode: current.outputMode,
              iconType: current.iconType,
              icon: current.icon ?? null,
              steps: current.steps ?? [],
              updatedAt: 1765000000001,
            };
            updated = next;
            return next;
          });
          if (updated === null) {
            return JSON.stringify({
              ok: false,
              task: null,
              errorMessage: "任务不存在或已被删除",
            });
          }
          return JSON.stringify({ ok: true, task: updated });
        },
        "ChronoCore.listTaskRuns": (
          taskId: string,
          filter: string,
          limit: number,
          offset: number,
        ) => {
          const matching = runsFor(taskId, filter);
          return JSON.stringify({
            ok: true,
            total: matching.length,
            runs: matching.slice(offset, offset + limit).map(summaryOf),
          });
        },
        "ChronoCore.getRunDetail": (runId: string) => {
          const run = storedRuns.find((entry) => entry.id === runId) ?? null;
          return JSON.stringify({ ok: true, run });
        },
        "ChronoCore.runTaskNow": (taskId: string) => {
          const id = `run-manual-${++manualRunSeq}`;
          const now = Date.now();
          const task = createdTasks.find((entry) => entry.id === taskId);
          const title = typeof task?.title === "string" ? task.title : "当前任务";
          const run = {
            id,
            taskId,
            taskTitle: title,
            triggerType: "manual",
            status: "success",
            startedAt: now,
            finishedAt: now + 8000,
            durationMs: 8000,
            resultType: "table",
            summaryLine: "共 2 行数据",
            resultPayload: JSON.stringify({
              columns: ["项目", "状态"],
              rows: [["手动运行", "完成"]],
              note: "手动运行记录。",
            }),
          };
          storedRuns = [run, ...storedRuns];
          createdTasks = createdTasks.map((entry) =>
            entry.id === taskId ? { ...entry, lastStatus: "success", lastRunAt: now } : entry,
          );
          return JSON.stringify({ ok: true, runId: id, alreadyRunning: false });
        },
        "ChronoCore.toggleTaskWebhook": (taskId: string, enabled: boolean) => {
          createdTasks = createdTasks.map((entry) =>
            entry.id === taskId ? { ...entry, webhookEnabled: enabled } : entry,
          );
          return JSON.stringify({ ok: true });
        },
        "ChronoCore.resetTaskWebhookToken": (taskId: string) => {
          const webhookUrl = `http://127.0.0.1:19820/trigger/${taskId}-new`;
          createdTasks = createdTasks.map((entry) =>
            entry.id === taskId
              ? { ...entry, webhookToken: `${taskId}-new`, webhookUrl }
              : entry,
          );
          return JSON.stringify({ ok: true, webhookUrl });
        },
        "ChronoCore.deleteTask": (taskId: string) => {
          createdTasks = createdTasks.filter((entry) => entry.id !== taskId);
          storedRuns = storedRuns.filter((run) => run.taskId !== taskId);
          return JSON.stringify({ ok: true });
        },
        "ChronoCore.listNotificationChannels": () =>
          JSON.stringify({ ok: true, channels: storedChannels }),
        "ChronoCore.getNotificationChannelSecret": (channelId: string) => {
          const existing = storedChannels.find((entry) => entry.id === channelId);
          if (existing === undefined) {
            return JSON.stringify({
              ok: false,
              errorMessage: "通知渠道不存在或已被删除",
            });
          }
          const secret = storedSecrets[channelId] ?? { webhookUrl: "", botToken: "" };
          return JSON.stringify({
            ok: true,
            webhookUrl: secret.webhookUrl,
            botToken: secret.botToken,
          });
        },
        "ChronoCore.createNotificationChannel": (inputJson: string) => {
          const input = JSON.parse(inputJson) as Record<string, unknown>;
          const config = (input.config ?? {}) as Record<string, unknown>;
          const kind = String(input.kind ?? "discord_webhook");
          const secret =
            kind === "discord_webhook"
              ? String(config.webhookUrl ?? "").trim()
              : String(config.botToken ?? "").trim();
          const id = `channel-${++channelSeq}`;
          storedSecrets[id] =
            kind === "discord_webhook"
              ? { webhookUrl: secret, botToken: "" }
              : { webhookUrl: "", botToken: secret };
          const channel = channelFromInput(id, input, null);
          storedChannels = [...storedChannels, channel];
          return JSON.stringify({ ok: true, channel });
        },
        "ChronoCore.updateNotificationChannel": (channelId: string, inputJson: string) => {
          const input = JSON.parse(inputJson) as Record<string, unknown>;
          const existing = storedChannels.find((entry) => entry.id === channelId) ?? null;
          if (existing === null) {
            return JSON.stringify({
              ok: false,
              channel: null,
              errorMessage: "通知渠道不存在或已被删除",
            });
          }
          const config = (input.config ?? {}) as Record<string, unknown>;
          const kind = String(input.kind ?? "discord_webhook");
          const previous = storedSecrets[channelId] ?? { webhookUrl: "", botToken: "" };
          const providedWebhook =
            kind === "discord_webhook" ? String(config.webhookUrl ?? "").trim() : "";
          const providedToken =
            kind !== "discord_webhook" ? String(config.botToken ?? "").trim() : "";
          storedSecrets[channelId] = {
            webhookUrl:
              kind === "discord_webhook"
                ? providedWebhook ||
                  (existing.kind === kind ? previous.webhookUrl : "")
                : "",
            botToken:
              kind !== "discord_webhook"
                ? providedToken || (existing.kind === kind ? previous.botToken : "")
                : "",
          };
          const channel = channelFromInput(channelId, input, existing);
          storedChannels = storedChannels.map((entry) =>
            entry.id === channelId ? channel : entry,
          );
          return JSON.stringify({ ok: true, channel });
        },
        "ChronoCore.deleteNotificationChannel": (channelId: string) => {
          storedChannels = storedChannels.filter((entry) => entry.id !== channelId);
          delete storedSecrets[channelId];
          createdTasks = createdTasks.map((task) => ({
            ...task,
            notifications: ((task.notifications as Array<Record<string, unknown>>) ?? []).filter(
              (binding) => binding.channelId !== channelId,
            ),
          }));
          return JSON.stringify({ ok: true });
        },
        "ChronoCore.setTaskNotifications": (taskId: string, bindingsJson: string) => {
          const bindings = JSON.parse(bindingsJson) as Array<Record<string, unknown>>;
          createdTasks = createdTasks.map((task) =>
            task.id === taskId ? { ...task, notifications: bindings } : task,
          );
          return JSON.stringify({ ok: true, bindings });
        },
        "ChronoCore.startTestNotificationChannel": (
          _channelId: string,
          _targetOverride: string,
          _locale: string,
        ) => {
          pendingNotificationTest = { ok: true };
          return JSON.stringify({ ok: true, jobId: "job-notification-test" });
        },
        "ChronoCore.pollNotificationTest": (_jobId: string) => {
          const result = pendingNotificationTest;
          pendingNotificationTest = null;
          return JSON.stringify(result ? { status: "done", result } : { status: "missing" });
        },
        "ChronoCore.startDetectTelegramChats": (
          token: string,
          channelId: string,
          _locale: string,
        ) => {
          if (token.trim().length === 0 && channelId.trim().length === 0) {
            pendingTelegramChatDetect = {
              ok: false,
              candidates: [],
              errorMessage: "请先填写 Telegram Bot Token。",
            };
          } else {
            pendingTelegramChatDetect = { ok: true, candidates: detectedTelegramChats };
          }
          return JSON.stringify({ ok: true, jobId: "job-telegram-detect" });
        },
        "ChronoCore.pollTelegramChatDetect": (_jobId: string) => {
          const result = pendingTelegramChatDetect;
          pendingTelegramChatDetect = null;
          return JSON.stringify(result ? { status: "done", result } : { status: "missing" });
        },
      },
    },
  });
}

test("renders the task board", async () => {
  const app = await launch();
  await app.wait(100);
  const texts = app.texts();
  expect(texts).toContain("如期");
  expect(texts).toContain("还没有安排任何任务");
  expect(texts).toContain("已安排的任务");
  expect(texts).toContain("0 项");
  expect(texts).not.toContain("仅在应用打开时按时自动运行");
  expect(texts).not.toContain("+ 新建任务");
  expect(app.shows("id:task-empty-cta")).toBe(true);
  // The redundant header button is gone; creation lives in the top-bar New tab
  // and the empty-state CTA.
  expect(app.shows("id:task-quick-create")).toBe(false);
  expect(app.shows("id:task-list-header")).toBe(true);
  const count = app.layout("id:task-count");
  if (count === null) {
    throw new Error("the board header did not lay out");
  }
  expect(count.width).toBeGreaterThan(0);
  // Settings lives behind the title bar's gear, not among the tabs.
  expect(app.shows("id:nav-settings-btn")).toBe(true);
});

test("shows the app icon to the left of the header title", async () => {
  const app = await launch();
  await app.wait(100);

  expect(app.shows("id:header-app-icon")).toBe(true);

  const icon = app.layout("id:header-app-icon");
  const title = app.layout("text:如期");
  if (icon === null || title === null) {
    throw new Error("the header brand did not lay out");
  }
  expect(icon.width).toBe(40);
  expect(icon.height).toBe(40);
  expect(icon.x + icon.width).toBeLessThanOrEqual(title.x);
});

test("the top-bar New tab opens the composer", async () => {
  const app = await launch();
  await app.wait(100);

  await app.press("新建");
  await app.wait(20);

  expect(app.shows("id:create-view")).toBe(true);
  expect(app.shows("id:task-list")).toBe(false);
  expect(app.texts()).toContain("生成方案");
});

test("shows the OpenCode status at the top right of the title bar", async () => {
  const ready = await launch(true);
  await ready.wait(100);
  expect(ready.shows("id:opencode-status")).toBe(true);
  expect(ready.texts()).toContain("OpenCode 已就绪");
  expect(ready.viewStyle("opencode-status-dot")?.backgroundColor).toBe("#4e9f7eff");

  const missing = await launch(false);
  await missing.wait(100);
  expect(missing.shows("id:opencode-status")).toBe(true);
  expect(missing.texts()).toContain("未检测到");
  expect(missing.viewStyle("opencode-status-dot")?.backgroundColor).toBe("#e4b876ff");
});

test("shows each routine with the schedule in words", async () => {
  const app = await launch(true, [sampleTask()]);
  await app.wait(100);

  const texts = app.texts();
  expect(texts).toContain("深圳与杭州每日油价查询");
  expect(texts).toContain("每天 上午 10:00");
  expect(texts).toContain("1 项");
  expect(texts).toContain("下次执行");
  expect(texts).toContain("暂无计划");
  expect(texts).not.toContain("最近一次");
  expect(texts).not.toContain("已完成");
  expect(texts).toContain("✓");
  expect(app.shows("id:task-latest-done-icon-task-oil")).toBe(true);
  expect(app.shows("id:task-empty")).toBe(false);
  expect(app.shows("id:task-card-task-oil")).toBe(true);
  expect(app.shows("id:task-more-task-oil")).toBe(true);
  // The overflow menu keeps its actions tucked away until it opens.
  expect(app.shows("id:task-run-task-oil")).toBe(false);
  expect(app.shows("id:task-switch-task-oil")).toBe(false);
  expect(app.shows("id:task-settings-task-oil")).toBe(false);
  expect(app.shows("id:task-notify-task-oil")).toBe(false);

  // The bottom band is one inline row: the schedule, its '/' separator, next
  // run on the left, then the latest-run pill apart on the right.
  const schedule = app.layout("id:task-schedule-task-oil");
  const separator = app.layout("id:task-schedule-separator-task-oil");
  const nextStat = app.layout("id:task-next-run-task-oil");
  const latestStat = app.layout("id:task-latest-run-task-oil");
  const nextLabel = app.layout("id:task-next-run-task-oil >> text:下次执行");
  const nextValue = app.layout("id:task-next-run-task-oil >> text:暂无计划");
  const latestPill = app.layout("id:task-latest-run-pill-task-oil");
  if (
    schedule === null ||
    separator === null ||
    nextStat === null ||
    latestStat === null ||
    nextLabel === null ||
    nextValue === null ||
    latestPill === null
  ) {
    throw new Error("the card metadata did not lay out");
  }

  // Each row is one caption line, never a stacked column; the latest-run
  // pill adds its one-point vertical padding around the 18-point line.
  expect(nextStat.height).toBeLessThanOrEqual(18);
  expect(latestStat.height).toBeLessThanOrEqual(20);
  // The label leads its value on the same baseline.
  expect(nextLabel.x).toBeLessThan(nextValue.x);
  expect(Math.abs(nextLabel.y - nextValue.y)).toBeLessThanOrEqual(1);
  // Schedule, '/', next run and the latest pill share one line, in order.
  const scheduleCenter = schedule.y + schedule.height / 2;
  const separatorCenter = separator.y + separator.height / 2;
  const nextCenter = nextStat.y + nextStat.height / 2;
  expect(Math.abs(scheduleCenter - nextCenter)).toBeLessThanOrEqual(1);
  expect(Math.abs(separatorCenter - nextCenter)).toBeLessThanOrEqual(1);
  expect(Math.abs(nextStat.y - latestStat.y)).toBeLessThanOrEqual(1);
  expect(schedule.x + schedule.width).toBeLessThanOrEqual(separator.x);
  expect(separator.x + separator.width).toBeLessThanOrEqual(nextStat.x);
  expect(nextStat.x + nextStat.width).toBeLessThanOrEqual(latestStat.x);
  expect(app.shows("id:task-stat-separator-task-oil")).toBe(false);
  expect(latestPill.width).toBeGreaterThan(0);

  // Opening the single overflow menu reveals the manual run, the enable
  // switch and the link into the task's own settings tab — never the
  // notification channels, which live in the detail settings tab now.
  await app.press("id:task-more-task-oil");
  await app.waitFor("id:task-more-menu-task-oil");
  expect(app.shows("id:task-run-task-oil")).toBe(true);
  expect(app.shows("id:task-switch-task-oil")).toBe(true);
  expect(app.shows("id:task-settings-task-oil")).toBe(true);
  expect(app.shows("id:task-notification-popover-task-oil")).toBe(false);
  expect(app.shows("id:task-notification-row-task-oil-channel-webhook")).toBe(false);
  expect(texts).toContain("下次执行");
  expect(app.texts()).toContain("▷");
  expect(app.texts()).toContain("立即运行");
  expect(app.texts()).toContain("自动执行");
  expect(app.texts()).toContain("设置");
  expect(app.texts()).not.toContain("完成后通知");

  // A live routine's manual run is a compact primary button at full
  // strength, its glyph using the primary button text tone.
  expect(app.viewStyle("id:task-run-task-oil")?.opacity).toBe(1);
  expect(app.spanStyle("id:task-run-task-oil >> text:▷").color).toBe("#141517ff");

  // The internal rule is never shown, only the human sentence.
  expect(texts).not.toContain("0 10 * * *");
  expect(texts.join(" ")).not.toContain("* *");
});

test("shows a chosen task icon before the title and plain text when unset", async () => {
  const withIcon = await launch(true, [sampleTask({ icon: "rocket" })]);
  await withIcon.wait(100);

  expect(withIcon.shows("id:task-card-icon")).toBe(true);
  const cardIcon = withIcon.layout("id:task-card-icon");
  const cardTitle = withIcon.layout("text:深圳与杭州每日油价查询");
  if (cardIcon === null || cardTitle === null) {
    throw new Error("the task card icon did not lay out");
  }
  expect(cardIcon.width).toBe(16);
  expect(cardIcon.height).toBe(16);
  expect(cardIcon.x + cardIcon.width).toBeLessThan(cardTitle.x);
  expect(
    Math.abs(cardIcon.y + cardIcon.height / 2 - (cardTitle.y + cardTitle.height / 2)),
  ).toBeLessThanOrEqual(1);

  await withIcon.press("id:task-card-task-oil");
  await withIcon.waitFor("id:task-detail");
  expect(withIcon.shows("id:detail-title-icon")).toBe(true);
  const detailIcon = withIcon.layout("id:detail-title-icon");
  const detailTitle = withIcon.layout("id:detail-title");
  if (detailIcon === null || detailTitle === null) {
    throw new Error("the detail title icon did not lay out");
  }
  expect(detailIcon.width).toBe(18);
  expect(detailIcon.height).toBe(18);
  expect(detailIcon.x + detailIcon.width).toBeLessThan(detailTitle.x);
  expect(
    Math.abs(detailIcon.y + detailIcon.height / 2 - (detailTitle.y + detailTitle.height / 2)),
  ).toBeLessThanOrEqual(1);

  // Null, empty, and unknown values all fall back to plain text with no gap
  // or placeholder icon.
  for (const icon of [null, "", "not_a_real_icon"]) {
    const plain = await launch(true, [sampleTask({ icon })]);
    await plain.wait(100);
    expect(plain.shows("id:task-card-icon")).toBe(false);
    await plain.press("id:task-card-task-oil");
    await plain.waitFor("id:task-detail");
    expect(plain.shows("id:detail-title-icon")).toBe(false);
  }
});

test("picks, discards, saves, and clears a task icon in settings", async () => {
  const app = await launch(true, [sampleTask()], [sampleRun()]);
  await app.wait(100);
  await app.press("id:task-card-task-oil");
  await app.waitFor("id:task-detail");

  await app.press("id:detail-tab-settings");
  await app.waitFor("id:task-settings-panel");

  // The picker starts on None with every icon option available.
  expect(app.shows("id:task-settings-icon-picker")).toBe(true);
  expect(app.accessibility("id:task-settings-icon-none")?.selected).toBe(true);
  expect(app.shows("id:task-settings-icon-rocket")).toBe(true);
  expect(app.shows("id:task-settings-icon-sun_behind_cloud")).toBe(true);
  expect(app.layout("id:task-settings-icon-rocket")?.width).toBe(32);
  expect(app.layout("id:task-settings-icon-rocket")?.height).toBe(32);
  expect(app.texts()).toContain("图标");
  expect(app.texts()).toContain("无");

  // Picking an icon marks the form dirty; discard returns to the stored None.
  await app.press("id:task-settings-icon-rocket");
  expect(app.accessibility("id:task-settings-icon-rocket")?.selected).toBe(true);
  expect(app.accessibility("id:task-settings-icon-none")?.selected).toBe(false);
  expect(app.shows("id:edit-discard")).toBe(true);
  expect(app.enabled("id:edit-save")).toBe(true);

  await app.press("id:edit-discard");
  expect(app.accessibility("id:task-settings-icon-none")?.selected).toBe(true);
  expect(app.shows("id:edit-discard")).toBe(false);

  // Choosing and saving shows the icon in the detail header and on the card.
  await app.press("id:task-settings-icon-rocket");
  await app.press("id:edit-save");
  await app.waitUntil(() => app.texts().includes("已更新「深圳与杭州每日油价查询」"));
  expect(app.shows("id:detail-title-icon")).toBe(true);
  expect(app.shows("id:task-card-icon")).toBe(false);

  await app.press("id:detail-back");
  await app.waitFor("id:task-list");
  expect(app.shows("id:task-card-icon")).toBe(true);

  // Saving None clears the stored icon again.
  await app.press("id:task-card-task-oil");
  await app.waitFor("id:task-detail");
  await app.press("id:detail-tab-settings");
  await app.waitFor("id:task-settings-panel");
  expect(app.accessibility("id:task-settings-icon-rocket")?.selected).toBe(true);
  await app.press("id:task-settings-icon-none");
  await app.press("id:edit-save");
  await app.waitUntil(() => !app.shows("id:detail-title-icon"));
  expect(app.accessibility("id:task-settings-icon-none")?.selected).toBe(true);
});

test("keeps identity and more on top, with next run and latest pill symmetric below", async () => {
  const now = new Date(2026, 0, 5, 10, 0, 0).getTime();
  const task = sampleTask({
    nextRuns: [new Date(2026, 0, 5, 11, 0, 0).getTime()],
    lastRunAt: new Date(2026, 0, 5, 9, 30, 0).getTime(),
  });
  const app = await launch(true, [task], [], {
    clock: now,
    channels: [sampleWebhookChannel(), sampleBotChannel()],
  });
  await app.wait(100);

  const identity = app.layout("id:task-card-task-oil");
  const more = app.layout("id:task-more-task-oil");
  const title = app.layout("text:深圳与杭州每日油价查询");
  const schedule = app.layout("id:task-schedule-task-oil");
  const separator = app.layout("id:task-schedule-separator-task-oil");
  const nextStat = app.layout("id:task-next-run-task-oil");
  const latestStat = app.layout("id:task-latest-run-task-oil");
  const latestPill = app.layout("id:task-latest-run-pill-task-oil");
  if (
    identity === null ||
    more === null ||
    title === null ||
    schedule === null ||
    separator === null ||
    nextStat === null ||
    latestStat === null ||
    latestPill === null
  ) {
    throw new Error("the card bands did not lay out");
  }

  // The title alone owns the left of the top band; the only control on its
  // right is the quiet 28-point overflow button, on the same single line.
  expect(identity.x + identity.width).toBeLessThanOrEqual(more.x);
  expect(
    Math.abs(title.y + title.height / 2 - (more.y + more.height / 2)),
  ).toBeLessThanOrEqual(1);
  expect(more.width).toBe(28);
  expect(more.height).toBe(28);
  expect(more.y + more.height).toBeLessThanOrEqual(nextStat.y);
  expect(app.shows("id:task-run-task-oil")).toBe(false);
  expect(app.shows("id:task-switch-task-oil")).toBe(false);
  expect(app.shows("id:task-settings-task-oil")).toBe(false);
  expect(app.shows("id:task-notify-task-oil")).toBe(false);

  // The bottom band is one crisp row: schedule, '/', next run on the left,
  // then the latest pill on the right, all vertically centred on one line.
  const nextCenter = nextStat.y + nextStat.height / 2;
  expect(Math.abs(schedule.y + schedule.height / 2 - nextCenter)).toBeLessThanOrEqual(1);
  expect(Math.abs(separator.y + separator.height / 2 - nextCenter)).toBeLessThanOrEqual(1);
  expect(Math.abs(latestStat.y + latestStat.height / 2 - nextCenter)).toBeLessThanOrEqual(1);
  expect(schedule.x + schedule.width).toBeLessThanOrEqual(separator.x);
  expect(separator.x + separator.width).toBeLessThanOrEqual(nextStat.x);
  expect(nextStat.x).toBeLessThan(latestStat.x);
  expect(nextStat.x + nextStat.width).toBeLessThanOrEqual(latestStat.x);
  expect(app.shows("id:task-stat-separator-task-oil")).toBe(false);
  // Left/right inset symmetry: the schedule starts under the title block and
  // the latest-run row ends under the overflow button's right edge.
  expect(Math.abs(schedule.x - identity.x)).toBeLessThanOrEqual(1);
  expect(
    Math.abs(latestStat.x + latestStat.width - (more.x + more.width)),
  ).toBeLessThanOrEqual(1);
  expect(nextStat.x).toBeLessThanOrEqual(latestPill.x);
  expect(latestPill.x + latestPill.width).toBeLessThanOrEqual(
    latestStat.x + latestStat.width + 1,
  );

  // One popover gathers Run now, the enable/pause switch and the link into
  // the task's settings tab — no notification channel switches live here.
  await app.press("id:task-more-task-oil");
  await app.waitFor("id:task-more-menu-task-oil");
  expect(app.shows("id:task-run-task-oil")).toBe(true);
  expect(app.shows("id:task-switch-task-oil")).toBe(true);
  expect(app.shows("id:task-settings-task-oil")).toBe(true);
  expect(app.shows("id:task-notification-popover-task-oil")).toBe(false);
  expect(app.shows("id:task-notification-row-task-oil-channel-webhook")).toBe(false);
  expect(app.texts()).toContain("立即运行");
  expect(app.texts()).toContain("自动执行");
  expect(app.texts()).toContain("设置");
  expect(app.texts()).not.toContain("完成后通知");
  expect(app.texts()).not.toContain("团队提醒");
  expect(app.texts()).not.toContain("机器人通知");
  expect(app.texts()).not.toContain("选择要接收结果的渠道");
  expect(app.shows("id:task-notify-task-oil")).toBe(false);
});

test("a very long title keeps every card the same height", async () => {
  const longTitle = "每周同步工作区里的全部项目文件夹并整理改动清单".repeat(6);
  const app = await launch(true, [
    sampleTask(),
    sampleTask({ id: "task-long", title: longTitle }),
  ]);
  await app.wait(100);

  const shortCard = app.layout("id:task-card-task-oil");
  const longCard = app.layout("id:task-card-task-long");
  const longText = app.layout(`text:${longTitle}`);
  if (shortCard === null || longCard === null || longText === null) {
    throw new Error("the cards did not lay out");
  }

  // One line in, one line out: a long title is clamped instead of stretching
  // its card taller than the rest of the board.
  expect(longCard.height).toBe(shortCard.height);
  expect(longText.height).toBeLessThanOrEqual(22);
});

test("names the next run as a plain date", async () => {
  const now = new Date(2025, 11, 31, 20, 0).getTime();
  const next = new Date(2026, 0, 5, 9, 30).getTime();
  const app = await launch(true, [sampleTask({ nextRuns: [next] })], [], { clock: now });
  await app.wait(100);

  expect(app.texts()).toContain("2026-01-05 09:30");
  expect(app.texts()).not.toContain("暂无计划");
});

test("shows daily runs on their calendar day with color-coded pills and no labels", async () => {
  const now = new Date(2026, 0, 5, 10, 0, 0).getTime();
  const todayTask = sampleTask({
    id: "task-today",
    title: "今天已运行",
    lastStatus: "success",
    lastRunAt: new Date(2026, 0, 5, 9, 30, 0).getTime(),
    nextRuns: [new Date(2026, 0, 5, 11, 0, 0).getTime()],
  });
  const yesterdayTask = sampleTask({
    id: "task-yesterday",
    title: "昨天已运行",
    lastStatus: "success",
    lastRunAt: new Date(2026, 0, 4, 9, 30, 0).getTime(),
    nextRuns: [new Date(2026, 0, 6, 9, 30, 0).getTime()],
  });
  const app = await launch(true, [todayTask, yesterdayTask], [], { clock: now });
  await app.wait(100);

  const texts = app.texts();
  expect(texts).toContain("今天 11:00");
  expect(texts).toContain("今天 09:30");
  expect(texts).not.toContain("11:00");
  expect(texts).toContain("昨天 09:30");
  expect(texts).toContain("明天 09:30");
  expect(texts).not.toContain("最近一次");
  expect(texts).not.toContain("已完成");
  expect(texts).toContain("✓");

  // Today's next moment keeps its solid vivid-purple pill.
  expect(
    app.viewStyle("id:task-next-run-task-today-today-pill")?.backgroundColor,
  ).toBe("#7c4dffff");
  expect(
    app.viewStyle("id:task-next-run-task-today-today-pill")?.cornerRadii,
  ).toEqual([999, 999, 999, 999]);
  expect(
    app.spanStyle("id:task-next-run-task-today-today-pill >> text:今天 11:00")
      ?.color,
  ).toBe("#ffffffff");
  expect(
    app.spanStyle("id:task-next-run-task-today-today-pill >> text:今天 11:00")
      ?.fontWeight,
  ).toBe(550);
  expect(app.shows("id:task-next-run-task-today-value")).toBe(false);

  // Today's completed run is one solid vivid-purple pill, with no label or check.
  expect(
    app.viewStyle("id:task-latest-run-pill-task-today")?.backgroundColor,
  ).toBe("#7c4dffff");
  expect(
    app.viewStyle("id:task-latest-run-pill-task-today")?.cornerRadii,
  ).toEqual([999, 999, 999, 999]);
  expect(
    app.spanStyle("id:task-latest-run-pill-task-today >> text:今天 09:30")
      ?.color,
  ).toBe("#ffffffff");
  expect(
    app.spanStyle("id:task-latest-run-pill-task-today >> text:今天 09:30")
      ?.fontSize,
  ).toBe(12);
  expect(
    app.spanStyle("id:task-latest-run-pill-task-today >> text:今天 09:30")
      ?.fontWeight,
  ).toBe(550);
  expect(app.accessibility("id:task-latest-run-pill-task-today")?.label).toBe(
    "已完成",
  );
  expect(app.shows("id:task-latest-run-task-today-today-pill")).toBe(false);
  expect(app.shows("id:task-latest-done-icon-task-today")).toBe(true);
  expect(
    app.spanStyle("id:task-latest-run-pill-task-today >> text:✓")?.color,
  ).toBe("#ffffffff");
  expect(app.shows("id:task-latest-loading-task-today")).toBe(false);

  // Yesterday wears the soft-purple recent pill.
  expect(
    app.viewStyle("id:task-latest-run-pill-task-yesterday")?.backgroundColor,
  ).toBe("#7c4dff33");
  expect(
    app.spanStyle("id:task-latest-run-pill-task-yesterday >> text:昨天 09:30")
      ?.color,
  ).toBe("#c4b5fdff");
  expect(app.accessibility("id:task-latest-run-pill-task-yesterday")?.label).toBe(
    "已完成",
  );
  expect(app.shows("id:task-latest-done-icon-task-yesterday")).toBe(true);
  expect(
    app.spanStyle("id:task-latest-run-pill-task-yesterday >> text:✓")?.color,
  ).toBe("#c4b5fdff");
});

test("formats sub-daily runs relatively within a day and refreshes live", async () => {
  const now = new Date(2026, 0, 5, 10, 0, 0).getTime();
  const minuteTask = sampleTask({
    id: "task-minute",
    title: "每十五分钟",
    cronExpr: "*/15 * * * *",
    lastStatus: "success",
    lastRunAt: now - 15 * 60_000,
    nextRuns: [now + 45 * 60_000],
  });
  const hourlyTask = sampleTask({
    id: "task-hourly",
    title: "每小时半点",
    cronExpr: "30 * * * *",
    lastStatus: "success",
    lastRunAt: now - 2 * 3_600_000,
    nextRuns: [now + 90 * 60_000],
  });
  const soonTask = sampleTask({
    id: "task-soon",
    title: "马上运行",
    cronExpr: "0 * * * *",
    lastStatus: "success",
    lastRunAt: now - 30_000,
    nextRuns: [now + 30_000],
  });
  // 18h from 10:00 lands at 04:00 tomorrow: still relative, but not today.
  const tomorrowTask = sampleTask({
    id: "task-tomorrow",
    title: "明天才跑",
    cronExpr: "0 */12 * * *",
    lastStatus: "success",
    lastRunAt: new Date(2025, 11, 31, 9, 30).getTime(),
    nextRuns: [now + 18 * 3_600_000],
  });
  const app = await launch(
    true,
    [minuteTask, hourlyTask, soonTask, tomorrowTask],
    [],
    { clock: now },
  );
  await app.wait(100);

  const texts = app.texts();
  expect(texts).toContain("15 分钟前");
  expect(texts).toContain("45 分钟后");
  expect(texts).toContain("2 小时前");
  expect(texts).toContain("1 小时 30 分钟后");
  expect(texts).toContain("刚刚");
  expect(texts).toContain("即将执行");
  expect(texts).toContain("18 小时后");

  // Relative latest-run labels that stay inside today sit whole inside the
  // single solid purple pill.
  for (const [taskId, label] of [
    ["task-minute", "15 分钟前"],
    ["task-hourly", "2 小时前"],
    ["task-soon", "刚刚"],
  ] as const) {
    const pillId = `task-latest-run-pill-${taskId}`;
    expect(app.viewStyle(`id:${pillId}`)?.backgroundColor).toBe("#7c4dffff");
    const pillLabel = app.spanStyle(`id:${pillId} >> text:${label}`);
    expect(pillLabel?.color).toBe("#ffffffff");
    expect(pillLabel?.fontSize).toBe(12);
    expect(pillLabel?.fontWeight).toBe(550);
  }

  // Relative next-run labels that stay inside today keep the Today pill.
  for (const [stat, label] of [
    ["task-next-run-task-minute", "45 分钟后"],
    ["task-next-run-task-hourly", "1 小时 30 分钟后"],
    ["task-next-run-task-soon", "即将执行"],
  ] as const) {
    expect(app.viewStyle(`id:${stat}-today-pill`)?.backgroundColor).toBe("#7c4dffff");
    const pillLabel = app.spanStyle(`id:${stat}-today-pill >> text:${label}`);
    expect(pillLabel?.color).toBe("#ffffffff");
    expect(pillLabel?.fontSize).toBe(12);
    expect(pillLabel?.fontWeight).toBe(550);
    expect(app.shows(`id:${stat}-value`)).toBe(false);
  }
  // A sub-daily run that crosses midnight is plain text, not a Today pill.
  expect(app.shows("id:task-next-run-task-tomorrow-today-pill")).toBe(false);
  expect(app.viewStyle("id:task-next-run-task-tomorrow-today-pill")).toBeNull();
  expect(
    app.spanStyle("id:task-next-run-task-tomorrow >> text:18 小时后")?.color,
  ).toBe("#f3f4f6ff");
  expect(
    app.spanStyle("id:task-next-run-task-tomorrow >> text:18 小时后")
      ?.backgroundColor ?? null,
  ).toBeNull();

  // The minute tick keeps relative labels current.
  await app.clock?.runFor(60_000);
  await app.waitUntil(() => app.texts().includes("16 分钟前"));
  expect(app.texts()).toContain("44 分钟后");
});

test("only same-day moments wear the Today pill, in both light and dark", async () => {
  const now = new Date(2026, 0, 5, 10, 0, 0).getTime();
  const todayTask = sampleTask({
    id: "task-today",
    title: "今天",
    lastStatus: "success",
    lastRunAt: new Date(2026, 0, 5, 9, 30, 0).getTime(),
    nextRuns: [new Date(2026, 0, 5, 11, 0, 0).getTime()],
  });
  const otherTask = sampleTask({
    id: "task-other",
    title: "别的日子",
    lastStatus: "success",
    lastRunAt: new Date(2026, 0, 4, 9, 30, 0).getTime(),
    nextRuns: [new Date(2026, 0, 6, 9, 30, 0).getTime()],
  });
  const olderTask = sampleTask({
    id: "task-older",
    title: "更早和更晚",
    lastStatus: "success",
    lastRunAt: new Date(2025, 11, 20, 9, 30, 0).getTime(),
    nextRuns: [new Date(2027, 0, 5, 9, 30, 0).getTime()],
  });

  const dark = await launch(true, [todayTask, otherTask, olderTask], [], {
    clock: now,
  });
  await dark.wait(100);

  // Today's next run keeps the solid pill; today's latest run is one solid pill.
  const nextTodayPill = dark.viewStyle("id:task-next-run-task-today-today-pill");
  expect(nextTodayPill?.backgroundColor).toBe("#7c4dffff");
  expect(nextTodayPill?.cornerRadii).toEqual([999, 999, 999, 999]);
  const nextTodayLabel = dark.spanStyle(
    "id:task-next-run-task-today-today-pill >> text:今天 11:00",
  );
  expect(nextTodayLabel?.color).toBe("#ffffffff");
  expect(nextTodayLabel?.fontSize).toBe(12);
  expect(nextTodayLabel?.fontWeight).toBe(550);
  expect(dark.shows("id:task-next-run-task-today-value")).toBe(false);

  const latestTodayPill = dark.viewStyle("id:task-latest-run-pill-task-today");
  expect(latestTodayPill?.backgroundColor).toBe("#7c4dffff");
  expect(latestTodayPill?.cornerRadii).toEqual([999, 999, 999, 999]);
  const latestTodayLabel = dark.spanStyle(
    "id:task-latest-run-pill-task-today >> text:今天 09:30",
  );
  expect(latestTodayLabel?.color).toBe("#ffffffff");
  expect(latestTodayLabel?.fontSize).toBe(12);
  expect(latestTodayLabel?.fontWeight).toBe(550);
  expect(dark.accessibility("id:task-latest-run-pill-task-today")?.label).toBe(
    "已完成",
  );
  expect(dark.texts()).toContain("今天 11:00");
  expect(dark.texts()).toContain("今天 09:30");

  // Yesterday's done run is the soft-purple recent pill; >3 days is gray.
  expect(
    dark.viewStyle("id:task-latest-run-pill-task-other")?.backgroundColor,
  ).toBe("#7c4dff33");
  expect(
    dark.spanStyle("id:task-latest-run-pill-task-other >> text:昨天 09:30")
      ?.color,
  ).toBe("#c4b5fdff");
  expect(
    dark.viewStyle("id:task-latest-run-pill-task-older")?.backgroundColor,
  ).toBe("#ffffff14");
  expect(
    dark.spanStyle("id:task-latest-run-pill-task-older >> text:2025-12-20 09:30")
      ?.color,
  ).toBe("#a1a1aaff");
  expect(dark.shows("id:task-latest-done-icon-task-other")).toBe(true);
  expect(dark.shows("id:task-latest-done-icon-task-older")).toBe(true);
  expect(dark.texts()).not.toContain("最近一次");
  expect(dark.texts()).not.toContain("已完成");

  // Tomorrow and a later year stay plain text on the next-run side.
  for (const stat of ["task-next-run-task-other", "task-next-run-task-older"]) {
    expect(dark.shows(`id:${stat}-today-pill`)).toBe(false);
    expect(dark.viewStyle(`id:${stat}-today-pill`)).toBeNull();
  }
  expect(dark.texts()).toContain("昨天 09:30");
  expect(dark.texts()).toContain("明天 09:30");
  expect(dark.texts()).toContain("2027-01-05 09:30");
  expect(
    dark.spanStyle("id:task-next-run-task-other >> text:明天 09:30")
      ?.backgroundColor ?? null,
  ).toBeNull();

  const light = await launch(true, [todayTask], [], { clock: now, theme: "light" });
  await light.wait(100);
  expect(light.viewStyle("id:task-next-run-task-today-today-pill")?.backgroundColor).toBe(
    "#7c4dffff",
  );
  expect(
    light.spanStyle("id:task-next-run-task-today-today-pill >> text:今天 11:00")?.color,
  ).toBe("#ffffffff");
  expect(light.viewStyle("id:task-latest-run-pill-task-today")?.backgroundColor).toBe(
    "#7c4dffff",
  );
  expect(
    light.spanStyle("id:task-latest-run-pill-task-today >> text:今天 09:30")?.color,
  ).toBe("#ffffffff");
});

test("a running routine wears a neutral gray pill with a loading icon", async () => {
  const now = new Date(2026, 0, 5, 10, 0, 0).getTime();
  const runningTask = sampleTask({
    id: "task-running",
    title: "正在运行",
    lastStatus: "running",
    lastRunAt: new Date(2026, 0, 5, 9, 45, 0).getTime(),
  });
  const freshTask = sampleTask({
    id: "task-running-fresh",
    title: "刚启动",
    lastStatus: null,
    lastRunAt: null,
  });
  const app = await launch(true, [runningTask, freshTask], [], {
    clock: now,
    runningTaskIds: ["task-running", "task-running-fresh"],
  });
  await app.wait(100);

  for (const taskId of ["task-running", "task-running-fresh"]) {
    const pillId = `task-latest-run-pill-${taskId}`;
    expect(app.viewStyle(`id:${pillId}`)?.backgroundColor).toBe("#ffffff14");
    expect(app.viewStyle(`id:${pillId}`)?.cornerRadii).toEqual([999, 999, 999, 999]);
    const pillLabel = app.spanStyle(`id:${pillId} >> text:进行中`);
    expect(pillLabel?.color).toBe("#a1a1aaff");
    expect(pillLabel?.fontSize).toBe(12);
    expect(pillLabel?.fontWeight).toBe(550);
    expect(app.shows(`id:task-latest-loading-${taskId}`)).toBe(true);
    expect(app.accessibility(`id:${pillId}`)?.label).toBe("进行中");
  }
  expect(app.texts()).not.toContain("今天 09:45");

  // The loading icon sits before the text inside the pill.
  const icon = app.layout("id:task-latest-loading-task-running");
  const label = app.layout("id:task-latest-run-pill-task-running >> text:进行中");
  if (icon === null || label === null) {
    throw new Error("the running pill did not lay out its loading icon");
  }
  expect(icon.x).toBeLessThan(label.x);
  expect(Math.abs(icon.y - label.y)).toBeLessThanOrEqual(4);
  expect(app.texts()).not.toContain("最近一次");
  expect(app.texts()).not.toContain("✓");

  const light = await launch(true, [runningTask], [], {
    clock: now,
    theme: "light",
    runningTaskIds: ["task-running"],
  });
  await light.wait(100);
  expect(
    light.viewStyle("id:task-latest-run-pill-task-running")?.backgroundColor,
  ).toBe("#1c191712");
  expect(
    light.spanStyle("id:task-latest-run-pill-task-running >> text:进行中")?.color,
  ).toBe("#66605aff");
});

test("a running routine disables the manual run inside its overflow menu", async () => {
  const app = await launch(
    true,
    [sampleTask({ id: "task-running", title: "正在运行", lastStatus: "running" })],
    [],
    { runningTaskIds: ["task-running"] },
  );
  await app.wait(100);

  await app.press("id:task-more-task-running");
  await app.waitFor("id:task-more-menu-task-running");
  await app.waitFor("id:task-settings-task-running");

  // The manual run cannot fire again while the routine is already going:
  // it reads as disabled, shows the spinner and running word, and stays dim.
  const run = app.accessibility("id:task-run-task-running");
  expect(run?.disabled).toBe(true);
  expect(run?.label).toBe("进行中");
  expect(app.shows("id:task-run-loading-task-running")).toBe(true);
  expect(app.texts()).toContain("正在执行…");
  expect(app.viewStyle("id:task-run-task-running")?.opacity).toBeLessThan(1);

  // Pressing it is refused and never opens the run confirmation dialog.
  await expect(app.press("id:task-run-task-running")).rejects.toMatchObject({
    code: "ERR_NSH_TEST_DISABLED",
  });
  await app.wait(20);
  expect(app.shows("id:run-confirm")).toBe(false);
});

test("a failed routine wears the solid red-orange error pill", async () => {
  const now = new Date(2026, 0, 5, 10, 0, 0).getTime();
  const failedTask = sampleTask({
    id: "task-failed",
    title: "失败的运行",
    lastStatus: "failed",
    lastRunAt: new Date(2026, 0, 5, 9, 30, 0).getTime(),
  });
  const interruptedTask = sampleTask({
    id: "task-interrupted",
    title: "中断的运行",
    lastStatus: "interrupted",
    lastRunAt: new Date(2026, 0, 4, 9, 30, 0).getTime(),
  });

  const dark = await launch(true, [failedTask, interruptedTask], [], {
    clock: now,
    theme: "dark",
  });
  await dark.wait(100);
  for (const [taskId, label] of [
    ["task-failed", "今天 09:30"],
    ["task-interrupted", "昨天 09:30"],
  ] as const) {
    const pillId = `task-latest-run-pill-${taskId}`;
    expect(dark.viewStyle(`id:${pillId}`)?.backgroundColor).toBe("#dc5049ff");
    expect(dark.viewStyle(`id:${pillId}`)?.cornerRadii).toEqual([999, 999, 999, 999]);
    const pillLabel = dark.spanStyle(`id:${pillId} >> text:${label}`);
    expect(pillLabel?.color).toBe("#ffffffff");
    expect(pillLabel?.fontSize).toBe(12);
    expect(pillLabel?.fontWeight).toBe(550);
    expect(dark.accessibility(`id:${pillId}`)?.label).toBe("未能完成");
    expect(dark.shows(`id:task-latest-error-icon-${taskId}`)).toBe(true);
    expect(
      dark.spanStyle(`id:${pillId} >> text:!`)?.color,
    ).toBe("#ffffffff");
  }
  expect(dark.texts()).not.toContain("最近一次");
  expect(dark.texts()).toContain("!");

  const light = await launch(true, [failedTask], [], {
    clock: now,
    theme: "light",
  });
  await light.wait(100);
  expect(
    light.viewStyle("id:task-latest-run-pill-task-failed")?.backgroundColor,
  ).toBe("#d94841ff");
  expect(
    light.spanStyle("id:task-latest-run-pill-task-failed >> text:今天 09:30")?.color,
  ).toBe("#ffffffff");
  expect(light.shows("id:task-latest-error-icon-task-failed")).toBe(true);
  expect(
    light.spanStyle("id:task-latest-run-pill-task-failed >> text:!")?.color,
  ).toBe("#ffffffff");
});

test("done runs age from solid purple to soft purple to neutral gray by calendar day", async () => {
  const now = new Date(2026, 0, 5, 10, 0, 0).getTime();
  const todayTask = sampleTask({
    id: "task-today",
    title: "今天",
    lastStatus: "success",
    lastRunAt: new Date(2026, 0, 5, 9, 30, 0).getTime(),
  });
  const yesterdayTask = sampleTask({
    id: "task-yesterday",
    title: "昨天",
    lastStatus: "success",
    lastRunAt: new Date(2026, 0, 4, 9, 30, 0).getTime(),
  });
  const threeDaysTask = sampleTask({
    id: "task-three-days",
    title: "三天前",
    lastStatus: "success",
    lastRunAt: new Date(2026, 0, 2, 9, 30, 0).getTime(),
  });
  const fourDaysTask = sampleTask({
    id: "task-four-days",
    title: "四天前",
    lastStatus: "success",
    lastRunAt: new Date(2026, 0, 1, 9, 30, 0).getTime(),
  });
  const waitingTask = sampleTask({
    id: "task-waiting",
    title: "等待中的任务",
    lastStatus: null,
    lastRunAt: null,
  });
  const tasks = [
    todayTask,
    yesterdayTask,
    threeDaysTask,
    fourDaysTask,
    waitingTask,
  ];

  const dark = await launch(true, tasks, [], { clock: now, theme: "dark" });
  await dark.wait(100);
  for (const [taskId, label, bg, color] of [
    ["task-today", "今天 09:30", "#7c4dffff", "#ffffffff"],
    ["task-yesterday", "昨天 09:30", "#7c4dff33", "#c4b5fdff"],
    ["task-three-days", "01-02 09:30", "#7c4dff33", "#c4b5fdff"],
    ["task-four-days", "01-01 09:30", "#ffffff14", "#a1a1aaff"],
    ["task-waiting", "等待执行", "#ffffff14", "#a1a1aaff"],
  ] as const) {
    const pillId = `task-latest-run-pill-${taskId}`;
    expect(dark.viewStyle(`id:${pillId}`)?.backgroundColor).toBe(bg);
    expect(dark.viewStyle(`id:${pillId}`)?.cornerRadii).toEqual([999, 999, 999, 999]);
    const pillLabel = dark.spanStyle(`id:${pillId} >> text:${label}`);
    expect(pillLabel?.color).toBe(color);
    expect(pillLabel?.fontSize).toBe(12);
    expect(pillLabel?.fontWeight).toBe(550);
    expect(dark.accessibility(`id:${pillId}`)?.label).toBe(
      taskId === "task-waiting" ? "等待执行" : "已完成",
    );
    if (taskId === "task-waiting") {
      expect(dark.shows("id:task-latest-done-icon-task-waiting")).toBe(false);
    } else {
      expect(dark.shows(`id:task-latest-done-icon-${taskId}`)).toBe(true);
      expect(dark.spanStyle(`id:${pillId} >> text:✓`)?.color).toBe(color);
    }
  }
  expect(dark.texts()).not.toContain("最近一次");
  expect(dark.texts()).not.toContain("已完成");
  expect(dark.texts()).toContain("✓");

  const light = await launch(true, tasks, [], { clock: now, theme: "light" });
  await light.wait(100);
  for (const [taskId, label, bg, color] of [
    ["task-today", "今天 09:30", "#7c4dffff", "#ffffffff"],
    ["task-yesterday", "昨天 09:30", "#7c4dff1f", "#5b3fe0ff"],
    ["task-three-days", "01-02 09:30", "#7c4dff1f", "#5b3fe0ff"],
    ["task-four-days", "01-01 09:30", "#1c191712", "#66605aff"],
    ["task-waiting", "等待执行", "#1c191712", "#66605aff"],
  ] as const) {
    const pillId = `task-latest-run-pill-${taskId}`;
    expect(light.viewStyle(`id:${pillId}`)?.backgroundColor).toBe(bg);
    const pillLabel = light.spanStyle(`id:${pillId} >> text:${label}`);
    expect(pillLabel?.color).toBe(color);
  }
});

test("shows the exact local timestamp on hovering next and latest runs", async () => {
  const now = new Date(2026, 0, 5, 10, 0, 0).getTime();
  const next = new Date(2026, 0, 5, 11, 0, 0).getTime();
  const lastRunAt = new Date(2026, 0, 5, 9, 30, 0).getTime();
  const app = await launch(
    true,
    [sampleTask({ lastRunAt, nextRuns: [next] })],
    [],
    { clock: now },
  );
  await app.wait(100);

  await app.hover("id:task-next-run-task-oil");
  await app.wait(400);
  expect(app.texts()).toContain("下次执行 · 2026-01-05 11:00:00");

  await app.hover("id:task-latest-run-task-oil");
  await app.wait(400);
  expect(app.texts()).toContain("最近一次 · 已完成 · 2026-01-05 09:30:00");
});

test("uses the full English Today label in the solid pill with no label or checkmark", async () => {
  const now = new Date(2026, 0, 5, 10, 0, 0).getTime();
  const task = sampleTask({
    id: "task-en",
    title: "Morning brief",
    lastStatus: "success",
    lastRunAt: new Date(2026, 0, 5, 9, 0, 0).getTime(),
    nextRuns: [new Date(2026, 0, 5, 11, 0, 0).getTime()],
  });
  const app = await launch(true, [task], [], {
    clock: now,
    locale: "en",
    theme: "light",
  });
  await app.wait(100);

  const texts = app.texts();
  expect(texts).toContain("Today 09:00");
  expect(texts).toContain("Today 11:00");
  expect(texts).not.toContain("Latest run");
  expect(texts).not.toContain("Done");
  expect(texts).toContain("✓");
  expect(app.shows("id:task-next-run-task-en-value")).toBe(false);
  expect(app.shows("id:task-latest-run-task-en-value")).toBe(false);
  expect(app.viewStyle("id:task-next-run-task-en-today-pill")?.backgroundColor).toBe(
    "#7c4dffff",
  );
  expect(
    app.spanStyle("id:task-next-run-task-en-today-pill >> text:Today 11:00")?.color,
  ).toBe("#ffffffff");
  expect(app.viewStyle("id:task-latest-run-pill-task-en")?.backgroundColor).toBe(
    "#7c4dffff",
  );
  expect(
    app.spanStyle("id:task-latest-run-pill-task-en >> text:Today 09:00")?.color,
  ).toBe("#ffffffff");
  expect(app.shows("id:task-latest-done-icon-task-en")).toBe(true);
  expect(app.shows("id:task-latest-loading-task-en")).toBe(false);
  expect(app.accessibility("id:task-latest-run-pill-task-en")?.label).toBe("Done");
});

test("a paused routine dims and says it is paused", async () => {
  const app = await launch(true, [sampleTask({ enabled: false })]);
  await app.wait(100);

  const texts = app.texts();
  expect(texts).toContain("已暂停");
  expect(texts).not.toContain("已完成");
  expect(texts).not.toContain("最近一次");
  expect(texts).not.toContain("暂无计划");

  // The manual run inside the overflow menu dims so a paused card's only live
  // control reads apart from a live one.
  await app.press("id:task-more-task-oil");
  await app.waitFor("id:task-more-menu-task-oil");
  const run = app.viewStyle("id:task-run-task-oil");
  if (run === null) throw new Error("the run control did not lay out");
  expect(run.opacity).toBeLessThan(1);
  expect(app.spanStyle("id:task-run-task-oil >> text:▷").color).toBe("#141517ff");

  // Dimmed or not, it still opens the same manual-run confirmation.
  await app.press("id:task-run-task-oil");
  await app.waitFor("id:run-confirm");
  await app.press("id:run-confirm-cancel");
  await app.waitUntil(() => !app.shows("id:run-confirm"));
});

test("runs a routine once from the board without opening it", async () => {
  const app = await launch(true, [sampleTask()], [sampleRun()]);
  await app.wait(100);

  // The run control inside the overflow menu asks first: the confirmation
  // names the routine and only the confirmed action starts the run.
  await app.press("id:task-more-task-oil");
  await app.waitFor("id:task-more-menu-task-oil");
  await app.press("id:task-run-task-oil");
  await app.waitFor("id:run-confirm");
  expect(app.shows("id:task-more-menu-task-oil")).toBe(false);
  expect(app.texts()).toContain("立即运行「深圳与杭州每日油价查询」？");

  await app.press("id:run-confirm-action");
  await app.waitUntil(() => app.texts().includes("已开始执行，稍后就能看到结果"));
  await app.waitUntil(() => !app.shows("id:run-confirm"));

  // The press belongs to the run button: the board stays open.
  expect(app.shows("id:task-list")).toBe(true);
  expect(app.shows("id:task-detail")).toBe(false);
  expect(app.shows("id:task-card-task-oil")).toBe(true);
});

test("cancelling the run confirmation starts nothing", async () => {
  const app = await launch(true, [sampleTask()], [sampleRun()]);
  await app.wait(100);

  await app.press("id:task-more-task-oil");
  await app.waitFor("id:task-more-menu-task-oil");
  await app.press("id:task-run-task-oil");
  await app.waitFor("id:run-confirm");

  await app.press("id:run-confirm-cancel");
  await app.waitUntil(() => !app.shows("id:run-confirm"));

  const texts = app.texts();
  expect(texts).not.toContain("已开始执行，稍后就能看到结果");
  expect(app.shows("id:task-list")).toBe(true);
  expect(app.shows("id:task-detail")).toBe(false);
});

test("the card switch turns a routine on and off", async () => {
  const app = await launch(true, [sampleTask()]);
  await app.wait(100);
  expect(app.shows("id:task-latest-run-pill-task-oil")).toBe(true);
  expect(app.texts()).not.toContain("最近一次");
  expect(app.texts()).not.toContain("已完成");

  await app.press("id:task-more-task-oil");
  await app.waitFor("id:task-more-menu-task-oil");
  await app.press("id:task-switch-task-oil");
  await app.wait(20);

  // The press belongs to the switch: the board stays open, the menu stays
  // open for more flips, and the badge and toast follow the new value.
  expect(app.shows("id:task-list")).toBe(true);
  expect(app.shows("id:task-detail")).toBe(false);
  expect(app.shows("id:task-more-menu-task-oil")).toBe(true);
  const paused = app.texts();
  expect(paused).toContain("已暂停");
  expect(paused).toContain("已暂停「深圳与杭州每日油价查询」的自动执行");

  await app.press("id:task-switch-task-oil");
  await app.wait(20);
  expect(app.texts()).toContain("已开启「深圳与杭州每日油价查询」的自动执行");
});

test("opening a routine shows its detail, and Back returns", async () => {
  const app = await launch(true, [sampleTask()]);
  await app.wait(100);

  await app.press("id:task-card-task-oil");
  await app.waitFor("id:task-detail");

  expect(app.shows("id:task-list")).toBe(false);
  expect(app.texts()).toContain("深圳与杭州每日油价查询");
  expect(app.texts()).toContain("还没有执行记录");
  expect(app.texts()).toContain("运行");

  await app.press("id:detail-back");
  await app.waitFor("id:task-list");

  expect(app.shows("id:task-detail")).toBe(false);
  expect(app.texts()).toContain("每天 上午 10:00");
});

test("a page's entrance fades its opacity alone, over 150ms of ease-out", () => {
  expect(PAGE_FADE_MS).toBe(150);
  expect(pageEnterMotion.duration).toBe(150);
  expect(pageEnterMotion.easing).toBe("easeOut");
  expect(pageEnterMotion.keyframes).toEqual({ opacity: [0, 1] });

  // No movement channel at all: the page never slides or scales in.
  expect(Object.keys(pageEnterMotion.keyframes as Record<string, unknown>)).toEqual([
    "opacity",
  ]);
});

test("the detail, Settings and the board all fade in without a hitch", async () => {
  const app = await launch(true, [sampleTask()]);
  await app.wait(100);

  // The board is still until a page has come and gone.
  expect(app.viewStyle("id:home-view")?.opacity).toBe(1);

  await app.press("id:task-card-task-oil");
  await app.waitFor("id:task-detail");
  await app.wait(PAGE_FADE_MS + 40);
  expect(app.viewStyle("id:task-detail")?.opacity).toBe(1);
  expect(app.texts()).toContain("深圳与杭州每日油价查询");

  await app.press("id:detail-back");
  await app.waitFor("id:task-list");
  await app.wait(PAGE_FADE_MS + 40);
  expect(app.shows("id:task-detail")).toBe(false);
  expect(app.viewStyle("id:home-view")?.opacity).toBe(1);

  // Settings fades in the same way, and the board fades back out of it.
  await app.press("id:nav-settings-btn");
  await app.waitFor("id:settings-view");
  await app.wait(PAGE_FADE_MS + 40);
  expect(app.viewStyle("id:settings-view")?.opacity).toBe(1);

  await app.press("id:settings-back");
  await app.waitUntil(() => !app.shows("id:settings-view"));
  await app.wait(PAGE_FADE_MS + 40);
  expect(app.viewStyle("id:home-view")?.opacity).toBe(1);
  expect(app.shows("id:task-list")).toBe(true);
});

test("keeps the title on the first line and the history below the divider", async () => {
  const app = await launch(true, [sampleTask()], [sampleRun()]);
  await app.wait(100);
  await app.press("id:task-card-task-oil");
  await app.waitFor("id:task-detail");
  await app.waitUntil(() => app.texts().includes("1/1"));

  const back = app.layout("id:detail-back");
  const title = app.layout("id:detail-title");
  const schedule = app.layout("id:detail-schedule");
  const history = app.layout("id:history-bar");
  const run = app.layout("id:detail-run-now");
  const runsTab = app.layout("id:detail-tab-runs");
  const settingsTab = app.layout("id:detail-tab-settings");
  const divider = app.layout("id:detail-divider");
  if (
    back === null ||
    title === null ||
    schedule === null ||
    history === null ||
    run === null ||
    runsTab === null ||
    settingsTab === null ||
    divider === null
  ) {
    throw new Error("the detail header did not lay out");
  }

  // Row one: Back, then the title, with the natural-language time resting
  // on the same line at the far right.
  expect(title.x).toBeGreaterThan(back.x);
  expect(schedule.x).toBeGreaterThan(title.x);
  expect(Math.abs(schedule.y - title.y)).toBeLessThanOrEqual(4);

  // Row two is the fixed toolbar: the two-level tabs on the left and the
  // quiet run action on the right share one compact line below the title.
  const runCenter = run.y + run.height / 2;
  expect(runsTab.y).toBeGreaterThan(title.y + title.height);
  expect(Math.abs(runsTab.y + runsTab.height / 2 - runCenter)).toBeLessThanOrEqual(2);
  expect(Math.abs(settingsTab.y + settingsTab.height / 2 - runCenter)).toBeLessThanOrEqual(2);
  expect(app.shows("id:detail-history-slot")).toBe(false);
  expect(app.shows("id:detail-toggle")).toBe(false);
  expect(app.shows("id:detail-run-now")).toBe(true);
  expect(app.shows("id:detail-more")).toBe(false);
  expect(app.shows("id:detail-tab-runs")).toBe(true);
  expect(app.shows("id:detail-tab-settings")).toBe(true);
  expect(app.accessibility("id:detail-tab-runs")?.selected).toBe(true);
  expect(app.accessibility("id:detail-tab-settings")?.selected).toBe(false);
  expect(app.shows("id:task-settings-panel")).toBe(false);

  // The history stepper moved into the content area: below the divider and
  // the tabs row, aligned with the page's content edge, never in the toolbar.
  expect(history.y).toBeGreaterThanOrEqual(divider.y + divider.height);
  expect(history.y).toBeGreaterThan(runsTab.y + runsTab.height);
  expect(history.x).toBeGreaterThanOrEqual(21);
  expect(history.x).toBeLessThanOrEqual(23);

  // The history is one line on the canvas, not a framed capsule.
  expect(app.viewStyle("id:history-bar")?.backgroundColor).toBeUndefined();

  // A live routine's run stays solid and loud: full strength, primary label.
  expect(app.viewStyle("id:detail-run-now")?.opacity).toBe(1);
  expect(app.spanStyle("id:detail-run-now >> text:运行").color).toBe("#f3f4f6ff");
});

test("gives the history handle a quiet surface and turns its chevron", async () => {
  const app = await launch(true, [sampleTask()], [sampleRun()]);
  await app.wait(100);
  await app.press("id:task-card-task-oil");
  await app.waitFor("id:task-detail");
  await app.waitUntil(() => app.texts().includes("1/1"));

  // The bar stays a quiet transparent line, while the handle it holds reads
  // as one soft segment: a surface that keeps the page's left edge.
  const bar = app.layout("id:history-bar");
  const trigger = app.layout("id:history-trigger");
  if (bar === null || trigger === null) {
    throw new Error("the history handle did not lay out");
  }
  const surface = app.viewStyle("id:history-trigger");
  expect(app.viewStyle("id:history-bar")?.backgroundColor).toBeUndefined();
  expect(surface?.backgroundColor).toBe("#1f2024ff");
  expect(surface?.backgroundColor).not.toBe("transparent");
  expect(trigger.x).toBeGreaterThanOrEqual(bar.x);
  expect(trigger.x).toBe(bar.x);
  expect(trigger.height).toBe(28);
  expect(trigger.width).toBeGreaterThan(0);

  // The chevron rests pointing down, set to turn about its own middle. The
  // harness reads a view's background only, so the rotation and its
  // transition come from the factory the handle itself draws the box with.
  const rested = historyChevronStyle(false);
  expect(rested.transform).toEqual([{ rotate: "0deg" }]);
  expect(rested.transformOrigin).toBe("50% 50%");
  expect(rested.transitionProperty).toBe("transform");
  expect(rested.transitionDuration).toBe(HISTORY_CHEVRON_TURN_MS);
  expect(rested.transitionDuration).toBe(180);
  expect(rested.transitionTimingFunction).toBe("ease-out");
  expect(rested.width).toBe(16);
  expect(rested.height).toBe(16);
  expect(rested.alignItems).toBe("center");
  expect(rested.justifyContent).toBe("center");
  expect(rested.flexShrink).toBe(0);
  expect(historyChevronStyle(true).transform).toEqual([{ rotate: "180deg" }]);
  expect(historyChevronStyle(true).transformOrigin).toBe("50% 50%");
  expect(historyChevronStyle(true).transitionProperty).toBe("transform");

  const arrow = app.layout("id:history-trigger-arrow");
  if (arrow === null) {
    throw new Error("the history chevron did not lay out");
  }
  expect(arrow.width).toBe(16);
  expect(arrow.height).toBe(16);

  // The ink is a six-point V from two hairlines, its middle set on the middle
  // of the square it turns in, so the turn never lifts it off its spot.
  const stroke = historyChevronStrokeStyle("#a1a1aaff");
  expect(stroke.width).toBe(6);
  expect(stroke.height).toBe(6);
  expect(stroke.borderRightWidth).toBe(1.5);
  expect(stroke.borderBottomWidth).toBe(1.5);
  expect(stroke.borderRightColor).toBe("#a1a1aaff");
  expect(stroke.borderBottomColor).toBe("#a1a1aaff");
  expect(stroke.transformOrigin).toBe("50% 50%");
  expect(stroke.transform).toEqual([
    { translateY: -2 },
    { rotate: "45deg" },
  ]);

  const glyph = app.layout("id:history-trigger-arrow-glyph");
  if (glyph === null) {
    throw new Error("the history chevron's ink did not lay out");
  }
  expect(glyph.width).toBe(6);
  expect(glyph.height).toBe(6);
  expect(app.accessibility("id:history-trigger")?.expanded).toBe(false);

  // Under the pointer the handle takes the firmer tone, one clear step above
  // the quiet default; leaving it restores the default.
  await app.hover("id:history-trigger");
  await app.wait(20);
  expect(app.viewStyle("id:history-trigger")?.backgroundColor).toBe("#2f3036ff");
  await app.hover("id:detail-title");
  await app.wait(20);
  expect(app.viewStyle("id:history-trigger")?.backgroundColor).toBe("#1f2024ff");

  // Opening the list turns it up to that same firmer tone.
  await app.press("id:history-trigger");
  await app.waitFor("id:history-list");
  expect(app.accessibility("id:history-trigger")?.expanded).toBe(true);
  expect(historyChevronStyle(true).transform).toEqual([{ rotate: "180deg" }]);
  expect(app.viewStyle("id:history-trigger")?.backgroundColor).toBe("#2f3036ff");

  // Pressing the handle again closes the list and lets it fall back down to
  // the quiet default.
  await app.press("id:history-trigger");
  await app.waitUntil(() => !app.shows("id:history-list"));
  await app.hover("id:detail-title");
  await app.wait(20);
  expect(app.accessibility("id:history-trigger")?.expanded).toBe(false);
  expect(historyChevronStyle(false).transform).toEqual([{ rotate: "0deg" }]);
  expect(app.viewStyle("id:history-trigger")?.backgroundColor).toBe("#1f2024ff");
});

test("sets every switch to fade its track and slide its thumb", async () => {
  // The thumb is one white dot: left at rest, slid to the far end when on,
  // both on the same short eased slide.
  const thumbOff = switchThumbStyle(false);
  const thumbOn = switchThumbStyle(true);
  expect(thumbOff.transform).toEqual([{ translateX: 0 }]);
  expect(thumbOn.transform).toEqual([{ translateX: 16 }]);
  expect(thumbOn.backgroundColor).toBe("#FFFFFF");
  expect(thumbOff.transitionProperty).toBe("transform");
  expect(thumbOff.transitionDuration).toBe(SWITCH_TRANSITION_MS);
  expect(thumbOff.transitionDuration).toBe(180);
  expect(thumbOn.transitionTimingFunction).toBe("ease-out");

  // The track wears the palette's live or dim tone behind the thumb, fading
  // between them over that same beat.
  const trackOff = switchTrackStyle(false);
  const trackOn = switchTrackStyle(true);
  expect(trackOff.backgroundColor).toBe(palette().toggleOff);
  expect(trackOn.backgroundColor).toBe(palette().toggleOn);
  expect(trackOn.backgroundColor).not.toBe(trackOff.backgroundColor);
  expect(trackOn.transitionProperty).toBe("colors");
  expect(trackOn.transitionDuration).toBe(SWITCH_TRANSITION_MS);
  expect(trackOn.transitionTimingFunction).toBe("ease-out");
  expect(trackOn.width).toBe(38);
  expect(trackOn.height).toBe(22);
});

test("keeps the history handle's hover and open tones darker than default in light", async () => {
  const app = await launch(true, [sampleTask()], [sampleRun()], { theme: "light" });
  await app.wait(100);
  await app.press("id:task-card-task-oil");
  await app.waitFor("id:task-detail");
  await app.waitUntil(() => app.texts().includes("1/1"));

  // The default handle sits on a soft warm segment, quieter than the canvas.
  expect(app.viewStyle("id:history-trigger")?.backgroundColor).toBe("#eceae4ff");

  // Hovering takes a deeper warm tone: clearly more present than the default
  // rather than melting back into the canvas.
  await app.hover("id:history-trigger");
  await app.wait(20);
  expect(app.viewStyle("id:history-trigger")?.backgroundColor).toBe("#e2dfd8ff");
  await app.hover("id:detail-title");
  await app.wait(20);
  expect(app.viewStyle("id:history-trigger")?.backgroundColor).toBe("#eceae4ff");

  // Opening holds that same deeper tone, in the same direction as hover.
  await app.press("id:history-trigger");
  await app.waitFor("id:history-list");
  expect(app.viewStyle("id:history-trigger")?.backgroundColor).toBe("#e2dfd8ff");

  // Closing returns to the soft default.
  await app.press("id:history-trigger");
  await app.waitUntil(() => !app.shows("id:history-list"));
  await app.hover("id:detail-title");
  await app.wait(20);
  expect(app.viewStyle("id:history-trigger")?.backgroundColor).toBe("#eceae4ff");
});

test("keeps the detail toolbar fixed while only the result scrolls", async () => {
  const sections = Array.from({ length: 24 }, (_unused, index) => ({
    heading: `第 ${index + 1} 节`,
    body: "这一段用于把报告撑长，验证固定顶栏在阅读到底部时仍然留在原处。",
  }));
  const longReport = reportRun({
    resultPayload: JSON.stringify({
      kpis: [{ label: "S&P 500", value: "+0.84%", trend: "+0.84%" }],
      sections,
      note: "报告结束。",
    }),
  });
  const app = await launch(true, [sampleTask()], [longReport]);
  await app.wait(100);
  await app.press("id:task-card-task-oil");
  await app.waitFor("id:task-detail");
  await app.waitUntil(() => app.texts().includes("S&P 500"));

  const topBar = app.layout("id:detail-top-bar");
  const history = app.layout("id:history-bar");
  const run = app.layout("id:detail-run-now");
  const lastSection = app.layout("text:第 24 节");
  if (topBar === null || history === null || run === null || lastSection === null) {
    throw new Error("the detail toolbar did not lay out");
  }

  await app.scroll("id:detail-scroll", 400);
  await app.wait(20);

  // The report moved under the divider, but the title, history and quick
  // actions kept their place at the top of the page.
  const topBarAfter = app.layout("id:detail-top-bar");
  const historyAfter = app.layout("id:history-bar");
  const runAfter = app.layout("id:detail-run-now");
  const lastSectionAfter = app.layout("text:第 24 节");
  if (
    topBarAfter === null ||
    historyAfter === null ||
    runAfter === null ||
    lastSectionAfter === null
  ) {
    throw new Error("the detail toolbar disappeared while scrolling");
  }
  expect(lastSectionAfter.y).toBeLessThan(lastSection.y);
  expect(topBarAfter.y).toBe(topBar.y);
  expect(historyAfter.y).toBe(history.y);
  expect(runAfter.y).toBe(run.y);
  expect(app.shows("id:detail-scroll")).toBe(true);
});

test("keeps the detail toolbar compact and inside the window", async () => {
  const now = Date.now();
  const runs = Array.from({ length: 12 }, (_unused, index) =>
    sampleRun({
      id: `run-many-${index}`,
      startedAt: now - index * 3_600_000,
      finishedAt: now - index * 3_600_000 + 12_000,
      resultPayload: JSON.stringify({
        columns: ["项目", "状态"],
        rows: [[`第 ${index + 1} 次`, "完成"]],
        note: "多历史记录。",
      }),
    }),
  );
  const app = await launch(true, [sampleTask()], runs);
  await app.wait(100);
  await app.press("id:task-card-task-oil");
  await app.waitFor("id:task-detail");
  await app.waitUntil(() => app.texts().includes("1/12"));

  // The title sits at the tightened desktop scale, and the run action says
  // just `运行`, leaving the toolbar its room.
  expect(app.spanStyle("text:深圳与杭州每日油价查询").fontSize).toBe(15);
  expect(app.texts()).toContain("运行");
  expect(app.texts()).not.toContain("立即运行");

  const history = app.layout("id:history-bar");
  const run = app.layout("id:detail-run-now");
  const divider = app.layout("id:detail-divider");
  if (history === null || run === null || divider === null) {
    throw new Error("the detail toolbar did not lay out");
  }

  // The last action stops inside the window's own padding, while the
  // compact history stepper sits below the divider, clear of the toolbar row.
  expect(history.y).toBeGreaterThanOrEqual(divider.y + divider.height);
  expect(history.y).toBeGreaterThan(run.y + run.height);
  expect(history.x + history.width).toBeLessThanOrEqual(528 - 22 + 1);
  expect(run.x + run.width).toBeLessThanOrEqual(528 - 22 + 1);

  // The popover still names the position in full words.
  await app.press("id:history-trigger");
  await app.waitFor("id:history-list");
  expect(app.texts()).toContain("全部历史记录（共 12 次）");
});

test("renders a table result with its note", async () => {
  const app = await launch(true, [sampleTask()], [sampleRun()]);
  await app.wait(100);
  await app.press("id:task-card-task-oil");
  await app.waitFor("id:task-detail");
  await app.waitUntil(() => app.texts().includes("92# 汽油"));

  const texts = app.texts();
  expect(texts).toContain("油品标号");
  expect(texts).toContain("深圳 (元/升)");
  expect(texts).toContain("92# 汽油");
  expect(texts).toContain("7.51");
  expect(texts).toContain("两地油价整体保持平稳。");
  expect(texts).toContain("1/1");
  expect(app.shows("id:result-card")).toBe(true);
});

test("renders a report result with headline numbers and sections", async () => {
  const app = await launch(true, [sampleTask()], [reportRun()]);
  await app.wait(100);
  await app.press("id:task-card-task-oil");
  await app.waitFor("id:task-detail");
  await app.waitUntil(() => app.texts().includes("S&P 500"));

  const texts = app.texts();
  expect(texts).toContain("S&P 500");
  expect(texts).toContain("+0.84%");
  expect(texts).toContain("NASDAQ");
  expect(texts).toContain("隔夜大盘概览");
  expect(texts).toContain("美股三大指数集体收涨，科技与半导体板块领跑。");
  expect(texts).toContain("重点标的简析");
  expect(texts).toContain("本次分析补充了最新资讯。");

  // The section prose is selectable and offers Copy on a right click.
  await app.rightClick("text:美股三大指数集体收涨，科技与半导体板块领跑。");
  expect(app.menu()?.length).toBe(1);
  await app.closeMenu();
});

test("opens a Markdown result with link actions and text selection menu", async () => {
  const markdown = sampleRun({
    id: "run-md-1",
    resultType: "markdown",
    resultPayload: "查看 [详情](https://example.com/report)。\n\n第二段。",
  });
  const app = await launch(true, [sampleTask()], [markdown]);
  await app.wait(100);
  await app.press("id:task-card-task-oil");
  await app.waitFor("id:result-markdown");
  await app.waitUntil(() => app.texts().includes("第二段。"));

  // A right click on a link shows Copy, Open Link and Copy Link.
  await app.rightClick("id:result-markdown >> text:详情");
  const linkMenu = app.menu();
  if (linkMenu === null) throw new Error("the link context menu did not open");
  expect(linkMenu.length).toBe(3);
  expect(linkMenu.some((item) => item.label === "Open Link")).toBe(true);
  expect(linkMenu.some((item) => item.label === "Copy Link")).toBe(true);
  await app.chooseMenuItem("Open Link");
  expect(app.openedUrls()).toEqual(["https://example.com/report"]);

  // Plain prose offers the Copy item too.
  await app.rightClick("id:result-markdown >> text:第二段。");
  expect(app.menu()?.length).toBe(1);
  await app.closeMenu();
});

test("keeps a headline number and its delta on one line", async () => {
  const app = await launch(true, [sampleTask()], [alarmingReportRun()]);
  await app.wait(100);
  await app.press("id:task-card-task-oil");
  await app.waitFor("id:task-detail");
  await app.waitUntil(() => app.texts().includes("参数错误"));

  const value = app.layout("id:report-kpis >> text:3");
  const delta = app.layout("id:report-kpis >> text:+2");
  const band = app.layout("id:report-kpis");
  if (value === null || delta === null || band === null) {
    throw new Error("the KPI band did not lay out");
  }

  // The delta rides the number's own baseline instead of opening a third line
  // that would stretch the whole band taller.
  expect(delta.x).toBeGreaterThan(value.x);
  expect(delta.y).toBeGreaterThanOrEqual(value.y - 1);
  expect(delta.y + delta.height).toBeLessThanOrEqual(value.y + value.height + 1);
  // Three KPIs wrap cleanly into a 2-column grid (2 rows) so values never truncate.
  expect(band.height).toBeLessThanOrEqual(160);

  // The headline number is 17 points at 600, not a poster.
  const style = app.spanStyle("id:report-kpis >> text:3");
  expect(style.fontSize).toBe(17);
  expect(style.fontWeight).toBe(600);
});

test("marks failure numbers as warnings, never as success", async () => {
  const app = await launch(true, [sampleTask()], [alarmingReportRun()]);
  await app.wait(100);
  await app.press("id:task-card-task-oil");
  await app.waitFor("id:task-detail");
  await app.waitUntil(() => app.texts().includes("参数错误"));

  const warn = "#e4b876ff";
  // `参数错误 3` counts a real failure: the number and its delta are amber,
  // never the green a positive-looking delta used to earn.
  expect(app.spanStyle("id:report-kpis >> text:3").color).toBe(warn);
  expect(app.spanStyle("id:report-kpis >> text:+2").color).toBe(warn);
  // A zero stays quiet, and a healthy count is not warned about.
  expect(app.spanStyle("id:report-kpis >> text:0").color).toBe("#f3f4f6ff");
  expect(app.spanStyle("id:report-kpis >> text:12").color).toBe("#f3f4f6ff");
  expect(app.spanStyle("id:report-kpis >> text:+4").color).toBe("#72c4a1ff");

  // The history dot warns as well: a success run whose report carries a
  // failure number never glows green.
  expect(app.viewStyle("id:history-dot")?.backgroundColor).toBe(warn);
});

test("keeps a healthy report's numbers and state dot calm", async () => {
  const calm = reportRun({
    resultPayload: JSON.stringify({
      kpis: [{ label: "交易日", value: "5" }],
      sections: [{ heading: "隔夜大盘概览", body: "美股三大指数集体收涨。" }],
    }),
  });
  const app = await launch(true, [sampleTask()], [calm]);
  await app.wait(100);
  await app.press("id:task-card-task-oil");
  await app.waitFor("id:task-detail");
  await app.waitUntil(() => app.texts().includes("交易日"));

  expect(app.spanStyle("id:report-kpis >> text:5").color).toBe("#f3f4f6ff");
  expect(app.viewStyle("id:history-dot")?.backgroundColor).toBe("#4e9f7eff");
});

test("gives a heading written under prose its own breathing room", async () => {
  const payload = JSON.stringify({
    kpis: [{ label: "S&P 500", value: "+0.84%", trend: "+0.84%" }],
    sections: [
      {
        heading: "【一、市场概况】",
        body: "美股三大指数集体收涨。\n【二、核心指标】\nS&P 500 上涨 0.84%。\n**【三、详细输出】**\n成交额放大。",
      },
      {
        heading: "【四、风险提示】",
        body: "关注通胀数据与利率路径。",
      },
    ],
  });
  const app = await launch(true, [sampleTask()], [reportRun({ resultPayload: payload })]);
  await app.wait(100);
  await app.press("id:task-card-task-oil");
  await app.waitFor("id:task-detail");
  await app.waitUntil(() => app.texts().includes("S&P 500 上涨 0.84%。"));
  await app.wait(20);

  const prose = app.layout("text:美股三大指数集体收涨。");
  const second = app.layout("text:【二、核心指标】");
  const body = app.layout("text:S&P 500 上涨 0.84%。");
  const third = app.layout("text:【三、详细输出】");
  const last = app.layout("text:成交额放大。");
  const nextSection = app.layout("text:【四、风险提示】");
  if (
    prose === null ||
    second === null ||
    body === null ||
    third === null ||
    last === null ||
    nextSection === null
  ) {
    throw new Error("the report blocks did not lay out");
  }

  // A heading written on the line under prose (【…】 or a bold title) keeps
  // at least 20 points of air above it, and so does the next section.
  expect(second.y - (prose.y + prose.height)).toBeGreaterThanOrEqual(20);
  expect(third.y - (body.y + body.height)).toBeGreaterThanOrEqual(20);
  expect(nextSection.y - (last.y + last.height)).toBeGreaterThanOrEqual(20);
});

test("walks the history with the stepper and filters the vertical popover", async () => {
  const now = Date.now();
  const newest = sampleRun({
    id: "run-new",
    triggerType: "schedule",
    startedAt: now - 3_600_000,
    finishedAt: now - 3_588_000,
  });
  const failed = failedRun({
    id: "run-fail",
    startedAt: now - 7_200_000,
    finishedAt: now - 7_190_000,
  });
  const oldest = sampleRun({
    id: "run-old",
    triggerType: "webhook",
    startedAt: now - 10_800_000,
    finishedAt: now - 10_790_000,
    resultPayload: JSON.stringify({
      columns: ["地区", "价格"],
      rows: [["北京", "8.00"]],
      note: "较早的一次记录。",
    }),
  });

  const app = await launch(true, [sampleTask()], [newest, failed, oldest]);
  await app.wait(100);
  await app.press("id:task-card-task-oil");
  await app.waitFor("id:task-detail");
  await app.waitUntil(() => app.texts().includes("1/3"));
  expect(app.texts()).toContain("7.51");
  expect(app.shows("id:history-newer")).toBe(false);
  expect(app.shows("id:history-older")).toBe(false);

  // The bar opens a vertical list, never a row of horizontal pills.
  await app.press("id:history-trigger");
  await app.waitFor("id:history-list");
  expect(app.texts()).toContain("全部历史记录（共 3 次）");
  expect(app.shows("id:history-row-run-new")).toBe(true);
  expect(app.shows("id:history-row-run-fail")).toBe(true);
  expect(app.shows("id:history-row-run-old")).toBe(true);
  expect(app.texts()).toContain("定时");
  expect(app.texts()).toContain("手动");
  expect(app.texts()).toContain("快捷链接");
  // Each row names its state beside the time and the trigger.
  expect(app.texts()).toContain("执行成功");
  expect(app.texts()).toContain("未能完成");

  // Selecting an older record switches the result directly.
  await app.press("id:history-row-run-old");
  await app.waitUntil(() => app.texts().includes("3/3"));
  expect(app.texts()).toContain("北京");

  // Selecting the failed record shows the failure reason without repeating the status.
  await app.press("id:history-trigger");
  await app.waitFor("id:history-list");
  await app.press("id:history-filter-issues");
  await app.waitFor("id:history-row-run-fail");
  expect(app.shows("id:history-row-run-new")).toBe(false);
  expect(app.shows("id:history-row-run-old")).toBe(false);

  await app.press("id:history-row-run-fail");
  await app.waitFor("id:result-retry");
  expect(app.texts().join(" ")).not.toContain("未能完成");
  expect(app.texts().join(" ")).toContain("网络连接暂时不稳定，稍后再试一次就好。");
  await app.waitUntil(() => !app.shows("id:history-list"));
  await app.waitUntil(() => app.texts().includes("2/3"));
  expect(app.shows("id:result-retry")).toBe(true);
});

test("a failed run offers one quiet retry that runs it again", async () => {
  const app = await launch(true, [sampleTask()], [failedRun()]);
  await app.wait(100);
  await app.press("id:task-card-task-oil");
  await app.waitFor("id:task-detail");
  await app.waitUntil(() =>
    app.texts().includes("网络连接暂时不稳定，稍后再试一次就好。"),
  );

  expect(app.shows("id:result-retry-button")).toBe(true);
  expect(app.texts()).toContain("重试一次");

  await app.press("id:result-retry-button");
  await app.waitUntil(() => app.texts().includes("已开始执行，稍后就能看到结果"));
  await app.waitUntil(() => app.texts().includes("1/2"));
  expect(app.texts()).toContain("手动运行记录。");
});

test("a running routine counts its elapsed time live", async () => {
  const base = new Date(2026, 0, 5, 9, 30).getTime();
  const running = sampleRun({
    id: "run-live",
    status: "running",
    startedAt: base - 12_000,
    finishedAt: null,
    durationMs: null,
  });
  const app = await launch(true, [sampleTask({ lastStatus: "running" })], [running], {
    clock: base,
  });
  await app.wait(100);
  await app.press("id:task-card-task-oil");
  await app.waitFor("id:task-detail");

  const elapsed = () => {
    const line = app.texts().find((text) => text.startsWith("正在运行 · 已耗时 ")) ?? "";
    const [minutes, seconds] = line.replace("正在运行 · 已耗时 ", "").split(":");
    return Number(minutes) * 60 + Number(seconds);
  };

  // It starts at the run's own start, then follows the clock every second.
  await app.waitUntil(() => elapsed() >= 12);
  const before = elapsed();
  await app.clock?.runFor(5000);
  await app.waitUntil(() => elapsed() > before);
  expect(elapsed() - before).toBeGreaterThanOrEqual(5);
});

test("runs a routine now and shows the fresh record", async () => {
  const app = await launch(true, [sampleTask()], [sampleRun()]);
  await app.wait(100);
  await app.press("id:task-card-task-oil");
  await app.waitFor("id:task-detail");
  await app.waitUntil(() => app.texts().includes("1/1"));

  await app.press("id:detail-run-now");
  await app.waitFor("id:run-confirm");
  expect(app.texts()).toContain("立即运行「深圳与杭州每日油价查询」？");
  await app.press("id:run-confirm-action");
  await app.waitUntil(() => app.texts().includes("已开始执行，稍后就能看到结果"));
  await app.waitUntil(() => app.texts().includes("1/2"));

  const texts = app.texts();
  expect(texts).toContain("手动运行");
  expect(texts).toContain("手动运行记录。");
  expect(app.shows("id:result-card")).toBe(true);
});

test("pauses and resumes a routine from the settings tab", async () => {
  const app = await launch(true, [sampleTask()], [sampleRun()]);
  await app.wait(100);
  await app.press("id:task-card-task-oil");
  await app.waitFor("id:task-detail");

  // The header keeps only Run and the two-level tabs, and an enabled routine
  // shows no paused badge.
  expect(app.shows("id:detail-toggle")).toBe(false);
  expect(app.shows("id:detail-more")).toBe(false);
  expect(app.shows("id:detail-paused-badge")).toBe(false);

  await app.press("id:detail-tab-settings");
  await app.waitFor("id:task-settings-panel");
  await app.waitFor("id:detail-schedule-switch");
  expect(app.texts()).toContain("按计划自动执行");
  expect(app.texts()).toContain("关闭后仅保留手动运行");

  // Turning the switch off pauses the routine: the toast confirms it, the
  // settings tab says so beside the next runs, and the header gains its badge.
  await app.press("id:detail-schedule-switch");
  await app.waitUntil(() => app.texts().includes("已暂停「深圳与杭州每日油价查询」的自动执行"));
  expect(app.texts()).toContain("已暂停");
  expect(app.shows("id:detail-paused-badge")).toBe(true);

  // Turning it back on resumes the routine and the badge goes away.
  await app.press("id:detail-schedule-switch");
  await app.waitUntil(() => app.texts().includes("已开启「深圳与杭州每日油价查询」的自动执行"));
  expect(app.shows("id:detail-paused-badge")).toBe(false);
});

test("a paused routine sets its run and badge apart in the header", async () => {
  const app = await launch(true, [sampleTask({ enabled: false })], [sampleRun()]);
  await app.wait(100);
  await app.press("id:task-card-task-oil");
  await app.waitFor("id:task-detail");

  // The paused pill wears the soft amber, not the quiet segment grey.
  expect(app.viewStyle("id:detail-paused-badge")?.backgroundColor).toBe("#d9a55c24");

  // Run dims and drops to the tertiary label so it stays quiet, yet it is
  // still the way to run.
  const run = app.viewStyle("id:detail-run-now");
  if (run === null) throw new Error("the detail run control did not lay out");
  expect(run.opacity).toBeLessThan(1);
  expect(app.spanStyle("id:detail-run-now >> text:运行").color).toBe("#84868eff");

  await app.press("id:detail-run-now");
  await app.waitFor("id:run-confirm");
  expect(app.texts()).toContain("立即运行「深圳与杭州每日油价查询」？");
  await app.press("id:run-confirm-cancel");
  await app.waitUntil(() => !app.shows("id:run-confirm"));
});

test("the settings tab restates the routine and its next runs", async () => {
  const first = new Date(2026, 0, 5, 9, 30).getTime();
  const second = new Date(2026, 0, 6, 9, 30).getTime();
  const third = new Date(2026, 0, 7, 9, 30).getTime();
  const app = await launch(true, [sampleTask({ nextRuns: [first, second, third] })], [sampleRun()]);
  await app.wait(100);
  await app.press("id:task-card-task-oil");
  await app.waitFor("id:task-detail");

  await app.press("id:detail-tab-settings");
  await app.waitFor("id:task-settings-panel");
  await app.waitFor("id:detail-webhook-switch");

  expect(app.shows("id:task-settings-panel")).toBe(true);
  expect(app.shows("id:detail-settings-sheet")).toBe(false);

  const texts = app.texts();
  expect(texts).toContain("它在做什么");
  // The settings tab restates both halves of the confirmed plan, never the
  // internal instruction handed to OpenCode.
  expect(app.value("id:edit-what-input")).toBe(
    "采集深圳、杭州两地当日最新的 92、95、98 号汽油价格，按油品标号逐行整理。",
  );
  expect(texts).toContain("预期产出");
  expect(texts).toContain("① 一张两地油价对比表 ② 一句整体涨跌说明 ③ 数据更新时间");
  expect(texts).not.toContain("查询深圳与杭州当日油价并整理成表格");
  expect(texts).toContain("接下来 3 次触发");
  expect(texts).toContain("2026-01-05 09:30");
  expect(texts).toContain("2026-01-06 09:30");
  expect(texts).toContain("2026-01-07 09:30");

  // The settings panel fills the reading width inside the page rather than
  // floating in a capped popover.
  const panel = app.layout("id:task-settings-panel");
  if (panel === null) throw new Error("the settings panel did not lay out");
  expect(panel.x).toBeGreaterThanOrEqual(0);
  expect(panel.x + panel.width).toBeLessThanOrEqual(528);
  expect(app.shows("id:detail-settings-close")).toBe(false);
  expect(app.shows("id:detail-edit")).toBe(false);
  await app.scroll("id:detail-scroll", 900);
  await app.waitFor("id:detail-delete");
  expect(app.shows("id:detail-delete")).toBe(true);
});

test("the settings panel keeps long words inside the page scroll", async () => {
  const longInput = "把深圳、杭州、北京、上海的油价按标号整理成一张表，".repeat(60);
  const longPrompt = "note: 以下是内部执行指令，绝不该出现在界面上。".repeat(60);
  const app = await launch(
    true,
    [
      sampleTask({
        userInput: longInput,
        taskPrompt: longPrompt,
        whatItDoes: longInput,
        expectedResult: longInput,
      }),
    ],
    [sampleRun()],
  );
  await app.wait(100);
  await app.press("id:task-card-task-oil");
  await app.waitFor("id:task-detail");

  await app.press("id:detail-tab-settings");
  await app.waitFor("id:task-settings-panel");

  // Both halves of the plan are in the panel, and the internal prompt never
  // surfaces. The panel stays inside the window and scrolls with the page.
  expect(app.texts().join(" ")).toContain("预期产出");
  expect(app.texts().join(" ")).not.toContain("note: 以下是内部执行指令");
  const panel = app.layout("id:task-settings-panel");
  if (panel === null) throw new Error("the settings panel did not lay out");
  expect(panel.x).toBeGreaterThanOrEqual(0);
  expect(panel.x + panel.width).toBeLessThanOrEqual(528);
  expect(app.shows("id:detail-scroll")).toBe(true);

  // The page opens at its top: the first field label is fully visible, and
  // the scroll moves the whole form upward inside the fixed viewport.
  const nameLabel = app.layout("text:任务名称（可选）");
  if (nameLabel === null) throw new Error("the first field label did not lay out");
  expect(nameLabel.clipped).toBe(false);
  const inputBefore = app.layout("id:edit-title-input");
  if (inputBefore === null) throw new Error("the name input did not lay out");
  await app.scroll("id:detail-scroll", 200);
  await app.wait(20);
  const inputAfter = app.layout("id:edit-title-input");
  if (inputAfter === null) throw new Error("the name input disappeared while scrolling");
  expect(inputAfter.y).toBeLessThan(inputBefore.y);
});

test("a paused routine says so in its settings tab", async () => {
  const next = new Date(2026, 0, 5, 9, 30).getTime();
  const app = await launch(true, [sampleTask({ enabled: false, nextRuns: [next] })], [sampleRun()]);
  await app.wait(100);
  await app.press("id:task-card-task-oil");
  await app.waitFor("id:task-detail");

  await app.press("id:detail-tab-settings");
  await app.waitFor("id:detail-settings-next-runs");

  const texts = app.texts();
  expect(texts).toContain("接下来 3 次触发");
  expect(texts).toContain("已暂停");
  expect(texts).not.toContain("2026-01-05 09:30");
});

test("turns the external quick link on and resets it", async () => {
  const app = await launch(true, [sampleTask()], [sampleRun()]);
  await app.wait(100);
  await app.press("id:task-card-task-oil");
  await app.waitFor("id:task-detail");

  await app.press("id:detail-tab-settings");
  await app.waitFor("id:task-settings-panel");
  await app.scroll("id:detail-scroll", 700);
  await app.waitFor("id:detail-webhook-switch");

  // The panel names the trigger once and keeps the description to one line.
  const panelTexts = app.texts();
  expect(panelTexts).toContain("快捷链接触发");
  expect(panelTexts).toContain("访问本地链接立即运行");
  expect(panelTexts).not.toContain("外部快捷触发");
  expect(panelTexts).not.toContain("通过快捷链接远程触发");
  // A link that is off keeps the row quiet: no copy or reset affordance.
  expect(app.shows("id:detail-copy-link")).toBe(false);
  expect(app.shows("id:detail-reset-link")).toBe(false);

  await app.press("id:detail-webhook-switch");
  await app.waitUntil(() => app.texts().includes("已开启「深圳与杭州每日油价查询」的快捷链接"));

  // Copy and reset are light glyphs beside the switch, not a second row of
  // buttons: they are read by their accessible names, never by visible text.
  const enabledTexts = app.texts();
  expect(enabledTexts).not.toContain("复制链接");
  expect(enabledTexts).not.toContain("重置链接");
  expect(enabledTexts).not.toContain("链接泄露时可更换，旧链接立即失效。");
  expect(app.shows("id:detail-copy-link")).toBe(true);
  expect(app.shows("id:detail-reset-link")).toBe(true);
  expect(app.accessibility("id:detail-copy-link")?.label).toBe("复制链接");
  expect(app.accessibility("id:detail-reset-link")?.label).toBe("重置链接");

  await app.press("id:detail-reset-link");
  await app.waitUntil(() => app.texts().includes("已生成新的快捷链接，旧链接不再有效"));
});

test("the delete action wears a solid danger surface", async () => {
  const app = await launch(true, [sampleTask()], [sampleRun()]);
  await app.wait(100);
  await app.press("id:task-card-task-oil");
  await app.waitFor("id:task-detail");

  await app.press("id:detail-tab-settings");
  await app.waitFor("id:task-settings-panel");
  await app.scroll("id:detail-scroll", 1600);
  await app.waitFor("id:detail-delete");

  // Delete is a solid danger button with no hairline, in its own danger
  // section at the foot of the settings tab.
  expect(app.viewStyle("id:detail-delete")?.backgroundColor).toBe("#dc5049ff");
  const deleteButton = app.layout("id:detail-delete");
  if (deleteButton === null) {
    throw new Error("the delete action did not lay out");
  }
  expect(deleteButton.height).toBe(30);

  // There is no second edit action or sheet close button in the panel.
  expect(app.shows("id:detail-edit")).toBe(false);
  expect(app.shows("id:detail-settings-close")).toBe(false);
});

test("the global quick-link switch turns the settings tab's link off", async () => {
  const app = await launch(
    true,
    [sampleTask({ webhookEnabled: true })],
    [sampleRun()],
    { webhookGlobalEnabled: false },
  );
  await app.wait(100);
  await app.press("id:task-card-task-oil");
  await app.waitFor("id:task-detail");

  await app.press("id:detail-tab-settings");
  await app.waitFor("id:task-settings-panel");
  await app.scroll("id:detail-scroll", 700);
  await app.waitFor("id:detail-webhook-switch");

  // Even a routine whose own link was on reads as off and inert, and the hint
  // names the global switch rather than the local one.
  const switchNode = app.accessibility("id:detail-webhook-switch");
  expect(switchNode?.disabled).toBe(true);
  expect(switchNode?.checked).toBe("false");
  expect(app.texts()).toContain("全局设置中已关闭外部触发");
  expect(app.texts()).not.toContain("访问本地链接立即运行");
  expect(app.shows("id:detail-copy-link")).toBe(false);
  expect(app.shows("id:detail-reset-link")).toBe(false);
});

test("the inline settings actions keep refresh on the preview and save actions in a sticky footer", async () => {
  const plan = holdPlan();
  const app = await launch(true, [sampleTask()], [sampleRun()], { holdIntent: plan });
  await app.wait(100);
  await app.press("id:task-card-task-oil");
  await app.waitFor("id:task-detail");

  await app.press("id:detail-tab-settings");
  await app.waitFor("id:task-settings-panel");

  // While clean, the sticky action bar stays hidden and Refresh sits inside
  // the expected-result preview header.
  expect(app.shows("id:edit-footer")).toBe(false);
  expect(app.shows("id:edit-save")).toBe(false);
  expect(app.shows("id:edit-discard")).toBe(false);
  const preview = app.layout("id:edit-expected-preview");
  const refresh = app.layout("id:edit-refresh-button");
  if (preview === null || refresh === null) {
    throw new Error("the expected-result preview actions did not lay out");
  }
  expect(refresh.height).toBe(28);
  expect(refresh.x).toBeGreaterThanOrEqual(preview.x);
  expect(refresh.x + refresh.width).toBeLessThanOrEqual(preview.x + preview.width);
  expect(refresh.y).toBeGreaterThanOrEqual(preview.y);
  expect(refresh.y + refresh.height).toBeLessThanOrEqual(preview.y + preview.height);

  // An empty document marks the form dirty: the sticky bar appears with
  // Discard and Save, below the scroll, and refuses both actions.
  await app.clear("id:edit-what-input");
  expect(app.shows("id:edit-footer")).toBe(true);
  expect(app.shows("id:edit-save")).toBe(true);
  expect(app.shows("id:edit-discard")).toBe(true);
  expect(app.texts()).toContain("有未保存的修改");
  expect(app.enabled("id:edit-refresh-button")).toBe(false);
  expect(app.enabled("id:edit-save")).toBe(false);
  const scroll = app.layout("id:detail-scroll");
  const footer = app.layout("id:edit-footer");
  const save = app.layout("id:edit-save");
  const discard = app.layout("id:edit-discard");
  if (scroll === null || footer === null || save === null || discard === null) {
    throw new Error("the settings sticky footer did not lay out");
  }
  expect(save.height).toBe(32);
  expect(discard.height).toBe(32);
  expect(save.x).toBeGreaterThan(discard.x);
  expect(footer.y).toBeGreaterThanOrEqual(scroll.y + scroll.height - 1);
  expect(footer.y + footer.height).toBeLessThanOrEqual(741);
  expect(save.y).toBeGreaterThanOrEqual(footer.y);
  expect(save.y + save.height).toBeLessThanOrEqual(footer.y + footer.height);

  // A running refresh keeps Save unavailable until the plan comes back.
  await app.type("id:edit-what-input", "只整理深圳当天的 95 号汽油价格");
  await app.press("id:edit-refresh-button");
  await app.waitUntil(() => !app.enabled("id:edit-save"));
  expect(app.accessibility("id:edit-save")?.disabled).toBe(true);

  plan.release();
  await app.wait(100);
  await app.waitUntil(() => app.enabled("id:edit-save"));
  expect(app.shows("id:edit-footer")).toBe(true);

  // Discarding hides the sticky bar again.
  await app.press("id:edit-discard");
  await app.waitUntil(() => !app.shows("id:edit-footer"));
  expect(app.shows("id:edit-save")).toBe(false);
  expect(app.shows("id:edit-discard")).toBe(false);
  expect(app.shows("id:edit-refresh-button")).toBe(true);
});

test("edits the name and original document inline, then refreshes the plan", async () => {
  const app = await launch(true, [sampleTask()], [sampleRun()]);
  await app.wait(100);
  await app.press("id:task-card-task-oil");
  await app.waitFor("id:task-detail");

  await app.press("id:detail-tab-settings");
  await app.waitFor("id:task-settings-panel");

  // The settings tab opens directly on the routine's own name, its original
  // document and its polished plan — no second dialog.
  expect(app.shows("id:edit-task-dialog")).toBe(false);
  expect(app.value("id:edit-title-input")).toBe("深圳与杭州每日油价查询");
  expect(app.value("id:edit-what-input")).toBe(
    "采集深圳、杭州两地当日最新的 92、95、98 号汽油价格，按油品标号逐行整理。",
  );
  expect(app.texts()).toContain("① 一张两地油价对比表 ② 一句整体涨跌说明 ③ 数据更新时间");
  expect(app.texts()).toContain("刷新预期结果");
  // The plan is a read-only preview, never a third input.
  expect(app.shows("id:edit-expected-preview")).toBe(true);
  expect(app.shows("id:edit-expected-result-input")).toBe(false);

  await app.clear("id:edit-title-input");
  await app.type("id:edit-title-input", "每日油价速览");
  await app.clear("id:edit-what-input");
  await app.type("id:edit-what-input", "只整理深圳当天的 95 号汽油价格");

  // Typing a new document leaves the old plan alone until the refresh runs.
  expect(app.texts()).toContain("① 一张两地油价对比表 ② 一句整体涨跌说明 ③ 数据更新时间");

  await app.press("id:edit-refresh-button");
  await app.waitUntil(() =>
    app.texts().includes("① 仅含 95 号汽油的两地价格表 ② 一句涨跌说明"),
  );
  expect(app.texts()).toContain("每天 下午 3:00");
  expect(app.value("id:edit-what-input")).toBe("只整理深圳当天的 95 号汽油价格");

  await app.press("id:edit-save");
  await app.waitUntil(() => app.texts().includes("已更新「每日油价速览」"));
  const texts = app.texts();
  expect(texts).toContain("已更新「每日油价速览」");
  expect(texts).toContain("每日油价速览");
  expect(app.shows("id:task-detail")).toBe(true);
  expect(app.shows("id:task-settings-panel")).toBe(true);

  // The saved routine keeps the user's document and the refreshed plan, also
  // after leaving and reopening the settings tab.
  await app.press("id:detail-tab-runs");
  await app.waitFor("id:result-card");
  await app.press("id:detail-tab-settings");
  await app.waitFor("id:task-settings-panel");
  expect(app.value("id:edit-what-input")).toBe("只整理深圳当天的 95 号汽油价格");
  expect(app.texts()).toContain("① 仅含 95 号汽油的两地价格表 ② 一句涨跌说明");
});

test("editing the document requires a plan refresh before saving", async () => {
  const app = await launch(true, [sampleTask()], [sampleRun()]);
  await app.wait(100);
  await app.press("id:task-card-task-oil");
  await app.waitFor("id:task-detail");

  await app.press("id:detail-tab-settings");
  await app.waitFor("id:task-settings-panel");

  expect(app.shows("id:edit-footer")).toBe(false);
  expect(app.shows("id:edit-save")).toBe(false);
  expect(app.enabled("id:edit-refresh-button")).toBe(true);
  expect(app.shows("id:edit-sync-warning")).toBe(false);

  await app.clear("id:edit-what-input");
  await app.type("id:edit-what-input", "只整理深圳当天的 95 号汽油价格");
  expect(app.shows("id:edit-footer")).toBe(true);
  expect(app.enabled("id:edit-save")).toBe(false);
  expect(app.shows("id:edit-sync-warning")).toBe(true);
  expect(app.texts()).toContain(
    "任务描述已修改，请先点击「刷新预期结果」同步执行方案后再保存",
  );

  await app.press("id:edit-refresh-button");
  await app.waitUntil(() =>
    app.texts().includes("① 仅含 95 号汽油的两地价格表 ② 一句涨跌说明"),
  );
  expect(app.shows("id:edit-sync-warning")).toBe(false);
  expect(app.enabled("id:edit-save")).toBe(true);

  // Discarding the draft restores the stored document and removes the warning.
  await app.press("id:edit-discard");
  await app.waitUntil(
    () =>
      app.value("id:edit-what-input") ===
      "采集深圳、杭州两地当日最新的 92、95、98 号汽油价格，按油品标号逐行整理。",
  );
  expect(app.shows("id:edit-sync-warning")).toBe(false);
  expect(app.shows("id:edit-discard")).toBe(false);
  expect(app.shows("id:edit-footer")).toBe(false);
  expect(app.shows("id:edit-save")).toBe(false);
});

test("the edit form saves name and trigger-time edits without refreshing the plan", async () => {
  const app = await launch(true, [sampleTask()], [sampleRun()]);
  await app.wait(100);
  await app.press("id:task-card-task-oil");
  await app.waitFor("id:task-detail");

  await app.press("id:detail-tab-settings");
  await app.waitFor("id:task-settings-panel");

  await app.clear("id:edit-title-input");
  await app.type("id:edit-title-input", "每日油价速览");
  await app.press("id:edit-schedule-mode-manual");
  await app.waitFor("id:edit-schedule-manual");
  await app.press("id:edit-schedule-freq-weekdays");
  await app.waitUntil(() => app.texts().includes("工作日 10:00"));

  expect(app.shows("id:edit-sync-warning")).toBe(false);
  expect(app.enabled("id:edit-save")).toBe(true);

  await app.press("id:edit-save");
  await app.waitUntil(() => app.texts().includes("已更新「每日油价速览」"));
  await app.waitUntil(() => app.texts().includes("工作日 10:00"));
  await app.waitUntil(() => !app.shows("id:edit-footer"));
  expect(app.shows("id:edit-save")).toBe(false);
});

test("the settings tab lays a long expected result out in the page scroll", async () => {
  const longPlan = "① 一张两地油价对比表".repeat(40);
  const app = await launch(true, [sampleTask({ expectedResult: longPlan })], [sampleRun()]);
  await app.wait(100);
  await app.press("id:task-card-task-oil");
  await app.waitFor("id:task-detail");

  await app.press("id:detail-tab-settings");
  await app.waitFor("id:task-settings-panel");

  const preview = app.layout("id:edit-expected-preview");
  if (preview === null) throw new Error("the expected-result preview did not lay out");
  // The long plan rests in the page flow and never pushes past the window.
  expect(preview.width).toBeLessThanOrEqual(528);
  expect(app.shows("id:edit-expected-preview")).toBe(true);
  expect(app.shows("id:detail-scroll")).toBe(true);
});

test("the inline settings let the trigger time be set by hand", async () => {
  const app = await launch(true, [sampleTask()], [sampleRun()]);
  await app.wait(100);
  await app.press("id:task-card-task-oil");
  await app.waitFor("id:task-detail");

  await app.press("id:detail-tab-settings");
  await app.waitFor("id:task-settings-panel");

  // Auto mode keeps the stored schedule.
  expect(app.texts()).toContain("每天 上午 10:00");

  // Switching to manual prefills the current task's rule: daily at 10:00.
  await app.press("id:edit-schedule-mode-manual");
  await app.waitFor("id:edit-schedule-manual");
  expect(app.texts()).toContain("每天 上午 10:00");
  expect(app.texts()).toContain("10");
  expect(app.texts()).toContain("00");

  // Weekly on Monday and Wednesday at 14:05, previewed as it changes.
  await app.press("id:edit-schedule-freq-weekly");
  await app.waitFor("id:edit-schedule-weekday-picker");
  await app.press("id:edit-schedule-weekday-wed");
  await app.press("id:edit-schedule-hour-trigger");
  await app.press("14");
  await app.press("id:edit-schedule-minute-trigger");
  await app.press("05");
  await app.waitUntil(() => app.texts().includes("每周一、三 14:05"));

  await app.press("id:edit-save");
  await app.waitUntil(() => app.texts().includes("已更新「深圳与杭州每日油价查询」"));
  await app.waitUntil(() => app.texts().includes("每周一、三 14:05"));
  expect(app.texts()).not.toContain("每天 上午 10:00");
});

test("refreshing the inline plan keeps a manually set trigger time", async () => {
  const app = await launch(true, [sampleTask()], [sampleRun()]);
  await app.wait(100);
  await app.press("id:task-card-task-oil");
  await app.waitFor("id:task-detail");

  await app.press("id:detail-tab-settings");
  await app.waitFor("id:task-settings-panel");

  await app.press("id:edit-schedule-mode-manual");
  await app.waitFor("id:edit-schedule-manual");
  await app.press("id:edit-schedule-freq-weekdays");
  await app.press("id:edit-schedule-hour-trigger");
  await app.press("15");
  await app.press("id:edit-schedule-minute-trigger");
  await app.press("05");
  await app.waitUntil(() => app.texts().includes("工作日 15:05"));

  await app.clear("id:edit-what-input");
  await app.type("id:edit-what-input", "只整理深圳当天的 95 号汽油价格");
  await app.press("id:edit-refresh-button");
  await app.waitUntil(() =>
    app.texts().includes("① 仅含 95 号汽油的两地价格表 ② 一句涨跌说明"),
  );
  // The refreshed plan would say 15:00 daily; the manual rule stays.
  expect(app.texts()).toContain("工作日 15:05");
  expect(app.texts()).not.toContain("每天 下午 3:00");

  await app.press("id:edit-save");
  await app.waitUntil(() => app.texts().includes("已更新「深圳与杭州每日油价查询」"));
  await app.waitUntil(() => app.texts().includes("工作日 15:05"));
  expect(app.texts()).not.toContain("每天 下午 3:00");
});

test("deletes a routine after a confirmation", async () => {
  const app = await launch(true, [sampleTask()], [sampleRun()]);
  await app.wait(100);
  await app.press("id:task-card-task-oil");
  await app.waitFor("id:task-detail");

  await app.press("id:detail-tab-settings");
  await app.waitFor("id:task-settings-panel");
  await app.scroll("id:detail-scroll", 1600);
  await app.waitFor("id:detail-delete");
  await app.press("id:detail-delete");
  await app.waitFor("id:delete-confirm");
  expect(app.texts()).toContain("确定要删除「深圳与杭州每日油价查询」吗？");

  await app.press("id:detail-delete-confirm");
  await app.waitFor("id:task-list");

  const texts = app.texts();
  expect(texts).toContain("已删除「深圳与杭州每日油价查询」");
  expect(texts).toContain("还没有安排任何任务");
  expect(app.shows("id:task-card-task-oil")).toBe(false);
});

test("the detail page switches between runs and settings in place", async () => {
  const app = await launch(true, [sampleTask()], [sampleRun()]);
  await app.wait(100);
  await app.press("id:task-card-task-oil");
  await app.waitFor("id:task-detail");
  await app.waitUntil(() => app.texts().includes("1/1"));

  // Runs is the default tab: the result card and history bar show, while the
  // settings panel is absent. Run stays available on both tabs.
  expect(app.accessibility("id:detail-tab-runs")?.selected).toBe(true);
  expect(app.accessibility("id:detail-tab-settings")?.selected).toBe(false);
  expect(app.shows("id:result-card")).toBe(true);
  expect(app.shows("id:history-bar")).toBe(true);
  expect(app.shows("id:task-settings-panel")).toBe(false);
  expect(app.shows("id:detail-run-now")).toBe(true);

  const tabsRow = app.layout("id:detail-tab-runs");
  const run = app.layout("id:detail-run-now");
  if (tabsRow === null || run === null) {
    throw new Error("the detail toolbar did not lay out");
  }
  expect(Math.abs(tabsRow.y + tabsRow.height / 2 - (run.y + run.height / 2))).toBeLessThanOrEqual(2);

  await app.press("id:detail-tab-settings");
  await app.waitFor("id:task-settings-panel");
  expect(app.accessibility("id:detail-tab-runs")?.selected).toBe(false);
  expect(app.accessibility("id:detail-tab-settings")?.selected).toBe(true);
  expect(app.shows("id:result-card")).toBe(false);
  expect(app.shows("id:history-bar")).toBe(false);
  expect(app.shows("id:detail-history-area")).toBe(false);
  expect(app.shows("id:detail-run-now")).toBe(true);

  await app.press("id:detail-tab-runs");
  await app.waitFor("id:result-card");
  expect(app.accessibility("id:detail-tab-runs")?.selected).toBe(true);
  expect(app.shows("id:history-bar")).toBe(true);
  expect(app.shows("id:task-settings-panel")).toBe(false);

  // Leaving from the settings tab resets the next open back to Runs.
  await app.press("id:detail-tab-settings");
  await app.waitFor("id:task-settings-panel");
  await app.press("id:detail-back");
  await app.waitFor("id:task-list");
  await app.press("id:task-card-task-oil");
  await app.waitFor("id:task-detail");
  expect(app.accessibility("id:detail-tab-runs")?.selected).toBe(true);
  expect(app.shows("id:result-card")).toBe(true);
  expect(app.shows("id:task-settings-panel")).toBe(false);
});

test("the card overflow menu links to the detail settings tab without notification switches", async () => {
  const app = await launch(true, [sampleTask()], [sampleRun()], {
    channels: [sampleWebhookChannel(), sampleBotChannel()],
  });
  await app.wait(100);

  await app.press("id:task-more-task-oil");
  await app.waitFor("id:task-more-menu-task-oil");
  expect(app.shows("id:task-run-task-oil")).toBe(true);
  expect(app.shows("id:task-switch-task-oil")).toBe(true);
  expect(app.shows("id:task-settings-task-oil")).toBe(true);
  // Notification channels are no longer listed in the card menu.
  expect(app.shows("id:task-notification-popover-task-oil")).toBe(false);
  expect(app.shows("id:task-notification-row-task-oil-channel-webhook")).toBe(false);
  expect(app.texts()).not.toContain("团队提醒");
  expect(app.texts()).not.toContain("机器人通知");

  await app.press("id:task-settings-task-oil");
  await app.waitFor("id:task-detail");
  expect(app.shows("id:task-more-menu-task-oil")).toBe(false);
  expect(app.shows("id:task-settings-panel")).toBe(true);
  expect(app.accessibility("id:detail-tab-settings")?.selected).toBe(true);
  expect(app.accessibility("id:detail-tab-runs")?.selected).toBe(false);
  expect(app.shows("id:history-bar")).toBe(false);
  expect(app.shows("id:detail-run-now")).toBe(true);
});

test("blocks the sections until OpenCode is found", async () => {
  const app = await launch(false);
  await app.wait(100);
  const texts = app.texts();
  expect(texts).toContain("需要先安装 OpenCode 才能开始");
  expect(texts).not.toContain("设置");
  expect(app.shows("id:recheck-button")).toBe(true);
  // The gear belongs to the main canvas alone.
  expect(app.shows("id:nav-settings-btn")).toBe(false);
});

test("opens the settings view from the title bar gear", async () => {
  const app = await launch();
  await app.wait(100);
  await app.press("id:nav-settings-btn");
  const texts = app.texts();
  expect(texts).toContain("界面语言");
  expect(texts).toContain("默认模型");
  expect(texts).toContain("关闭窗口时留在顶部菜单栏");

  // Updates live in their own Settings section; About stays in the app menu.
  expect(app.shows("id:settings-update-section")).toBe(true);
  expect(app.shows("id:settings-about-row")).toBe(false);

  // The gear shows its accent-tinted active state while Settings is open.
  expect(app.viewStyle("nav-settings-btn")?.backgroundColor).toBe("#4e9f7e24");
  expect(app.spanStyle("text:\u2699\uFE0E")?.color).toBe("#72c4a1ff");

  // Settings owns the whole canvas: the Header and its tabs are gone, along
  // with the board's scroll.
  expect(app.shows("id:header-divider")).toBe(false);
  expect(app.shows("id:main-scroll")).toBe(false);
  expect(app.shows("id:settings-scroll")).toBe(true);
  expect(app.accessibility("role:tab[任务]")).toBeNull();
  expect(app.accessibility("role:tab[新建]")).toBeNull();
});

test("the gear toggles settings back to the board", async () => {
  const app = await launch();
  await app.wait(100);

  await app.press("id:nav-settings-btn");
  await app.waitFor("id:settings-view");

  // A second press closes Settings and the Header comes back on Tasks.
  await app.press("id:nav-settings-btn");
  await app.waitUntil(() => !app.shows("id:settings-view"));
  expect(app.shows("id:task-list")).toBe(true);
  expect(app.shows("id:header-divider")).toBe(true);
  expect(app.accessibility("role:tab[任务]")?.selected).toBe(true);
});

test("settings remembers whether Tasks or New opened it", async () => {
  const app = await launch();
  await app.wait(100);
  await app.press("新建");
  await app.waitFor("id:create-view");

  // The gear opens Settings from the composer, hiding the Header.
  await app.press("id:nav-settings-btn");
  await app.waitFor("id:settings-view");
  expect(app.shows("id:create-view")).toBe(false);
  expect(app.accessibility("role:tab[新建]")).toBeNull();

  // The back control returns to New, not to the board it never came from.
  await app.press("id:settings-back");
  await app.waitUntil(() => !app.shows("id:settings-view"));
  expect(app.shows("id:create-view")).toBe(true);
  expect(app.shows("id:task-list")).toBe(false);
  expect(app.accessibility("role:tab[新建]")?.selected).toBe(true);

  // The active gear works as a second way out, and it remembers New too.
  await app.press("id:nav-settings-btn");
  await app.waitFor("id:settings-view");
  await app.press("id:nav-settings-btn");
  await app.waitUntil(() => !app.shows("id:settings-view"));
  expect(app.shows("id:create-view")).toBe(true);
  expect(app.accessibility("role:tab[新建]")?.selected).toBe(true);
});

test("the Settings header's back button returns to the board", async () => {
  const app = await launch();
  await app.wait(100);
  await app.press("id:nav-settings-btn");
  await app.waitFor("id:settings-view");

  // The heading's pure-icon back control always leads out of Settings.
  await app.press("id:settings-back");
  await app.waitUntil(() => !app.shows("id:settings-view"));
  expect(app.shows("id:task-list")).toBe(true);
  expect(app.accessibility("role:tab[任务]")?.selected).toBe(true);
});

test("the gear opens settings from a task's detail page", async () => {
  const app = await launch(true, [sampleTask()]);
  await app.wait(100);
  await app.press("id:task-card-task-oil");
  await app.waitFor("id:task-detail");

  await app.press("id:nav-settings-btn");
  await app.waitFor("id:settings-view");
  expect(app.shows("id:task-detail")).toBe(false);

  // The detail page stays selected behind Settings: closing it lands there
  // again, not on the board it came from.
  await app.press("id:nav-settings-btn");
  await app.waitUntil(() => !app.shows("id:settings-view"));
  expect(app.shows("id:task-detail")).toBe(true);
  expect(app.shows("id:task-list")).toBe(false);

  // The header's back control returns to the same detail page.
  await app.press("id:nav-settings-btn");
  await app.waitFor("id:settings-view");
  await app.press("id:settings-back");
  await app.waitUntil(() => !app.shows("id:settings-view"));
  expect(app.shows("id:task-detail")).toBe(true);
  expect(app.shows("id:task-list")).toBe(false);
});

test("the OpenCode status opens settings from a task's detail page", async () => {
  const app = await launch(true, [sampleTask()]);
  await app.wait(100);
  await app.press("id:task-card-task-oil");
  await app.waitFor("id:task-detail");

  await app.press("id:opencode-status");
  await app.waitFor("id:settings-view");
  expect(app.shows("id:task-detail")).toBe(false);
});

test("names the app version in the app menu's About item", async () => {
  const app = await launch();
  await app.wait(100);

  // The About item carries the version, and Check for Updates stays below it.
  expect(aboutMenuItem().label).toBe(`关于如期 (${appVersionLabel()})`);
  expect(checkUpdatesMenuItem().label).toBe("检查更新…");
});

test("renders the About dialog with its credits and closes it with its button", async () => {
  const app = await openAboutDialog();

  const texts = app.texts();
  // The title names the app once in the current language; the version sits
  // directly beneath it, never the other language's name.
  expect(texts).toContain("如期");
  expect(texts).not.toContain("Cadence");
  expect(texts).toContain(appVersionLabel());
  expect(texts).toContain("依赖的开源项目");
  expect(texts).toContain("原生桌面应用框架");
  expect(texts).toContain("本地智能理解与执行引擎");
  expect(texts).toContain("本地轻量数据存储");
  expect(texts).toContain("本地定时规则与时间计算");
  expect(texts).toContain("本地快捷链接触发服务");
  expect(texts).toContain("可选协作的浏览器增强");
  // The dialog closes from the ✕ at the top-right of its title row; there is
  // no bottom text button.
  expect(app.shows("id:about-close")).toBe(true);
  expect(texts).not.toContain("关闭");

  await app.press("id:about-close");
  await app.waitUntil(() => !app.shows("id:about-dialog"));
  expect(app.shows("id:about-dialog")).toBe(false);
});

test("closes the About dialog with Escape", async () => {
  const app = await openAboutDialog();

  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:about-dialog"));
  expect(app.shows("id:about-dialog")).toBe(false);
});

test("switching the appearance repaints the window", async () => {
  const app = await launch();
  await app.press("id:nav-settings-btn");

  expect(app.viewStyle("app-root")?.backgroundColor).toBe("#151618ff");

  await app.press("浅色");
  expect(app.viewStyle("app-root")?.backgroundColor).toBe("#f6f5f1ff");

  await app.press("深色");
  expect(app.viewStyle("app-root")?.backgroundColor).toBe("#151618ff");
});

test("switching the language updates the interface", async () => {
  const app = await launch();
  await app.press("id:nav-settings-btn");

  // The language select shows the current choice; pressing it opens the list.
  await app.press("简体中文");
  await app.press("English");

  const texts = app.texts();
  expect(texts).toContain("Language");
  expect(texts).toContain("Appearance");
  expect(texts).toContain("Settings");
  // The select's own trigger follows the stored choice too.
  expect(texts).toContain("English");

  // Leaving Settings brings the Header back in the new language.
  await app.press("id:settings-back");
  await app.waitUntil(() => !app.shows("id:settings-view"));
  expect(app.texts()).toContain("Tasks");
});

test("shows and saves the device name in Settings", async () => {
  const patches: Array<Record<string, unknown>> = [];
  const app = await launch(true, [], [], {
    deviceName: "Home Mac mini",
    onSettingsPatch: (patch) => patches.push(patch),
  });
  await app.wait(100);

  await app.press("id:nav-settings-btn");
  await app.waitFor("id:settings-view");
  expect(app.shows("id:settings-device-name")).toBe(true);
  expect(app.value("id:settings-device-name-input")).toBe("Home Mac mini");

  await app.type("id:settings-device-name-input", " Office");
  await app.waitUntil(() =>
    patches.some((patch) => patch.deviceName === "Home Mac mini Office"),
  );
  expect(app.value("id:settings-device-name-input")).toBe("Home Mac mini Office");

  await app.clear("id:settings-device-name-input");
  await app.type("id:settings-device-name-input", "深圳 MacBook");
  await app.waitUntil(() =>
    patches.some((patch) => patch.deviceName === "深圳 MacBook"),
  );
});

test("creates a routine from the original document and a polished plan", async () => {
  const app = await launch();
  await app.wait(100);
  await app.press("新建");

  // One quiet form: a name, the user's own document, and one plan action.
  expect(app.shows("id:create-form")).toBe(true);
  expect(app.value("id:create-title-input")).toBe("");
  expect(app.value("id:create-input")).toBe("");
  expect(app.texts()).toContain("它在做什么");
  expect(app.texts()).toContain("生成方案");
  expect(app.shows("id:intent-expected-result")).toBe(false);

  await app.type("id:create-title-input", "每日油价速览");
  await app.type("id:create-input", "每天早上十点，把深圳和杭州的汽油价格整理成一张表");
  expect(app.value("id:create-input")).toContain("汽油");

  await app.press("id:create-submit");
  await app.waitFor("id:intent-expected-result");

  // The plan is read-only, carries the natural-language trigger time, and
  // never replaces the document above it.
  expect(app.texts()).toContain("每天 上午 10:00");
  expect(app.texts()).toContain("① 一张两地油价对比表 ② 一句整体涨跌说明 ③ 数据更新时间");
  expect(app.texts()).toContain("刷新");
  expect(app.value("id:create-input")).toBe("每天早上十点，把深圳和杭州的汽油价格整理成一张表");

  // Editing the document leaves the old plan alone until the refresh runs.
  await app.clear("id:create-input");
  await app.type("id:create-input", "每天下午三点，只整理深圳 95 号汽油的价格");
  expect(app.texts()).toContain("① 一张两地油价对比表 ② 一句整体涨跌说明 ③ 数据更新时间");

  await app.press("id:create-submit");
  await app.waitUntil(() =>
    app.texts().includes("① 仅含 95 号汽油的两地价格表 ② 一句涨跌说明"),
  );
  expect(app.texts()).toContain("每天 下午 3:00");
  expect(app.value("id:create-input")).toBe("每天下午三点，只整理深圳 95 号汽油的价格");

  await app.press("id:confirm-create");
  await app.waitFor("id:task-list");

  expect(app.texts()).toContain("已创建，到时候会自动完成");
  expect(app.texts()).toContain("每日油价速览");
  expect(app.shows("id:create-view")).toBe(false);

  // The detail settings tab keeps both documents apart: the user's own
  // wording and the polished plan, never the assistant's restatement.
  await app.press("id:task-card-task-1");
  await app.waitFor("id:task-detail");
  await app.press("id:detail-tab-settings");
  await app.waitFor("id:task-settings-panel");
  const panelTexts = app.texts();
  expect(app.value("id:edit-what-input")).toBe("每天下午三点，只整理深圳 95 号汽油的价格");
  expect(panelTexts).toContain("① 仅含 95 号汽油的两地价格表 ② 一句涨跌说明");
  expect(app.value("id:edit-title-input")).toBe("每日油价速览");
  expect(panelTexts).not.toContain("获取深圳、杭州两地当日最新油价，按标号逐行整理");
});

test("an unfilled name is taken from the generated plan", async () => {
  const app = await launch();
  await app.wait(100);
  await app.press("新建");

  await app.type("id:create-input", "每天早上十点，把深圳和杭州的汽油价格整理成一张表");
  await app.press("id:create-submit");
  await app.waitFor("id:intent-expected-result");

  // The plan supplies the name only because the user left it blank.
  await app.press("id:confirm-create");
  await app.waitFor("id:task-list");
  expect(app.texts()).toContain("深圳与杭州每日油价查询");
});

test("the plan stays read-only and the refresh keeps the original document", async () => {
  const app = await launch();
  await app.wait(100);
  await app.press("新建");

  await app.type("id:create-input", "每天早上十点，把深圳和杭州的汽油价格整理成一张表");
  await app.press("id:create-submit");
  await app.waitFor("id:intent-expected-result");

  // The expected result is a card, not another editable field.
  expect(app.shows("id:intent-expected-result")).toBe(true);
  expect(app.shows("id:intent-expected-input")).toBe(false);

  await app.type("id:create-input", "，再附一句涨跌说明");
  await app.press("id:create-submit");
  await app.waitUntil(() => app.texts().includes("每天 上午 10:00"));

  // The document still holds exactly what the user wrote.
  expect(app.value("id:create-input")).toBe(
    "每天早上十点，把深圳和杭州的汽油价格整理成一张表，再附一句涨跌说明",
  );
  expect(app.shows("id:intent-expected-result")).toBe(true);
});

test("the manual schedule builder covers every frequency and parses common crons", () => {
  const base = {
    frequency: "daily" as const,
    time: "09:30",
    weekdays: ["mon" as const],
    dayOfMonth: 15,
    date: "2026-12-20",
  };
  expect(buildScheduleFromManual(base)).toEqual({
    cronExpr: "30 9 * * *",
    scheduleHumanZh: "每天 上午 9:30",
    scheduleHumanEn: "Daily at 09:30",
  });
  expect(buildScheduleFromManual({ ...base, frequency: "weekdays" }).cronExpr).toBe(
    "30 9 * * mon-fri",
  );
  expect(buildScheduleFromManual({ ...base, frequency: "weekdays" }).scheduleHumanZh).toBe(
    "工作日 09:30",
  );
  expect(
    buildScheduleFromManual({
      ...base,
      frequency: "weekly",
      weekdays: ["mon", "wed"],
      time: "14:00",
    }),
  ).toEqual({
    cronExpr: "0 14 * * mon,wed",
    scheduleHumanZh: "每周一、三 14:00",
    scheduleHumanEn: "Weekly on Mon, Wed at 14:00",
  });
  expect(
    buildScheduleFromManual({ ...base, frequency: "monthly", time: "09:00" }).scheduleHumanZh,
  ).toBe("每月 15 日 09:00");
  expect(
    buildScheduleFromManual({ ...base, frequency: "monthly", time: "09:00" }).cronExpr,
  ).toBe("0 9 15 * *");
  expect(
    buildScheduleFromManual({ ...base, frequency: "date", time: "10:00" }),
  ).toEqual({
    cronExpr: "0 10 20 12 *",
    scheduleHumanZh: "12月20日 10:00",
    scheduleHumanEn: "Dec 20 at 10:00",
  });

  expect(parseCronToManual("30 9 * * mon-fri")).toMatchObject({
    frequency: "weekdays",
    time: "09:30",
  });
  expect(parseCronToManual("0 14 * * mon,wed")).toMatchObject({
    frequency: "weekly",
    weekdays: ["mon", "wed"],
    time: "14:00",
  });
  expect(parseCronToManual("0 9 15 * *")).toMatchObject({
    frequency: "monthly",
    dayOfMonth: 15,
    time: "09:00",
  });
  expect(parseCronToManual("0 10 20 12 *")).toMatchObject({
    frequency: "date",
    time: "10:00",
  });
  expect(parseCronToManual("0 10 20 12 *").date.endsWith("-12-20")).toBe(true);
  expect(parseCronToManual("not a cron")).toMatchObject({
    frequency: "daily",
    time: "09:00",
  });
});

test("a manually set trigger time is not overwritten by the generated plan", async () => {
  const app = await launch();
  await app.wait(100);
  await app.press("新建");

  await app.type("id:create-input", "每天早上十点，把深圳和杭州的汽油价格整理成一张表");

  // Switching to manual reveals the official picker controls, starting from
  // the default every-day 09:00 configuration.
  await app.press("id:schedule-mode-manual");
  await app.waitFor("id:schedule-manual");
  expect(app.texts()).toContain("每天 上午 9:00");
  expect(app.shows("id:schedule-mode-manual")).toBe(true);

  // Weekly on Monday and Wednesday at 14:05.
  await app.press("id:schedule-freq-weekly");
  await app.waitFor("id:schedule-weekday-picker");
  await app.press("id:schedule-weekday-wed");
  await app.press("id:schedule-hour-trigger");
  await app.press("14");
  await app.press("id:schedule-minute-trigger");
  await app.press("05");
  await app.waitUntil(() => app.texts().includes("每周一、三 14:05"));

  // Generating still asks the assistant for the plan body, but keeps the
  // manual trigger time instead of the description's 10:00.
  await app.press("id:create-submit");
  await app.waitFor("id:intent-expected-result");
  expect(app.texts()).toContain("每周一、三 14:05");
  expect(app.texts()).not.toContain("每天 上午 10:00");
  expect(app.texts()).toContain("① 一张两地油价对比表 ② 一句整体涨跌说明 ③ 数据更新时间");

  await app.press("id:confirm-create");
  await app.waitFor("id:task-list");
  expect(app.texts()).toContain("每周一、三 14:05");
  expect(app.texts()).not.toContain("每天 上午 10:00");
});

test("the manual time hour and minute selects update the preview", async () => {
  const app = await launch();
  await app.wait(100);
  await app.press("新建");

  await app.press("id:schedule-mode-manual");
  await app.waitFor("id:schedule-manual");
  expect(app.texts()).toContain("每天 上午 9:00");

  // Pick 14:05 from the compact hour and minute dropdowns.
  await app.press("id:schedule-hour-trigger");
  await app.press("14");
  await app.waitUntil(() => app.texts().includes("每天 下午 2:00"));

  await app.press("id:schedule-minute-trigger");
  await app.press("05");
  await app.waitUntil(() => app.texts().includes("每天 下午 2:05"));

  expect(app.shows("id:schedule-hour-select")).toBe(true);
  expect(app.shows("id:schedule-minute-select")).toBe(true);
  expect(app.shows("id:schedule-time-colon")).toBe(true);
  expect(app.shows("id:schedule-time-field")).toBe(false);
});

test("switching to manual after generating a plan prefills and updates the preview", async () => {
  const app = await launch();
  await app.wait(100);
  await app.press("新建");

  await app.type("id:create-input", "每天早上十点，把深圳和杭州的汽油价格整理成一张表");
  await app.press("id:create-submit");
  await app.waitFor("id:intent-expected-result");
  expect(app.texts()).toContain("每天 上午 10:00");

  // Switching after a plan exists prefills the manual time from its Crontab.
  await app.press("id:schedule-mode-manual");
  await app.waitFor("id:schedule-manual");
  await app.waitUntil(() => app.texts().includes("每天 上午 10:00"));
  expect(app.texts()).toContain("10");
  expect(app.texts()).toContain("00");

  // Adjusting frequency and time updates both the picker preview and the
  // fixed footer preview.
  await app.press("id:schedule-freq-weekdays");
  await app.press("id:schedule-hour-trigger");
  await app.press("15");
  await app.press("id:schedule-minute-trigger");
  await app.press("05");
  await app.waitUntil(() => app.texts().includes("工作日 15:05"));
  expect(app.shows("id:intent-schedule")).toBe(true);
  expect(app.texts().filter((text) => text === "工作日 15:05").length).toBeGreaterThanOrEqual(2);

  await app.press("id:confirm-create");
  await app.waitFor("id:task-list");
  expect(app.texts()).toContain("工作日 15:05");
  expect(app.texts()).not.toContain("每天 上午 10:00");
});

test("keeps the draft and the running plan across tab switches", async () => {
  const plan = holdPlan();
  const app = await launch(true, [], [], {
    clock: new Date(2026, 0, 5, 9, 30).getTime(),
    holdIntent: plan,
  });
  await app.wait(100);
  await app.press("新建");

  const document = "每天早上十点，把深圳和杭州的汽油价格整理成一张表";
  await app.type("id:create-input", document);
  await app.press("id:create-submit");

  // The assistant is still thinking: the action waits, busy.
  expect(app.enabled("id:create-submit")).toBe(false);
  expect(app.accessibility("id:create-submit")?.busy).toBe(true);

  // Browsing the task board keeps the work visible with a quiet dot.
  await app.press("任务");
  expect(app.shows("id:task-list")).toBe(true);
  expect(app.shows("id:nav-create-busy-dot")).toBe(true);

  // Back on New, the document and the busy state are exactly as left.
  await app.press("新建");
  expect(app.value("id:create-input")).toBe(document);
  expect(app.enabled("id:create-submit")).toBe(false);
  expect(app.accessibility("id:create-submit")?.busy).toBe(true);

  // The answer arrives while Settings shows. Settings hides the Header (and
  // with it the busy dot), but the plan keeps generating in the background.
  await app.press("id:nav-settings-btn");
  await app.waitFor("id:settings-view");
  expect(app.shows("id:create-view")).toBe(false);
  expect(app.shows("id:nav-create-busy-dot")).toBe(false);
  plan.release();
  await app.wait(100);

  // Settings was opened from New, so its back control returns to New with
  // the draft and the freshly generated plan intact.
  await app.press("id:settings-back");
  await app.waitUntil(() => !app.shows("id:settings-view"));
  expect(app.shows("id:create-view")).toBe(true);
  expect(app.value("id:create-input")).toBe(document);
  await app.waitFor("id:intent-expected-result");
  expect(app.shows("id:intent-expected-result")).toBe(true);
  expect(app.texts()).toContain("① 一张两地油价对比表 ② 一句整体涨跌说明 ③ 数据更新时间");
  expect(app.shows("id:confirm-create")).toBe(true);
  expect(app.enabled("id:confirm-create")).toBe(true);
  expect(app.shows("id:nav-create-busy-dot")).toBe(false);
});


test("closing the window keeps the app in the Dock, and a reopen brings it back", async () => {
  const app = await launch();
  await app.wait(100);

  // The traffic lights close the window, but the process stays alive so the
  // scheduler keeps running routines in the background.
  await app.window("main").pressClose();
  await app.waitUntil(() => app.window("main").state() === null);
  expect(app.quit()).toBe(false);
  expect(app.windowIds()).not.toContain("main");

  // Clicking the Dock icon asks the app to show itself again: the main window
  // opens afresh with the board back in place.
  await app.reopen();
  await app.waitFor("id:app-root");
  expect(app.window("main").state()).not.toBeNull();
  expect(app.windowIds()).toContain("main");
  expect(app.texts()).toContain("如期");
  expect(app.quit()).toBe(false);
});

test("turning hideOnClose off makes closing the window quit the app", async () => {
  const app = await launch(true, [], [], { hideOnClose: false });
  await app.wait(100);

  await app.window("main").pressClose();
  await app.waitUntil(() => app.quit());

  expect(app.quit()).toBe(true);
  expect(app.window("main").state()).toBeNull();
});

test("the latest-run row is one pill and a never-run task shows the waiting label", async () => {
  const now = new Date(2026, 0, 5, 10, 0, 0).getTime();
  const runAt = new Date(2026, 0, 5, 9, 30, 0).getTime();
  const app = await launch(
    true,
    [
      sampleTask({ lastRunAt: runAt, lastStatus: "success" }),
      sampleTask({
        id: "task-wait",
        title: "等待中的任务",
        lastRunAt: null,
        lastStatus: null,
      }),
    ],
    [],
    { clock: now },
  );
  await app.wait(100);

  const latest = app.layout("id:task-latest-run-task-oil");
  const pill = app.layout("id:task-latest-run-pill-task-oil");
  const time = app.layout("id:task-latest-run-pill-task-oil >> text:今天 09:30");
  if (latest === null || pill === null || time === null) {
    throw new Error("the latest-run row did not lay out its single pill");
  }
  expect(pill.x).toBeGreaterThanOrEqual(latest.x);
  expect(pill.x + pill.width).toBeLessThanOrEqual(latest.x + latest.width + 1);
  expect(time.x).toBeGreaterThanOrEqual(pill.x);
  expect(app.shows("id:task-latest-run-task-oil >> text:最近一次")).toBe(false);
  expect(app.shows("id:task-latest-run-task-oil >> text:已完成")).toBe(false);
  expect(app.shows("id:task-latest-run-pill-task-wait")).toBe(true);
  expect(
    app.viewStyle("id:task-latest-run-pill-task-wait")?.backgroundColor,
  ).toBe("#ffffff14");
  expect(
    app.spanStyle("id:task-latest-run-pill-task-wait >> text:等待执行")?.color,
  ).toBe("#a1a1aaff");
  expect(app.accessibility("id:task-latest-run-pill-task-wait")?.label).toBe(
    "等待执行",
  );
  expect(app.shows("id:task-latest-done-icon-task-wait")).toBe(false);
  expect(app.shows("id:task-latest-error-icon-task-wait")).toBe(false);
  expect(app.texts()).toContain("等待执行");
});

test("the create preview quietly lists auto-split steps only when there are at least two", async () => {
  const steps = [
    { title: "收集当日油价", instruction: "读取深圳和杭州今天的 92、95、98 号汽油价格。" },
    { title: "对比并整理成表", instruction: "把两地价格并列成一张表，并写一句整体涨跌说明。" },
  ];
  const app = await launch(true, [], [], { draft: { steps } });
  await app.wait(100);
  await app.press("新建");
  await app.type("id:create-input", "每天早上十点，把深圳和杭州的汽油价格整理成一张表");
  await app.press("id:create-submit");
  await app.waitFor("id:intent-expected-result");

  expect(app.shows("id:create-plan-steps")).toBe(true);
  expect(app.texts()).toContain("将分 2 步依次完成");
  expect(app.texts()).toContain("收集当日油价");
  expect(app.texts()).toContain("对比并整理成表");

  // Confirming keeps the steps on the created routine and in the inline
  // settings panel's plan preview.
  await app.press("id:confirm-create");
  await app.waitFor("id:task-list");
  await app.press("id:task-card-task-1");
  await app.waitFor("id:task-detail");
  await app.press("id:detail-tab-settings");
  await app.waitFor("id:task-settings-panel");
  expect(app.shows("id:edit-plan-steps")).toBe(true);
  expect(app.texts()).toContain("将分 2 步依次完成");

  const single = await launch(true, []);
  await single.wait(100);
  await single.press("新建");
  await single.type("id:create-input", "每天早上十点，把深圳和杭州的汽油价格整理成一张表");
  await single.press("id:create-submit");
  await single.waitFor("id:intent-expected-result");
  expect(single.shows("id:create-plan-steps")).toBe(false);
});

test("a running multi-step run shows its active step live", async () => {
  const base = new Date(2026, 0, 5, 9, 30).getTime();
  const steps = [
    {
      id: "step-a",
      runId: "run-live",
      stepIndex: 0,
      title: "收集油价",
      status: "success",
      startedAt: base - 12_000,
      finishedAt: base - 6_000,
      durationMs: 6_000,
      outputText: "已收集到两地当日油价。",
    },
    {
      id: "step-b",
      runId: "run-live",
      stepIndex: 1,
      title: "整理表格",
      status: "running",
      startedAt: base - 5_000,
      finishedAt: null,
      durationMs: null,
      outputText: null,
    },
  ];
  const task = sampleTask({
    lastStatus: "running",
    steps: [
      { title: "收集油价", instruction: "读取两地当日油价。" },
      { title: "整理表格", instruction: "把价格整理成一张表。" },
    ],
  });
  const running = sampleRun({
    id: "run-live",
    status: "running",
    startedAt: base - 12_000,
    finishedAt: null,
    durationMs: null,
    steps,
  });
  const app = await launch(true, [task], [running], { clock: base });
  await app.wait(100);
  await app.press("id:task-card-task-oil");
  await app.waitFor("id:task-detail");
  await app.waitUntil(() => app.texts().includes("第 2/2 步 · 整理表格"));

  expect(app.shows("id:result-running")).toBe(true);
  expect(app.shows("id:result-running-elapsed")).toBe(true);
  expect(app.shows("id:result-running-step")).toBe(true);
  expect(app.texts()).toContain("收集油价");
  expect(app.texts()).toContain("整理表格");
});

test("a finished multi-step run keeps its step outputs behind a quiet toggle", async () => {
  const steps = [
    {
      id: "step-a",
      runId: "run-oil-1",
      stepIndex: 0,
      title: "收集油价",
      status: "success",
      startedAt: 1_000,
      finishedAt: 4_000,
      durationMs: 3_000,
      outputText: "已收集到两地当日油价。",
    },
    {
      id: "step-b",
      runId: "run-oil-1",
      stepIndex: 1,
      title: "整理成表",
      status: "success",
      startedAt: 5_000,
      finishedAt: 12_000,
      durationMs: 7_000,
      outputText: "最终整理完成。",
    },
  ];
  const task = sampleTask({
    steps: [
      { title: "收集油价", instruction: "读取两地当日油价。" },
      { title: "整理成表", instruction: "把价格整理成一张表。" },
    ],
  });
  const app = await launch(true, [task], [sampleRun({ steps })]);
  await app.wait(100);
  await app.press("id:task-card-task-oil");
  await app.waitFor("id:task-detail");
  await app.waitUntil(() => app.texts().includes("7.51"));

  expect(app.shows("id:run-steps-toggle")).toBe(true);
  expect(app.shows("id:run-steps-panel")).toBe(false);
  expect(app.texts()).toContain("查看分步过程（2 步）");

  await app.press("id:run-steps-toggle");
  await app.waitFor("id:run-steps-panel");
  expect(app.texts()).toContain("收起分步过程");
  expect(app.texts()).toContain("收集油价");
  expect(app.texts()).toContain("整理成表");
  expect(app.texts()).toContain("已收集到两地当日油价。");
  expect(app.texts()).toContain("最终整理完成。");

  await app.press("id:run-steps-toggle");
  await app.waitUntil(() => !app.shows("id:run-steps-panel"));
});

test("a failed multi-step run offers the same step details", async () => {
  const steps = [
    {
      id: "step-a",
      runId: "run-fail-1",
      stepIndex: 0,
      title: "收集油价",
      status: "success",
      startedAt: 1_000,
      finishedAt: 4_000,
      durationMs: 3_000,
      outputText: "已收集到两地当日油价。",
    },
    {
      id: "step-b",
      runId: "run-fail-1",
      stepIndex: 1,
      title: "整理成表",
      status: "failed",
      startedAt: 5_000,
      finishedAt: 6_000,
      durationMs: 1_000,
      outputText: "数据来源暂时不稳定。",
    },
  ];
  const task = sampleTask({
    steps: [
      { title: "收集油价", instruction: "读取两地当日油价。" },
      { title: "整理成表", instruction: "把价格整理成一张表。" },
    ],
  });
  const app = await launch(true, [task], [failedRun({ steps })]);
  await app.wait(100);
  await app.press("id:task-card-task-oil");
  await app.waitFor("id:task-detail");
  await app.waitFor("id:result-retry");

  expect(app.shows("id:run-steps-toggle")).toBe(true);
  expect(app.shows("id:run-steps-panel")).toBe(false);
  await app.press("id:run-steps-toggle");
  await app.waitFor("id:run-steps-panel");
  expect(app.texts()).toContain("已收集到两地当日油价。");
  expect(app.texts()).toContain("数据来源暂时不稳定。");
  expect(app.texts()).toContain("未能完成");
});



test("creates, validates, edits and deletes a Discord Webhook channel in Settings", async () => {
  const app = await launch(true, [], [], { channels: [] });
  await app.wait(100);
  await app.press("id:nav-settings-btn");
  await app.waitFor("id:settings-view");
  await app.scroll("id:settings-scroll", 900);
  await app.wait(20);

  expect(app.texts()).toContain("通知渠道");
  expect(app.texts()).toContain(
    "还没有通知渠道。添加 Discord Webhook 或 Discord Bot，任务完成后就能把结果推送出去。",
  );
  expect(app.shows("id:notification-empty")).toBe(true);

  await app.press("id:notification-add-button");
  await app.waitFor("id:notification-channel-dialog");
  expect(app.texts()).toContain("添加通知渠道");
  expect(app.texts()).toContain("频道设置 → 整合 → Webhooks");
  expect(app.texts()).toContain("Discord Webhook");
  expect(app.texts()).toContain("Discord Bot");

  // Sensitive inputs default to masked; the eye toggles visibility and the
  // state resets when the provider switches.
  expect(app.accessibility("id:notification-webhook-url-input")?.description).toBe("已隐藏");
  expect(app.accessibility("id:notification-secret-toggle")?.label).toBe("显示密钥");
  await app.press("id:notification-secret-toggle");
  await app.waitUntil(
    () => app.accessibility("id:notification-webhook-url-input")?.description === "已显示",
  );
  expect(app.accessibility("id:notification-secret-toggle")?.label).toBe("隐藏密钥");
  await app.press("id:notification-kind-bot");
  await app.waitFor("id:notification-bot-token-input");
  expect(app.accessibility("id:notification-bot-token-input")?.description).toBe("已隐藏");
  await app.press("id:notification-kind-webhook");
  await app.waitFor("id:notification-webhook-url-input");
  expect(app.accessibility("id:notification-webhook-url-input")?.description).toBe("已隐藏");
  await app.press("id:notification-secret-toggle");
  await app.waitUntil(
    () => app.accessibility("id:notification-webhook-url-input")?.description === "已显示",
  );
  await app.press("id:notification-secret-toggle");
  await app.waitUntil(
    () => app.accessibility("id:notification-webhook-url-input")?.description === "已隐藏",
  );

  // Validation stays inline and keeps the dialog open.
  await app.press("id:notification-save");
  await app.waitFor("id:notification-dialog-notice");
  expect(app.texts()).toContain("请填写渠道名称");

  await app.type("id:notification-name-input", "团队提醒");
  await app.type("id:notification-webhook-url-input", "not-a-url");
  await app.press("id:notification-save");
  await app.waitUntil(() =>
    app.texts().includes("请填写以 https://discord.com/api/webhooks/ 开头的 Webhook URL"),
  );

  await app.clear("id:notification-webhook-url-input");
  await app.type(
    "id:notification-webhook-url-input",
    "https://discord.com/api/webhooks/123/supersecret",
  );
  await app.type("id:notification-thread-id-input", "999");
  await app.press("id:notification-save");
  await app.waitUntil(() => !app.shows("id:notification-channel-dialog"));
  await app.waitUntil(() => app.texts().includes("已保存通知渠道「团队提醒」"));

  expect(app.shows("id:notification-channel-channel-1")).toBe(true);
  expect(app.texts()).toContain("团队提醒");
  expect(app.texts()).toContain("Discord Webhook");
  expect(app.texts()).toContain("密钥 …secret · 默认线程 999");

  // Editing prefills the saved secret in masked mode; the eye reveals it.
  await app.press("id:notification-edit-channel-1");
  await app.waitFor("id:notification-channel-dialog");
  expect(app.texts()).toContain("编辑通知渠道");
  expect(app.value("id:notification-name-input")).toBe("团队提醒");
  await app.waitUntil(
    () =>
      app.value("id:notification-webhook-url-input") ===
      "https://discord.com/api/webhooks/123/supersecret",
  );
  expect(app.accessibility("id:notification-webhook-url-input")?.description).toBe("已隐藏");
  expect(app.texts().join(" ")).not.toContain("已保存密钥");
  expect(app.texts().join(" ")).not.toContain("留空即可保留");
  await app.press("id:notification-secret-toggle");
  await app.waitUntil(
    () => app.accessibility("id:notification-webhook-url-input")?.description === "已显示",
  );
  expect(app.value("id:notification-webhook-url-input")).toBe(
    "https://discord.com/api/webhooks/123/supersecret",
  );
  await app.press("id:notification-secret-toggle");
  await app.waitUntil(
    () => app.accessibility("id:notification-webhook-url-input")?.description === "已隐藏",
  );

  // Modifying the prefilled URL to an invalid value is caught while editing.
  await app.clear("id:notification-webhook-url-input");
  await app.type("id:notification-webhook-url-input", "not-a-url");
  await app.press("id:notification-save");
  await app.waitUntil(() =>
    app.texts().includes("请填写以 https://discord.com/api/webhooks/ 开头的 Webhook URL"),
  );
  await app.clear("id:notification-webhook-url-input");
  await app.type(
    "id:notification-webhook-url-input",
    "https://discord.com/api/webhooks/123/supersecret",
  );

  await app.clear("id:notification-name-input");
  await app.type("id:notification-name-input", "团队提醒 2");
  await app.clear("id:notification-thread-id-input");
  await app.type("id:notification-thread-id-input", "888");
  await app.press("id:notification-save");
  await app.waitUntil(() => !app.shows("id:notification-channel-dialog"));
  await app.waitUntil(() => app.texts().includes("已保存通知渠道「团队提醒 2」"));
  expect(app.texts()).toContain("团队提醒 2");
  expect(app.texts()).toContain("密钥 …secret · 默认线程 888");

  await app.press("id:notification-test-channel-1");
  await app.waitUntil(() => app.texts().includes("测试通知已发送，请到 Discord 查看"));

  // Delete asks inline first and can be cancelled; confirming removes the row.
  await app.press("id:notification-delete-channel-1");
  await app.waitFor("id:notification-delete-confirm-channel-1");
  expect(app.texts()).toContain("确定要删除「团队提醒 2」吗？");
  await app.press("id:notification-delete-cancel-channel-1");
  await app.waitUntil(() => !app.shows("id:notification-delete-confirm-channel-1"));
  expect(app.texts()).toContain("团队提醒 2");

  await app.press("id:notification-delete-channel-1");
  await app.waitFor("id:notification-delete-confirm-channel-1");
  await app.press("id:notification-delete-confirm-action-channel-1");
  await app.waitUntil(() => app.texts().includes("已删除通知渠道「团队提醒 2」"));
  await app.waitUntil(() => app.shows("id:notification-empty"));
  expect(app.shows("id:notification-channel-channel-1")).toBe(false);
});

test("creates, validates, edits and deletes a Discord Bot channel in Settings", async () => {
  const app = await launch(true, [], [], { channels: [] });
  await app.wait(100);
  await app.press("id:nav-settings-btn");
  await app.waitFor("id:settings-view");
  await app.scroll("id:settings-scroll", 900);
  await app.press("id:notification-add-button");
  await app.waitFor("id:notification-channel-dialog");

  await app.press("id:notification-kind-bot");
  await app.waitFor("id:notification-bot-token-input");
  expect(app.texts()).toContain("Discord 开发者后台 → Bot → Token");
  expect(app.shows("text:选填，右键频道复制 ID")).toBe(true);
  expect(app.accessibility("id:notification-bot-token-input")?.description).toBe("已隐藏");
  expect(app.accessibility("id:notification-secret-toggle")?.label).toBe("显示密钥");
  await app.press("id:notification-secret-toggle");
  await app.waitUntil(
    () => app.accessibility("id:notification-bot-token-input")?.description === "已显示",
  );
  expect(app.accessibility("id:notification-secret-toggle")?.label).toBe("隐藏密钥");
  await app.press("id:notification-secret-toggle");
  await app.waitUntil(
    () => app.accessibility("id:notification-bot-token-input")?.description === "已隐藏",
  );

  await app.type("id:notification-name-input", "机器人通知");
  await app.press("id:notification-save");
  await app.waitUntil(() => app.texts().includes("请填写 Bot Token"));

  await app.type("id:notification-bot-token-input", "supersecrettoken");
  await app.type("id:notification-default-channel-id-input", "chan-a");
  await app.press("id:notification-save");
  await app.waitUntil(() => app.texts().includes("频道 ID 只能包含数字"));

  await app.clear("id:notification-default-channel-id-input");
  await app.type("id:notification-default-channel-id-input", "123456");
  await app.press("id:notification-save");
  await app.waitUntil(() => !app.shows("id:notification-channel-dialog"));
  await app.waitUntil(() => app.texts().includes("已保存通知渠道「机器人通知」"));

  expect(app.shows("id:notification-channel-channel-1")).toBe(true);
  expect(app.texts()).toContain("Discord Bot");
  expect(app.texts()).toContain("密钥 …ttoken · 默认频道 123456");

  await app.press("id:notification-edit-channel-1");
  await app.waitFor("id:notification-channel-dialog");
  await app.waitUntil(() => app.value("id:notification-bot-token-input") === "supersecrettoken");
  expect(app.accessibility("id:notification-bot-token-input")?.description).toBe("已隐藏");
  expect(app.value("id:notification-default-channel-id-input")).toBe("123456");
  expect(app.texts().join(" ")).not.toContain("已保存密钥");

  await app.clear("id:notification-default-channel-id-input");
  await app.type("id:notification-default-channel-id-input", "654321");
  await app.press("id:notification-save");
  await app.waitUntil(() => !app.shows("id:notification-channel-dialog"));
  await app.waitUntil(() => app.texts().includes("已保存通知渠道「机器人通知」"));
  expect(app.texts()).toContain("密钥 …ttoken · 默认频道 654321");

  await app.press("id:notification-delete-channel-1");
  await app.waitFor("id:notification-delete-confirm-channel-1");
  await app.press("id:notification-delete-confirm-action-channel-1");
  await app.waitUntil(() => app.texts().includes("已删除通知渠道「机器人通知」"));
  await app.waitUntil(() => app.shows("id:notification-empty"));
});

test("binds notification channels directly from the detail settings tab and tunes their rules", async () => {
  const app = await launch(true, [sampleTask()], [sampleRun()], {
    channels: [sampleWebhookChannel(), sampleBotChannel()],
  });
  await app.wait(100);

  await app.press("id:task-card-task-oil");
  await app.waitFor("id:task-detail");
  await app.press("id:detail-tab-settings");
  await app.waitFor("id:task-settings-panel");
  await app.scroll("id:detail-scroll", 900);
  await app.waitFor("id:task-notification-channels");

  // Every available channel is listed, not only the ones already bound.
  const texts = app.texts();
  expect(texts).toContain("完成后通知");
  expect(texts).toContain("团队提醒");
  expect(texts).toContain("机器人通知");
  expect(texts).toContain("Discord Webhook");
  expect(texts).toContain("Discord Bot");
  const webhookSwitch = app.accessibility("id:task-notification-switch-channel-webhook");
  const botSwitch = app.accessibility("id:task-notification-switch-channel-bot");
  expect(webhookSwitch?.checked).toBe("false");
  expect(webhookSwitch?.disabled).toBe(false);
  expect(botSwitch?.checked).toBe("false");

  // Switching a channel on binds it without leaving the settings tab, and
  // its trigger and target controls expand directly below the row.
  await app.press("id:task-notification-switch-channel-webhook");
  await app.waitUntil(() => app.texts().includes("已更新完成通知设置"));
  await app.waitUntil(
    () =>
      app.accessibility("id:task-notification-switch-channel-webhook")?.checked === "true",
  );
  await app.waitFor("id:task-notification-trigger-channel-webhook-always");
  expect(
    app.accessibility("id:task-notification-trigger-channel-webhook-always")?.selected,
  ).toBe(true);

  await app.press("id:task-notification-switch-channel-bot");
  await app.waitUntil(
    () =>
      app.accessibility("id:task-notification-switch-channel-bot")?.checked === "true",
  );

  // Trigger condition persists immediately.
  await app.press("id:task-notification-trigger-channel-webhook-failed");
  await app.waitUntil(
    () =>
      app.accessibility("id:task-notification-trigger-channel-webhook-failed")?.selected ===
      true,
  );

  // Invalid overrides explain themselves; a numeric one saves after a beat.
  await app.type("id:task-notification-target-channel-webhook", "abc");
  await app.waitFor("id:task-notification-target-error-channel-webhook");
  expect(app.texts()).toContain("ID 只能包含数字");

  await app.clear("id:task-notification-target-channel-webhook");
  await app.type("id:task-notification-target-channel-webhook", "777");
  await app.wait(350);
  await app.waitUntil(
    () => app.value("id:task-notification-target-channel-webhook") === "777",
  );

  // The bot channel keeps its own target label.
  await app.waitFor("id:task-notification-target-channel-bot");
  expect(app.texts()).toContain("频道 ID（可选）");
  await app.type("id:task-notification-target-channel-bot", "555");
  await app.wait(350);

  // Leaving and reopening the settings tab shows the stored bindings again.
  await app.press("id:detail-tab-runs");
  await app.waitFor("id:result-card");
  await app.press("id:detail-tab-settings");
  await app.waitFor("id:task-settings-panel");
  await app.scroll("id:detail-scroll", 900);
  await app.waitFor("id:task-notification-target-channel-webhook");
  expect(app.value("id:task-notification-target-channel-webhook")).toBe("777");
  expect(
    app.accessibility("id:task-notification-trigger-channel-webhook-failed")?.selected,
  ).toBe(true);
  expect(app.value("id:task-notification-target-channel-bot")).toBe("555");
});

test("a channel turned off in Settings cannot be enabled from the task settings tab", async () => {
  const app = await launch(true, [sampleTask()], [sampleRun()], {
    channels: [sampleWebhookChannel({ enabled: false }), sampleBotChannel()],
  });
  await app.wait(100);
  await app.press("id:task-card-task-oil");
  await app.waitFor("id:task-detail");
  await app.press("id:detail-tab-settings");
  await app.waitFor("id:task-settings-panel");
  await app.scroll("id:detail-scroll", 900);
  await app.waitFor("id:task-notification-channel-channel-webhook");
  expect(app.texts()).toContain("Discord Webhook · 已在设置中停用");
  expect(
    app.accessibility("id:task-notification-switch-channel-webhook")?.disabled,
  ).toBe(true);
  expect(
    app.accessibility("id:task-notification-switch-channel-webhook")?.checked,
  ).toBe("false");

  // A live channel beside it still switches on normally.
  await app.press("id:task-notification-switch-channel-bot");
  await app.waitUntil(() => app.texts().includes("已更新完成通知设置"));
  await app.waitUntil(
    () =>
      app.accessibility("id:task-notification-switch-channel-bot")?.checked === "true",
  );
});

test("points to Settings from the detail settings tab when no notification channels exist", async () => {
  const app = await launch(true, [sampleTask()], [sampleRun()]);
  await app.wait(100);
  await app.press("id:task-card-task-oil");
  await app.waitFor("id:task-detail");
  await app.press("id:detail-tab-settings");
  await app.waitFor("id:task-settings-panel");
  await app.scroll("id:detail-scroll", 900);
  await app.waitFor("id:task-notifications-empty");
  expect(app.texts()).toContain("还没有可用的通知渠道，先在设置里添加一个。");

  await app.press("id:task-notifications-open-settings");
  await app.waitFor("id:settings-view");
  expect(app.shows("id:task-settings-panel")).toBe(false);
  expect(app.texts()).toContain("通知渠道");
});

test("creates, validates, auto-detects, edits and deletes a Telegram Bot channel in Settings", async () => {
  const app = await launch(true, [], [], { channels: [] });
  await app.wait(100);
  await app.press("id:nav-settings-btn");
  await app.waitFor("id:settings-view");
  await app.scroll("id:settings-scroll", 900);
  await app.press("id:notification-add-button");
  await app.waitFor("id:notification-channel-dialog");

  // The provider picker has a third Telegram segment.
  expect(app.shows("id:notification-kind-telegram")).toBe(true);
  await app.press("id:notification-kind-telegram");
  await app.waitFor("id:notification-telegram-bot-token-input");
  expect(app.texts()).toContain("私聊 @BotFather 发送 /newbot 获取");
  expect(app.texts()).toContain("找不到会话？先给机器人发送 /start");
  expect(app.texts().join(" ")).not.toContain(
    "先给机器人发送 /start，或把机器人拉进群组/频道并发送一条消息",
  );
  expect(app.texts()).not.toContain("可以直接自动获取，也可以手动填写 @channel 或数字 ID");
  expect(app.accessibility("id:notification-telegram-bot-token-input")?.description).toBe("已隐藏");
  expect(app.accessibility("id:notification-secret-toggle")?.label).toBe("显示密钥");
  await app.press("id:notification-secret-toggle");
  await app.waitUntil(
    () => app.accessibility("id:notification-telegram-bot-token-input")?.description === "已显示",
  );
  expect(app.accessibility("id:notification-secret-toggle")?.label).toBe("隐藏密钥");
  await app.press("id:notification-secret-toggle");
  await app.waitUntil(
    () => app.accessibility("id:notification-telegram-bot-token-input")?.description === "已隐藏",
  );

  await app.type("id:notification-name-input", "Telegram 提醒");
  await app.press("id:notification-save");
  await app.waitUntil(() =>
    app.texts().includes("请填写有效的 Telegram Bot Token（不能包含空格）"),
  );

  await app.type("id:notification-telegram-bot-token-input", "bad token");
  await app.press("id:notification-save");
  await app.waitUntil(() =>
    app.texts().includes("请填写有效的 Telegram Bot Token（不能包含空格）"),
  );

  await app.clear("id:notification-telegram-bot-token-input");
  await app.type("id:notification-telegram-bot-token-input", "123456:abcdef");
  await app.type("id:notification-telegram-chat-id-input", "chan-a");
  await app.press("id:notification-save");
  await app.waitUntil(() =>
    app.texts().includes("Chat ID 需为数字（可带负号）或以 @ 开头的用户名"),
  );

  // Auto-detect lists clickable chats; clicking one fills the Chat ID.
  await app.clear("id:notification-telegram-chat-id-input");
  await app.press("id:notification-detect-telegram-chats");
  await app.waitFor("id:notification-telegram-chat-candidates");
  expect(app.texts()).toContain("团队频道");
  expect(app.texts()).toContain("Ada Lovelace");
  await app.press("id:notification-telegram-chat-candidate--1001234567890");
  expect(app.value("id:notification-telegram-chat-id-input")).toBe("-1001234567890");
  await app.type("id:notification-telegram-thread-id-input", "42");
  await app.press("id:notification-save");
  await app.waitUntil(() => !app.shows("id:notification-channel-dialog"));
  await app.waitUntil(() => app.texts().includes("已保存通知渠道「Telegram 提醒」"));

  expect(app.shows("id:notification-channel-channel-1")).toBe(true);
  expect(app.texts()).toContain("Telegram Bot");
  expect(app.texts()).toContain("密钥 …abcdef · 会话 -1001234567890");

  // Editing prefills the masked token and still auto-detects without retyping it.
  await app.press("id:notification-edit-channel-1");
  await app.waitFor("id:notification-channel-dialog");
  await app.waitUntil(
    () => app.value("id:notification-telegram-bot-token-input") === "123456:abcdef",
  );
  expect(app.accessibility("id:notification-telegram-bot-token-input")?.description).toBe("已隐藏");
  expect(app.value("id:notification-telegram-chat-id-input")).toBe("-1001234567890");
  expect(app.texts().join(" ")).not.toContain("已保存密钥");

  // A whitespace token is rejected even while editing an existing channel.
  await app.clear("id:notification-telegram-bot-token-input");
  await app.type("id:notification-telegram-bot-token-input", "bad token");
  await app.press("id:notification-save");
  await app.waitUntil(() =>
    app.texts().includes("请填写有效的 Telegram Bot Token（不能包含空格）"),
  );
  await app.clear("id:notification-telegram-bot-token-input");
  await app.type("id:notification-telegram-bot-token-input", "123456:abcdef");

  await app.press("id:notification-detect-telegram-chats");
  await app.waitFor("id:notification-telegram-chat-candidates");
  await app.press("id:notification-telegram-chat-candidate-987654321");
  expect(app.value("id:notification-telegram-chat-id-input")).toBe("987654321");
  await app.clear("id:notification-telegram-chat-id-input");
  await app.type("id:notification-telegram-chat-id-input", "@my_channel");
  await app.clear("id:notification-telegram-thread-id-input");
  await app.press("id:notification-save");
  await app.waitUntil(() => !app.shows("id:notification-channel-dialog"));
  await app.waitUntil(() => app.texts().includes("已保存通知渠道「Telegram 提醒」"));
  expect(app.texts()).toContain("密钥 …abcdef · 会话 @my_channel");

  await app.press("id:notification-test-channel-1");
  await app.waitUntil(() => app.texts().includes("测试通知已发送，请到 Telegram 查看"));

  await app.press("id:notification-delete-channel-1");
  await app.waitFor("id:notification-delete-confirm-channel-1");
  await app.press("id:notification-delete-confirm-action-channel-1");
  await app.waitUntil(() => app.texts().includes("已删除通知渠道「Telegram 提醒」"));
  await app.waitUntil(() => app.shows("id:notification-empty"));
});

test("binds a Telegram Bot channel with signed numeric and @channel overrides in the settings tab", async () => {
  const app = await launch(true, [sampleTask()], [sampleRun()], {
    channels: [sampleTelegramChannel()],
  });
  await app.wait(100);
  await app.press("id:task-card-task-oil");
  await app.waitFor("id:task-detail");
  await app.press("id:detail-tab-settings");
  await app.waitFor("id:task-settings-panel");
  await app.scroll("id:detail-scroll", 900);
  await app.waitFor("id:task-notification-channels");
  expect(app.texts()).toContain("Telegram 提醒");
  expect(app.texts()).toContain("Telegram Bot");
  // The unbound channel is shown with its binding switch, off.
  expect(
    app.accessibility("id:task-notification-switch-channel-telegram")?.checked,
  ).toBe("false");
  await app.press("id:task-notification-switch-channel-telegram");
  await app.waitUntil(() => app.texts().includes("已更新完成通知设置"));
  await app.waitFor("id:task-notification-target-channel-telegram");
  expect(app.texts()).toContain("Chat ID（可选）");

  await app.type("id:task-notification-target-channel-telegram", "bad!");
  await app.waitFor("id:task-notification-target-error-channel-telegram");
  expect(app.texts()).toContain(
    "请输入数字 Chat ID（可带负号）或以 @ 开头的用户名",
  );

  await app.clear("id:task-notification-target-channel-telegram");
  await app.type("id:task-notification-target-channel-telegram", "-1001234567890");
  await app.wait(350);
  await app.waitUntil(
    () => app.value("id:task-notification-target-channel-telegram") === "-1001234567890",
  );

  await app.clear("id:task-notification-target-channel-telegram");
  await app.type("id:task-notification-target-channel-telegram", "@team_channel");
  await app.wait(350);

  // Leaving and reopening the settings tab shows the stored override again.
  await app.press("id:detail-tab-runs");
  await app.waitFor("id:result-card");
  await app.press("id:detail-tab-settings");
  await app.waitFor("id:task-settings-panel");
  await app.scroll("id:detail-scroll", 900);
  await app.waitFor("id:task-notification-target-channel-telegram");
  expect(app.value("id:task-notification-target-channel-telegram")).toBe("@team_channel");
});

const PACKAGED_SHELL = {
  version: "0.2.1",
  build: 11,
  nshVersion: "0.10.0",
  packages: false,
};

function availableUpdateInfo(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: "0.2.2",
    notes: "Bug fixes and polish",
    url: "https://github.com/KrabsWong/cadence/releases/tag/v0.2.2",
    canInstall: true,
    shell: false,
    ...overrides,
  };
}

test("packaged updates check on startup, auto-download, and Update Now restarts", async () => {
  let downloadCalls = 0;
  let installOnQuitCalls = 0;
  let installAndRestartCalls = 0;
  const app = await launch(true, [], [], {
    updater: {
      shellInfo: PACKAGED_SHELL,
      checkForUpdate: () => availableUpdateInfo(),
      downloadUpdate: () => {
        downloadCalls += 1;
      },
      installOnQuit: () => {
        installOnQuitCalls += 1;
      },
      installAndRestart: () => {
        installAndRestartCalls += 1;
      },
    },
  });
  await app.wait(100);

  // The quiet startup check found the update, downloaded it automatically and
  // armed install-on-quit before the user opened Settings.
  expect(downloadCalls).toBe(1);
  expect(installOnQuitCalls).toBe(1);
  await app.waitFor("id:update-ready-banner");
  await app.press("id:nav-settings-btn");
  await app.waitFor("id:settings-view");
  await app.waitUntil(() => app.texts().includes("v0.2.2 已准备就绪"));
  expect(app.shows("id:settings-update-section")).toBe(true);
  expect(app.texts()).toContain("退出应用时自动安装。");
  expect(app.shows("id:update-progress-bar")).toBe(false);
  expect(app.shows("id:update-restart-button")).toBe(true);
  expect(app.texts()).toContain("立即重启更新");

  // The floating glass pill sits in the bottom-right corner and offers Update Now.
  expect(app.viewStyle("id:update-ready-banner")?.backgroundColor).toBeUndefined();
  expect(app.viewStyle("id:update-ready-banner")?.cornerRadii?.every((r) => r === 999)).toBe(
    true,
  );
  expect(app.viewStyle("id:update-ready-banner")?.boxShadow?.[0]?.color).toBe("#00000048");
  expect(app.spanStyle("id:update-banner-action >> text:立即更新").color).toBe("#34c759ff");
  expect(app.shows("id:update-banner-dismiss")).toBe(true);
  const banner = app.layout("id:update-ready-banner");
  if (banner === null) throw new Error("the ready update banner did not lay out");
  expect(banner.x + banner.width).toBeLessThanOrEqual(528 - 16 + 1);
  expect(banner.y + banner.height).toBeLessThanOrEqual(740 - 16 + 1);

  await app.press("id:update-banner-action");
  await app.waitUntil(() => installAndRestartCalls === 1);
  await app.waitUntil(() => app.texts().includes("正在重启…"));
});

test("update progress bar moves from 0% to 42% to 100% in Settings then ready", async () => {
  const app = await open("./UpdateHarness.tsx", {
    platform: "macos",
    width: 528,
    height: 740,
    modules: {
      "nsh/updater": {
        shellInfo: PACKAGED_SHELL,
        checkForUpdate: () => null,
        downloadUpdate: () => undefined,
        installAndRestart: () => undefined,
        installOnQuit: () => undefined,
      },
    },
  });
  await app.wait(200);
  await app.press("id:harness-downloading-0");
  await app.waitFor("id:update-progress-bar");
  expect(app.texts()).toContain("正在下载 v0.2.2");
  expect(app.texts()).toContain("0% · 0.0 / 20.0 MB");
  expect(app.shows("id:update-cancel-button")).toBe(true);

  await app.press("id:harness-downloading-42");
  await app.waitUntil(() => app.texts().includes("42% · 8.4 / 20.0 MB"));

  await app.press("id:harness-downloading-100");
  await app.waitUntil(() => app.texts().includes("100% · 20.0 / 20.0 MB"));

  await app.press("id:harness-ready");
  await app.waitUntil(() => app.texts().includes("v0.2.2 已准备就绪"));
  expect(app.texts()).toContain("退出应用时自动安装。");
  expect(app.shows("id:update-progress-bar")).toBe(false);
  expect(app.shows("id:update-restart-button")).toBe(true);
  expect(app.texts()).toContain("立即重启更新");
  expect(app.shows("id:update-ready-banner")).toBe(true);
});

test("dismissing the green banner keeps Restart to Update in Settings", async () => {
  let installOnQuitCalls = 0;
  const app = await launch(true, [], [], {
    updater: {
      shellInfo: PACKAGED_SHELL,
      checkForUpdate: () => availableUpdateInfo(),
      downloadUpdate: () => undefined,
      installOnQuit: () => {
        installOnQuitCalls += 1;
      },
      installAndRestart: () => undefined,
    },
  });
  await app.wait(100);
  await app.waitFor("id:update-ready-banner");
  expect(installOnQuitCalls).toBe(1);

  await app.press("id:update-banner-dismiss");
  await app.waitUntil(() => !app.shows("id:update-ready-banner"));

  await app.press("id:nav-settings-btn");
  await app.waitFor("id:settings-view");
  await app.waitFor("id:update-restart-button");
  expect(app.shows("id:update-restart-button")).toBe(true);
  expect(app.texts()).toContain("立即重启更新");
  expect(app.shows("id:update-ready-banner")).toBe(false);
});

test("background download on Tasks shows the progress pill then the ready pill", async () => {
  const app = await open("./UpdateHarness.tsx", {
    platform: "macos",
    width: 528,
    height: 740,
    modules: {
      "nsh/updater": {
        shellInfo: PACKAGED_SHELL,
        checkForUpdate: () => null,
        downloadUpdate: () => undefined,
        installAndRestart: () => undefined,
        installOnQuit: () => undefined,
      },
    },
  });
  await app.wait(200);

  await app.press("id:harness-downloading-42");
  await app.waitFor("id:update-downloading-banner");
  expect(app.shows("id:update-ready-banner")).toBe(false);
  expect(app.texts()).toContain("正在下载 v0.2.2 · 42%");
  expect(app.shows("id:update-downloading-progress")).toBe(true);

  await app.press("id:harness-downloading-100");
  await app.waitUntil(() => app.texts().includes("正在下载 v0.2.2 · 100%"));

  await app.press("id:harness-ready");
  await app.waitFor("id:update-ready-banner");
  expect(app.shows("id:update-downloading-banner")).toBe(false);
  expect(app.texts()).toContain("立即更新");
});

test("manual downloads stop at available and update preference switches persist", async () => {
  const patches: Array<Record<string, unknown>> = [];
  let downloadCalls = 0;
  let installOnQuitCalls = 0;
  const app = await launch(true, [], [], {
    autoDownloadUpdates: false,
    installUpdatesOnQuit: true,
    onSettingsPatch: (patch) => patches.push(patch),
    updater: {
      shellInfo: PACKAGED_SHELL,
      checkForUpdate: () => availableUpdateInfo(),
      downloadUpdate: () => {
        downloadCalls += 1;
      },
      installOnQuit: () => {
        installOnQuitCalls += 1;
      },
      installAndRestart: () => undefined,
    },
  });
  await app.wait(100);

  await app.waitFor("id:update-available-banner");
  expect(downloadCalls).toBe(0);
  expect(app.texts()).toContain("发现新版本 v0.2.2");
  expect(app.texts()).toContain("下载更新");

  await app.press("id:nav-settings-btn");
  await app.waitFor("id:settings-view");
  await app.waitFor("id:update-download-button");
  expect(app.texts()).toContain("发现新版本 v0.2.2");
  expect(app.accessibility("id:settings-auto-download-switch")?.checked).toBe("false");
  expect(app.accessibility("id:settings-install-on-quit-switch")?.checked).toBe("true");

  await app.press("id:settings-auto-download-switch");
  await app.waitUntil(
    () => app.accessibility("id:settings-auto-download-switch")?.checked === "true",
  );
  await app.press("id:settings-install-on-quit-switch");
  await app.waitUntil(
    () => app.accessibility("id:settings-install-on-quit-switch")?.checked === "false",
  );
  expect(patches).toContainEqual({ autoDownloadUpdates: true });
  expect(patches).toContainEqual({ installUpdatesOnQuit: false });
  expect(downloadCalls).toBe(0);

  await app.press("id:update-download-button");
  await app.waitUntil(() => app.texts().includes("v0.2.2 已准备就绪"));
  expect(downloadCalls).toBe(1);
  expect(installOnQuitCalls).toBe(0);
  expect(app.texts()).toContain("重启应用以完成更新。");
  expect(app.shows("id:update-restart-button")).toBe(true);

  await app.press("id:settings-install-on-quit-switch");
  await app.waitUntil(() => app.texts().includes("退出应用时自动安装。"));
  expect(patches).toContainEqual({ installUpdatesOnQuit: true });
  expect(installOnQuitCalls).toBe(1);
});

test("checking for updates in dev mode shows the calm dev toast", async () => {
  const app = await launch();
  await app.wait(100);
  await app.press("id:nav-settings-btn");
  await app.waitFor("id:settings-view");
  await app.waitFor("id:update-check-button");
  await app.press("id:update-check-button");
  await app.waitUntil(() =>
    app.texts().includes("当前为本地开发运行，安装正式打包版本后支持自动更新"),
  );
});
