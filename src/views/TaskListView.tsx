/**
 * The home board: every scheduled routine as its own light, two-part card.
 *
 * The header states what is scheduled, with the view's single solid action on
 * the right. Each card is one signal wide: a hairline around the card and one
 * divider between its two bands, never a shell inside a shell. The top band
 * restates the plan in the user's own words beside one quiet overflow button;
 * that menu gathers the manual run, the on/off switch and the inline
 * notification channels. The bottom band answers the only two questions that
 * matter at a glance — when it runs next on the left, and how the last run
 * went on the right. No decorative marks, and the schedule's underlying rule
 * never reaches the screen.
 *
 * The component body runs once; signals are read inside JSX so each binding
 * follows the store on its own.
 */

import { Image, Scroll, Text, View, effect, signal } from "nsh";
import type { ImageStyle, TextStyle, ViewStyle } from "nsh";
import { Button, Popover, Switch } from "nsh/base";
import { t } from "nsh/i18n";
import spinnerIcon from "../../assets/spinner.svg";
import type {
  NotificationChannel,
  NotificationChannelKind,
  TaskItem,
  TaskNotificationBinding,
} from "../api/chrono";
import {
  askRunTask,
  notificationChannels,
  openTaskDetail,
  palette,
  runningTaskIds,
  setActiveTab,
  settings,
  tasks,
  toggleTask,
  updateTaskNotifications,
} from "../state/appStore";
import { lineHeights, radii, typography } from "../theme/tokens";
import { createPageEnterMotion } from "./pageMotion";
import { switchThumbStyle, switchTrackStyle } from "./switchStyle";
import TitleTooltip from "./TitleTooltip";
import {
  calendarDaysAgo,
  formatFullTimestamp,
  formatNextRunDisplay,
  formatLatestRun,
  isSubDailyCron,
} from "./runTime";
import type { RunTimeDisplay } from "./runTime";

/** The four states the latest-run stat can name. */
type RunStatus = "running" | "done" | "failed" | "waiting";

/** The schedule as a person would say it, never the underlying rule. */
function scheduleText(task: TaskItem): string {
  const english = task.scheduleHumanEn.trim();
  const chinese = task.scheduleHumanZh.trim();
  return settings()?.locale === "en" ? english || chinese : chinese || english;
}

/**
 * The last run's state. A paused routine still shows how its latest run
 * ended: the next-run stat already says it is paused.
 */
function runStatusOf(task: TaskItem): RunStatus {
  if (runningTaskIds().includes(task.id)) return "running";
  if (task.lastStatus === "success") return "done";
  if (task.lastStatus === "failed" || task.lastStatus === "interrupted") return "failed";
  return "waiting";
}

function runStatusLabel(status: RunStatus): string {
  if (status === "running") return t("taskStatusRunning");
  if (status === "done") return t("taskStatusDone");
  if (status === "failed") return t("taskStatusFailed");
  return t("taskStatusWaiting");
}

/** Which color family the latest-run pill wears. */
type RunPillKind = "running" | "today" | "recent" | "stale" | "error";

/** The latest-run pill's color family for the current state and day age. */
function latestRunPillKind(task: TaskItem, now: number): RunPillKind {
  const status = runStatusOf(task);
  if (status === "running") return "running";
  if (status === "failed") return "error";
  if (task.lastRunAt !== null) {
    const daysAgo = calendarDaysAgo(task.lastRunAt, now);
    if (daysAgo <= 0) return "today";
    if (daysAgo <= 3) return "recent";
    return "stale";
  }
  return "stale";
}

/** The single line inside the latest-run pill: a moment, or a quiet state. */
function latestRunPillText(task: TaskItem, now: number): string {
  const status = runStatusOf(task);
  if (status === "running") {
    return t("taskStatusRunning");
  }
  if (task.lastRunAt !== null) {
    return formatLatestRun(task.lastRunAt, now, isSubDailyCron(task.cronExpr));
  }
  return t("taskStatusWaiting");
}

/** The next trigger's timestamp, when the routine is live and has one. */
function nextRunAt(task: TaskItem): number | null {
  if (!task.enabled) return null;
  const next = task.nextRuns?.[0];
  return typeof next === "number" ? next : null;
}

/** What the next-run column says: paused, a moment, or nothing planned. */
function nextRunDisplay(task: TaskItem, now: number): RunTimeDisplay {
  if (!task.enabled) return { rest: t("taskStatusPaused"), isToday: false };
  const next = task.nextRuns?.[0];
  return typeof next === "number"
    ? formatNextRunDisplay(next, now, isSubDailyCron(task.cronExpr))
    : { rest: t("taskNoFutureTrigger"), isToday: false };
}

/** The next-run value stays primary only when it names a real moment. */
function nextRunTone(task: TaskItem): string {
  return nextRunAt(task) !== null ? palette().textPrimary : palette().textSecondary;
}

function openCreate(): void {
  setActiveTab("create");
}

function channelKindLabel(kind: NotificationChannelKind): string {
  if (kind === "discord_bot") return t("notificationKindBot");
  if (kind === "telegram_bot") return t("notificationKindTelegram");
  return t("notificationKindWebhook");
}

export default function TaskListView(props?: { animate?: boolean }) {
  // The very first startup stays still; every later arrival on the board,
  // including a switch back from New, fades in over the same short ease-out.
  const enterMotion = props?.animate === true ? createPageEnterMotion() : null;
  const now = signal(Date.now());

  effect(() => {
    const timer = setInterval(() => now.set(Date.now()), 60_000);
    return () => clearInterval(timer);
  });

  return (
    <View
      testID="task-list"
      style={{ gap: 12, paddingBottom: 28, ...(enterMotion ? enterMotion.style : {}) }}
    >
      <BoardHeader />
      <If when={tasks().length === 0} else={<TaskCards now={now} />}>
        <EmptyBoard />
      </If>
    </View>
  );
}

function BoardHeader() {
  return (
    <View testID="task-list-header" style={headerStyle()}>
      <View style={headerTextStyle()}>
        <View style={headerTitleRowStyle()}>
          <Text style={groupTitleStyle()}>{t("taskListLabel")}</Text>
          <Text testID="task-count" style={countStyle()}>
            {t("taskCount", { count: tasks().length })}
          </Text>
        </View>
      </View>
    </View>
  );
}

/* ------------------------------------------------------------------ */
/* Cards                                                               */
/* ------------------------------------------------------------------ */

function TaskCards(props: { now: () => number }) {
  return (
    <View style={{ gap: 10 }}>
      <Each of={tasks()} key={(task) => task.id}>
        {(task) => <TaskCard task={task} now={props.now} />}
      </Each>
    </View>
  );
}

function TaskCard(props: { task: () => TaskItem; now: () => number }) {
  const menuOpen = signal(false);

  function isRunning(): boolean {
    return runStatusOf(props.task()) === "running";
  }

  function bindings(): TaskNotificationBinding[] {
    return props.task().notifications ?? [];
  }

  function isBound(channelId: string): boolean {
    return bindings().some((binding) => binding.channelId === channelId);
  }

  function setChannelBinding(channel: NotificationChannel, enabled: boolean): void {
    // A channel turned off in Settings can never be switched back on here.
    if (enabled && !channel.enabled) return;
    const current = bindings();
    if (enabled && isBound(channel.id)) return;
    const next = enabled
      ? [...current, { channelId: channel.id, triggerOn: "always" as const, targetOverride: "" }]
      : current.filter((binding) => binding.channelId !== channel.id);
    void updateTaskNotifications(props.task().id, next);
  }

  return (
    <View style={cardStyle(props.task().enabled)}>
      <View style={cardTopStyle()}>
        <Button
          testID={`task-card-${props.task().id}`}
          accessibilityLabel={props.task().title}
          onPress={() => openTaskDetail(props.task().id)}
          style={cardMainStyle()}
          hoverStyle={{ opacity: 0.78 }}
        >
          <View style={cardMainTextStyle()}>
            <Text
              style={titleStyle()}
              tooltip={<TitleTooltip text={() => props.task().title} minUnits={20} />}
            >
              {props.task().title}
            </Text>
          </View>
        </Button>

        <Popover
          placement="bottom"
          align="end"
          offset={6}
          open={menuOpen()}
          onOpenChange={(event) => menuOpen.set(event.open)}
          popupStyle={cardMenuPopupStyle()}
          trigger={
            <Button
              testID={`task-more-${props.task().id}`}
              accessibilityLabel={t("detailMore")}
              accessibilityState={{ expanded: menuOpen() }}
              style={moreButtonStyle()}
              hoverStyle={{ backgroundColor: palette().cardHover }}
            >
              <Text style={moreGlyphStyle()}>⋯</Text>
            </Button>
          }
        >
          <View testID={`task-more-menu-${props.task().id}`} style={cardMenuBodyStyle()}>
            <View style={menuRunRowStyle()}>
              <Text style={menuToggleLabelStyle()}>{t("runConfirmAction")}</Text>
              <Button
                testID={`task-run-${props.task().id}`}
                accessibilityLabel={
                  isRunning() ? t("taskStatusRunning") : t("taskRunOnceLabel")
                }
                busy={isRunning()}
                disabled={isRunning()}
                onPress={() => {
                  if (isRunning()) return;
                  menuOpen.set(false);
                  askRunTask(props.task());
                }}
                style={menuRunButtonStyle(props.task().enabled, isRunning())}
                hoverStyle={{
                  backgroundColor: isRunning()
                    ? palette().primaryButton
                    : palette().primaryButtonHover,
                }}
                disabledStyle={{ opacity: 0.48 }}
              >
                <If
                  when={isRunning()}
                  else={
                    <>
                      <Text style={runGlyphStyle()}>▷</Text>
                      <Text style={menuRunTextStyle()}>{t("detailRunShort")}</Text>
                    </>
                  }
                >
                  <Image
                    testID={`task-run-loading-${props.task().id}`}
                    src={spinnerIcon}
                    style={latestRunLoadingIconStyle(palette().primaryButtonText)}
                  />
                  <Text style={menuRunTextStyle()}>{t("detailRunning")}</Text>
                </If>
              </Button>
            </View>

            <View style={menuDividerStyle()} />

            <View style={menuToggleRowStyle()}>
              <Text style={menuToggleLabelStyle()}>{t("taskEnabledLabel")}</Text>
              <Switch
                testID={`task-switch-${props.task().id}`}
                checked={props.task().enabled}
                accessibilityLabel={props.task().title}
                onChange={(event) => {
                  void toggleTask(props.task().id, event.checked);
                }}
                style={{ flexShrink: 0 }}
                trackStyle={switchTrackStyle(props.task().enabled)}
                thumbStyle={switchThumbStyle(props.task().enabled)}
              />
            </View>

            <TaskNotificationPicker
              taskId={props.task().id}
              bindings={bindings()}
              onToggle={setChannelBinding}
              onOpenSettings={() => {
                menuOpen.set(false);
                setActiveTab("settings");
              }}
            />
          </View>
        </Popover>
      </View>

      <View style={cardDividerStyle()} />

      <View style={cardBottomStyle()}>
        <View style={bottomLeftGroupStyle()}>
          <Text
            testID={`task-schedule-${props.task().id}`}
            style={bottomScheduleStyle()}
            tooltip={<TitleTooltip text={() => scheduleText(props.task())} minUnits={24} />}
          >
            {scheduleText(props.task())}
          </Text>
          <Text
            testID={`task-schedule-separator-${props.task().id}`}
            style={scheduleSeparatorStyle()}
          >
            /
          </Text>
          <View
            testID={`task-next-run-${props.task().id}`}
            style={statRowStyle()}
            tooltip={
              nextRunAt(props.task()) !== null ? (
                <TitleTooltip
                  text={() =>
                    `${t("taskNextRunLabel")} · ${formatFullTimestamp(nextRunAt(props.task()) ?? 0)}`
                  }
                  always
                />
              ) : undefined
            }
          >
            <Text style={statLabelStyle()}>{t("taskNextRunLabel")}</Text>
            <RunTimeValue
              display={() => nextRunDisplay(props.task(), props.now())}
              pillTestID={`task-next-run-${props.task().id}-today-pill`}
              textTestID={`task-next-run-${props.task().id}-value`}
              textStyle={nextRunValueStyle(props.task())}
              shrink
            />
          </View>
        </View>

        <View
          testID={`task-latest-run-${props.task().id}`}
          style={statRowFixedStyle()}
          tooltip={
            props.task().lastRunAt !== null ? (
              <TitleTooltip
                text={() =>
                  `${t("taskLatestRunLabel")} · ${runStatusLabel(runStatusOf(props.task()))} · ${formatFullTimestamp(props.task().lastRunAt ?? 0)}`
                }
                always
              />
            ) : undefined
          }
        >
          <View
            testID={`task-latest-run-pill-${props.task().id}`}
            accessibilityLabel={runStatusLabel(runStatusOf(props.task()))}
            style={latestRunPillStyle(
              latestRunPillKind(props.task(), props.now()),
            )}
          >
            <If when={runStatusOf(props.task()) === "running"}>
              <Image
                testID={`task-latest-loading-${props.task().id}`}
                src={spinnerIcon}
                style={latestRunLoadingIconStyle(palette().staleText)}
              />
            </If>
            <If when={runStatusOf(props.task()) === "done"}>
              <Text
                testID={`task-latest-done-icon-${props.task().id}`}
                style={latestRunStatusIconStyle(
                  latestRunPillKind(props.task(), props.now()),
                )}
              >
                ✓
              </Text>
            </If>
            <If when={runStatusOf(props.task()) === "failed"}>
              <Text
                testID={`task-latest-error-icon-${props.task().id}`}
                style={latestRunStatusIconStyle(
                  latestRunPillKind(props.task(), props.now()),
                )}
              >
                !
              </Text>
            </If>
            <Text
              style={latestRunPillTextStyle(
                latestRunPillKind(props.task(), props.now()),
              )}
            >
              {latestRunPillText(props.task(), props.now())}
            </Text>
          </View>
        </View>
      </View>
    </View>
  );
}

/** A run time rendered as an optional today pill plus its plain text. */
function RunTimeValue(props: {
  display: () => RunTimeDisplay;
  pillTestID: string;
  textTestID: string;
  textStyle: TextStyle;
  shrink?: boolean;
}) {
  return (
    <View style={runTimeClusterStyle(props.shrink === true)}>
      <If when={props.display().pill !== undefined}>
        <View testID={props.pillTestID} style={todayPillStyle()}>
          <Text style={todayPillTextStyle()}>{props.display().pill ?? ""}</Text>
        </View>
      </If>
      <If when={(props.display().rest ?? "") !== ""}>
        <Text testID={props.textTestID} style={props.textStyle}>
          {props.display().rest ?? ""}
        </Text>
      </If>
    </View>
  );
}

/** The compact channel picker behind a card's bell: one quiet row per channel. */
function TaskNotificationPicker(props: {
  taskId: string;
  bindings: TaskNotificationBinding[];
  onToggle: (channel: NotificationChannel, enabled: boolean) => void;
  onOpenSettings: () => void;
}) {
  function boundTo(channel: NotificationChannel): boolean {
    // A channel disabled in Settings reads as off and cannot be switched on.
    return channel.enabled && props.bindings.some((binding) => binding.channelId === channel.id);
  }

  return (
    <View testID={`task-notification-popover-${props.taskId}`} style={notificationPopoverBodyStyle()}>
      <View style={notificationPopoverHeadStyle()}>
        <Text style={notificationPopoverTitleStyle()}>{t("taskNotificationsTitle")}</Text>
      </View>

      <If when={notificationChannels().length === 0}>
        <View
          testID={`task-notification-empty-${props.taskId}`}
          style={notificationEmptyStyle()}
        >
          <Text style={notificationEmptyTextStyle()}>{t("taskNotificationsEmpty")}</Text>
          <Button
            testID={`task-notification-open-settings-${props.taskId}`}
            accessibilityLabel={t("taskNotificationsOpenSettings")}
            onPress={props.onOpenSettings}
            style={notificationSettingsButtonStyle()}
            hoverStyle={{ backgroundColor: palette().cardHover }}
          >
            <Text style={notificationSettingsButtonTextStyle()}>
              {t("taskNotificationsOpenSettings")}
            </Text>
          </Button>
        </View>
      </If>

      <If when={notificationChannels().length > 0}>
        <Scroll
          style={{ maxHeight: 232 }}
          contentStyle={{ gap: 6, paddingBottom: 2, paddingHorizontal: 8 }}
          scrollbar={false}
        >
          <Each of={notificationChannels()} key={(channel) => channel.id}>
            {(channel) => {
              const live = () => channel().enabled;
              const checked = () => boundTo(channel());
              return (
                <View
                  testID={`task-notification-row-${props.taskId}-${channel().id}`}
                  style={notificationChannelRowStyle(live())}
                >
                  <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <Text style={notificationChannelNameStyle(live())}>
                      {channel().name}
                    </Text>
                    <Text style={notificationChannelKindStyle(live())}>
                      {channelKindLabel(channel().kind)}
                      {live() ? "" : ` · ${t("taskNotificationsChannelDisabled")}`}
                    </Text>
                  </View>
                  <Switch
                    testID={`task-notification-switch-${props.taskId}-${channel().id}`}
                    checked={checked()}
                    disabled={!live()}
                    accessibilityLabel={channel().name}
                    onChange={(event) => props.onToggle(channel(), event.checked)}
                    style={{ flexShrink: 0 }}
                    trackStyle={switchTrackStyle(checked())}
                    thumbStyle={switchThumbStyle(checked())}
                  />
                </View>
              );
            }}
          </Each>
        </Scroll>
      </If>
    </View>
  );
}

/* ------------------------------------------------------------------ */
/* Empty state                                                         */
/* ------------------------------------------------------------------ */

function EmptyBoard() {
  return (
    <View testID="task-empty" style={emptyStyle()}>
      <Text style={emptyTitleStyle()}>{t("tasksPlaceholderTitle")}</Text>
      <Text style={emptyDescStyle()}>{t("tasksPlaceholderDesc")}</Text>
      <Button
        testID="task-empty-cta"
        accessibilityLabel={t("taskEmptyCta")}
        onPress={openCreate}
        style={emptyCtaStyle()}
        hoverStyle={{ backgroundColor: palette().secondaryButtonHover }}
      >
        <Text style={emptyCtaTextStyle()}>{t("taskEmptyCta")}</Text>
      </Button>
    </View>
  );
}

/* ------------------------------------------------------------------ */
/* Styles                                                              */
/* ------------------------------------------------------------------ */

function headerStyle(): ViewStyle {
  return {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingHorizontal: 2,
  };
}

function headerTextStyle(): ViewStyle {
  return {
    flex: 1,
    minWidth: 0,
  };
}

function headerTitleRowStyle(): ViewStyle {
  return {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  };
}

function groupTitleStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 500,
    color: palette().textSecondary,
  };
}

function countStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 500,
    fontVariant: ["tabular-nums"],
    color: palette().textTertiary,
  };
}

/** One light card: a hairline edge, then one divider between the bands. */
function cardStyle(enabled: boolean): ViewStyle {
  return {
    backgroundColor: palette().card,
    borderWidth: 1,
    borderColor: palette().border,
    borderRadius: radii.card,
    overflow: "hidden",
    opacity: enabled ? 1 : 0.72,
  };
}

function cardTopStyle(): ViewStyle {
  return {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingLeft: 14,
    paddingRight: 10,
    paddingTop: 11,
    paddingBottom: 10,
  };
}

function cardMainStyle(): ViewStyle {
  return {
    flex: 1,
    minWidth: 0,
  };
}

function cardMainTextStyle(): ViewStyle {
  return {
    alignItems: "flex-start",
    gap: 3,
  };
}

function titleStyle(): TextStyle {
  return {
    minWidth: 0,
    fontSize: typography.base,
    lineHeight: lineHeights.base,
    fontWeight: 550,
    letterSpacing: -0.1,
    color: palette().textPrimary,
    numberOfLines: 1,
  };
}

/** The schedule rides the bottom band as one quiet caption line. */
function bottomScheduleStyle(): TextStyle {
  return {
    flexShrink: 1,
    minWidth: 0,
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: palette().textSecondary,
    numberOfLines: 1,
  };
}

function scheduleSeparatorStyle(): TextStyle {
  return {
    flexShrink: 0,
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: palette().textTertiary,
  };
}

/** The one quiet control on the card's top right: a transparent 28-point
 *  square with the overflow glyph centred in the secondary tone. */
function moreButtonStyle(): ViewStyle {
  return {
    width: 28,
    height: 28,
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radii.control,
    backgroundColor: "transparent",
  };
}

function moreGlyphStyle(): TextStyle {
  return {
    fontSize: 18,
    lineHeight: 20,
    color: palette().textSecondary,
    textAlign: "center",
  };
}

/** The manual run row mirrors the toggle rows below: a left label and a
 *  compact right-aligned button. Paused only dims the button so it stays
 *  clearly pressable as the way to run the routine now. */
function menuRunRowStyle(): ViewStyle {
  return {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingHorizontal: 8,
    paddingVertical: 7,
    borderRadius: 7,
  };
}

function menuRunButtonStyle(enabled: boolean, running: boolean): ViewStyle {
  const p = palette();
  return {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radii.control,
    backgroundColor: p.primaryButton,
    borderWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    flexShrink: 0,
    opacity: running ? 0.48 : enabled ? 1 : 0.72,
  };
}

function runGlyphStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    color: palette().primaryButtonText,
  };
}

function menuRunTextStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    fontWeight: 550,
    color: palette().primaryButtonText,
    numberOfLines: 1,
  };
}

function menuToggleRowStyle(): ViewStyle {
  return {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    paddingHorizontal: 8,
    paddingVertical: 7,
    borderRadius: 7,
  };
}

function menuToggleLabelStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 550,
    color: palette().textPrimary,
    numberOfLines: 1,
  };
}

function menuDividerStyle(): ViewStyle {
  return {
    height: 1,
    marginHorizontal: 2,
    marginVertical: 4,
    backgroundColor: palette().divider,
  };
}

function cardMenuPopupStyle(): ViewStyle {
  return {
    width: 280,
    padding: 8,
    borderRadius: radii.card,
    backgroundColor: palette().overlay,
    borderWidth: 1,
    borderColor: palette().border,
    boxShadow: "0 18px 48px #00000052",
  };
}

function cardMenuBodyStyle(): ViewStyle {
  return {
    gap: 2,
  };
}

function notificationPopoverBodyStyle(): ViewStyle {
  return {
    gap: 2,
    marginTop: 8,
  };
}

function notificationPopoverHeadStyle(): ViewStyle {
  return {
    gap: 2,
    paddingHorizontal: 8,
    paddingTop: 4,
    paddingBottom: 7,
  };
}

function notificationPopoverTitleStyle(): TextStyle {
  return {
    fontSize: typography.body,
    lineHeight: lineHeights.body,
    fontWeight: 600,
    color: palette().textPrimary,
    numberOfLines: 1,
  };
}

function notificationEmptyStyle(): ViewStyle {
  return {
    gap: 8,
    paddingHorizontal: 8,
    paddingTop: 4,
    paddingBottom: 6,
  };
}

function notificationEmptyTextStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: palette().textTertiary,
  };
}

function notificationSettingsButtonStyle(): ViewStyle {
  return {
    alignSelf: "flex-start",
    height: 26,
    paddingHorizontal: 9,
    paddingVertical: 0,
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: palette().border,
    backgroundColor: "transparent",
    alignItems: "center",
    justifyContent: "center",
  };
}

function notificationSettingsButtonTextStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 550,
    color: palette().textSecondary,
    numberOfLines: 1,
  };
}

/** One channel row in the picker: a name and provider on the left, the
 *  switch on the right. A disabled channel dims and refuses the switch. */
function notificationChannelRowStyle(live: boolean): ViewStyle {
  return {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    backgroundColor: palette().well,
    borderWidth: 1,
    borderColor: palette().divider,
    borderRadius: radii.control,
    paddingHorizontal: 10,
    paddingVertical: 8,
    opacity: live ? 1 : 0.65,
  };
}

function notificationChannelNameStyle(live: boolean): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 550,
    color: live ? palette().textPrimary : palette().textTertiary,
    numberOfLines: 1,
  };
}

function notificationChannelKindStyle(live: boolean): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: live ? palette().textTertiary : palette().warnText,
    numberOfLines: 1,
  };
}

function cardDividerStyle(): ViewStyle {
  return {
    height: 1,
    marginHorizontal: 14,
    flexShrink: 0,
    backgroundColor: palette().divider,
  };
}

function cardBottomStyle(): ViewStyle {
  return {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingLeft: 14,
    // Match the top band's insets so the right-hand pill lines up beneath the
    // overflow button's right edge.
    paddingRight: 10,
    paddingVertical: 7,
  };
}

/** The bottom band's left group: schedule, '/', then next run on one line. */
function bottomLeftGroupStyle(): ViewStyle {
  return {
    flexDirection: "row",
    alignItems: "center",
    flexShrink: 1,
    minWidth: 0,
    gap: 8,
  };
}

/** Each stat is one inline row: a muted label, then its value beside it. */
function statRowStyle(): ViewStyle {
  return {
    flexShrink: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  };
}

/** The latest-run row keeps its natural width and never squeezes. */
function statRowFixedStyle(): ViewStyle {
  return {
    flexShrink: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  };
}

function statLabelStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: palette().textTertiary,
  };
}

function runTimeClusterStyle(shrink: boolean): ViewStyle {
  return {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    ...(shrink ? { flexShrink: 1, minWidth: 0 } : { flexShrink: 0 }),
  };
}

/** The solid vivid-purple today pill: crisp white text on a compact capsule. */
function todayPillStyle(): ViewStyle {
  return {
    paddingHorizontal: 8,
    paddingVertical: 1,
    borderRadius: radii.pill,
    backgroundColor: palette().todayBg,
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
  };
}

function todayPillTextStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 550,
    fontVariant: ["tabular-nums"],
    color: palette().todayText,
    numberOfLines: 1,
  };
}

function nextRunValueStyle(task: TaskItem): TextStyle {
  return {
    flexShrink: 1,
    minWidth: 0,
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 500,
    fontVariant: ["tabular-nums"],
    color: nextRunTone(task),
    numberOfLines: 1,
  };
}

function latestRunPillStyle(kind: RunPillKind): ViewStyle {
  const p = palette();
  const colors =
    kind === "running"
      ? { backgroundColor: p.staleBg }
      : kind === "today"
        ? { backgroundColor: p.todayBg }
        : kind === "recent"
          ? { backgroundColor: p.recentBg }
          : kind === "error"
            ? { backgroundColor: p.errorBg }
            : { backgroundColor: p.staleBg };
  return {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 1,
    borderRadius: radii.pill,
    flexShrink: 0,
    ...colors,
    transitionProperty: "background-color",
    transitionDuration: "320ms",
    transitionTimingFunction: "ease-in-out",
  };
}

function latestRunPillTextStyle(kind: RunPillKind): TextStyle {
  const p = palette();
  const color =
    kind === "running"
      ? p.staleText
      : kind === "today"
        ? p.todayText
        : kind === "recent"
          ? p.recentText
          : kind === "error"
            ? p.errorText
            : p.staleText;
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 550,
    fontVariant: ["tabular-nums"],
    color,
    numberOfLines: 1,
    transitionProperty: "color",
    transitionDuration: "320ms",
    transitionTimingFunction: "ease-in-out",
  };
}

/** The compact status glyph rides inside the pill in its own text color. */
function latestRunStatusIconStyle(kind: RunPillKind): TextStyle {
  return {
    ...latestRunPillTextStyle(kind),
    fontWeight: 650,
  };
}

function latestRunLoadingIconStyle(tintColor: string): ImageStyle {
  return {
    width: 10,
    height: 10,
    flexShrink: 0,
    tintColor,
    animationName: "spin",
    animationDuration: "900ms",
    animationTimingFunction: "linear",
    animationIterationCount: "infinite",
    animationFrameRate: 30,
  };
}

function emptyStyle(): ViewStyle {
  return {
    alignItems: "center",
    paddingHorizontal: 20,
    paddingTop: 40,
    paddingBottom: 26,
  };
}

function emptyTitleStyle(): TextStyle {
  return {
    fontSize: typography.title,
    lineHeight: lineHeights.title,
    fontWeight: 600,
    color: palette().textPrimary,
    textAlign: "center",
    marginBottom: 8,
  };
}

function emptyDescStyle(): TextStyle {
  return {
    maxWidth: 330,
    fontSize: typography.body,
    lineHeight: lineHeights.body,
    color: palette().textSecondary,
    textAlign: "center",
  };
}

function emptyCtaStyle(): ViewStyle {
  return {
    marginTop: 18,
    paddingHorizontal: 16,
    paddingVertical: 9,
    borderRadius: radii.control,
    backgroundColor: palette().secondaryButton,
  };
}

function emptyCtaTextStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 550,
    color: palette().secondaryButtonText,
  };
}
