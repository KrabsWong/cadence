/**
 * The fixed header of a routine's page, in two tight rows: the way back, the
 * title (with a quiet paused badge when the routine is off) and its
 * natural-language time first, then the history stepper beside the flat row
 * of light-outline actions (`运行`, `设置`) and the settings sheet behind
 * `设置`. Pausing and resuming lives inside that sheet as a switch beside
 * the schedule's own next runs, so the schedule and its on/off state sit
 * together instead of splitting the toolbar.
 *
 * It is the first child of the detail page, outside the reading Scroll, so
 * the title, history and quick actions stay anchored while a long result
 * scrolls. The header keeps the view's weight low: every action is the same
 * quiet outline, and the sheet — the only floating layer here — uses
 * `overlay` + a hairline + a shadow. Inside the sheet there are no nested
 * boxes and no extra rules; plain paragraphs, a regular rhythm and
 * whitespace do the grouping.
 *
 * The component body runs once; every changing value is read inside JSX so
 * each binding follows the store on its own.
 */

import { Clipboard, Scroll, Text, View, effect, signal } from "nsh";
import type { InputStyle, JSX, TextStyle, ViewStyle } from "nsh";
import { Button, Input, Popover, Switch, Tab, Tabs } from "nsh/base";
import { t } from "nsh/i18n";
import * as api from "../api/chrono";
import type {
  NotificationChannel,
  NotificationTriggerOn,
  TaskItem,
  TaskNotificationBinding,
  TaskStep,
} from "../api/chrono";
import {
  askDeleteTask,
  askEditTask,
  askRunTask,
  closeTaskDetail,
  notificationChannels,
  palette,
  pendingRunTask,
  refreshTasks,
  resolvedScheme,
  runningTaskIds,
  selectedTaskId,
  setActiveTab,
  settings,
  showToast,
  startingRunTask,
  tasks,
  updateTaskNotifications,
} from "../state/appStore";
import { lineHeights, radii, typography } from "../theme/tokens";
import PlanStepsPreview from "./PlanStepsPreview";
import { switchThumbStyle, switchTrackStyle } from "./switchStyle";
import TitleTooltip from "./TitleTooltip";

/** How many upcoming triggers the sheet lists. */
const NEXT_RUN_COUNT = 3;

export default function DetailTopBar(props: { history?: JSX.Element }) {
  const toggling = signal(false);
  const webhookBusy = signal(false);
  const sheetOpen = signal(false);
  const confirmingDelete = signal(false);
  const deleting = signal(false);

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

  /** The user's original document: what the routine does in their own words.
   *  The polished plan never replaces it, and the internal task prompt handed
   *  to OpenCode never reaches the sheet. */
  function currentDescription(): string {
    const task = currentTask();
    if (task === undefined) return "";
    const plan = (task.whatItDoes ?? "").trim();
    if (plan.length > 0) return plan;
    const input = task.userInput.trim();
    return input.length > 0 ? input : task.title.trim();
  }

  /** The assistant's polished, execution-ready plan for the routine, or an
   *  empty string when there is none yet (a task made before the two-part
   *  plan existed). */
  function currentExpectedResult(): string {
    return (currentTask()?.expectedResult ?? "").trim();
  }

  function isEnabled(): boolean {
    return currentTask()?.enabled === true;
  }

  /** The next three scheduled moments, never more than the sheet shows. */
  function nextRunTimes(): number[] {
    return (currentTask()?.nextRuns ?? []).slice(0, NEXT_RUN_COUNT);
  }

  function isRunning(): boolean {
    return (
      runningTaskIds().includes(currentId()) ||
      (startingRunTask() && pendingRunTask()?.id === currentId())
    );
  }

  async function toggleEnabled(enabled: boolean): Promise<void> {
    const id = currentId();
    const task = currentTask();
    if (toggling() || id.length === 0 || task === undefined) return;
    const title = task.title;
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
          ? t("taskToggleOnToast", { title })
          : t("taskToggleOffToast", { title }),
      );
    } catch {
      showToast(t("taskToggleFailed"));
    } finally {
      toggling.set(false);
    }
  }

  async function toggleWebhook(enabled: boolean): Promise<void> {
    // A routine's quick link can only be turned on while the global switch is
    // on: the sheet mirrors that here even if the switch somehow fires.
    if (settings()?.webhookGlobalEnabled === false) return;
    const id = currentId();
    if (webhookBusy() || id.length === 0) return;
    const title = currentTitle();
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
          ? t("triggerToggleOnToast", { title })
          : t("triggerToggleOffToast", { title }),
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
    const id = currentId();
    if (webhookBusy() || id.length === 0) return;
    webhookBusy.set(true);
    try {
      const result = await api.resetTaskWebhookToken(id);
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

  async function removeTask(): Promise<void> {
    const id = currentId();
    if (deleting() || id.length === 0) return;
    const title = currentTitle();
    deleting.set(true);
    try {
      const result = await api.deleteTask(id);
      if (!result.ok) {
        showToast(t("deleteFailed"));
        return;
      }
      await refreshTasks();
      showToast(t("deleteToast", { title }));
      closeTaskDetail();
    } catch {
      showToast(t("deleteFailed"));
    } finally {
      deleting.set(false);
    }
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

        <Text
          testID="detail-title"
          style={detailTitleStyle()}
          tooltip={<TitleTooltip text={currentTitle} minUnits={16} />}
        >
          {currentTitle()}
        </Text>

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

      {/* Row two is the fixed toolbar: the history stepper on the left and
          the two quiet actions on the right, all 28 points tall. */}
      <View style={toolbarRowStyle()}>
        <View style={historySlotStyle()}>{props.history}</View>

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

          <Popover
            placement="bottom"
            align="end"
            offset={8}
            open={sheetOpen()}
            onOpenChange={(event) => {
              sheetOpen.set(event.open);
              if (!event.open) confirmingDelete.set(false);
            }}
            popupStyle={sheetStyle()}
            trigger={
              <View
                testID="detail-more"
                role="button"
                accessibilityLabel={t("detailSettings")}
                accessibilityState={{ expanded: sheetOpen() }}
                style={barButtonStyle()}
                hoverStyle={{ backgroundColor: palette().cardHover }}
              >
                <Text style={barTextStyle()}>{t("detailSettings")}</Text>
              </View>
            }
          >
            <TaskSettingsSheet
              title={currentTitle()}
              schedule={currentSchedule()}
              description={currentDescription()}
              expectedResult={currentExpectedResult()}
              steps={currentTask()?.steps ?? []}
              enabled={isEnabled()}
              toggling={toggling()}
              nextRuns={nextRunTimes()}
              webhookEnabled={currentTask()?.webhookEnabled === true}
              webhookGlobalEnabled={settings()?.webhookGlobalEnabled !== false}
              webhookBusy={webhookBusy()}
              confirming={confirmingDelete()}
              deleting={deleting()}
              onClose={() => sheetOpen.set(false)}
              onOpenNotificationSettings={() => {
                sheetOpen.set(false);
                setActiveTab("settings");
              }}
              onToggleEnabled={(enabled) => {
                void toggleEnabled(enabled);
              }}
              onToggleWebhook={(enabled) => {
                void toggleWebhook(enabled);
              }}
              onCopy={() => {
                void copyLink();
              }}
              onReset={() => {
                void resetLink();
              }}
              onAskDelete={() => {
                const target = currentTask();
                sheetOpen.set(false);
                if (target !== undefined) askDeleteTask(target);
              }}
              onEdit={() => {
                const target = currentTask();
                sheetOpen.set(false);
                if (target !== undefined) askEditTask(target);
              }}
              onCancelDelete={() => confirmingDelete.set(false)}
              onConfirmDelete={() => {
                void removeTask();
              }}
            />
          </Popover>
        </View>
      </View>
    </View>
  );
}

/* ------------------------------------------------------------------ */
/* The settings sheet                                                  */
/* ------------------------------------------------------------------ */

function TaskSettingsSheet(props: {
  title: string;
  schedule: string;
  description: string;
  expectedResult: string;
  steps: TaskStep[];
  enabled: boolean;
  toggling: boolean;
  nextRuns: number[];
  webhookEnabled: boolean;
  /** The global switch in Settings. Off leaves every routine's link inert. */
  webhookGlobalEnabled: boolean;
  webhookBusy: boolean;
  confirming: boolean;
  deleting: boolean;
  onClose: () => void;
  onOpenNotificationSettings: () => void;
  onToggleEnabled: (enabled: boolean) => void;
  onToggleWebhook: (enabled: boolean) => void;
  onCopy: () => void;
  onReset: () => void;
  onAskDelete: () => void;
  onEdit: () => void;
  onCancelDelete: () => void;
  onConfirmDelete: () => void;
}) {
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
  });

  function sheetTask(): TaskItem | undefined {
    const id = selectedTaskId();
    return tasks().find((task) => task.id === id);
  }

  function taskBindings(): TaskNotificationBinding[] {
    return sheetTask()?.notifications ?? [];
  }

  function bindingFor(channelId: string): TaskNotificationBinding | undefined {
    return taskBindings().find((binding) => binding.channelId === channelId);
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

  /** Only channels already switched on from the task board are configured here. */
  function boundChannels(): NotificationChannel[] {
    const ids = new Set(taskBindings().map((binding) => binding.channelId));
    return notificationChannels().filter((channel) => ids.has(channel.id));
  }

  function setBindingTrigger(channelId: string, triggerOn: NotificationTriggerOn): void {
    const id = selectedTaskId();
    if (id === null || bindingFor(channelId) === undefined) return;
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
    const id = selectedTaskId();
    if (id === null) return;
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

  /** The link is live only when the routine's switch and the global one agree. */
  function webhookActive(): boolean {
    return props.webhookGlobalEnabled && props.webhookEnabled;
  }

  return (
    <View testID="detail-settings-sheet" style={sheetBodyStyle()}>
      <View style={sheetHeaderStyle()}>
        <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
          <Text style={sheetTitleStyle()}>{t("detailSettings")}</Text>
          <Text style={sheetScheduleStyle()}>{props.schedule}</Text>
        </View>
        <Button
          testID="detail-settings-close"
          accessibilityLabel={t("settingsClose")}
          onPress={props.onClose}
          style={closeButtonStyle()}
          hoverStyle={{ backgroundColor: palette().cardHover }}
        >
          <Text style={closeButtonTextStyle()}>✕</Text>
        </Button>
      </View>

      {/* The middle scrolls; the header above and the actions below stay
          fixed, so even a very long routine can never push the footer off
          the window. The first line starts flush with the viewport and the
          top edge never bounces, so `它在做什么` is always fully readable.
          That first block is the user's own document; the polished plan
          rests right below it, never over it. */}
      <Scroll
        testID="detail-settings-scroll"
        style={{ maxHeight: 310, flexShrink: 1 }}
        contentStyle={{ gap: 18, paddingTop: 1, paddingBottom: 1 }}
        bounces={false}
        contentOffset={{ y: 0 }}
        scrollbar={false}
      >
        <SheetSection label={t("settingsWhatItDoes")}>
          <Text testID="detail-settings-prompt" style={sheetProseStyle()}>
            {props.description}
          </Text>
        </SheetSection>

        <If when={props.expectedResult.length > 0}>
          <SheetSection label={t("settingsExpectedResult")}>
            <Text testID="detail-settings-expected-result" style={sheetProseStyle()}>
              {props.expectedResult}
            </Text>
            <If when={props.steps.length >= 2}>
              <PlanStepsPreview testID="detail-plan-steps" steps={props.steps} />
            </If>
          </SheetSection>
        </If>
        <If when={props.expectedResult.length === 0 && props.steps.length >= 2}>
          <PlanStepsPreview testID="detail-plan-steps" steps={props.steps} />
        </If>

        {/* The schedule's own switch sits with its next runs: turning it off
            keeps the routine but leaves only the manual run. */}
        <View style={triggerRowStyle()}>
          <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
            <Text style={sheetRowTitleStyle()}>{t("scheduleToggleTitle")}</Text>
            <Text style={sheetHintStyle()}>{t("scheduleToggleDesc")}</Text>
          </View>
          <Switch
            testID="detail-schedule-switch"
            checked={props.enabled}
            accessibilityLabel={t("scheduleToggleTitle")}
            disabled={props.toggling}
            onChange={(event) => props.onToggleEnabled(event.checked)}
            style={{ flexShrink: 0 }}
            trackStyle={switchTrackStyle(props.enabled)}
            thumbStyle={switchThumbStyle(props.enabled)}
          />
        </View>

        <View style={sheetSectionDividerStyle()} />

        <SheetSection label={t("settingsNextRuns")}>
          <View testID="detail-settings-next-runs" style={{ gap: 5 }}>
            <If when={!props.enabled}>
              <Text style={sheetProseStyle()}>{t("taskStatusPaused")}</Text>
            </If>
            <If when={props.enabled}>
              <If
                when={props.nextRuns.length > 0}
                else={<Text style={sheetProseStyle()}>{t("taskNoFutureTrigger")}</Text>}
              >
                <Each of={props.nextRuns} key="index">
                  {(ms) => <Text style={nextRunStyle()}>{formatNextRun(ms())}</Text>}
                </Each>
              </If>
            </If>
          </View>
        </SheetSection>

        <View style={sheetSectionDividerStyle()} />

        <View style={{ gap: 8 }}>
          <View style={triggerRowStyle()}>
            <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
              <Text style={sheetSectionTitleStyle()}>{t("triggerTitle")}</Text>
              <Text style={sheetHintStyle()}>
                {props.webhookGlobalEnabled ? t("triggerDesc") : t("triggerGlobalOffDesc")}
              </Text>
            </View>

            {/* The two link actions rest right beside the switch, as light
                glyphs: copying and rotating the token are secondary to the
                on/off decision and should not read as a second button row. */}
            <If when={webhookActive()}>
              <View style={linkIconGroupStyle()}>
                <Button
                  testID="detail-copy-link"
                  accessibilityLabel={t("triggerCopy")}
                  onPress={props.onCopy}
                  style={linkIconButtonStyle()}
                  hoverStyle={{ backgroundColor: palette().cardHover }}
                >
                  <Text style={copyIconTextStyle()}>⧉</Text>
                </Button>

                <Button
                  testID="detail-reset-link"
                  accessibilityLabel={t("triggerReset")}
                  disabled={props.webhookBusy}
                  onPress={props.onReset}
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
              disabled={!props.webhookGlobalEnabled || props.webhookBusy}
              onChange={(event) => props.onToggleWebhook(event.checked)}
              style={{
                flexShrink: 0,
                ...(props.webhookGlobalEnabled ? {} : { opacity: 0.45 }),
              }}
              trackStyle={switchTrackStyle(webhookActive())}
              thumbStyle={switchThumbStyle(webhookActive())}
            />
          </View>
        </View>

        <View style={sheetSectionDividerStyle()} />

        <SheetSection label={t("taskNotificationsTitle")}>
          <If when={notificationChannels().length === 0}>
            <View testID="task-notifications-empty" style={{ gap: 8 }}>
              <Text style={sheetProseStyle()}>{t("taskNotificationsEmpty")}</Text>
              <Button
                testID="task-notifications-open-settings"
                accessibilityLabel={t("taskNotificationsOpenSettings")}
                onPress={props.onOpenNotificationSettings}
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
            <If when={boundChannels().length === 0}>
              <Text testID="task-notifications-none-bound" style={sheetProseStyle()}>
                {t("taskNotificationsNoneBound")}
              </Text>
            </If>
            <If when={boundChannels().length > 0}>
              <View testID="task-notification-channels" style={{ gap: 12 }}>
                <Each of={boundChannels()} key={(channel) => channel.id}>
                  {(channel) => {
                    const trigger = () =>
                      bindingFor(channel().id)?.triggerOn ?? "always";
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
                        style={sheetChannelCardStyle()}
                      >
                        <View style={{ gap: 3 }}>
                          <Text style={sheetChannelTitleStyle(channel().enabled)}>
                            {channel().name}
                          </Text>
                          <Text
                            style={
                              channel().enabled ? sheetHintStyle() : sheetWarnStyle()
                            }
                          >
                            {channel().kind === "discord_bot"
                              ? t("notificationKindBot")
                              : channel().kind === "telegram_bot"
                                ? t("notificationKindTelegram")
                                : t("notificationKindWebhook")}
                            {channel().enabled
                              ? ""
                              : ` · ${t("taskNotificationsChannelDisabled")}`}
                          </Text>
                        </View>

                        <View style={{ gap: 6 }}>
                          <Text style={sheetLabelStyle()}>
                            {t("taskNotificationsTriggerLabel")}
                          </Text>
                          <TaskTriggerPicker
                            channelId={channel().id}
                            value={trigger()}
                            onPick={(next) => setBindingTrigger(channel().id, next)}
                          />
                        </View>
                        <View style={{ gap: 6 }}>
                          <Text style={sheetLabelStyle()}>{targetLabel()}</Text>
                          <Input
                            testID={`task-notification-target-${channel().id}`}
                            value={overrideValue(
                              channel().id,
                              bindingFor(channel().id)?.targetOverride ?? "",
                            )}
                            placeholder={targetPlaceholder()}
                            accessibilityLabel={targetLabel()}
                            onChange={(event) =>
                              changeOverride(channel().id, event.value)
                            }
                            onSubmit={() => flushOverride(channel().id)}
                            onBlur={() => flushOverride(channel().id)}
                            style={sheetInputStyle()}
                          />
                          <If when={targetError() !== undefined}>
                            <Text
                              testID={`task-notification-target-error-${channel().id}`}
                              style={sheetWarnStyle()}
                            >
                              {targetError() ?? ""}
                            </Text>
                          </If>
                        </View>
                      </View>
                    );
                  }}
                </Each>
              </View>
            </If>
          </If>
        </SheetSection>
      </Scroll>

      <View style={sheetFooterStyle()}>
        <If when={props.confirming}>
          <View testID="delete-confirm" style={{ gap: 7 }}>
            <Text style={deleteConfirmTitleStyle()}>
              {t("deleteConfirmTitle", { title: props.title })}
            </Text>
            <Text style={deleteConfirmDescStyle()}>{t("deleteConfirmDesc")}</Text>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Button
                testID="detail-delete-confirm"
                accessibilityLabel={t("deleteConfirmAction")}
                busy={props.deleting}
                disabled={props.deleting}
                onPress={props.onConfirmDelete}
                style={deleteConfirmButtonStyle()}
                hoverStyle={{ backgroundColor: deleteHoverBackground() }}
                disabledStyle={{ opacity: 0.55 }}
              >
                <Text style={deleteConfirmButtonTextStyle()}>
                  {props.deleting ? t("deleteDeleting") : t("deleteConfirmAction")}
                </Text>
              </Button>
              <Button
                testID="detail-delete-cancel"
                accessibilityLabel={t("deleteCancel")}
                disabled={props.deleting}
                onPress={props.onCancelDelete}
                style={outlineButtonStyle()}
                hoverStyle={{ backgroundColor: palette().cardHover }}
                disabledStyle={{ opacity: 0.5 }}
              >
                <Text style={outlineButtonTextStyle()}>{t("deleteCancel")}</Text>
              </Button>
            </View>
          </View>
        </If>

        <View style={sheetActionRowStyle()}>
          <If when={!props.confirming}>
            <Button
              testID="detail-delete"
              accessibilityLabel={t("deleteTask")}
              onPress={props.onAskDelete}
              style={deleteLinkStyle()}
              hoverStyle={{ backgroundColor: deleteHoverBackground() }}
            >
              <Text style={deleteLinkTextStyle()}>{t("deleteTask")}</Text>
            </Button>
          </If>
          <View style={{ flex: 1 }} />
          <If when={!props.confirming}>
            <Button
              testID="detail-edit"
              accessibilityLabel={t("detailEdit")}
              onPress={props.onEdit}
              style={outlineButtonStyle()}
              hoverStyle={{ backgroundColor: palette().cardHover }}
            >
              <Text style={outlineButtonTextStyle()}>{t("detailEdit")}</Text>
            </Button>
          </If>
        </View>
      </View>
    </View>
  );
}

/** One plain section: a quiet label, then its content, separated by air. */
function SheetSection(props: { label: string; children?: JSX.Element }) {
  return (
    <View style={{ gap: 8 }}>
      <Text style={sheetSectionTitleStyle()}>{props.label}</Text>
      {props.children}
    </View>
  );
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

/** Row two: the history stepper, then the quiet actions at the right. */
function toolbarRowStyle(): ViewStyle {
  return {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  };
}

function historySlotStyle(): ViewStyle {
  return {
    flex: 1,
    minWidth: 0,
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

/** The title takes every point between the back control and the time, and
 *  stays on one line, so the top of the page reads as its name. */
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

/** The two actions share one quiet outline: transparent with a hairline. */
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
 *  it goes dashed and dimmer, unlike the Settings button beside it, so the
 *  manual run reads as the only remaining path but still works. */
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

function barTextStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 550,
    color: palette().textPrimary,
    numberOfLines: 1,
  };
}

function runBarTextStyle(paused: boolean): TextStyle {
  return {
    ...barTextStyle(),
    color: paused ? palette().textTertiary : palette().textPrimary,
  };
}

/** The only floating layer on the page: overlay, hairline and shadow. Its
 *  size is capped no matter how long the routine's words are. */
function sheetStyle(): ViewStyle {
  return {
    width: 340,
    maxHeight: 460,
    backgroundColor: palette().overlay,
    borderWidth: 1,
    borderColor: palette().border,
    borderRadius: radii.card,
    padding: 18,
    boxShadow: "0 18px 48px #00000052",
  };
}

function sheetBodyStyle(): ViewStyle {
  return {
    gap: 18,
    maxHeight: 424,
  };
}

function sheetHeaderStyle(): ViewStyle {
  return {
    flexShrink: 0,
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
  };
}

function sheetTitleStyle(): TextStyle {
  return {
    fontSize: typography.title,
    lineHeight: lineHeights.title,
    fontWeight: 600,
    letterSpacing: -0.1,
    color: palette().textPrimary,
  };
}

function sheetScheduleStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: palette().textTertiary,
    numberOfLines: 2,
  };
}

function closeButtonStyle(): ViewStyle {
  return {
    width: 26,
    height: 26,
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radii.control,
    backgroundColor: "transparent",
  };
}

function closeButtonTextStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 500,
    color: palette().textTertiary,
  };
}

/** Top-level heading inside the sheet: same crisp weight as the other
 *  major section titles (`Next runs`, `Quick link trigger`, ...). */
function sheetSectionTitleStyle(): TextStyle {
  return {
    fontSize: typography.body,
    lineHeight: lineHeights.body,
    fontWeight: 600,
    color: palette().textPrimary,
  };
}

/** One tier below a section heading: a notification channel's own name. */
function sheetChannelTitleStyle(enabled: boolean): TextStyle {
  return {
    fontSize: typography.caption + 1,
    lineHeight: lineHeights.caption + 2,
    fontWeight: 550,
    color: enabled ? palette().textPrimary : palette().textSecondary,
  };
}

/** A quiet well that groups one notification channel under its section. */
function sheetChannelCardStyle(): ViewStyle {
  return {
    backgroundColor: palette().well,
    borderWidth: 1,
    borderColor: palette().divider,
    borderRadius: radii.control,
    padding: 12,
    gap: 10,
  };
}

/** A barely-there rule between the sheet's major sections. */
function sheetSectionDividerStyle(): ViewStyle {
  return {
    height: 1,
    backgroundColor: palette().divider,
  };
}

function sheetLabelStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 550,
    color: palette().textSecondary,
  };
}

function sheetProseStyle(): TextStyle {
  return {
    fontSize: typography.body,
    lineHeight: lineHeights.body,
    color: palette().textPrimary,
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

function sheetRowTitleStyle(): TextStyle {
  return {
    fontSize: typography.body,
    lineHeight: lineHeights.body,
    fontWeight: 500,
    color: palette().textPrimary,
  };
}

function sheetHintStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: palette().textTertiary,
  };
}

function triggerRowStyle(): ViewStyle {
  return {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  };
}

function sheetInputStyle(): InputStyle {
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

function sheetWarnStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: palette().warnText,
  };
}

function sheetFooterStyle(): ViewStyle {
  return {
    flexShrink: 0,
    gap: 12,
  };
}

function sheetActionRowStyle(): ViewStyle {
  return {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  };
}

/** A light-outline control: transparent, one hairline, no second surface. */
function outlineButtonStyle(): ViewStyle {
  return {
    flexShrink: 0,
    height: 30,
    paddingHorizontal: 12,
    paddingVertical: 0,
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: palette().border,
    backgroundColor: "transparent",
    alignItems: "center",
    justifyContent: "center",
  };
}

function outlineButtonTextStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 550,
    color: palette().textSecondary,
  };
}

/** Delete is a solid danger button in the footer, the same height as Edit. */
function deleteHoverBackground(): string {
  return resolvedScheme() === "light" ? "#C53B35" : "#E05B54";
}

function deleteLinkStyle(): ViewStyle {
  return {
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

function deleteLinkTextStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 550,
    color: palette().errorText,
  };
}

/** The copy and reset glyphs: one tight pair beside the switch, no outline. */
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

function deleteConfirmTitleStyle(): TextStyle {
  return {
    fontSize: typography.body,
    lineHeight: lineHeights.body,
    fontWeight: 550,
    color: palette().textPrimary,
  };
}

function deleteConfirmDescStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: palette().textSecondary,
  };
}

function deleteConfirmButtonStyle(): ViewStyle {
  return {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: radii.control,
    backgroundColor: palette().errorBg,
    borderWidth: 0,
  };
}

function deleteConfirmButtonTextStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 600,
    color: palette().errorText,
  };
}
