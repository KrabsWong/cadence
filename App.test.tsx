// `nsh test` runs this file headless. The machine's own OpenCode install
// must not decide what the UI test sees, so the `chrono-native` calls are
// replaced by a small stand-in that answers like the Rust core.
import { expect, open, test } from "nsh/test";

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

function launch(
  installed = true,
  seedTasks: Array<Record<string, unknown>> = [],
  seedRuns: Array<Record<string, unknown>> = [],
  options: { clock?: number; draft?: Record<string, unknown> } = {},
) {
  let stored: Record<string, unknown> = {
    locale: "zh-CN",
    theme: "dark",
    opencodeModel: "opencode-go/deepseek-v4.1-flash",
    browserBoostEnabled: true,
    hideOnClose: true,
    webhookGlobalEnabled: true,
    webhookPort: 19820,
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
    ...(options.draft ?? {}),
  };

  let createdTasks: Array<Record<string, unknown>> = [...seedTasks];
  let storedRuns: Array<Record<string, unknown>> = [...seedRuns];
  let manualRunSeq = 0;
  let pendingIntentResult: Record<string, unknown> | null = null;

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
          stored = { ...stored, ...(JSON.parse(patchJson) as Record<string, unknown>) };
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
          JSON.stringify({ changedTaskIds: [], runningTaskIds: [] }),
        "ChronoCore.parseIntent": (_userInput: string, _locale: string) =>
          JSON.stringify({ ok: true, draft, errorMessage: null }),
        "ChronoCore.startParseIntent": (_userInput: string, _locale: string) => {
          pendingIntentResult = { ok: true, draft, errorMessage: null };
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
            enabled: true,
            webhookEnabled: false,
            webhookToken: "token-1",
            webhookUrl: "http://127.0.0.1:19820/trigger/task-1",
            lastFiredMinute: null,
            lastStatus: null,
            lastRunAt: null,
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
  expect(texts).toContain("设置");
  expect(texts).toContain("已安排的任务");
  expect(texts).toContain("0 项");
  expect(texts).toContain("仅在应用打开时按时自动运行");
  expect(texts).toContain("+ 新建任务");
  expect(app.shows("id:task-empty-cta")).toBe(true);
  // The way in lives in the header, never under the list.
  expect(app.shows("id:task-quick-create")).toBe(true);
});

test("the header button opens the composer", async () => {
  const app = await launch();
  await app.wait(100);

  await app.press("id:task-quick-create");
  await app.wait(20);

  expect(app.shows("id:create-view")).toBe(true);
  expect(app.shows("id:task-list")).toBe(false);
  expect(app.texts()).toContain("下一步");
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
  expect(texts).toContain("已完成");
  expect(texts).toContain("1 项");
  expect(texts).toContain("下次执行");
  expect(texts).toContain("最近一次");
  expect(texts).toContain("暂无计划");
  expect(app.shows("id:task-empty")).toBe(false);
  expect(app.shows("id:task-card-task-oil")).toBe(true);
  expect(app.shows("id:task-run-task-oil")).toBe(true);

  // The internal rule is never shown, only the human sentence.
  expect(texts).not.toContain("0 10 * * *");
  expect(texts.join(" ")).not.toContain("* *");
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
  const next = new Date(2026, 0, 5, 9, 30).getTime();
  const app = await launch(true, [sampleTask({ nextRuns: [next] })]);
  await app.wait(100);

  expect(app.texts()).toContain("2026-01-05 09:30");
  expect(app.texts()).not.toContain("暂无计划");
});

test("a paused routine dims and says it is paused", async () => {
  const app = await launch(true, [sampleTask({ enabled: false })]);
  await app.wait(100);

  const texts = app.texts();
  expect(texts).toContain("已暂停");
  expect(texts).toContain("已完成");
  expect(texts).not.toContain("暂无计划");
});

test("runs a routine once from the board without opening it", async () => {
  const app = await launch(true, [sampleTask()], [sampleRun()]);
  await app.wait(100);

  await app.press("id:task-run-task-oil");
  await app.waitUntil(() => app.texts().includes("已开始执行，稍后就能看到结果"));

  // The press belongs to the run button: the board stays open.
  expect(app.shows("id:task-list")).toBe(true);
  expect(app.shows("id:task-detail")).toBe(false);
  expect(app.shows("id:task-card-task-oil")).toBe(true);
});

test("the card switch turns a routine on and off", async () => {
  const app = await launch(true, [sampleTask()]);
  await app.wait(100);
  expect(app.texts()).toContain("已完成");

  await app.press("id:task-switch-task-oil");
  await app.wait(20);

  // The press belongs to the switch: the board stays open, the badge and
  // the toast follow the new value.
  expect(app.shows("id:task-list")).toBe(true);
  expect(app.shows("id:task-detail")).toBe(false);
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

test("keeps the title on the first line and the history in the fixed toolbar", async () => {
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
  if (
    back === null ||
    title === null ||
    schedule === null ||
    history === null ||
    run === null
  ) {
    throw new Error("the detail header did not lay out");
  }

  // Row one: Back, then the title, with the natural-language time resting
  // on the same line at the far right.
  expect(title.x).toBeGreaterThan(back.x);
  expect(schedule.x).toBeGreaterThan(title.x);
  expect(Math.abs(schedule.y - title.y)).toBeLessThanOrEqual(4);
  expect(schedule.y).toBeLessThan(history.y);

  // Row two is the fixed toolbar: the history and the three actions share
  // one 28-point line, below the title.
  expect(history.y).toBeGreaterThan(title.y + title.height);
  expect(Math.abs(history.y - run.y)).toBeLessThanOrEqual(2);
  expect(app.shows("id:detail-toggle")).toBe(true);
  expect(app.shows("id:detail-more")).toBe(true);

  // The history is one line on the canvas, not a framed capsule.
  expect(app.viewStyle("id:history-bar")?.backgroundColor).toBeUndefined();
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
  if (history === null || run === null) {
    throw new Error("the detail toolbar did not lay out");
  }

  // The compact `1/12` keeps the history line clear of the actions, and the
  // last action stops inside the window's own padding.
  expect(history.x + history.width).toBeLessThanOrEqual(run.x + 1);
  expect(run.x + run.width).toBeLessThanOrEqual(528 - 22 + 1);
  expect(Math.abs(history.y - run.y)).toBeLessThanOrEqual(2);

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
  await app.waitUntil(() => app.texts().includes("已开始执行，稍后就能看到结果"));
  await app.waitUntil(() => app.texts().includes("1/2"));

  const texts = app.texts();
  expect(texts).toContain("手动运行");
  expect(texts).toContain("手动运行记录。");
  expect(app.shows("id:result-card")).toBe(true);
});

test("pauses and resumes a routine from the detail header", async () => {
  const app = await launch(true, [sampleTask()], [sampleRun()]);
  await app.wait(100);
  await app.press("id:task-card-task-oil");
  await app.waitFor("id:task-detail");
  expect(app.texts()).toContain("暂停");

  await app.press("id:detail-toggle");
  await app.waitUntil(() => app.texts().includes("已暂停「深圳与杭州每日油价查询」的自动执行"));
  expect(app.texts()).toContain("开启");

  await app.press("id:detail-toggle");
  await app.waitUntil(() => app.texts().includes("已开启「深圳与杭州每日油价查询」的自动执行"));
  expect(app.texts()).toContain("暂停");
});

test("the detail settings sheet restates the routine and its next runs", async () => {
  const first = new Date(2026, 0, 5, 9, 30).getTime();
  const second = new Date(2026, 0, 6, 9, 30).getTime();
  const third = new Date(2026, 0, 7, 9, 30).getTime();
  const app = await launch(true, [sampleTask({ nextRuns: [first, second, third] })], [sampleRun()]);
  await app.wait(100);
  await app.press("id:task-card-task-oil");
  await app.waitFor("id:task-detail");

  await app.press("id:detail-more");
  await app.waitFor("id:detail-webhook-switch");
  expect(app.shows("id:detail-settings-sheet")).toBe(true);

  const texts = app.texts();
  expect(texts).toContain("它在做什么");
  // The sheet restates both halves of the confirmed plan, never the internal
  // instruction handed to OpenCode.
  expect(texts).toContain("采集深圳、杭州两地当日最新的 92、95、98 号汽油价格，按油品标号逐行整理。");
  expect(texts).toContain("预期产出");
  expect(texts).toContain("① 一张两地油价对比表 ② 一句整体涨跌说明 ③ 数据更新时间");
  expect(texts).not.toContain("查询深圳与杭州当日油价并整理成表格");
  expect(texts).toContain("接下来 3 次触发");
  expect(texts).toContain("2026-01-05 09:30");
  expect(texts).toContain("2026-01-06 09:30");
  expect(texts).toContain("2026-01-07 09:30");

  // The sheet is capped: even this content keeps its footer and header
  // inside the window.
  const sheet = app.layout("id:detail-settings-sheet");
  if (sheet === null) throw new Error("the settings sheet did not lay out");
  expect(sheet.width).toBeLessThanOrEqual(340);
  expect(sheet.height).toBeLessThanOrEqual(460);
  expect(app.shows("id:detail-settings-close-bottom")).toBe(true);
  expect(app.shows("id:detail-delete")).toBe(true);
  expect(app.shows("id:detail-edit")).toBe(true);

  // `它在做什么` sits at the top of the scrolling middle, fully drawn:
  // never clipped and never pushed off by the scroll position.
  const whatItDoes = app.layout("text:它在做什么");
  const middle = app.layout("id:detail-settings-scroll");
  if (whatItDoes === null || middle === null) {
    throw new Error("the sheet's first section did not lay out");
  }
  expect(whatItDoes.clipped).toBe(false);
  expect(whatItDoes.y).toBeGreaterThanOrEqual(middle.y);
  expect(whatItDoes.y + whatItDoes.height).toBeLessThanOrEqual(middle.y + middle.height);

  // The expected result sits right below, inside the same scrolling middle,
  // fully readable and never pushing the footer out of the sheet.
  const expected = app.layout("text:① 一张两地油价对比表 ② 一句整体涨跌说明 ③ 数据更新时间");
  if (expected === null) {
    throw new Error("the sheet's expected result did not lay out");
  }
  expect(expected.clipped).toBe(false);
  expect(expected.y).toBeGreaterThanOrEqual(middle.y);
  expect(expected.y + expected.height).toBeLessThanOrEqual(middle.y + middle.height);

  await app.press("id:detail-settings-close");
  await app.waitUntil(() => !app.shows("id:detail-settings-sheet"));
});

test("the settings sheet never grows past the window with long words", async () => {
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

  await app.press("id:detail-more");
  await app.waitFor("id:detail-settings-scroll");

  // Both halves of the plan are in the sheet, and the internal prompt never
  // surfaces. The capped sheet keeps its header and its footer on screen.
  expect(app.texts().join(" ")).toContain("预期产出");
  expect(app.texts().join(" ")).not.toContain("note: 以下是内部执行指令");
  const sheet = app.layout("id:detail-settings-sheet");
  if (sheet === null) throw new Error("the settings sheet did not lay out");
  expect(sheet.width).toBeLessThanOrEqual(340);
  expect(sheet.height).toBeLessThanOrEqual(460);
  expect(app.shows("id:detail-settings-close")).toBe(true);
  expect(app.shows("id:detail-settings-close-bottom")).toBe(true);
  expect(app.shows("id:detail-delete")).toBe(true);

  // Even with a wall of words, the sheet opens at its top and the first
  // label is not clipped by the scrolling middle.
  const whatItDoes = app.layout("text:它在做什么");
  const middle = app.layout("id:detail-settings-scroll");
  if (whatItDoes === null || middle === null) {
    throw new Error("the sheet's first section did not lay out");
  }
  expect(whatItDoes.clipped).toBe(false);
  expect(whatItDoes.y).toBeGreaterThanOrEqual(middle.y);
  expect(whatItDoes.y + whatItDoes.height).toBeLessThanOrEqual(middle.y + middle.height);
});

test("a paused routine says so in its settings sheet", async () => {
  const next = new Date(2026, 0, 5, 9, 30).getTime();
  const app = await launch(true, [sampleTask({ enabled: false, nextRuns: [next] })], [sampleRun()]);
  await app.wait(100);
  await app.press("id:task-card-task-oil");
  await app.waitFor("id:task-detail");

  await app.press("id:detail-more");
  await app.waitFor("id:detail-webhook-switch");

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

  await app.press("id:detail-more");
  await app.waitFor("id:detail-webhook-switch");

  // The sheet names the trigger once and keeps the description to one line.
  const sheetTexts = app.texts();
  expect(sheetTexts).toContain("快捷链接触发");
  expect(sheetTexts).toContain("访问本地链接立即运行");
  expect(sheetTexts).not.toContain("外部快捷触发");
  expect(sheetTexts).not.toContain("通过快捷链接远程触发");

  await app.press("id:detail-webhook-switch");
  await app.waitUntil(() => app.texts().includes("已开启「深圳与杭州每日油价查询」的快捷链接"));

  const enabledTexts = app.texts();
  expect(enabledTexts).toContain("复制链接");
  expect(enabledTexts).toContain("重置链接");
  expect(enabledTexts).not.toContain("链接泄露时可更换，旧链接立即失效。");

  await app.press("id:detail-reset-link");
  await app.waitUntil(() => app.texts().includes("已生成新的快捷链接，旧链接不再有效"));
});

test("edits a routine's name and plan in place from the edit dialog", async () => {
  const app = await launch(true, [sampleTask()], [sampleRun()]);
  await app.wait(100);
  await app.press("id:task-card-task-oil");
  await app.waitFor("id:task-detail");

  await app.press("id:detail-more");
  await app.waitFor("id:detail-edit");
  await app.press("id:detail-edit");

  await app.waitFor("id:edit-task-dialog");
  // The settings sheet tucks itself away and the dialog starts from the
  // routine's own name and both halves of its plan, all directly editable.
  expect(app.shows("id:detail-settings-sheet")).toBe(false);
  expect(app.value("id:edit-title-input")).toBe("深圳与杭州每日油价查询");
  expect(app.value("id:edit-what-it-does-input")).toBe(
    "采集深圳、杭州两地当日最新的 92、95、98 号汽油价格，按油品标号逐行整理。",
  );
  expect(app.value("id:edit-expected-result-input")).toBe(
    "① 一张两地油价对比表 ② 一句整体涨跌说明 ③ 数据更新时间",
  );

  await app.clear("id:edit-title-input");
  await app.type("id:edit-title-input", "每日油价速览");
  await app.clear("id:edit-what-it-does-input");
  await app.type("id:edit-what-it-does-input", "只整理深圳当天的 95 号汽油价格");
  await app.clear("id:edit-expected-result-input");
  await app.type("id:edit-expected-result-input", "一行价格，加一句涨跌说明");
  await app.press("id:edit-save");
  await app.waitUntil(() => !app.shows("id:edit-task-dialog"));

  const texts = app.texts();
  expect(texts).toContain("已更新「每日油价速览」");
  expect(texts).toContain("每日油价速览");
  expect(app.shows("id:task-detail")).toBe(true);

  // The rewritten plan reaches the detail sheet after saving.
  await app.press("id:detail-more");
  await app.waitFor("id:detail-settings-sheet");
  expect(app.texts()).toContain("只整理深圳当天的 95 号汽油价格");
  expect(app.texts()).toContain("一行价格，加一句涨跌说明");
});

test("re-understands an edit in one sentence and saves it", async () => {
  const app = await launch(true, [sampleTask()], [sampleRun()]);
  await app.wait(100);
  await app.press("id:task-card-task-oil");
  await app.waitFor("id:task-detail");

  await app.press("id:detail-more");
  await app.waitFor("id:detail-edit");
  await app.press("id:detail-edit");
  await app.waitFor("id:edit-task-dialog");

  await app.type("id:edit-feedback-input", "改成每天下午三点");
  await app.press("id:edit-refine-button");
  await app.waitUntil(
    () => app.value("id:edit-title-input") === "深圳与杭州每日油价查询（已调整）",
  );

  // The editable fields follow the re-understood plan before anything is saved.
  const refined = app.texts();
  expect(refined).toContain("每天 下午 3:00");
  expect(app.value("id:edit-what-it-does-input")).toBe(
    "只保留 95 号汽油的当日价格（改成每天下午三点）",
  );
  expect(app.value("id:edit-expected-result-input")).toBe(
    "① 仅含 95 号汽油的两地价格表 ② 一句涨跌说明",
  );

  await app.press("id:edit-save");
  await app.waitUntil(() => !app.shows("id:edit-task-dialog"));

  const texts = app.texts();
  expect(texts).toContain("已更新「深圳与杭州每日油价查询（已调整）」");
  expect(texts).toContain("深圳与杭州每日油价查询（已调整）");
  expect(texts).toContain("每天 下午 3:00");
});

test("deletes a routine after a confirmation", async () => {
  const app = await launch(true, [sampleTask()], [sampleRun()]);
  await app.wait(100);
  await app.press("id:task-card-task-oil");
  await app.waitFor("id:task-detail");

  await app.press("id:detail-more");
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

test("blocks the sections until OpenCode is found", async () => {
  const app = await launch(false);
  await app.wait(100);
  const texts = app.texts();
  expect(texts).toContain("需要先安装 OpenCode 才能开始");
  expect(texts).not.toContain("设置");
  expect(app.shows("id:recheck-button")).toBe(true);
});

test("opens the settings view", async () => {
  const app = await launch();
  await app.press("设置");
  const texts = app.texts();
  expect(texts).toContain("界面语言");
  expect(texts).toContain("默认模型");
  expect(texts).toContain("关闭窗口时留在顶部菜单栏");
});

test("opens the About dialog from the settings row", async () => {
  const app = await launch();
  await app.wait(100);
  await app.press("设置");

  expect(app.shows("id:settings-about-row")).toBe(true);
  await app.press("id:settings-about-row");
  await app.waitFor("id:about-dialog");

  const texts = app.texts();
  expect(texts).toContain("如期");
  expect(texts).toContain("Cadence");
  expect(texts).toContain("v0.0.1");
  expect(texts).toContain("依赖的开源项目");
  expect(texts).toContain("原生桌面应用框架");
  expect(texts).toContain("本地智能理解与执行引擎");
  expect(texts).toContain("本地轻量数据存储");
  expect(texts).toContain("本地定时规则与时间计算");
  expect(texts).toContain("本地快捷链接触发服务");
  expect(texts).toContain("可选协作的浏览器增强");
});

test("closes the About dialog with its button or Escape", async () => {
  const app = await launch();
  await app.wait(100);
  await app.press("设置");

  await app.press("id:settings-about-row");
  await app.waitFor("id:about-dialog");
  await app.press("id:about-close");
  await app.waitUntil(() => !app.shows("id:about-dialog"));
  expect(app.shows("id:about-dialog")).toBe(false);

  await app.press("id:settings-about-row");
  await app.waitFor("id:about-dialog");
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:about-dialog"));
  expect(app.shows("id:about-dialog")).toBe(false);
});

test("switching the appearance repaints the window", async () => {
  const app = await launch();
  await app.press("设置");

  expect(app.viewStyle("app-root")?.backgroundColor).toBe("#151618ff");

  await app.press("浅色");
  expect(app.viewStyle("app-root")?.backgroundColor).toBe("#f6f5f1ff");

  await app.press("深色");
  expect(app.viewStyle("app-root")?.backgroundColor).toBe("#151618ff");
});

test("switching the language updates the interface", async () => {
  const app = await launch();
  await app.press("设置");

  // The language select shows the current choice; pressing it opens the list.
  await app.press("简体中文");
  await app.press("English");

  const texts = app.texts();
  expect(texts).toContain("Language");
  expect(texts).toContain("Appearance");
  expect(texts).toContain("Tasks");
  // The select's own trigger follows the stored choice too.
  expect(texts).toContain("English");
});

test("the two-step form creates a routine from a filled plan", async () => {
  const app = await launch();
  await app.wait(100);
  await app.press("新建");

  // Step one is three plain fields on the canvas, with one next action.
  expect(app.shows("id:create-step-form")).toBe(true);
  expect(app.shows("id:create-step-review")).toBe(false);
  expect(app.texts()).toContain("任务名称（可选）");
  expect(app.texts()).toContain("预期产出（可选）");
  expect(app.value("id:create-title-input")).toBe("");

  await app.type("id:create-title-input", "每日油价速览");
  await app.type("id:create-input", "每天早上十点，把深圳和杭州的汽油价格整理成一张表");
  await app.type("id:create-expected-input", "一张对比表，附一句涨跌说明");
  expect(app.value("id:create-input")).toContain("汽油");

  await app.press("id:create-submit");
  await app.waitFor("id:create-step-review");

  // Step two replaces the large inputs with the recognised, editable plan.
  expect(app.shows("id:create-step-form")).toBe(false);
  expect(app.texts()).toContain("每天 上午 10:00");
  expect(app.value("id:intent-title-input")).toBe("每日油价速览");
  expect(app.value("id:intent-what-it-does")).toContain("获取深圳、杭州两地当日最新油价");
  expect(app.value("id:intent-expected-result")).toContain("一张两地油价对比表");

  // The fields are edited in place, then the routine is created directly.
  await app.clear("id:intent-what-it-does");
  await app.type("id:intent-what-it-does", "只整理深圳当天的 95 号汽油价格");
  await app.clear("id:intent-expected-result");
  await app.type("id:intent-expected-result", "一行价格，加一句涨跌说明");
  await app.press("id:confirm-create");
  await app.waitFor("id:task-list");

  expect(app.texts()).toContain("已创建，到时候会自动完成");
  expect(app.texts()).toContain("每日油价速览");
  expect(app.shows("id:create-view")).toBe(false);

  // The edited plan reached the routine's own detail sheet.
  await app.press("id:task-card-task-1");
  await app.waitFor("id:task-detail");
  await app.press("id:detail-more");
  await app.waitFor("id:detail-settings-sheet");
  const sheet = app.texts();
  expect(sheet).toContain("只整理深圳当天的 95 号汽油价格");
  expect(sheet).toContain("一行价格，加一句涨跌说明");
});

test("step two can go back to the first step without losing the answers", async () => {
  const app = await launch();
  await app.wait(100);
  await app.press("新建");

  await app.type("id:create-title-input", "每日油价速览");
  await app.type("id:create-input", "每天早上十点，把深圳和杭州的汽油价格整理成一张表");
  await app.type("id:create-expected-input", "一张对比表，附一句涨跌说明");
  await app.press("id:create-submit");
  await app.waitFor("id:create-step-review");

  await app.press("id:create-back-step");
  await app.waitFor("id:create-step-form");

  // Back on step one, every answer is exactly where it was left.
  expect(app.shows("id:create-step-review")).toBe(false);
  expect(app.value("id:create-title-input")).toBe("每日油价速览");
  expect(app.value("id:create-input")).toContain("深圳和杭州的汽油价格");
  expect(app.value("id:create-expected-input")).toBe("一张对比表，附一句涨跌说明");

  // Continuing again returns to the same editable plan.
  await app.press("id:create-submit");
  await app.waitFor("id:create-step-review");
  expect(app.value("id:intent-title-input")).toBe("每日油价速览");
});

test("re-planning from step two recalculates the time and keeps the fields editable", async () => {
  const app = await launch();
  await app.wait(100);
  await app.press("新建");
  await app.type("id:create-input", "每个工作日九点半写美股简报");
  await app.press("id:create-submit");
  await app.waitFor("id:create-step-review");

  await app.type("id:refine-input", "换成下午三点");
  await app.press("id:refine-action");
  await app.waitUntil(() => app.texts().includes("每天 下午 3:00"));

  // The recalculated plan lands in the same editable fields, never a bubble.
  expect(app.value("id:intent-title-input")).toBe("深圳与杭州每日油价查询（已调整）");
  expect(app.value("id:intent-what-it-does")).toBe(
    "只保留 95 号汽油的当日价格（换成下午三点）",
  );
  expect(app.value("id:intent-expected-result")).toBe(
    "① 仅含 95 号汽油的两地价格表 ② 一句涨跌说明",
  );
  expect(app.shows("id:create-step-form")).toBe(false);
});
