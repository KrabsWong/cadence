/**
 * One routine's page: its latest result and the quiet way through its history.
 *
 * The page fills the canvas and splits itself in three: the fixed top bar
 * (`DetailTopBar`) with the title, the two-level tabs and the quick action,
 * then a full-width hairline, then the reading Scroll. On the runs tab the
 * history stepper sits just below the hairline, above the scrolling result,
 * left-aligned with the content; the settings tab skips the stepper and owns
 * the whole area below the hairline. The history is one quiet card — a dot,
 * the run's time, its position and a chevron that turns as the list opens; it
 * opens an official Popover with a vertical, scrollable list that scales to
 * hundreds of runs. The result area is a single card surface that renders the
 * three shapes the core stores (table, report, Markdown), and turns a running,
 * failed or interrupted run into one calm infoSoft/warnSoft block.
 *
 * The component body runs once; every changing value is read inside JSX so
 * each binding follows the store on its own.
 */

import { Scroll, Text, View, computed, effect, signal, untracked } from "nsh";
import type { TextStyle, ViewStyle } from "nsh";
import {
  Button,
  Popover,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TextView,
} from "nsh/base";
import type { TextViewMenuItem, TextViewStyles } from "nsh/base";
import { t } from "nsh/i18n";
import * as api from "../api/chrono";
import type { TaskRunDetail, TaskRunSummary } from "../api/chrono";
import {
  detailKeepRefreshTick,
  detailRefreshTick,
  detailTab,
  palette,
  refreshTasks,
  requestDetailRefresh,
  runningTaskIds,
  selectedTaskId,
  settings,
  showToast,
  tasks,
} from "../state/appStore";
import { lineHeights, radii, typography } from "../theme/tokens";
import DetailTopBar from "./DetailTopBar";
import { historyChevronStrokeStyle, historyChevronStyle } from "./historyChevron";
import { createPageEnterMotion } from "./pageMotion";
import TaskSettingsPanel from "./TaskSettingsPanel";

/* ------------------------------------------------------------------ */
/* Shapes read from the stored result                                  */
/* ------------------------------------------------------------------ */

type HistoryFilter = "all" | "failed";

interface TablePayload {
  columns: string[];
  rows: string[][];
  note?: string;
}

interface ReportKpi {
  label: string;
  value: string;
  trend?: string;
}

interface ReportSection {
  heading: string;
  body: string;
}

interface ReportPayload {
  kpis: ReportKpi[];
  sections: ReportSection[];
  note?: string;
}

/** How many history rows one look loads. */
const HISTORY_LIMIT = 50;

/** Right-click menu of rendered result text: copy the selection, or act on a
 *  link under the pointer. */
const RESULT_CONTEXT_MENU: TextViewMenuItem[] = [
  { id: "copy" },
  { id: "openLink" },
  { id: "copyLink" },
];

const MONTHS_EN = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/* ------------------------------------------------------------------ */
/* Result payloads                                                     */
/* ------------------------------------------------------------------ */

function tableFromPayload(payload: string | null): TablePayload | null {
  if (payload === null) return null;
  try {
    const value = JSON.parse(payload) as unknown;
    if (typeof value !== "object" || value === null) return null;
    const record = value as Record<string, unknown>;
    const columns = Array.isArray(record.columns)
      ? record.columns.filter((column): column is string => typeof column === "string")
      : [];
    if (columns.length === 0) return null;
    const rawRows = Array.isArray(record.rows) ? record.rows : [];
    const rows = rawRows.map((row) =>
      Array.isArray(row)
        ? row.map((cell) => (typeof cell === "string" ? cell : String(cell ?? "")))
        : [],
    );
    const note = typeof record.note === "string" ? record.note : undefined;
    return { columns, rows, note };
  } catch {
    return null;
  }
}

function reportFromPayload(payload: string | null): ReportPayload | null {
  if (payload === null) return null;
  try {
    const value = JSON.parse(payload) as unknown;
    if (typeof value !== "object" || value === null) return null;
    const record = value as Record<string, unknown>;

    const kpis: ReportKpi[] = [];
    if (Array.isArray(record.kpis)) {
      for (const entry of record.kpis) {
        if (typeof entry !== "object" || entry === null) continue;
        const item = entry as Record<string, unknown>;
        const label = typeof item.label === "string" ? item.label : "";
        const valueText =
          typeof item.value === "string"
            ? item.value
            : typeof item.value === "number"
              ? String(item.value)
              : "";
        if (label.length === 0 && valueText.length === 0) continue;
        const trend =
          typeof item.trend === "string"
            ? item.trend
            : typeof item.delta === "string"
              ? item.delta
              : undefined;
        kpis.push({ label, value: valueText, trend });
      }
    }

    const sections: ReportSection[] = [];
    if (Array.isArray(record.sections)) {
      for (const entry of record.sections) {
        if (typeof entry !== "object" || entry === null) continue;
        const item = entry as Record<string, unknown>;
        const heading = typeof item.heading === "string" ? item.heading : "";
        const body = entryBody(item);
        if (heading.length === 0 && body.length === 0) continue;
        sections.push({ heading, body });
      }
    }

    if (kpis.length === 0 && sections.length === 0) return null;
    const note = typeof record.note === "string" ? record.note : undefined;
    return { kpis, sections, note };
  } catch {
    return null;
  }
}

/** The prose of a report section under either spelling. */
function entryBody(item: Record<string, unknown>): string {
  if (typeof item.body === "string") return item.body;
  if (typeof item.text === "string") return item.text;
  return "";
}

/* ------------------------------------------------------------------ */
/* Reading a headline number as a problem                              */
/* ------------------------------------------------------------------ */

/** Words that, in a KPI's label or delta, name a failure the number counts. */
const KPI_ISSUE_WORDS = ["失败", "错误", "异常", "退出码", "fail", "error", "exit"];

/** Whether `text` names a failure or an error, in either of the app's
 *  languages and in any case. */
function kpiMentionsIssue(text?: string): boolean {
  if (text === undefined) return false;
  const normalized = text.trim().toLowerCase();
  if (normalized.length === 0) return false;
  return KPI_ISSUE_WORDS.some((word) => normalized.includes(word));
}

/** `0`, `0%`, `0.00` and `0 次` all read as zero; text with no number does not. */
function kpiValueIsZero(value: string): boolean {
  const numbers = value.match(/\d+(?:[.,]\d+)?/g);
  if (numbers === null) return false;
  return numbers.every((part) => Number(part.replace(",", ".")) === 0);
}

/**
 * A headline number that counts failures is a warning as soon as its value is
 * not zero, or as soon as its delta itself says the failure is the change
 * (`+3 处失败`). A quiet `0` stays quiet, and a number that names nothing bad
 * — `参数错误` included — is never painted as a success.
 */
function kpiIsAlarming(kpi: ReportKpi): boolean {
  if (!kpiMentionsIssue(kpi.label) && !kpiMentionsIssue(kpi.trend)) return false;
  return !kpiValueIsZero(kpi.value) || kpiMentionsIssue(kpi.trend);
}

/** Whether the report the page shows carries such a number, so the history
 *  bar's state dot can warn instead of glowing green. */
function reportIsAlarming(run: TaskRunDetail | null): boolean {
  if (run === null || run.resultType !== "report") return false;
  const report = reportFromPayload(run.resultPayload);
  if (report === null) return false;
  return report.kpis.some((kpi) => kpiIsAlarming(kpi));
}

/* ------------------------------------------------------------------ */
/* Keeping headings apart from the prose around them                   */
/* ------------------------------------------------------------------ */

/** A fence that opens or closes a code block; its lines are never touched. */
const FENCE_LINE = /^\s{0,3}(?:```|~~~)/;

/** A Markdown heading of any level (`### 标题`). */
const MARKDOWN_HEADING = /^\s{0,3}#{1,6}\s+\S/;

/** A line that is nothing but bold text (`**【二、核心指标】**`, `**Summary**`). */
const BOLD_HEADING = /^\s{0,3}(?:\*\*([^*]+)\*\*|__([^_]+)__)\s*[:：.。!！?？]*\s*$/;

/** A line that is nothing but a bracketed title (`【二、核心指标】`). */
const BRACKET_HEADING = /^\s{0,3}【[^】]*】\s*[:：]?\s*$/;

/** A line that opens with a full-width bracket, even with prose after it. */
const BRACKET_START = /^\s{0,3}【/;

/** Whether a line reads as a heading of its own, not as running prose. */
function looksLikeHeading(line: string): boolean {
  if (line.trim().length === 0) return false;
  if (FENCE_LINE.test(line)) return false;
  return (
    MARKDOWN_HEADING.test(line) ||
    BOLD_HEADING.test(line) ||
    BRACKET_START.test(line)
  );
}

/** The line as a real Markdown heading, so the text view gives it room above;
 *  a heading written that way already stays as it is. */
function headingLineOf(line: string): string | null {
  if (MARKDOWN_HEADING.test(line)) return line.trimEnd();
  const trimmed = line.trim();

  if (BRACKET_HEADING.test(trimmed)) return `### ${trimmed}`;

  const bold = BOLD_HEADING.exec(trimmed);
  if (bold !== null) {
    const content = (bold[1] ?? bold[2] ?? "").trim();
    if (content.length > 0) return `### ${content}`;
  }
  return null;
}

/**
 * Markdown only starts a new block at a blank line, so a heading written right
 * under the line before it (`…完成。\n【二、核心指标】`) would be folded into the
 * same paragraph and sit at 0 points from the line above. This gives every
 * heading-like line a blank line before and after it, while code blocks stay
 * byte for byte as they were written.
 */
function withHeadingBreathing(source: string): string {
  const text = source.replace(/\r\n?/g, "\n");
  if (text.trim().length === 0) return "";
  const lines = text.split("\n");
  const output: string[] = [];
  let inFence = false;

  for (const line of lines) {
    if (FENCE_LINE.test(line)) {
      if (inFence) {
        output.push(line.trimEnd());
        inFence = false;
      } else {
        pushBlankLine(output);
        output.push(line.trimEnd());
        inFence = true;
      }
      continue;
    }
    if (inFence) {
      output.push(line);
      continue;
    }
    if (looksLikeHeading(line)) {
      pushBlankLine(output);
      output.push(headingLineOf(line) ?? line.trimEnd());
      output.push("");
      continue;
    }
    output.push(line);
  }

  return withoutBlankEdges(output).join("\n");
}

/** Drops the empty lines around the document, but keeps each line's own
 *  indentation (a list or an indented code block starts where it was). */
function withoutBlankEdges(lines: string[]): string[] {
  let start = 0;
  let end = lines.length;
  while (start < end && lines[start].trim().length === 0) start += 1;
  while (end > start && lines[end - 1].trim().length === 0) end -= 1;
  return lines.slice(start, end);
}

/** Adds one empty line, unless the output already ends with one. */
function pushBlankLine(output: string[]): void {
  if (output.length === 0) return;
  if (output[output.length - 1].trim().length === 0) return;
  output.push("");
}

/* ------------------------------------------------------------------ */
/* Reading runs                                                        */
/* ------------------------------------------------------------------ */

function runIsIssue(run: TaskRunSummary): boolean {
  return (
    run.status === "failed" ||
    run.status === "interrupted" ||
    run.resultType === "error"
  );
}

function statusLabel(status: string): string {
  if (status === "success") return t("resultSuccess");
  if (status === "running") return t("resultRunning");
  if (status === "interrupted") return t("resultInterrupted");
  return t("resultFailed");
}

function dotColor(status: string): string {
  if (status === "success") return palette().accent;
  if (status === "running") return palette().infoText;
  if (status === "failed" || status === "interrupted") return "#D97777";
  return palette().textTertiary;
}

/** The state dot on the history bar: a failure the report itself counts turns
 *  it amber, so a run whose headline number is bad never glows green. */
function historyDotColor(run: TaskRunSummary | null, alarming: boolean): string {
  if (alarming) return palette().warnText;
  if (run === null) return palette().textTertiary;
  return dotColor(run.status);
}

/** The quiet text tone of a run's state word in the history list. */
function statusTone(status: string): string {
  if (status === "success") return palette().accentText;
  if (status === "running") return palette().infoText;
  if (status === "failed" || status === "interrupted") return "#D97777";
  return palette().textTertiary;
}

function triggerLabel(trigger: string): string {
  if (trigger === "manual") return t("triggerManual");
  if (trigger === "webhook") return t("triggerWebhook");
  return t("triggerScheduled");
}

/** One recorded step's plain-language state. */
function stepStatusLabel(status: string): string {
  if (status === "success") return t("stepStatusDone");
  if (status === "running") return t("stepStatusRunning");
  if (status === "interrupted") return t("stepStatusInterrupted");
  return t("stepStatusFailed");
}

/** A quiet glyph for a step's state. */
function stepStatusGlyph(status: string): string {
  if (status === "success") return "✓";
  if (status === "running") return "•";
  if (status === "interrupted") return "–";
  return "✕";
}

function stepStatusTone(status: string): string {
  if (status === "success") return palette().accentText;
  if (status === "running") return palette().infoText;
  if (status === "failed" || status === "interrupted") return "#D97777";
  return palette().textTertiary;
}

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

/** A run's elapsed time while it goes: `mm:ss`, or `h:mm:ss` past an hour. */
function formatElapsed(ms: number): string {
  const total = Math.floor(Math.max(0, ms) / 1000);
  const seconds = total % 60;
  const minutes = Math.floor(total / 60) % 60;
  const hours = Math.floor(total / 3600);
  if (hours > 0) return `${hours}:${pad2(minutes)}:${pad2(seconds)}`;
  return `${pad2(minutes)}:${pad2(seconds)}`;
}

/** A step's own duration in plain words. */
function formatStepDuration(ms: number): string {
  if (ms < 1000) return t("durationInstant");
  const total = Math.round(ms / 1000);
  if (total < 60) return t("durationSeconds", { seconds: total });
  return t("durationMinutes", {
    minutes: Math.floor(total / 60),
    seconds: total % 60,
  });
}

/** The start of `ms`'s day, in the machine's own time zone. */
function dayStart(ms: number): number {
  const date = new Date(ms);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/** A run's moment in the user's words: today, yesterday, or a date. */
function formatRunTime(ms: number): string {
  const date = new Date(ms);
  const now = Date.now();
  const time = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  const days = Math.round((dayStart(now) - dayStart(ms)) / 86_400_000);
  if (days === 0) return t("timeToday", { time });
  if (days === 1) return t("timeYesterday", { time });

  const english = settings()?.locale === "en";
  const month = english ? MONTHS_EN[date.getMonth()] : String(date.getMonth() + 1);
  if (date.getFullYear() !== new Date(now).getFullYear()) {
    return t("dateYearMonthDay", {
      year: date.getFullYear(),
      month,
      day: date.getDate(),
      time,
    });
  }
  return t("dateMonthDay", { month, day: date.getDate(), time });
}

/* ------------------------------------------------------------------ */
/* The page                                                            */
/* ------------------------------------------------------------------ */

export default function TaskDetailView() {
  const enterMotion = createPageEnterMotion();
  const runs = signal<TaskRunSummary[]>([]);
  const total = signal(0);
  const activeIndex = signal(0);
  const detail = signal<TaskRunDetail | null>(null);
  const filter = signal<HistoryFilter>("all");
  const loading = signal(true);
  const detailLoading = signal(false);
  const historyOpen = signal(false);

  const activeRun = computed<TaskRunSummary | null>(() => runs()[activeIndex()] ?? null);
  const plannedStepCount = computed(() => {
    const id = selectedTaskId();
    if (id === null) return 0;
    return tasks().find((task) => task.id === id)?.steps?.length ?? 0;
  });

  let runsSeq = 0;
  let detailSeq = 0;
  let loadedTaskId: string | null = null;
  let lastTaskStamp: string | null = null;
  let seenRefreshTick = detailRefreshTick();
  let seenKeepRefreshTick = detailKeepRefreshTick();

  function currentId(): string {
    return selectedTaskId() ?? "";
  }

  async function loadDetail(runId: string | null): Promise<void> {
    const seq = ++detailSeq;
    if (runId === null) {
      detail.set(null);
      detailLoading.set(false);
      return;
    }
    detailLoading.set(true);
    try {
      const result = await api.getRunDetail(runId);
      if (seq !== detailSeq) return;
      detail.set(result.ok ? result.run : null);
    } catch {
      if (seq === detailSeq) detail.set(null);
    } finally {
      if (seq === detailSeq) detailLoading.set(false);
    }
  }

  async function loadRuns(id: string, mode: "first" | "keep"): Promise<void> {
    const seq = ++runsSeq;
    loading.set(true);
    try {
      const result = await api.listTaskRuns(id, "all", HISTORY_LIMIT, 0);
      if (seq !== runsSeq) return;
      if (!result.ok) return;

      runs.set(result.runs);
      total.set(result.total);

      const preferred =
        mode === "keep"
          ? untracked(() => detail()?.id ?? runs()[activeIndex()]?.id ?? null)
          : null;
      let index = preferred === null ? 0 : result.runs.findIndex((run) => run.id === preferred);
      if (index < 0) index = 0;
      activeIndex.set(index);
      const nextId = result.runs[index]?.id ?? null;
      const shownId = untracked(() => detail()?.id ?? null);
      if (mode === "first" || shownId !== nextId) detail.set(null);
      await loadDetail(nextId);
    } catch {
      // Keep what the page already shows; the next look tries again.
    } finally {
      if (seq === runsSeq) loading.set(false);
    }
  }

  function selectRun(index: number): void {
    if (index < 0 || index >= runs().length) return;
    activeIndex.set(index);
    historyOpen.set(false);
    detail.set(null);
    void loadDetail(runs()[index]?.id ?? null);
  }

  function stepRun(delta: number): void {
    selectRun(activeIndex() + delta);
  }

  // The first look at a task, and every background change afterwards: a new
  // run surfaces first, while a finished one stays where the user is reading.
  // A manual run from the top bar bumps `detailRefreshTick` so the newest run
  // is shown.
  effect(() => {
    const refreshTick = detailRefreshTick();
    const keepTick = detailKeepRefreshTick();
    const id = selectedTaskId();
    const allTasks = tasks();
    if (id === null) return;

    const task = allTasks.find((entry) => entry.id === id);
    const stamp = `${task?.lastRunAt ?? ""}|${task?.lastStatus ?? ""}`;
    const wantsNewest = refreshTick !== seenRefreshTick;
    const wantsKeepRefresh = keepTick !== seenKeepRefreshTick;
    seenRefreshTick = refreshTick;
    seenKeepRefreshTick = keepTick;

    if (loadedTaskId !== id) {
      loadedTaskId = id;
      lastTaskStamp = stamp;
      runs.set([]);
      total.set(0);
      activeIndex.set(0);
      detail.set(null);
      filter.set("all");
      historyOpen.set(false);
      void loadRuns(id, "first");
      return;
    }

    if (lastTaskStamp === null) {
      lastTaskStamp = stamp;
      return;
    }
    if (stamp === lastTaskStamp && !wantsNewest && !wantsKeepRefresh) return;

    lastTaskStamp = stamp;
    void loadRuns(id, wantsNewest ? "first" : "keep");
  });

  return (
    <View testID="task-detail" style={{ flex: 1, ...enterMotion.style }}>
      {/* The fixed top bar: title, two-level tabs and quick action. It is
          the page's own first row, never inside the reading Scroll. */}
      <DetailTopBar />

      {/* The scroll edge between the fixed bar and the result, full width. */}
      <View
        testID="detail-divider"
        style={{ height: 1, flexShrink: 0, backgroundColor: palette().divider }}
      />

      {/* On the runs tab the history stepper opens the reading area, aligned
          with the content's left edge and sitting above the result. */}
      <If when={detailTab() === "runs"}>
        <View testID="detail-history-area" style={historyAreaStyle()}>
          <HistoryBar
            runs={runs()}
            total={total()}
            activeIndex={activeIndex()}
            activeRun={activeRun()}
            filter={filter()}
            open={historyOpen()}
            alarming={reportIsAlarming(detail())}
            onStep={stepRun}
            onSelect={selectRun}
            onFilter={(next) => filter.set(next)}
            onOpenChange={(open) => historyOpen.set(open)}
          />
        </View>
      </If>

      {/* The reading area: on the runs tab only the result scrolls, starting 12
          points under the hairline; the settings tab owns its own scroll and
          sticky action bar, so it sits directly under the top bar. */}
      <If when={detailTab() === "runs"}>
        <Scroll
          testID="detail-scroll"
          style={{ flex: 1 }}
          contentStyle={{ paddingHorizontal: 22, paddingTop: 12, paddingBottom: 28 }}
          scrollbar={false}
        >
          <ResultCard
            loading={loading()}
            detailLoading={detailLoading()}
            runCount={runs().length}
            detail={detail()}
            totalPlannedSteps={plannedStepCount()}
          />
        </Scroll>
      </If>
      <If when={detailTab() === "settings"}>
        <TaskSettingsPanel />
      </If>
    </View>
  );
}

/* ------------------------------------------------------------------ */
/* Compact history bar                                                 */
/* ------------------------------------------------------------------ */

function HistoryBar(props: {
  runs: TaskRunSummary[];
  total: number;
  activeIndex: number;
  activeRun: TaskRunSummary | null;
  filter: HistoryFilter;
  open: boolean;
  alarming: boolean;
  onStep: (delta: number) => void;
  onSelect: (index: number) => void;
  onFilter: (filter: HistoryFilter) => void;
  onOpenChange: (open: boolean) => void;
}) {
  const hasRuns = () => props.runs.length > 0;
  const newest = () => props.activeIndex <= 0;
  const oldest = () => props.activeIndex >= props.runs.length - 1;

  return (
    <View testID="history-bar" style={historyBarStyle()}>
      <Popover
        placement="bottom"
        align="start"
        offset={8}
        open={props.open}
        onOpenChange={(event) => props.onOpenChange(event.open)}
        popupStyle={historyPopupStyle()}
        trigger={
          <View
            testID="history-trigger"
            role="button"
            accessibilityLabel={t("historyOpenHint")}
            accessibilityState={{ expanded: props.open }}
            style={historyTriggerStyle(props.open)}
            hoverStyle={{ backgroundColor: palette().secondaryButtonHover }}
          >
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
                minWidth: 0,
                flex: 1,
              }}
            >
              <View
                testID="history-dot"
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: 4,
                  flexShrink: 0,
                  backgroundColor: historyDotColor(props.activeRun, props.alarming),
                }}
              />
              <Text style={historyTriggerLabelStyle()}>
                {props.activeRun === null
                  ? t("historyEmpty")
                  : formatRunTime(props.activeRun.startedAt)}
              </Text>
              <Text style={historyTriggerCountStyle()}>
                {props.activeRun === null
                  ? ""
                  : t("historyRunCount", {
                      index: props.activeIndex + 1,
                      total: props.total > 0 ? props.total : props.runs.length,
                    })}
              </Text>
            </View>
            {/* The chevron turns around its own middle: the box is square and
                centers the glyph, so the open state points up in place. */}
            <View
              testID="history-trigger-arrow"
              style={historyChevronStyle(props.open)}
            >
              <View
                testID="history-trigger-arrow-glyph"
                style={historyChevronStrokeStyle(palette().textSecondary)}
              />
            </View>
          </View>
        }
      >
        <HistoryPanel
          runs={props.runs}
          total={props.total}
          filter={props.filter}
          activeIndex={props.activeIndex}
          onFilter={props.onFilter}
          onSelect={props.onSelect}
        />
      </Popover>
    </View>
  );
}

function HistoryPanel(props: {
  runs: TaskRunSummary[];
  total: number;
  filter: HistoryFilter;
  activeIndex: number;
  onFilter: (filter: HistoryFilter) => void;
  onSelect: (index: number) => void;
}) {
  const entries = () =>
    props.runs
      .map((run, index) => ({ run, index }))
      .filter((entry) => props.filter !== "failed" || runIsIssue(entry.run));

  return (
    <View>
      <View style={historyPanelHeadStyle()}>
        <Text style={historyPanelSummaryStyle()}>
          {t("historyTitle", { total: props.total > 0 ? props.total : props.runs.length })}
        </Text>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
          <FilterButton
            testID="history-filter-all"
            label={t("historyFilterAll")}
            selected={props.filter === "all"}
            onPress={() => props.onFilter("all")}
          />
          <FilterButton
            testID="history-filter-issues"
            label={t("historyFilterIssues")}
            selected={props.filter === "failed"}
            onPress={() => props.onFilter("failed")}
          />
        </View>
      </View>

      <Scroll testID="history-list" style={{ maxHeight: 280 }} contentStyle={{ padding: 6, gap: 2 }} scrollbar={false}>
        <If when={props.runs.length === 0}>
          <View style={historyBlankStyle()}>
            <Text style={historyBlankTextStyle()}>{t("historyEmpty")}</Text>
          </View>
        </If>

        <If when={props.runs.length > 0 && entries().length === 0}>
          <View style={historyBlankStyle()}>
            <Text style={historyBlankTextStyle()}>{t("historyNoIssues")}</Text>
          </View>
        </If>

        <Each of={entries()} key={(entry) => entry.run.id}>
          {(entry) => (
            <Button
              testID={`history-row-${entry().run.id}`}
              accessibilityLabel={formatRunTime(entry().run.startedAt)}
              onPress={() => props.onSelect(entry().index)}
              style={historyRowStyle(entry().index === props.activeIndex)}
              hoverStyle={{ backgroundColor: palette().well }}
            >
              <View style={historyRowMainStyle()}>
                <Text style={historyRowTimeStyle()}>
                  {formatRunTime(entry().run.startedAt)}
                </Text>
                <Text style={historyRowSourceStyle()}>
                  {triggerLabel(entry().run.triggerType)}
                </Text>
              </View>
              <View style={historyRowRightStyle()}>
                <Text style={historyRowStatusStyle(entry().run.status)}>
                  {statusLabel(entry().run.status)}
                </Text>
                <If when={entry().index === props.activeIndex}>
                  <Text style={historyRowMarkStyle()}>✓</Text>
                </If>
              </View>
            </Button>
          )}
        </Each>
      </Scroll>

      <If when={props.total > props.runs.length}>
        <Text style={historyRecentStyle()}>
          {t("historyRecentOnly", { count: props.runs.length })}
        </Text>
      </If>
    </View>
  );
}

function FilterButton(props: {
  testID: string;
  label: string;
  selected: boolean;
  onPress: () => void;
}) {
  return (
    <Button
      testID={props.testID}
      accessibilityLabel={props.label}
      selected={props.selected}
      onPress={props.onPress}
      style={filterButtonStyle()}
      selectedStyle={{ backgroundColor: palette().well }}
      hoverStyle={{ backgroundColor: palette().well }}
    >
      <Text
        style={{
          fontSize: typography.caption,
          lineHeight: lineHeights.caption,
          fontWeight: props.selected ? 550 : 400,
          color: props.selected ? palette().textPrimary : palette().textTertiary,
        }}
      >
        {props.label}
      </Text>
    </Button>
  );
}

/* ------------------------------------------------------------------ */
/* Result card                                                         */
/* ------------------------------------------------------------------ */

function ResultCard(props: {
  loading: boolean;
  detailLoading: boolean;
  runCount: number;
  detail: TaskRunDetail | null;
  totalPlannedSteps: number;
}) {
  return (
    <View testID="result-card" style={resultCardStyle()}>
      <If when={props.loading && props.runCount === 0}>
        <Text style={quietTextStyle()}>{t("resultLoading")}</Text>
      </If>

      <If when={!props.loading && props.runCount === 0}>
        <EmptyResult />
      </If>

      <If when={props.runCount > 0}>
        <View style={{ gap: 14 }}>
          <If when={props.detail}>
            {(run) => (
              <View style={{ gap: 14 }}>
                <If when={run().status === "running"}>
                  <RunningBody
                    run={run()}
                    totalPlannedSteps={props.totalPlannedSteps}
                  />
                </If>
                <If when={run().status !== "running" && runIsIssue(run())}>
                  <RetryBody run={run()} />
                </If>
                <If when={run().status !== "running" && !runIsIssue(run())}>
                  <ResultBody run={run()} />
                </If>
              </View>
            )}
          </If>

          <If when={props.detail === null}>
            <Text style={quietTextStyle()}>
              {props.detailLoading ? t("resultLoading") : t("resultErrorNoDetail")}
            </Text>
          </If>
        </View>
      </If>
    </View>
  );
}

function EmptyResult() {
  return (
    <View testID="result-empty" style={{ alignItems: "center", paddingVertical: 12, gap: 6 }}>
      <Text
        style={{
          fontSize: typography.base,
          lineHeight: lineHeights.base,
          fontWeight: 550,
          color: palette().textPrimary,
          textAlign: "center",
        }}
      >
        {t("resultEmptyTitle")}
      </Text>
      <Text
        style={{
          maxWidth: 360,
          fontSize: typography.body,
          lineHeight: lineHeights.body,
          color: palette().textSecondary,
          textAlign: "center",
        }}
      >
        {t("resultEmptyDesc")}
      </Text>
    </View>
  );
}

/** A run that is still going: the elapsed time follows the clock every
 *  second, and the timer is cleared when the body leaves the screen (a
 *  finished run replaces it) or the page closes. */
function RunningBody(props: { run: TaskRunDetail; totalPlannedSteps: number }) {
  const now = signal(Date.now());

  effect(() => {
    now.set(Date.now());
    const timer = setInterval(() => now.set(Date.now()), 1000);
    return () => clearInterval(timer);
  });

  const elapsed = () => formatElapsed(Math.max(0, now() - props.run.startedAt));
  const steps = () => props.run.steps ?? [];
  const activeStep = () => {
    const list = steps();
    return list.find((step) => step.status === "running") ?? list[list.length - 1] ?? null;
  };
  const activeCaption = () => {
    const active = activeStep();
    if (active === null) return "";
    return t("resultRunningStep", {
      current: active.stepIndex + 1,
      total: Math.max(props.totalPlannedSteps, steps().length),
      title: active.title,
    });
  };

  return (
    <View testID="result-running" style={{ gap: 4 }}>
      <Text testID="result-running-elapsed" style={runningElapsedStyle()}>
        {t("resultRunningElapsed", { elapsed: elapsed() })}
      </Text>
      <If when={steps().length > 0}>
        <Text testID="result-running-step" style={runningStepStyle()}>
          {activeCaption()}
        </Text>
        <View testID="result-running-steps" style={runningStepsStyle()}>
          <Each of={steps()} key="index">
            {(step) => (
              <View style={runningStepRowStyle()}>
                <Text style={runningStepGlyphStyle(step().status)}>
                  {stepStatusGlyph(step().status)}
                </Text>
                <Text style={runningStepTitleStyle()}>{step().title}</Text>
                <Text style={runningStepStatusStyle(step().status)}>
                  {stepStatusLabel(step().status)}
                </Text>
              </View>
            )}
          </Each>
        </View>
      </If>
      <Text style={runningDescStyle()}>{t("resultRunningDesc")}</Text>
    </View>
  );
}

/** A failed or interrupted run: the reason in its own words, then one
 *  restrained outline button that runs the routine again. */
function RetryBody(props: { run: TaskRunDetail }) {
  const retrying = signal(false);

  // The history bar already names the state; the card keeps only the reason.
  const message = () => {
    const payload = props.run.resultPayload?.trim() ?? "";
    return payload.length > 0 ? payload : t("resultErrorDesc");
  };

  const busy = () => {
    const id = selectedTaskId() ?? "";
    return retrying() || (id.length > 0 && runningTaskIds().includes(id));
  };

  async function retry(): Promise<void> {
    const id = selectedTaskId() ?? "";
    if (retrying() || id.length === 0) return;
    retrying.set(true);
    try {
      const result = await api.runTaskNow(id);
      if (!result.ok) {
        showToast(t("runNowFailed"));
        return;
      }
      showToast(result.alreadyRunning ? t("runNowAlready") : t("runNowStarted"));
      await refreshTasks();
      requestDetailRefresh();
    } catch {
      showToast(t("runNowFailed"));
    } finally {
      retrying.set(false);
    }
  }

  return (
    <View testID="result-retry" style={{ alignItems: "flex-start", gap: 10 }}>
      <Text style={retryDescStyle()}>{message()}</Text>
      <Button
        testID="result-retry-button"
        accessibilityLabel={t("resultRetryOnce")}
        busy={busy()}
        disabled={busy()}
        onPress={() => {
          void retry();
        }}
        style={retryButtonStyle()}
        hoverStyle={{ backgroundColor: palette().cardHover }}
        disabledStyle={{ opacity: 0.55 }}
      >
        <Text style={retryButtonTextStyle()}>{t("resultRetryOnce")}</Text>
      </Button>
      <If when={(props.run.steps ?? []).length > 0}>
        <RunStepsSection run={props.run} />
      </If>
    </View>
  );
}

function ResultBody(props: { run: TaskRunDetail }) {
  const isTable = () => props.run.resultType === "table";
  const isReport = () => props.run.resultType === "report";
  const isPlain = () => !isTable() && !isReport();

  return (
    <View style={{ gap: 14 }}>
      <If when={isTable()}>
        <TableResultView payload={props.run.resultPayload} />
      </If>
      <If when={isReport()}>
        <ReportResultView payload={props.run.resultPayload} />
      </If>
      <If when={isPlain()}>
        <MarkdownResultView payload={props.run.resultPayload} />
      </If>
      <If when={props.run.durationMs !== null && props.run.durationMs >= 0}>
        <Text testID="result-duration" style={resultDurationStyle()}>
          {t("resultDuration", {
            elapsed: formatElapsed(props.run.durationMs ?? 0),
          })}
        </Text>
      </If>
      <If when={(props.run.steps ?? []).length > 0}>
        <RunStepsSection run={props.run} />
      </If>
    </View>
  );
}

/** A collapsible look behind a multi-step run: every stage in order, with
 *  its quiet state, duration and written output. Collapsed until asked. */
function RunStepsSection(props: { run: TaskRunDetail }) {
  const expanded = signal(false);

  // A different run starts tucked away again, never inheriting the last
  // run's open panel.
  effect(() => {
    props.run.id;
    untracked(() => expanded.set(false));
  });

  const steps = () => props.run.steps ?? [];

  return (
    <View testID="run-steps-section" style={runStepsSectionStyle()}>
      <Button
        testID="run-steps-toggle"
        accessibilityLabel={
          expanded()
            ? t("runStepsHide")
            : t("runStepsShow", { count: steps().length })
        }
        accessibilityState={{ expanded: expanded() }}
        onPress={() => expanded.set(!expanded())}
        style={runStepsToggleStyle()}
        hoverStyle={{ backgroundColor: palette().cardHover }}
      >
        <Text style={runStepsToggleTextStyle()}>
          {expanded()
            ? t("runStepsHide")
            : t("runStepsShow", { count: steps().length })}
        </Text>
      </Button>

      <If when={expanded()}>
        <View testID="run-steps-panel" style={runStepsPanelStyle()}>
          <Each of={steps()} key="index">
            {(step) => (
              <View testID={`run-step-${step().stepIndex}`} style={runStepStyle()}>
                <View style={runStepHeaderStyle()}>
                  <Text style={runStepNumberStyle()}>
                    {`${step().stepIndex + 1}.`}
                  </Text>
                  <Text style={runStepTitleStyle()}>{step().title}</Text>
                  <Text style={runStepStatusStyle(step().status)}>
                    {stepStatusLabel(step().status)}
                  </Text>
                  <If
                    when={
                      step().durationMs !== null && (step().durationMs ?? -1) >= 0
                    }
                  >
                    <Text style={runStepDurationStyle()}>
                      {formatStepDuration(step().durationMs ?? 0)}
                    </Text>
                  </If>
                </View>
                <If when={(step().outputText ?? "").trim().length > 0}>
                  <View testID={`run-step-output-${step().stepIndex}`} style={runStepOutputStyle()}>
                    <TextView
                      markdown={withHeadingBreathing(step().outputText ?? "")}
                      style={{ width: "100%" }}
                      styles={markdownTextStyles()}
                      selectable
                      links="open"
                      contextMenu={RESULT_CONTEXT_MENU}
                    />
                  </View>
                </If>
              </View>
            )}
          </Each>
        </View>
      </If>
    </View>
  );
}

function TableResultView(props: { payload: string | null }) {
  return (
    <View style={{ gap: 12 }}>
      <If when={tableFromPayload(props.payload)}>
        {(table) => (
          <Table style={{ width: "100%" }}>
            <TableHeader>
              <TableRow style={tableHeaderRowStyle()}>
                <Each of={table().columns} key="index">
                  {(column, index) => (
                    <TableHead style={tableCellStyle(index())}>
                      <Text style={tableHeadTextStyle(index() > 0)}>{column()}</Text>
                    </TableHead>
                  )}
                </Each>
              </TableRow>
            </TableHeader>
            <TableBody>
              <Each of={table().rows} key="index">
                {(row) => (
                  <TableRow style={tableRowStyle()}>
                    <Each of={row()} key="index">
                      {(cell, cellIndex) => (
                        <TableCell style={tableCellStyle(cellIndex())}>
                          <Text style={tableCellTextStyle(cellIndex() > 0)}>{cell()}</Text>
                        </TableCell>
                      )}
                    </Each>
                  </TableRow>
                )}
              </Each>
            </TableBody>
          </Table>
        )}
      </If>

      <If when={tableFromPayload(props.payload)?.note}>
        {(note) => <Note text={note()} />}
      </If>

      <If when={tableFromPayload(props.payload) === null}>
        <Text style={quietTextStyle()}>{t("resultErrorNoDetail")}</Text>
      </If>
    </View>
  );
}

function ReportResultView(props: { payload: string | null }) {
  return (
    <View style={{ gap: 14 }}>
      <If when={reportFromPayload(props.payload)}>
        {(report) => (
          <View style={{ gap: 14 }}>
            <If when={report().kpis.length > 0}>
              <View testID="report-kpis" style={kpiBandStyle()}>
                <Each of={kpiRows(report().kpis)} key="index">
                  {(row, rowIndex) => (
                    <View style={{ gap: 12 }}>
                      <If when={rowIndex() > 0}>
                        <View style={kpiRowDividerStyle()} />
                      </If>
                      <View style={kpiRowStyle()}>
                        <Each of={row()} key="index">
                          {(kpi, colIndex) => (
                            <View style={kpiCellStyle()}>
                              <If when={colIndex() > 0}>
                                <View style={kpiDividerStyle()} />
                              </If>
                              <View style={kpiContentStyle(colIndex() === 0)}>
                                <Text style={kpiLabelStyle()}>{kpi().label}</Text>
                                <View style={kpiValueRowStyle()}>
                                  <Text style={kpiValueStyle(kpi())}>{kpi().value}</Text>
                                  <If when={kpiTrendCaption(kpi().trend)}>
                                    {(trend) => (
                                      <Text style={kpiTrendStyle(kpi(), trend())}>{trend()}</Text>
                                    )}
                                  </If>
                                </View>
                              </View>
                            </View>
                          )}
                        </Each>
                      </View>
                    </View>
                  )}
                </Each>
              </View>
            </If>

            <View style={{ gap: 22 }}>
              <Each of={report().sections} key="index">
                {(section) => (
                  <View style={reportSectionStyle()}>
                    <If when={section().heading.trim().length > 0}>
                      <Text style={reportHeadingStyle()}>{section().heading}</Text>
                    </If>
                    <TextView
                      markdown={withHeadingBreathing(section().body)}
                      style={{ width: "100%" }}
                      styles={markdownTextStyles()}
                      selectable
                      links="open"
                      contextMenu={RESULT_CONTEXT_MENU}
                    />
                  </View>
                )}
              </Each>
            </View>

            <If when={report().note}>
              {(note) => <Note text={note()} />}
            </If>
          </View>
        )}
      </If>

      <If when={reportFromPayload(props.payload) === null}>
        <Text style={quietTextStyle()}>{t("resultErrorNoDetail")}</Text>
      </If>
    </View>
  );
}

function MarkdownResultView(props: { payload: string | null }) {
  const text = () => withHeadingBreathing(props.payload ?? "");
  return (
    <View style={{ gap: 8 }}>
      <If when={text().length > 0}>
        <TextView
          testID="result-markdown"
          markdown={text()}
          style={{ width: "100%" }}
          styles={markdownTextStyles()}
          selectable
          links="open"
          contextMenu={RESULT_CONTEXT_MENU}
        />
      </If>
      <If when={text().length === 0}>
        <Text style={quietTextStyle()}>{t("resultErrorNoDetail")}</Text>
      </If>
    </View>
  );
}

/** A long note under a result: an inset hairline, then 12 points of air. */
function Note(props: { text: string }) {
  return (
    <View style={noteStyle()}>
      <View style={noteDividerStyle()} />
      <Text style={noteTextStyle()}>{props.text}</Text>
    </View>
  );
}

/* ------------------------------------------------------------------ */
/* Styles                                                              */
/* ------------------------------------------------------------------ */

/** The history stepper sits below the hairline, aligned to the content edge. */
function historyAreaStyle(): ViewStyle {
  return {
    flexShrink: 0,
    paddingHorizontal: 22,
    paddingTop: 12,
  };
}

/** The bar itself is only a row: no surface, no rule. The handle inside it
 *  carries the quiet card that makes the control legible. It hugs its own
 *  content on the left so the popover opens from the content's left edge. */
function historyBarStyle(): ViewStyle {
  return {
    alignSelf: "flex-start",
    minWidth: 180,
    maxWidth: 260,
    height: 28,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 0,
    paddingVertical: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    flexShrink: 0,
  };
}

/** The handle: a soft segment at rest, and a firmer recessed tone under the
 *  pointer or while the list is open — so hovering and opening always read as
 *  one step up from the default in both themes, never as a step back toward
 *  the canvas. It keeps its own padding, so its left edge lines up with the
 *  page's other content rather than hanging outside it. */
function historyTriggerStyle(open: boolean): ViewStyle {
  return {
    flex: 1,
    minWidth: 0,
    height: 28,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingHorizontal: 8,
    paddingVertical: 0,
    borderRadius: radii.control,
    backgroundColor: open ? palette().secondaryButtonHover : palette().segment,
  };
}

function historyTriggerLabelStyle(): TextStyle {
  return {
    flexShrink: 1,
    minWidth: 0,
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 550,
    color: palette().textPrimary,
    numberOfLines: 1,
  };
}

/** The compact `2/2` position, so the row keeps its room whatever the total. */
function historyTriggerCountStyle(): TextStyle {
  return {
    flexShrink: 0,
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontVariant: ["tabular-nums"],
    color: palette().textTertiary,
    numberOfLines: 1,
  };
}

function stepGroupStyle(): ViewStyle {
  return {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    flexShrink: 0,
  };
}

function stepButtonStyle(): ViewStyle {
  return {
    width: 26,
    height: 28,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 6,
    backgroundColor: "transparent",
  };
}

function stepButtonTextStyle(): TextStyle {
  return {
    fontSize: typography.title,
    lineHeight: lineHeights.title,
    color: palette().textSecondary,
  };
}

function historyPopupStyle(): ViewStyle {
  return {
    width: 432,
    backgroundColor: palette().overlay,
    borderWidth: 1,
    borderColor: palette().border,
    borderRadius: radii.card,
    overflow: "hidden",
    boxShadow: "0 18px 48px #00000052",
  };
}

function historyPanelHeadStyle(): ViewStyle {
  return {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingHorizontal: 12,
    paddingTop: 9,
    paddingBottom: 3,
  };
}

function historyPanelSummaryStyle(): TextStyle {
  return {
    flexShrink: 1,
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: palette().textTertiary,
  };
}

function filterButtonStyle(): ViewStyle {
  return {
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: radii.pill,
  };
}

function historyBlankStyle(): ViewStyle {
  return {
    alignItems: "center",
    paddingVertical: 20,
    paddingHorizontal: 12,
  };
}

function historyBlankTextStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: palette().textTertiary,
    textAlign: "center",
  };
}

function historyRowStyle(active: boolean): ViewStyle {
  return {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    minHeight: 32,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 8,
    backgroundColor: active ? palette().accentSoft : "transparent",
  };
}

function historyRowMainStyle(): ViewStyle {
  return {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minWidth: 0,
    flexShrink: 1,
  };
}

function historyRowTimeStyle(): TextStyle {
  return {
    flexShrink: 1,
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 500,
    fontVariant: ["tabular-nums"],
    color: palette().textPrimary,
    numberOfLines: 1,
  };
}

function historyRowSourceStyle(): TextStyle {
  return {
    flexShrink: 0,
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: palette().textTertiary,
  };
}

function historyRowRightStyle(): ViewStyle {
  return {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    flexShrink: 0,
  };
}

function historyRowStatusStyle(status: string): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 500,
    color: statusTone(status),
  };
}

function historyRowMarkStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 600,
    color: palette().accentText,
  };
}

function historyRecentStyle(): TextStyle {
  return {
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: palette().textTertiary,
  };
}

/** The result lives directly on the canvas: no outer card, no side padding,
 *  so prose and tables get the page's full reading width. */
function resultCardStyle(): ViewStyle {
  return {
    backgroundColor: "transparent",
    paddingHorizontal: 0,
    paddingVertical: 0,
    gap: 14,
  };
}

function quietTextStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: palette().textTertiary,
  };
}

/** The quiet execution duration at the foot of a finished result. */
function resultDurationStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontVariant: ["tabular-nums"],
    color: palette().textTertiary,
  };
}

function runningDescStyle(): TextStyle {
  return {
    fontSize: typography.body,
    lineHeight: lineHeights.body,
    color: palette().textSecondary,
  };
}

/** The live line of a running run: the state, then its ticking clock. */
function runningElapsedStyle(): TextStyle {
  return {
    fontSize: typography.body,
    lineHeight: lineHeights.body,
    fontWeight: 550,
    fontVariant: ["tabular-nums"],
    color: palette().textPrimary,
  };
}

/** The active stage caption while a multi-step run goes. */
function runningStepStyle(): TextStyle {
  return {
    marginTop: 2,
    fontSize: typography.body,
    lineHeight: lineHeights.body,
    fontWeight: 550,
    color: palette().textPrimary,
  };
}

function runningStepsStyle(): ViewStyle {
  return {
    marginTop: 2,
    gap: 3,
  };
}

function runningStepRowStyle(): ViewStyle {
  return {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  };
}

function runningStepGlyphStyle(status: string): TextStyle {
  return {
    flexShrink: 0,
    width: 12,
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: stepStatusTone(status),
  };
}

function runningStepTitleStyle(): TextStyle {
  return {
    flex: 1,
    minWidth: 0,
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: palette().textSecondary,
    numberOfLines: 1,
  };
}

function runningStepStatusStyle(status: string): TextStyle {
  return {
    flexShrink: 0,
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: stepStatusTone(status),
  };
}

function runStepsSectionStyle(): ViewStyle {
  return {
    width: "100%",
    gap: 8,
  };
}

function runStepsToggleStyle(): ViewStyle {
  return {
    alignSelf: "flex-start",
    paddingHorizontal: 0,
    paddingVertical: 2,
    opacity: 0.9,
  };
}

function runStepsToggleTextStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 550,
    color: palette().textSecondary,
  };
}

function runStepsPanelStyle(): ViewStyle {
  return {
    gap: 12,
    paddingLeft: 10,
    borderLeftWidth: 1,
    borderLeftColor: palette().divider,
  };
}

function runStepStyle(): ViewStyle {
  return {
    gap: 5,
  };
}

function runStepHeaderStyle(): ViewStyle {
  return {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  };
}

function runStepNumberStyle(): TextStyle {
  return {
    flexShrink: 0,
    minWidth: 14,
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontVariant: ["tabular-nums"],
    color: palette().textTertiary,
  };
}

function runStepTitleStyle(): TextStyle {
  return {
    flex: 1,
    minWidth: 0,
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 550,
    color: palette().textPrimary,
    numberOfLines: 1,
  };
}

function runStepStatusStyle(status: string): TextStyle {
  return {
    flexShrink: 0,
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: stepStatusTone(status),
  };
}

function runStepDurationStyle(): TextStyle {
  return {
    flexShrink: 0,
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontVariant: ["tabular-nums"],
    color: palette().textTertiary,
  };
}

function runStepOutputStyle(): ViewStyle {
  return {
    paddingLeft: 20,
  };
}

function retryDescStyle(): TextStyle {
  return {
    fontSize: typography.body,
    lineHeight: lineHeights.body,
    color: palette().warnText,
  };
}

/** The retry action: one hairline outline, the quietest thing that works. */
function retryButtonStyle(): ViewStyle {
  return {
    flexShrink: 0,
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: palette().border,
    backgroundColor: "transparent",
  };
}

function retryButtonTextStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 550,
    color: palette().textSecondary,
  };
}

function tableHeaderRowStyle(): ViewStyle {
  return {
    flexDirection: "row",
    alignItems: "flex-end",
    borderBottomWidth: 1,
    borderBottomColor: palette().divider,
    paddingBottom: 8,
  };
}

function tableRowStyle(): ViewStyle {
  return {
    flexDirection: "row",
    alignItems: "flex-start",
  };
}

function tableCellStyle(index: number): ViewStyle {
  return {
    flex: 1,
    minWidth: 0,
    paddingLeft: index === 0 ? 0 : 8,
    paddingRight: index === 0 ? 8 : 0,
    paddingVertical: 11,
    alignItems: index === 0 ? "flex-start" : "flex-end",
  };
}

function tableHeadTextStyle(numeric: boolean): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 550,
    color: palette().textTertiary,
    textAlign: numeric ? "right" : "left",
  };
}

function tableCellTextStyle(numeric: boolean): TextStyle {
  return {
    fontSize: typography.body,
    lineHeight: lineHeights.body,
    color: palette().textPrimary,
    textAlign: numeric ? "right" : "left",
  };
}

/** One quiet band holds every headline number, with inset hairlines between
 *  the columns. */
function kpiRows(kpis: ReportKpi[]): ReportKpi[][] {
  const rows: ReportKpi[][] = [];
  for (let i = 0; i < kpis.length; i += 2) {
    rows.push(kpis.slice(i, i + 2));
  }
  return rows;
}

function kpiBandStyle(): ViewStyle {
  return {
    flexDirection: "column",
    gap: 12,
    backgroundColor: palette().card,
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 12,
    marginBottom: 8,
  };
}

function kpiRowStyle(): ViewStyle {
  return {
    flexDirection: "row",
    alignItems: "stretch",
  };
}

function kpiRowDividerStyle(): ViewStyle {
  return {
    height: 1,
    flexShrink: 0,
    backgroundColor: palette().divider,
  };
}

function kpiCellStyle(): ViewStyle {
  return {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "stretch",
  };
}

function kpiDividerStyle(): ViewStyle {
  return {
    width: 1,
    marginVertical: 4,
    flexShrink: 0,
    backgroundColor: palette().divider,
  };
}

function kpiContentStyle(first: boolean): ViewStyle {
  return {
    flex: 1,
    minWidth: 0,
    paddingVertical: 2,
    paddingLeft: first ? 0 : 12,
  };
}

/** The number and its delta share one line, sitting on a common baseline, so
 *  a long delta can never wrap into a third line and grow the band. */
function kpiValueRowStyle(): ViewStyle {
  return {
    marginTop: 2,
    flexDirection: "row",
    alignItems: "baseline",
    gap: 6,
    minWidth: 0,
  };
}

function kpiLabelStyle(): TextStyle {
  return {
    minWidth: 0,
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: palette().textTertiary,
    numberOfLines: 1,
  };
}

function kpiTrendCaption(trend?: string): string | null {
  if (!trend) return null;
  const normalized = trend.trim().toLowerCase();
  if (
    normalized === "" ||
    normalized === "up" ||
    normalized === "down" ||
    normalized === "flat" ||
    normalized === "neutral"
  ) {
    return null;
  }
  return trend.trim();
}

/** The headline number: 17 points, and quiet unless it says something. */
function kpiValueStyle(kpi: ReportKpi): TextStyle {
  const normalized = kpi.trend?.trim().toLowerCase() ?? "";
  let color = palette().textPrimary;
  if (kpiIsAlarming(kpi)) {
    color = palette().warnText;
  } else if (normalized === "up") {
    color = palette().accentText;
  } else if (normalized === "down") {
    color = "#D97777";
  }
  return {
    flexShrink: 0,
    fontSize: typography.heading,
    lineHeight: lineHeights.heading,
    fontWeight: 600,
    fontVariant: ["tabular-nums"],
    color,
    numberOfLines: 1,
  };
}

/** The delta sits on the number's own line, at its baseline, and yields
 *  width first so the headline number itself is never truncated. */
function kpiTrendStyle(kpi: ReportKpi, trend: string): TextStyle {
  let color = trend.trim().startsWith("-") ? "#D97777" : palette().accentText;
  if (kpiIsAlarming(kpi)) color = palette().warnText;
  return {
    flexShrink: 1,
    minWidth: 0,
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 500,
    color,
    numberOfLines: 1,
  };
}

/** A report section: its heading, then its prose. The 22-point gap of the
 *  sections around it is what gives every section after the first its pause. */
function reportSectionStyle(): ViewStyle {
  return {
    gap: 5,
  };
}

function reportHeadingStyle(): TextStyle {
  return {
    fontSize: typography.base,
    lineHeight: lineHeights.base,
    fontWeight: 600,
    color: palette().textPrimary,
  };
}

/** Markdown prose reads in `textBody`, headings stay crisp in `textPrimary`,
 *  and inline code gets a barely-there tint instead of a gray chip. */
function markdownTextStyles(): TextViewStyles {
  const heading = (): TextStyle => ({
    marginTop: 20,
    fontSize: typography.base,
    lineHeight: lineHeights.base,
    fontWeight: 600,
    color: palette().textPrimary,
  });
  const prose = (): TextStyle => ({
    fontSize: typography.body,
    lineHeight: lineHeights.body,
    color: palette().textBody,
  });
  return {
    root: prose(),
    paragraph: prose(),
    list: { color: palette().textBody, fontSize: typography.body, lineHeight: lineHeights.body },
    listItemContent: { color: palette().textBody, fontSize: typography.body, lineHeight: lineHeights.body },
    heading: heading(),
    heading1: heading(),
    heading2: heading(),
    heading3: heading(),
    heading4: heading(),
    heading5: heading(),
    heading6: heading(),
    code: {
      fontSize: typography.caption,
      color: palette().textBody,
      backgroundColor: palette().inlineCodeBg,
      borderRadius: 3,
    },
  };
}

/** The hairline above a note, inset from the card's content edges. */
function noteDividerStyle(): ViewStyle {
  return {
    height: 1,
    marginHorizontal: 12,
    flexShrink: 0,
    backgroundColor: palette().divider,
  };
}

function noteStyle(): ViewStyle {
  return {
    marginTop: 2,
  };
}

function noteTextStyle(): TextStyle {
  return {
    paddingTop: 12,
    fontSize: typography.caption,
    lineHeight: 21,
    color: palette().textSecondary,
  };
}
