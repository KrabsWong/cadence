/**
 * The home board: every scheduled routine as its own light, two-part card.
 *
 * The header states what is scheduled, with the view's single solid action on
 * the right. Each card is one signal wide: a hairline around the card and one
 * divider between its two bands, never a shell inside a shell. The top band
 * restates the plan in the user's own words and keeps the quiet controls
 * beside it; the bottom band answers the only two questions that matter at a
 * glance — when it runs next, and how the last run went — each as one inline
 * row. No decorative marks, and the schedule's underlying rule never reaches
 * the screen.
 *
 * The component body runs once; signals are read inside JSX so each binding
 * follows the store on its own.
 */

import { Image, Scroll, Text, View, signal } from "nsh";
import type { ImageStyle, TextStyle, ViewStyle } from "nsh";
import { Button, Popover, Switch } from "nsh/base";
import { t } from "nsh/i18n";
import bellIcon from "../../assets/bell.svg";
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

/** The quiet text tone for a run's state. */
function runStatusTone(status: RunStatus): string {
  const p = palette();
  if (status === "done") return p.accentText;
  if (status === "running") return p.infoText;
  if (status === "failed") return p.warnText;
  return p.textSecondary;
}

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

/** The next trigger as a plain date, `YYYY-MM-DD HH:mm`. */
function formatNextRun(ms: number): string {
  const date = new Date(ms);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(
    date.getHours(),
  )}:${pad2(date.getMinutes())}`;
}

/** The last run's moment in a few characters: `HH:mm`, or `MM-DD HH:mm`. */
function formatShortRun(ms: number): string {
  const date = new Date(ms);
  const now = new Date();
  const time = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  return sameDay ? time : `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${time}`;
}

/** What the next-run column says: paused, a moment, or nothing planned. */
function nextRunText(task: TaskItem): string {
  if (!task.enabled) return t("taskStatusPaused");
  const next = task.nextRuns?.[0];
  return typeof next === "number" ? formatNextRun(next) : t("taskNoFutureTrigger");
}

/** The next-run value stays primary only when it names a real moment. */
function nextRunTone(task: TaskItem): string {
  const next = task.nextRuns?.[0];
  return task.enabled && typeof next === "number"
    ? palette().textPrimary
    : palette().textSecondary;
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
  return (
    <View
      testID="task-list"
      style={{ gap: 12, paddingBottom: 28, ...(enterMotion ? enterMotion.style : {}) }}
    >
      <BoardHeader />
      <If when={tasks().length === 0} else={<TaskCards />}>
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

      <Button
        testID="task-quick-create"
        accessibilityLabel={t("taskNewButton")}
        onPress={openCreate}
        style={newTaskButtonStyle()}
        hoverStyle={{ backgroundColor: palette().primaryButtonHover }}
      >
        <Text style={newTaskTextStyle()}>{t("taskNewButton")}</Text>
      </Button>
    </View>
  );
}

/* ------------------------------------------------------------------ */
/* Cards                                                               */
/* ------------------------------------------------------------------ */

function TaskCards() {
  return (
    <View style={{ gap: 10 }}>
      <Each of={tasks()} key={(task) => task.id}>
        {(task) => <TaskCard task={task} />}
      </Each>
    </View>
  );
}

function TaskCard(props: { task: () => TaskItem }) {
  const notifyOpen = signal(false);

  function bindings(): TaskNotificationBinding[] {
    return props.task().notifications ?? [];
  }

  function isBound(channelId: string): boolean {
    return bindings().some((binding) => binding.channelId === channelId);
  }

  /** Only channels that are both bound and live in Settings count on the card. */
  function hasLiveNotifications(): boolean {
    const channels = notificationChannels();
    return bindings().some(
      (binding) => channels.find((channel) => channel.id === binding.channelId)?.enabled === true,
    );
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
            <Text
              style={scheduleStyle()}
              tooltip={<TitleTooltip text={() => scheduleText(props.task())} minUnits={24} />}
            >
              {scheduleText(props.task())}
            </Text>
          </View>
        </Button>

        <Popover
          placement="bottom"
          align="end"
          offset={6}
          open={notifyOpen()}
          onOpenChange={(event) => notifyOpen.set(event.open)}
          popupStyle={notificationPopupStyle()}
          trigger={
            <Button
              testID={`task-notify-${props.task().id}`}
              accessibilityLabel={t("taskNotificationsTitle")}
              accessibilityState={{ expanded: notifyOpen() }}
              style={notifyButtonStyle(hasLiveNotifications())}
              hoverStyle={{ backgroundColor: palette().cardHover }}
            >
              <Image
                src={bellIcon}
                style={notifyIconStyle(hasLiveNotifications())}
              />
              <If when={hasLiveNotifications()}>
                <View testID={`task-notify-dot-${props.task().id}`} style={notifyDotStyle()} />
              </If>
            </Button>
          }
        >
          <TaskNotificationPicker
            taskId={props.task().id}
            bindings={bindings()}
            onToggle={setChannelBinding}
            onOpenSettings={() => {
              notifyOpen.set(false);
              setActiveTab("settings");
            }}
          />
        </Popover>

        <Button
          testID={`task-run-${props.task().id}`}
          accessibilityLabel={t("taskRunOnceLabel")}
          onPress={() => {
            askRunTask(props.task());
          }}
          style={runButtonStyle(props.task().enabled)}
          hoverStyle={{ backgroundColor: palette().cardHover }}
        >
          <Text style={runGlyphStyle(props.task().enabled)}>▷</Text>
        </Button>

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

      <View style={cardDividerStyle()} />

      <View style={cardBottomStyle()}>
        <View testID={`task-next-run-${props.task().id}`} style={statRowStyle()}>
          <Text style={statLabelStyle()}>{t("taskNextRunLabel")}</Text>
          <Text style={nextRunValueStyle(props.task())}>{nextRunText(props.task())}</Text>
        </View>

        <View testID={`task-latest-run-${props.task().id}`} style={statRowFixedStyle()}>
          <Text style={statLabelStyle()}>{t("taskLatestRunLabel")}</Text>
          <If when={props.task().lastRunAt !== null}>
            <Text style={statTimeStyle()}>
              {formatShortRun(props.task().lastRunAt ?? 0)}
            </Text>
          </If>
          <Text style={runStatusTextStyle(runStatusOf(props.task()))}>
            {runStatusLabel(runStatusOf(props.task()))}
          </Text>
        </View>
      </View>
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
        <Text style={notificationPopoverHintStyle()}>
          {t("taskNotificationsPickerHint")}
        </Text>
      </View>
      <View style={notificationPopoverDividerStyle()} />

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
          contentStyle={{ gap: 1, paddingBottom: 2 }}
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

function newTaskButtonStyle(): ViewStyle {
  return {
    flexShrink: 0,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: radii.control,
    backgroundColor: palette().primaryButton,
  };
}

function newTaskTextStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 550,
    color: palette().primaryButtonText,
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

function scheduleStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: palette().textTertiary,
    numberOfLines: 1,
  };
}

/** The manual run keeps its quiet surface when the routine is live; paused,
 *  it wears a dashed hairline and dims so it reads as the only way left to
 *  run, while staying pressable. */
function runButtonStyle(enabled: boolean): ViewStyle {
  const p = palette();
  return {
    width: 26,
    height: 26,
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radii.control,
    backgroundColor: "transparent",
    opacity: enabled ? 1 : 0.55,
    ...(enabled ? {} : { borderWidth: 1, borderStyle: "dashed" as const, borderColor: p.border }),
  };
}

function runGlyphStyle(enabled: boolean): TextStyle {
  return {
    fontSize: 15,
    lineHeight: 20,
    color: enabled ? palette().textSecondary : palette().textTertiary,
  };
}

/** The card's notification bell: the same quiet 26-point control as Run,
 *  tinted with the accent and marked by a small dot when a live channel is on. */
function notifyButtonStyle(active: boolean): ViewStyle {
  return {
    width: 26,
    height: 26,
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radii.control,
    backgroundColor: "transparent",
    opacity: active ? 1 : 0.78,
  };
}

function notifyIconStyle(active: boolean): ImageStyle {
  return {
    width: 15,
    height: 15,
    tintColor: active ? palette().accentText : palette().textTertiary,
  };
}

function notifyDotStyle(): ViewStyle {
  return {
    position: "absolute",
    top: 4,
    right: 4,
    width: 5,
    height: 5,
    borderRadius: 3,
    backgroundColor: palette().accent,
  };
}

function notificationPopupStyle(): ViewStyle {
  return {
    width: 272,
    padding: 8,
    borderRadius: radii.card,
    backgroundColor: palette().overlay,
    borderWidth: 1,
    borderColor: palette().border,
    boxShadow: "0 18px 48px #00000052",
  };
}

function notificationPopoverBodyStyle(): ViewStyle {
  return {
    gap: 2,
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

function notificationPopoverHintStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: palette().textTertiary,
    numberOfLines: 1,
  };
}

function notificationPopoverDividerStyle(): ViewStyle {
  return {
    height: 1,
    marginHorizontal: 2,
    marginBottom: 4,
    backgroundColor: palette().divider,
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
    gap: 10,
    paddingHorizontal: 8,
    paddingVertical: 7,
    borderRadius: 7,
    opacity: live ? 1 : 0.58,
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
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
  };
}

/** Each stat is one inline row: a muted label, then its value beside it. */
function statRowStyle(): ViewStyle {
  return {
    flex: 1,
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

function runStatusTextStyle(status: RunStatus): TextStyle {
  return {
    flexShrink: 0,
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 550,
    color: runStatusTone(status),
    numberOfLines: 1,
  };
}

function statTimeStyle(): TextStyle {
  return {
    flexShrink: 0,
    minWidth: 0,
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontVariant: ["tabular-nums"],
    color: palette().textTertiary,
    numberOfLines: 1,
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
