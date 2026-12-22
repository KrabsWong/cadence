/**
 * The fixed header of a routine's page, in two tight rows: the way back, the
 * title (with a quiet paused badge when the routine is off) and its
 * natural-language time first, then the two-level tab switcher (`运行记录` /
 * `设置`) beside the quiet `运行` action. The settings tab owns the whole
 * reading area below the hairline; the runs tab's history stepper lives in
 * the content area, below the hairline, keeping the toolbar stable.
 *
 * It is the first child of the detail page, outside the reading Scroll, so
 * the title, tabs and quick action stay anchored while a long result or the
 * settings panel scrolls. The header keeps the view's weight low: every action
 * is the same quiet outline.
 *
 * The component body runs once; every changing value is read inside JSX so
 * each binding follows the store on its own.
 */

import { Image, Text, View } from "nsh";
import type { ImageStyle, TextStyle, ViewStyle } from "nsh";
import { Button, Tab, Tabs } from "nsh/base";
import { t } from "nsh/i18n";
import type { TaskItem } from "../api/chrono";
import { resolveTaskIcon } from "../taskIcons";
import {
  askRunTask,
  closeTaskDetail,
  detailTab,
  palette,
  pendingRunTask,
  resolvedScheme,
  runningTaskIds,
  selectedTaskId,
  settings,
  startingRunTask,
  tasks,
} from "../state/appStore";
import type { DetailTab } from "../state/appStore";
import { lineHeights, radii, typography } from "../theme/tokens";
import TitleTooltip from "./TitleTooltip";

const DETAIL_TABS: Array<{
  value: DetailTab;
  labelKey: "detailTabRuns" | "detailTabSettings";
}> = [
  { value: "runs", labelKey: "detailTabRuns" },
  { value: "settings", labelKey: "detailTabSettings" },
];

export default function DetailTopBar() {
  function currentId(): string {
    return selectedTaskId() ?? "";
  }

  function currentTask(): TaskItem | undefined {
    const id = currentId();
    return tasks().find((task) => task.id === id);
  }

  function currentTitle(): string {
    return currentTask()?.title ?? "";
  }

  function currentSchedule(): string {
    const task = currentTask();
    if (task === undefined) return "";
    const english = task.scheduleHumanEn.trim();
    const chinese = task.scheduleHumanZh.trim();
    return settings()?.locale === "en" ? english || chinese : chinese || english;
  }

  function isEnabled(): boolean {
    return currentTask()?.enabled === true;
  }

  function isRunning(): boolean {
    return (
      runningTaskIds().includes(currentId()) ||
      (startingRunTask() && pendingRunTask()?.id === currentId())
    );
  }

  return (
    <View testID="detail-top-bar" style={topBarStyle()}>
      {/* Row one is the page's headline: the way back, the title on one
          line, and the natural-language time resting quietly on the right. */}
      <View style={titleRowStyle()}>
        <View
          testID="detail-back"
          role="button"
          accessibilityLabel={t("detailBack")}
          onPress={closeTaskDetail}
          style={backButtonStyle()}
          hoverStyle={{ opacity: 0.7 }}
        >
          <Text style={backButtonTextStyle()}>‹</Text>
        </View>

        <View style={detailTitleGroupStyle()}>
          <If when={resolveTaskIcon(currentTask()?.icon) !== null}>
            <Image
              testID="detail-title-icon"
              src={resolveTaskIcon(currentTask()?.icon)!}
              style={detailTitleIconStyle()}
            />
          </If>
          <Text
            testID="detail-title"
            style={detailTitleStyle()}
            tooltip={<TitleTooltip text={currentTitle} minUnits={16} />}
          >
            {currentTitle()}
          </Text>
        </View>

        {/* A paused routine says so once, quietly, right before its time. */}
        <If when={!isEnabled()}>
          <Text testID="detail-paused-badge" style={pausedBadgeStyle()}>
            {t("taskStatusPaused")}
          </Text>
        </If>

        <Text
          testID="detail-schedule"
          style={detailScheduleStyle()}
          tooltip={<TitleTooltip text={currentSchedule} minUnits={18} />}
        >
          {currentSchedule()}
        </Text>
      </View>

      {/* Row two is the fixed toolbar: the two-level tabs on the left and the
          quiet run action on the right. */}
      <View style={toolbarRowStyle()}>
        <TaskDetailTabs />

        <View style={actionGroupStyle()}>
          <Button
            testID="detail-run-now"
            accessibilityLabel={isRunning() ? t("detailRunning") : t("detailRunNow")}
            busy={isRunning()}
            disabled={isRunning()}
            onPress={() => {
              const target = currentTask();
              if (target !== undefined && !isRunning()) askRunTask(target);
            }}
            style={runBarButtonStyle(!isEnabled())}
            hoverStyle={{ backgroundColor: palette().cardHover }}
            disabledStyle={{ opacity: 0.55 }}
          >
            <Text style={barGlyphStyle()}>▷</Text>
            <Text style={runBarTextStyle(!isEnabled())}>
              {isRunning() ? t("detailRunning") : t("detailRunShort")}
            </Text>
          </Button>
        </View>
      </View>
    </View>
  );
}

/** The two-level segmented tabs: runs on the left, settings on the right. */
function TaskDetailTabs() {
  return (
    <Tabs
      orientation="horizontal"
      accessibilityLabel={t("detailTabsLabel")}
      style={tabsTrackStyle()}
      indicatorStyle={{
        top: 2,
        bottom: 2,
        borderRadius: 5,
        backgroundColor:
          resolvedScheme() === "light"
            ? palette().card
            : palette().cardSelected,
        boxShadow: "0 1px 2px #0000001F",
      }}
    >
      <Each of={DETAIL_TABS} key={(option) => option.value}>
        {(option) => {
          const selected = () => detailTab() === option().value;
          const label = () => t(option().labelKey);
          return (
            <Tab
              testID={`detail-tab-${option().value}`}
              selected={selected()}
              accessibilityLabel={label()}
              onPress={() => detailTab.set(option().value)}
              style={tabStyle()}
              hoverStyle={selected() ? undefined : { opacity: 0.85 }}
            >
              <Text style={tabTextStyle(selected())}>{label()}</Text>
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

function topBarStyle(): ViewStyle {
  return {
    flexShrink: 0,
    paddingHorizontal: 22,
    paddingTop: 2,
    paddingBottom: 10,
    gap: 8,
  };
}

/** Row one: back, the title on one line, and the time at the far right. */
function titleRowStyle(): ViewStyle {
  return {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  };
}

/** Row two: the tab switcher on the left, run on the right. */
function toolbarRowStyle(): ViewStyle {
  return {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  };
}

function tabsTrackStyle(): ViewStyle {
  return {
    flexShrink: 0,
    flexDirection: "row",
    alignItems: "center",
    padding: 2,
    borderRadius: radii.control,
    backgroundColor: palette().segment,
  };
}

function tabStyle(): ViewStyle {
  return {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 5,
    backgroundColor: "transparent",
  };
}

function tabTextStyle(selected: boolean): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: selected ? 600 : 500,
    color: selected ? palette().textPrimary : palette().textSecondary,
    numberOfLines: 1,
  };
}

function backButtonStyle(): ViewStyle {
  return {
    height: 24,
    paddingRight: 2,
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
  };
}

function backButtonTextStyle(): TextStyle {
  return {
    fontSize: 22,
    lineHeight: 22,
    fontWeight: 400,
    color: palette().textSecondary,
  };
}

/** The title group takes every point between the back control and the time,
 *  keeping an optional colorful icon just ahead of the text. */
function detailTitleGroupStyle(): ViewStyle {
  return {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  };
}

function detailTitleIconStyle(): ImageStyle {
  return {
    width: 18,
    height: 18,
    flexShrink: 0,
  };
}

/** The title stays on one line, so the top of the page reads as its name. */
function detailTitleStyle(): TextStyle {
  return {
    flex: 1,
    minWidth: 0,
    fontSize: typography.title,
    lineHeight: lineHeights.title,
    fontWeight: 600,
    letterSpacing: -0.1,
    color: palette().textPrimary,
    numberOfLines: 1,
  };
}

/** A paused routine wears one soft amber pill, quieter than an alarm but
 *  impossible to miss beside its time. */
function pausedBadgeStyle(): TextStyle {
  return {
    flexShrink: 0,
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: radii.pill,
    backgroundColor: palette().warnSoft,
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: palette().warnText,
  };
}

/** The trigger time rests on the title's line, at the far right. */
function detailScheduleStyle(): TextStyle {
  return {
    flexShrink: 0,
    maxWidth: 168,
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: palette().textTertiary,
    numberOfLines: 1,
    textAlign: "right",
  };
}

/** The run action keeps one quiet outline: transparent with a hairline. */
function actionGroupStyle(): ViewStyle {
  return {
    flexShrink: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  };
}

function barButtonStyle(): ViewStyle {
  return {
    height: 28,
    flexShrink: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 8,
    paddingVertical: 0,
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: palette().border,
    backgroundColor: "transparent",
  };
}

/** Run keeps the toolbar's solid outline while the routine is live; paused,
 *  it goes dashed and dimmer, so the manual run reads as the only remaining
 *  path but still works. */
function runBarButtonStyle(paused: boolean): ViewStyle {
  return {
    ...barButtonStyle(),
    borderStyle: paused ? "dashed" : "solid",
    opacity: paused ? 0.68 : 1,
  };
}

function barGlyphStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: palette().textTertiary,
  };
}

function runBarTextStyle(paused: boolean): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 550,
    color: paused ? palette().textTertiary : palette().textPrimary,
    numberOfLines: 1,
  };
}
