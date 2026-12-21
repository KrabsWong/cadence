/**
 * Settings: language, appearance, the OpenCode engine, and how Cadence
 * behaves when the window closes or a quick link arrives.
 *
 * Every row writes through the store, which persists to the Rust core, so
 * the choice survives a restart without a save button. Signals are read
 * inside JSX expressions only, so each binding follows the store on its own.
 */

import { Image, Scroll, Text, View, effect, signal } from "nsh";
import type { ImageAsset, ImageStyle, InputStyle } from "nsh";
import { Button, Input, Popover, Progress, Select, Switch, Tab, Tabs, Tooltip } from "nsh/base";
import { t } from "nsh/i18n";
import appIcon from "../../assets/icon.png";
import sendIcon from "../../assets/send.svg";
import updateCheckIcon from "../../assets/update-check.svg";
import updateDownIcon from "../../assets/update-down.svg";
import { appVersionLabel } from "../appMeta";
import { DEFAULT_SETTINGS } from "../api/chrono";
import type { NotificationChannel, Settings } from "../api/chrono";
import type { JSX } from "nsh";
import {
  deleteNotificationChannel,
  env,
  exitSettings,
  models,
  notificationChannels,
  openCreateNotificationChannel,
  openEditNotificationChannel,
  palette,
  refreshModels,
  refreshingModels,
  resolvedScheme,
  settings,
  showToast,
  testNotificationChannel,
  toggleNotificationChannel,
  updateSettings,
} from "../state/appStore";
import type { Palette, ThemePreference } from "../theme/tokens";
import { lineHeights, radii, typography } from "../theme/tokens";
import {
  armInstallOnQuitIfReady,
  availableUpdate,
  cancelUpdateDownload,
  checkForUpdatesInteractive,
  downloadProgress,
  formatBytes,
  installOnQuitArmed,
  installUpdateNow,
  lastCheckedAt,
  startDownloadUpdate,
  updateError,
  updatePhase,
  versionLabel,
} from "../updater";
import { createPageEnterMotion } from "./pageMotion";
import { switchThumbStyle, switchTrackStyle } from "./switchStyle";
import TitleTooltip from "./TitleTooltip";

/** `opencode-go/deepseek-v4.1-flash` reads better without the provider. */
function prettyModel(id: string): string {
  const slash = id.indexOf("/");
  return slash >= 0 ? id.slice(slash + 1) : id;
}

function currentSettings(): Settings {
  return settings() ?? DEFAULT_SETTINGS;
}

function isInstalled(): boolean {
  return env()?.opencodeInstalled === true;
}

function hasEgoLite(): boolean {
  return env()?.egoLiteInstalled === true;
}

function themePreference(): ThemePreference {
  const theme = currentSettings().theme;
  return theme === "light" || theme === "dark" ? theme : "system";
}

function languageLabel(): string {
  return currentSettings().locale === "en" ? "English" : "简体中文";
}

function splitModelId(id: string): { provider: string; name: string } {
  const slash = id.indexOf("/");
  if (slash < 0) return { provider: "", name: id };
  return { provider: id.slice(0, slash), name: id.slice(slash + 1) };
}

function modelLabel(): string {
  const current = currentSettings().opencodeModel;
  return current.length > 0 ? prettyModel(current) : t("modelEmpty");
}

function ModelPicker() {
  const open = signal(false);
  const query = signal("");

  function filteredModels(): string[] {
    const q = query().trim().toLowerCase();
    const list = models();
    if (q.length === 0) return list;
    return list.filter((id) => id.toLowerCase().includes(q));
  }

  function pick(id: string): void {
    open.set(false);
    query.set("");
    void updateSettings({ opencodeModel: id });
  }

  return (
    <Popover
      open={open()}
      onOpenChange={(event) => {
        open.set(event.open);
        if (!event.open) query.set("");
      }}
      placement="bottom"
      align="end"
      offset={6}
      trigger={
        <View
          testID="model-select-trigger"
          role="button"
          accessibilityLabel={t("settingsModel")}
          accessibilityState={{ expanded: open() }}
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            minWidth: 198,
            maxWidth: 276,
            paddingHorizontal: 12,
            paddingVertical: 7,
            borderRadius: radii.control,
            backgroundColor: palette().well,
          }}
          hoverStyle={{ backgroundColor: palette().cardHover }}
          tooltip={
            <TitleTooltip
              text={() => currentSettings().opencodeModel || modelLabel()}
              minUnits={16}
            />
          }
        >
          <Text
            style={{
              flexShrink: 1,
              fontSize: typography.caption,
              lineHeight: lineHeights.caption,
              fontWeight: 500,
              color: palette().textPrimary,
              numberOfLines: 1,
            }}
          >
            {modelLabel()}
          </Text>
          <Text
            style={{
              fontSize: typography.caption,
              lineHeight: lineHeights.caption,
              color: palette().textTertiary,
            }}
          >
            ▾
          </Text>
        </View>
      }
      popupStyle={{
        width: 360,
        backgroundColor: palette().overlay,
        borderWidth: 1,
        borderColor: palette().border,
        borderRadius: radii.card,
        padding: 8,
        gap: 8,
      }}
    >
      <Input
        testID="model-search-input"
        value={query()}
        placeholder={t("modelSearchPlaceholder")}
        accessibilityLabel={t("modelSearchPlaceholder")}
        onChange={(event) => query.set(event.value)}
        style={{
          paddingHorizontal: 10,
          paddingVertical: 7,
          borderRadius: radii.control,
          backgroundColor: palette().well,
          fontSize: typography.caption,
          lineHeight: lineHeights.caption,
          color: palette().textPrimary,
          placeholderColor: palette().textTertiary,
        }}
      />
      <Scroll style={{ maxHeight: 240 }} scrollbar={false}>
        <View style={{ gap: 2 }}>
          <If
            when={filteredModels().length > 0}
            else={
              <Text
                style={{
                  paddingVertical: 18,
                  textAlign: "center",
                  fontSize: typography.caption,
                  lineHeight: lineHeights.caption,
                  color: palette().textTertiary,
                }}
              >
                {t("modelNoMatches")}
              </Text>
            }
          >
            <Each of={filteredModels()} key={(id) => id}>
              {(id) => {
                const selected = () => currentSettings().opencodeModel === id();
                return (
                  <Button
                    accessibilityLabel={id()}
                    tooltip={<TitleTooltip text={() => id()} minUnits={20} />}
                    onPress={() => pick(id())}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 10,
                      paddingHorizontal: 10,
                      paddingVertical: 7,
                      borderRadius: 7,
                      backgroundColor: selected() ? palette().accentSoft : "transparent",
                    }}
                    hoverStyle={{
                      backgroundColor: selected() ? palette().accentSoft : palette().well,
                    }}
                  >
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text
                        style={{
                          fontSize: typography.caption,
                          lineHeight: lineHeights.caption,
                          fontWeight: selected() ? 600 : 500,
                          color: selected() ? palette().accentText : palette().textPrimary,
                          numberOfLines: 1,
                        }}
                      >
                        {splitModelId(id()).name}
                      </Text>
                    </View>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
                      <If when={splitModelId(id()).provider.length > 0}>
                        <Text
                          style={{
                            fontSize: typography.caption,
                            lineHeight: lineHeights.caption,
                            color: palette().textTertiary,
                            numberOfLines: 1,
                          }}
                        >
                          {splitModelId(id()).provider}
                        </Text>
                      </If>
                      <If when={selected()}>
                        <Text style={{ fontSize: typography.caption, color: palette().accentText }}>✓</Text>
                      </If>
                    </View>
                  </Button>
                );
              }}
            </Each>
          </If>
        </View>
      </Scroll>
    </Popover>
  );
}

function channelHint(channel: NotificationChannel): string {
  const parts: string[] = [];
  if (channel.hasSecret && channel.secretPreview.length > 0) {
    parts.push(t("notificationSecretHint", { preview: channel.secretPreview }));
  }
  if (channel.kind === "discord_webhook" && channel.threadId.length > 0) {
    parts.push(t("notificationThreadHint", { id: channel.threadId }));
  }
  if (channel.kind === "discord_bot" && channel.defaultChannelId.length > 0) {
    parts.push(t("notificationChannelHint", { id: channel.defaultChannelId }));
  }
  if (channel.kind === "telegram_bot" && channel.defaultChatId.length > 0) {
    parts.push(t("notificationTelegramChatHint", { id: channel.defaultChatId }));
  }
  return parts.join(" · ");
}

export default function SettingsView() {
  const enterMotion = createPageEnterMotion();
  const confirmingDeleteId = signal<string | null>(null);
  const deletingId = signal<string | null>(null);
  const testingId = signal<string | null>(null);

  async function runTest(channel: NotificationChannel): Promise<void> {
    if (testingId() !== null) return;
    testingId.set(channel.id);
    try {
      await testNotificationChannel(channel.id);
    } finally {
      testingId.set(null);
    }
  }

  async function confirmDelete(channel: NotificationChannel): Promise<void> {
    if (deletingId() !== null) return;
    deletingId.set(channel.id);
    try {
      const deleted = await deleteNotificationChannel(channel);
      if (deleted) confirmingDeleteId.set(null);
    } finally {
      deletingId.set(null);
    }
  }

  return (
    <View testID="settings-view" style={{ flex: 1, ...enterMotion.style }}>
      {/* The fixed top bar: the pure-icon way back, then the page heading.
          It stays put while only the settings below scroll. */}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          paddingHorizontal: 22,
          paddingTop: 4,
          paddingBottom: 12,
          flexShrink: 0,
        }}
      >
        <View
          testID="settings-back"
          role="button"
          accessibilityLabel={t("back")}
          onPress={exitSettings}
          style={{
            height: 24,
            paddingRight: 2,
            flexShrink: 0,
            alignItems: "center",
            justifyContent: "center",
          }}
          hoverStyle={{ opacity: 0.65 }}
        >
          <Text
            style={{
              fontSize: 20,
              lineHeight: 20,
              fontWeight: 400,
              color: palette().textSecondary,
            }}
          >
            ‹
          </Text>
        </View>
        <Text
          style={{
            fontSize: typography.title,
            lineHeight: lineHeights.title,
            fontWeight: 600,
            color: palette().textPrimary,
          }}
        >
          {t("tabSettings")}
        </Text>
      </View>

      {/* The scroll edge between the fixed bar and the settings, full width. */}
      <View
        testID="settings-divider"
        style={{ height: 1, flexShrink: 0, backgroundColor: palette().divider }}
      />

      <Scroll
        testID="settings-scroll"
        style={{ flex: 1 }}
        contentStyle={{
          paddingHorizontal: 22,
          paddingTop: 14,
          paddingBottom: 32,
          gap: 24,
        }}
        scrollbar={false}
      >
        <Section title={t("settingsGeneral")}>
          <Row title={t("settingsLanguage")}>
            <Select
              items={[
                { value: "zh-CN", title: "简体中文" },
                { value: "en", title: "English" },
              ]}
              value={currentSettings().locale === "en" ? "en" : "zh-CN"}
              accessibilityLabel={t("settingsLanguage")}
              popupStyle={popupStyle(palette())}
              itemStyle={itemStyle(palette())}
              onChange={(event) => {
                if (event.value) void updateSettings({ locale: event.value });
              }}
              trigger={<LanguageTrigger />}
            />
          </Row>
          <Row title={t("settingsAppearance")}>
            <SegmentTrack accessibilityLabel={t("settingsAppearance")}>
              <Segment value="system" label={t("themeSystem")} />
              <Segment value="light" label={t("themeLight")} />
              <Segment value="dark" label={t("themeDark")} />
            </SegmentTrack>
          </Row>
          <View style={insetDividerStyle()} />
          <DeviceNameField />
        </Section>

        <UpdateSection />

        <Section title={t("settingsEngine")}>
          <Row
            title={t("settingsStatus")}
            description={isInstalled() ? t("statusReadyDesc") : t("statusMissingDesc")}
          >
            <Badge
              label={isInstalled() ? t("statusReady") : t("statusMissing")}
              soft={isInstalled() ? palette().accentSoft : palette().warnSoft}
              text={isInstalled() ? palette().accentText : palette().warnText}
            />
          </Row>

          <Row title={t("settingsModel")} description={t("settingsModelDesc")}>
            <ModelPicker />
            <Button
              testID="refresh-models"
              accessibilityLabel={t("modelRefresh")}
              busy={refreshingModels()}
              disabled={refreshingModels()}
              onPress={() => {
                void refreshModels();
              }}
              style={{
                paddingHorizontal: 11,
                paddingVertical: 7,
                borderRadius: radii.control,
                backgroundColor: palette().well,
              }}
              hoverStyle={{ backgroundColor: palette().cardHover }}
              disabledStyle={{ opacity: 0.6 }}
            >
              <Text
                style={{
                  fontSize: typography.caption,
                  lineHeight: lineHeights.caption,
                  fontWeight: 500,
                  color: palette().textSecondary,
                }}
              >
                ↻ {t("modelRefresh")}
              </Text>
            </Button>
          </Row>

          <Row
            title={t("settingsBrowser")}
            description={hasEgoLite() ? t("settingsBrowserDescOn") : t("settingsBrowserDescOff")}
          >
            <Toggle
              label={t("settingsBrowser")}
              checked={currentSettings().browserBoostEnabled}
              disabled={!hasEgoLite()}
              onChange={(checked) => {
                void updateSettings({ browserBoostEnabled: checked });
              }}
            />
          </Row>
        </Section>

        <Section title={t("settingsRuntime")}>
          <Row title={t("settingsHideOnClose")} description={t("settingsHideOnCloseDesc")}>
            <Toggle
              label={t("settingsHideOnClose")}
              checked={currentSettings().hideOnClose}
              onChange={(checked) => {
                void updateSettings({ hideOnClose: checked });
              }}
            />
          </Row>
          <Row title={t("settingsExternal")} description={t("settingsExternalDesc")}>
            <Toggle
              label={t("settingsExternal")}
              checked={currentSettings().webhookGlobalEnabled}
              onChange={(checked) => {
                void updateSettings({ webhookGlobalEnabled: checked });
              }}
            />
          </Row>
        </Section>

        <Section title={t("settingsNotifications")}>
          <If when={notificationChannels().length === 0}>
            <View testID="notification-empty" style={notificationEmptyStyle()}>
              <Text style={notificationEmptyTextStyle()}>{t("notificationEmpty")}</Text>
            </View>
          </If>
          <If when={notificationChannels().length > 0}>
            <Each of={notificationChannels()} key={(channel) => channel.id}>
              {(channel, index) => {
                const confirming = () => confirmingDeleteId() === channel().id;
                return (
                  <View>
                    <View
                      testID={`notification-channel-${channel().id}`}
                      style={notificationRowStyle()}
                    >
                      <View style={notificationTopRowStyle()}>
                        <View style={channelTitleRowStyle()}>
                          <Button
                            testID={`notification-edit-${channel().id}`}
                            accessibilityLabel={`${t("notificationEdit")} ${channel().name}`}
                            tooltip={<ActionTooltip label={() => t("notificationEditHint")} />}
                            onPress={() => openEditNotificationChannel(channel())}
                            style={channelTitleButtonStyle()}
                          >
                            <Text
                              style={channelNameStyle()}
                              hoverStyle={channelNameHoverStyle()}
                            >
                              {channel().name}
                            </Text>
                          </Button>
                          <Badge
                            label={
                              channel().kind === "discord_bot"
                                ? t("notificationKindBot")
                                : channel().kind === "telegram_bot"
                                  ? t("notificationKindTelegram")
                                  : t("notificationKindWebhook")
                            }
                            soft={palette().infoSoft}
                            text={palette().infoText}
                          />
                        </View>
                        <If when={!confirming()}>
                          <Switch
                            testID={`notification-switch-${channel().id}`}
                            checked={channel().enabled}
                            accessibilityLabel={t("notificationEnabled")}
                            onChange={(event) => {
                              void toggleNotificationChannel(channel(), event.checked);
                            }}
                            style={{ flexShrink: 0 }}
                            trackStyle={switchTrackStyle(channel().enabled)}
                            thumbStyle={switchThumbStyle(channel().enabled)}
                          />
                        </If>
                      </View>

                      <If when={!confirming()}>
                        <View style={notificationBottomRowStyle()}>
                          <View style={notificationHintGroupStyle()}>
                            <Text style={channelHintStyle()}>
                              {channelHint(channel())}
                            </Text>
                            <IconAction
                              testID={`notification-test-${channel().id}`}
                              icon={sendIcon}
                              label={
                                testingId() === channel().id
                                  ? t("notificationTesting")
                                  : t("notificationTest")
                              }
                              busy={testingId() === channel().id}
                              disabled={testingId() !== null}
                              onPress={() => {
                                void runTest(channel());
                              }}
                            />
                          </View>
                          <DangerAction
                            testID={`notification-delete-${channel().id}`}
                            label={t("notificationDelete")}
                            onPress={() => confirmingDeleteId.set(channel().id)}
                          />
                        </View>
                      </If>

                      <If when={confirming()}>
                        <View
                          testID={`notification-delete-confirm-${channel().id}`}
                          style={notificationBottomRowStyle()}
                        >
                          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                            <Text style={deleteConfirmTitleStyle()}>
                              {t("notificationDeleteConfirmTitle", { name: channel().name })}
                            </Text>
                            <Text style={channelHintStyle()}>
                              {t("notificationDeleteConfirmDesc")}
                            </Text>
                          </View>
                          <View style={channelActionsStyle()}>
                            <QuietAction
                              testID={`notification-delete-cancel-${channel().id}`}
                              label={t("notificationCancel")}
                              disabled={deletingId() !== null}
                              onPress={() => confirmingDeleteId.set(null)}
                            />
                            <DangerAction
                              testID={`notification-delete-confirm-action-${channel().id}`}
                              label={
                                deletingId() === channel().id
                                  ? t("notificationDeleting")
                                  : t("notificationDeleteConfirmAction")
                              }
                              disabled={deletingId() !== null}
                              onPress={() => {
                                void confirmDelete(channel());
                              }}
                            />
                          </View>
                        </View>
                      </If>
                    </View>
                    <If when={index() + 1 < notificationChannels().length}>
                      <View style={insetDividerStyle()} />
                    </If>
                  </View>
                );
              }}
            </Each>
          </If>
          <View style={insetDividerStyle()} />
          <View style={addChannelRowStyle()}>
            <Button
              testID="notification-add-button"
              accessibilityLabel={t("notificationAdd")}
              onPress={openCreateNotificationChannel}
              style={addChannelButtonStyle()}
              hoverStyle={{ backgroundColor: palette().cardHover }}
            >
              <Text style={addChannelTextStyle()}>{t("notificationAdd")}</Text>
            </Button>
          </View>
          <View style={insetDividerStyle()} />
          <NotificationRelayFields />
        </Section>
      </Scroll>
    </View>
  );
}

/* ------------------------------------------------------------------ */
/* Pieces                                                              */
/* ------------------------------------------------------------------ */

function relayUrlLooksValid(value: string): boolean {
  return (
    value.length === 0 ||
    (value.startsWith("https://") && value.length > 8 && !/\s/.test(value))
  );
}

/** Device name carried by notifications: drafts stay local, then save after a beat or on blur. */
function DeviceNameField() {
  const draft = signal((currentSettings().deviceName ?? "").trim());
  const focused = signal(false);
  let saveTimer: number | undefined;

  // Settings arrive asynchronously; follow the saved value (including the
  // default machine name restored by clearing) whenever the field is not focused.
  effect(() => {
    const latest = (currentSettings().deviceName ?? "").trim();
    if (!focused()) {
      draft.set(latest);
    }
  });

  function commit(): void {
    const raw = draft();
    const value = raw.trim();
    const current = (currentSettings().deviceName ?? "").trim();
    if (value !== raw) draft.set(value);
    if (value === current) return;
    void updateSettings({ deviceName: value });
  }

  function flush(): void {
    if (saveTimer !== undefined) clearTimeout(saveTimer);
    saveTimer = undefined;
    commit();
    focused.set(false);
  }

  function changeDeviceName(raw: string): void {
    draft.set(raw);
    if (saveTimer !== undefined) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = undefined;
      commit();
    }, 60);
  }

  return (
    <View testID="settings-device-name" style={relayFieldsStyle()}>
      <View style={relayFieldStyle()}>
        <Text style={relayLabelStyle()}>{t("settingsDeviceName")}</Text>
        <Input
          testID="settings-device-name-input"
          value={draft()}
          placeholder={t("settingsDeviceNamePlaceholder")}
          accessibilityLabel={t("settingsDeviceName")}
          onFocus={() => focused.set(true)}
          onChange={(event) => changeDeviceName(event.value)}
          onBlur={flush}
          onSubmit={() => flush()}
          style={relayInputStyle()}
        />
        <Text style={relayTipStyle()}>{t("settingsDeviceNameDesc")}</Text>
      </View>
    </View>
  );
}

/** Optional relay URL and key: drafts stay local, then save after a beat or on blur. */
function NotificationRelayFields() {
  const urlDraft = signal((currentSettings().notificationRelayUrl ?? "").trim());
  const keyDraft = signal((currentSettings().notificationRelayKey ?? "").trim());
  const reportUrlDraft = signal((currentSettings().reportBaseUrl ?? "").trim());
  let urlTimer: number | undefined;
  let keyTimer: number | undefined;
  let reportUrlTimer: number | undefined;

  function commitUrl(showInvalid: boolean): void {
    const value = urlDraft().trim();
    const current = (currentSettings().notificationRelayUrl ?? "").trim();
    urlDraft.set(value);
    if (value === current) return;
    if (!relayUrlLooksValid(value)) {
      if (showInvalid) {
        urlDraft.set(current);
        showToast(t("settingsNotificationRelayInvalid"));
      }
      return;
    }
    void updateSettings({ notificationRelayUrl: value });
  }

  function flushUrl(): void {
    if (urlTimer !== undefined) clearTimeout(urlTimer);
    urlTimer = undefined;
    commitUrl(true);
  }

  function changeUrl(raw: string): void {
    urlDraft.set(raw);
    if (urlTimer !== undefined) clearTimeout(urlTimer);
    urlTimer = undefined;
    if (relayUrlLooksValid(raw.trim())) {
      urlTimer = setTimeout(() => {
        urlTimer = undefined;
        commitUrl(false);
      }, 60);
    }
  }

  function commitKey(): void {
    const value = keyDraft().trim();
    const current = (currentSettings().notificationRelayKey ?? "").trim();
    keyDraft.set(value);
    if (value === current) return;
    void updateSettings({ notificationRelayKey: value });
  }

  function flushKey(): void {
    if (keyTimer !== undefined) clearTimeout(keyTimer);
    keyTimer = undefined;
    commitKey();
  }

  function changeKey(raw: string): void {
    keyDraft.set(raw);
    if (keyTimer !== undefined) clearTimeout(keyTimer);
    keyTimer = setTimeout(() => {
      keyTimer = undefined;
      commitKey();
    }, 60);
  }

  function commitReportUrl(showInvalid: boolean): void {
    const value = reportUrlDraft().trim();
    const current = (currentSettings().reportBaseUrl ?? "").trim();
    reportUrlDraft.set(value);
    if (value === current) return;
    if (!relayUrlLooksValid(value)) {
      if (showInvalid) {
        reportUrlDraft.set(current);
        showToast(t("settingsReportBaseUrlInvalid"));
      }
      return;
    }
    void updateSettings({ reportBaseUrl: value });
  }

  function flushReportUrl(): void {
    if (reportUrlTimer !== undefined) clearTimeout(reportUrlTimer);
    reportUrlTimer = undefined;
    commitReportUrl(true);
  }

  function changeReportUrl(raw: string): void {
    reportUrlDraft.set(raw);
    if (reportUrlTimer !== undefined) clearTimeout(reportUrlTimer);
    reportUrlTimer = undefined;
    if (relayUrlLooksValid(raw.trim())) {
      reportUrlTimer = setTimeout(() => {
        reportUrlTimer = undefined;
        commitReportUrl(false);
      }, 60);
    }
  }

  return (
    <View testID="settings-notification-relay" style={relayFieldsStyle()}>
      <View style={relayFieldStyle()}>
        <Text style={relayLabelStyle()}>{t("settingsNotificationRelay")}</Text>
        <Input
          testID="settings-notification-relay-url-input"
          value={urlDraft()}
          placeholder={t("settingsNotificationRelayPlaceholder")}
          accessibilityLabel={t("settingsNotificationRelay")}
          onChange={(event) => changeUrl(event.value)}
          onBlur={flushUrl}
          onSubmit={() => flushUrl()}
          style={relayInputStyle()}
        />
        <Text style={relayTipStyle()}>{t("settingsNotificationRelayDesc")}</Text>
      </View>
      <View style={relayFieldStyle()}>
        <Text style={relayLabelStyle()}>{t("settingsNotificationRelayKey")}</Text>
        <Input
          testID="settings-notification-relay-key-input"
          value={keyDraft()}
          placeholder={t("settingsNotificationRelayKeyPlaceholder")}
          accessibilityLabel={t("settingsNotificationRelayKey")}
          onChange={(event) => changeKey(event.value)}
          onBlur={flushKey}
          onSubmit={() => flushKey()}
          style={relayInputStyle()}
        />
        <Text style={relayTipStyle()}>{t("settingsNotificationRelayKeyDesc")}</Text>
      </View>
      <View testID="settings-report-base-url" style={relayFieldStyle()}>
        <Text style={relayLabelStyle()}>{t("settingsReportBaseUrl")}</Text>
        <Input
          testID="settings-report-base-url-input"
          value={reportUrlDraft()}
          placeholder={t("settingsReportBaseUrlPlaceholder")}
          accessibilityLabel={t("settingsReportBaseUrl")}
          onChange={(event) => changeReportUrl(event.value)}
          onBlur={flushReportUrl}
          onSubmit={() => flushReportUrl()}
          style={relayInputStyle()}
        />
        <Text style={relayTipStyle()}>{t("settingsReportBaseUrlDesc")}</Text>
      </View>
    </View>
  );
}

function Section(props: { title: string; testID?: string; children?: JSX.Element }) {
  return (
    <View testID={props.testID}>
      <Text
        style={{
          marginBottom: 8,
          paddingHorizontal: 2,
          fontSize: typography.caption,
          lineHeight: lineHeights.caption,
          fontWeight: 550,
          letterSpacing: 0.1,
          color: palette().textSecondary,
        }}
      >
        {props.title}
      </Text>
      <View
        style={{
          backgroundColor: palette().card,
          borderWidth: 1,
          borderColor: palette().border,
          borderRadius: radii.card,
          overflow: "hidden",
        }}
      >
        {props.children}
      </View>
    </View>
  );
}

function relativeCheckedTime(timestamp: number | null): string {
  if (timestamp === null) return t("updateLastCheckedJustNow");
  const elapsed = Math.max(0, Date.now() - timestamp);
  const minutes = Math.floor(elapsed / 60_000);
  if (minutes < 1) return t("updateLastCheckedJustNow");
  if (minutes < 60) return t("updateLastCheckedMinutes", { minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t("updateLastCheckedHours", { hours });
  const days = Math.floor(hours / 24);
  return t("updateLastCheckedDays", { days });
}

function formatProgressBytes(received: number, total: number): string {
  const totalText = formatBytes(total);
  const unit = totalText.split(" ").pop() ?? "MB";
  if (unit === "GB") {
    return `${(received / 1024 ** 3).toFixed(1)} / ${totalText}`;
  }
  if (unit === "MB") {
    return `${(received / 1024 ** 2).toFixed(1)} / ${totalText}`;
  }
  if (unit === "KB") {
    const kb = received / 1024;
    const text = kb >= 100 ? Math.round(kb).toString() : kb.toFixed(1);
    return `${text} / ${totalText}`;
  }
  return `${Math.round(received).toString()} / ${totalText}`;
}

function downloadStatusText(): string {
  const progress = downloadProgress();
  if (progress.percent === null) {
    return progress.received > 0
      ? formatBytes(progress.received)
      : t("updateDownloadPreparing");
  }
  if (progress.total !== null && progress.total > 0) {
    return `${progress.percent}% · ${formatProgressBytes(progress.received, progress.total)}`;
  }
  return `${progress.percent}%`;
}

function updateStatusTitle(): string {
  const phase = updatePhase();
  const version = versionLabel(availableUpdate()?.version ?? "");
  switch (phase) {
    case "idle":
      return t("updateStatusIdleTitle");
    case "checking":
      return t("updateStatusCheckingTitle");
    case "up-to-date":
      return t("updateStatusUpToDateTitle");
    case "available":
      return t("updateStatusAvailableTitle", { version });
    case "downloading":
      return t("updateStatusDownloadingTitle", { version });
    case "ready":
      return t("updateStatusReadyTitle", { version });
    case "restarting":
      return t("updateStatusRestartingTitle");
    case "error":
      return t("updateStatusErrorTitle");
  }
}

function updateStatusSubtitle(): string {
  const phase = updatePhase();
  const version = appVersionLabel();
  switch (phase) {
    case "idle":
      return t("updateStatusIdleSubtitle", { version });
    case "checking":
      return lastCheckedAt() !== null
        ? relativeCheckedTime(lastCheckedAt())
        : t("updateStatusCheckingSubtitle");
    case "up-to-date":
      return lastCheckedAt() !== null
        ? t("updateStatusUpToDateCheckedSubtitle", {
            version,
            checked: relativeCheckedTime(lastCheckedAt()),
          })
        : t("updateStatusUpToDateSubtitle", { version });
    case "available":
      return availableUpdate()?.canInstall === false
        ? t("updateStatusAvailableManualSubtitle")
        : t("updateStatusAvailableSubtitle");
    case "downloading":
      return downloadStatusText();
    case "ready":
      return installOnQuitArmed()
        ? t("updateStatusReadyArmedSubtitle")
        : t("updateStatusReadySubtitle");
    case "restarting":
      return t("updateStatusRestartingSubtitle");
    case "error":
      return updateError() ?? t("updateStatusErrorFallback");
  }
}

function updateBadgeBackground(): string {
  const phase = updatePhase();
  if (
    phase === "ready" ||
    phase === "restarting" ||
    phase === "available" ||
    phase === "downloading"
  ) {
    return palette().accent;
  }
  if (phase === "checking") return palette().accentSoft;
  return palette().well;
}

function updateBadgeIcon(): ImageAsset | null {
  const phase = updatePhase();
  if (phase === "ready" || phase === "restarting" || phase === "up-to-date") {
    return updateCheckIcon;
  }
  if (phase === "available" || phase === "downloading") return updateDownIcon;
  return null;
}

function updateBadgeGlyph(): string {
  const phase = updatePhase();
  if (phase === "checking") return "…";
  return "•";
}

function updateBadgeTextColor(): string {
  const phase = updatePhase();
  if (
    phase === "ready" ||
    phase === "restarting" ||
    phase === "available" ||
    phase === "downloading"
  ) {
    return "#FFFFFF";
  }
  if (phase === "checking") return palette().accentText;
  return palette().textTertiary;
}

function UpdateSection() {
  return (
    <Section title={t("settingsUpdates")} testID="settings-update-section">
      <View testID="settings-update-status-row" style={updateStatusRowStyle()}>
        <View
          style={{
            width: 36,
            height: 36,
            flexShrink: 0,
            position: "relative",
          }}
        >
          <Image
            src={appIcon}
            style={{ width: 36, height: 36, borderRadius: 8 }}
          />
          <View
            style={{
              position: "absolute",
              right: -2,
              bottom: -2,
              width: 16,
              height: 16,
              borderRadius: 8,
              borderWidth: 2,
              borderColor: palette().card,
              backgroundColor: updateBadgeBackground(),
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <If
              when={updateBadgeIcon() !== null}
              else={
                <Text
                  style={{
                    fontSize: 9,
                    lineHeight: 12,
                    fontWeight: 700,
                    color: updateBadgeTextColor(),
                  }}
                >
                  {updateBadgeGlyph()}
                </Text>
              }
            >
              <Image
                src={updateBadgeIcon() ?? updateCheckIcon}
                style={{
                  width: 9,
                  height: 9,
                  tintColor: updateBadgeTextColor(),
                }}
              />
            </If>
          </View>
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
          <Text style={updateStatusTitleStyle()}>{updateStatusTitle()}</Text>
          <Text style={updateStatusSubtitleStyle()}>{updateStatusSubtitle()}</Text>
          <If when={updatePhase() === "downloading"}>
            <Progress
              testID="update-progress-bar"
              value={downloadProgress().percent ?? 0}
              indeterminate={downloadProgress().percent === null}
              accessibilityLabel={t("updateProgressLabel")}
              style={{ width: "100%", marginTop: 4 }}
              trackStyle={{
                height: 4,
                borderRadius: 2,
                backgroundColor: palette().well,
              }}
              indicatorStyle={{
                height: 4,
                borderRadius: 2,
                backgroundColor: palette().accent,
              }}
            />
          </If>
        </View>
        <View style={{ flexShrink: 0 }}>
          <UpdateActionControl />
        </View>
      </View>
      <View style={insetDividerStyle()} />
      <Row
        title={t("settingsAutoDownloadUpdates")}
        description={t("settingsAutoDownloadUpdatesDesc")}
      >
        <Toggle
          testID="settings-auto-download-switch"
          label={t("settingsAutoDownloadUpdates")}
          checked={currentSettings().autoDownloadUpdates}
          onChange={(checked) => {
            void updateSettings({ autoDownloadUpdates: checked });
          }}
        />
      </Row>
      <View style={insetDividerStyle()} />
      <Row
        title={t("settingsInstallOnQuit")}
        description={t("settingsInstallOnQuitDesc")}
      >
        <Toggle
          testID="settings-install-on-quit-switch"
          label={t("settingsInstallOnQuit")}
          checked={currentSettings().installUpdatesOnQuit}
          onChange={(checked) => {
            void updateSettings({ installUpdatesOnQuit: checked }).then(() => {
              if (checked) void armInstallOnQuitIfReady();
            });
          }}
        />
      </Row>
    </Section>
  );
}

function UpdateActionControl() {
  // Every signal read lives inside JSX expressions here: nsh re-runs those
  // bindings on change, while a component body itself runs only on mount.
  return (
    <View style={{ flexShrink: 0 }}>
      <If when={updatePhase() === "checking"}>
        <UpdateActionButton
          testID="update-check-button"
          label={t("updateChecking")}
          variant="secondary"
          busy
          disabled
          onPress={() => {}}
        />
      </If>
      <If when={updatePhase() === "downloading"}>
        <UpdateActionButton
          testID="update-cancel-button"
          label={t("updateCancel")}
          variant="quiet"
          onPress={cancelUpdateDownload}
        />
      </If>
      <If when={updatePhase() === "available"}>
        <UpdateActionButton
          testID="update-download-button"
          label={
            availableUpdate()?.canInstall === false
              ? t("updateOpenRelease")
              : t("updateDownload")
          }
          variant="secondary"
          onPress={() => {
            const update = availableUpdate();
            if (update === null) return;
            if (update.canInstall) {
              void startDownloadUpdate();
            } else {
              void installUpdateNow();
            }
          }}
        />
      </If>
      <If when={updatePhase() === "ready" || updatePhase() === "restarting"}>
        <UpdateActionButton
          testID="update-restart-button"
          label={t("updateRestartNow")}
          variant="primary"
          busy={updatePhase() === "restarting"}
          disabled={updatePhase() === "restarting"}
          onPress={() => {
            void installUpdateNow();
          }}
        />
      </If>
      <If
        when={
          updatePhase() === "idle" ||
          updatePhase() === "up-to-date" ||
          updatePhase() === "error"
        }
      >
        <UpdateActionButton
          testID="update-check-button"
          label={t("updateCheckNow")}
          variant="secondary"
          onPress={() => {
            void checkForUpdatesInteractive();
          }}
        />
      </If>
    </View>
  );
}

function UpdateActionButton(props: {
  testID: string;
  label: string;
  variant: "primary" | "secondary" | "quiet";
  busy?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <Button
      testID={props.testID}
      accessibilityLabel={props.label}
      busy={props.busy ?? false}
      disabled={props.disabled ?? false}
      onPress={props.onPress}
      style={updateButtonStyle(props.variant)}
      hoverStyle={
        props.variant === "primary"
          ? {
              backgroundColor:
                resolvedScheme() === "light" ? "#327A5E" : "#58AD8B",
            }
          : { backgroundColor: palette().cardHover }
      }
      disabledStyle={{ opacity: 0.55 }}
    >
      <Text style={updateButtonTextStyle(props.variant)}>{props.label}</Text>
    </Button>
  );
}

function updateStatusRowStyle() {
  return {
    flexDirection: "row" as const,
    alignItems: "center" as const,
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
  };
}

function updateStatusTitleStyle() {
  return {
    fontSize: typography.body,
    lineHeight: lineHeights.body,
    fontWeight: 550,
    color: palette().textPrimary,
    numberOfLines: 1,
  };
}

function updateStatusSubtitleStyle() {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: palette().textTertiary,
    numberOfLines: 1,
  };
}

function updateButtonStyle(variant: "primary" | "secondary" | "quiet") {
  if (variant === "primary") {
    return {
      height: 28,
      paddingHorizontal: 14,
      paddingVertical: 0,
      borderRadius: radii.pill,
      backgroundColor: palette().accent,
      alignItems: "center" as const,
      justifyContent: "center" as const,
      flexShrink: 0,
    };
  }
  if (variant === "quiet") {
    return {
      height: 28,
      paddingHorizontal: 8,
      paddingVertical: 0,
      borderRadius: radii.pill,
      backgroundColor: "transparent",
      alignItems: "center" as const,
      justifyContent: "center" as const,
      flexShrink: 0,
    };
  }
  return {
    height: 28,
    paddingHorizontal: 12,
    paddingVertical: 0,
    borderRadius: radii.pill,
    backgroundColor: palette().well,
    alignItems: "center" as const,
    justifyContent: "center" as const,
    flexShrink: 0,
  };
}

function updateButtonTextStyle(variant: "primary" | "secondary" | "quiet") {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: variant === "primary" ? 600 : 500,
    color: variant === "primary" ? "#FFFFFF" : palette().textSecondary,
    numberOfLines: 1,
  };
}

/** One row in a group: regular height and air, never a rule between rows. */
function Row(props: {
  title: string;
  description?: string;
  children?: JSX.Element;
}) {
  const hasDescription = props.description !== undefined;
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: hasDescription ? "flex-start" : "center",
        justifyContent: "space-between",
        gap: 14,
        minHeight: 44,
        paddingHorizontal: 14,
        paddingVertical: 12,
      }}
    >
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text
          style={{
            fontSize: typography.body,
            fontWeight: 500,
            lineHeight: lineHeights.body,
            color: palette().textPrimary,
          }}
        >
          {props.title}
        </Text>
        <If when={hasDescription}>
          <Text
            style={{
              marginTop: 4,
              fontSize: typography.caption,
              lineHeight: lineHeights.caption,
              color: palette().textTertiary,
            }}
          >
            {props.description}
          </Text>
        </If>
      </View>
      <View
        style={{
          flexShrink: 0,
          flexDirection: "row",
          alignItems: hasDescription ? "flex-start" : "center",
          gap: 8,
        }}
      >
        {props.children}
      </View>
    </View>
  );
}

function LanguageTrigger() {
  return (
    <View testID="language-select" style={triggerStyle()}>
      <Text
        style={{
          fontSize: typography.caption,
          lineHeight: lineHeights.caption,
          fontWeight: 500,
          color: palette().textPrimary,
        }}
      >
        {languageLabel()}
      </Text>
      <Text
        style={{
          fontSize: typography.caption,
          lineHeight: lineHeights.caption,
          color: palette().textTertiary,
        }}
      >
        ▾
      </Text>
    </View>
  );
}

function triggerStyle() {
  return {
    flexDirection: "row" as const,
    alignItems: "center" as const,
    justifyContent: "space-between" as const,
    gap: 10,
    minWidth: 132,
    maxWidth: 220,
    paddingHorizontal: 12,
    paddingVertical: 7,
    backgroundColor: palette().well,
    borderRadius: radii.control,
  };
}

/** The recessed track of an in-place mode switch: a native sliding pill. */
function SegmentTrack(props: { accessibilityLabel: string; children?: JSX.Element }) {
  return (
    <Tabs
      orientation="horizontal"
      accessibilityLabel={props.accessibilityLabel}
      style={{
        flexDirection: "row",
        alignItems: "center",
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
      {props.children}
    </Tabs>
  );
}

/** One segment: a flat label over the track's native pill, never an underline. */
function Segment(props: { value: ThemePreference; label: string }) {
  return (
    <Tab
      selected={themePreference() === props.value}
      accessibilityLabel={props.label}
      onPress={() => {
        void updateSettings({ theme: props.value });
      }}
      style={{
        paddingHorizontal: 10,
        paddingVertical: 4,
        borderRadius: 5,
        backgroundColor: "transparent",
      }}
      hoverStyle={themePreference() === props.value ? undefined : { opacity: 0.85 }}
    >
      <Text
        style={{
          fontSize: typography.caption,
          lineHeight: lineHeights.caption,
          fontWeight: themePreference() === props.value ? 600 : 500,
          color:
            themePreference() === props.value
              ? palette().textPrimary
              : palette().textSecondary,
        }}
      >
        {props.label}
      </Text>
    </Tab>
  );
}

function Toggle(props: {
  testID?: string;
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <Switch
      testID={props.testID}
      checked={props.checked}
      disabled={props.disabled ?? false}
      accessibilityLabel={props.label}
      onChange={(event) => props.onChange(event.checked)}
      trackStyle={switchTrackStyle(props.checked)}
      thumbStyle={switchThumbStyle(props.checked)}
    />
  );
}

function Badge(props: { label: string; soft: string; text: string }) {
  return (
    <View
      style={{
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: 6,
        backgroundColor: props.soft,
      }}
    >
      <Text
        style={{
          fontSize: typography.caption,
          lineHeight: lineHeights.caption,
          fontWeight: 500,
          color: props.text,
        }}
      >
        {props.label}
      </Text>
    </View>
  );
}

/** A quiet text action: no box or hairline, only its word and a soft hover. */
function QuietAction(props: {
  testID: string;
  label: string;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <Button
      testID={props.testID}
      accessibilityLabel={props.label}
      disabled={props.disabled ?? false}
      onPress={props.onPress}
      style={{
        height: 22,
        paddingHorizontal: 4,
        paddingVertical: 0,
        borderRadius: 4,
        borderWidth: 0,
        backgroundColor: "transparent",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
      }}
      hoverStyle={{ backgroundColor: palette().cardHover }}
      disabledStyle={{ opacity: 0.5 }}
    >
      <Text
        style={{
          fontSize: typography.caption,
          lineHeight: lineHeights.caption,
          fontWeight: 500,
          color: palette().textSecondary,
          numberOfLines: 1,
        }}
      >
        {props.label}
      </Text>
    </Button>
  );
}

/** A quiet glyph action: one small line icon, named by its tooltip. */
function IconAction(props: {
  testID: string;
  icon: ImageAsset;
  label: string;
  busy?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <Button
      testID={props.testID}
      accessibilityLabel={props.label}
      disabled={props.disabled ?? false}
      tooltip={<ActionTooltip label={() => props.label} />}
      onPress={props.onPress}
      style={iconActionStyle()}
      hoverStyle={{ backgroundColor: palette().cardHover }}
      disabledStyle={{ opacity: 0.5 }}
    >
      <If
        when={props.busy === true}
        else={<Image src={props.icon} style={iconActionGlyphStyle()} />}
      >
        <Text style={iconBusyStyle()}>…</Text>
      </If>
    </Button>
  );
}

/** A high-risk action: the one strong button in the row, tinted red on red. */
function DangerAction(props: {
  testID: string;
  label: string;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <Button
      testID={props.testID}
      accessibilityLabel={props.label}
      disabled={props.disabled ?? false}
      onPress={props.onPress}
      style={dangerActionStyle()}
      hoverStyle={{ backgroundColor: dangerHoverBackground() }}
      disabledStyle={{ opacity: 0.55 }}
    >
      <Text style={dangerActionTextStyle()}>{props.label}</Text>
    </Button>
  );
}

function ActionTooltip(props: { label: () => string }) {
  return (
    <Tooltip
      placement="top"
      offset={6}
      delay={320}
      style={{
        paddingHorizontal: 8,
        paddingVertical: 4,
        borderRadius: radii.control,
        backgroundColor: palette().overlay,
        borderWidth: 1,
        borderColor: palette().border,
        boxShadow: "0 8px 20px #00000040",
      }}
    >
      <Text
        style={{
          fontSize: typography.caption,
          lineHeight: lineHeights.caption,
          color: palette().textPrimary,
        }}
      >
        {props.label()}
      </Text>
    </Tooltip>
  );
}

function insetDividerStyle() {
  return {
    height: 1,
    marginLeft: 12,
    marginRight: 12,
    backgroundColor: palette().divider,
  };
}

function relayFieldsStyle() {
  return {
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 12,
  };
}

function relayFieldStyle() {
  return { gap: 4 };
}

function relayLabelStyle() {
  return {
    fontSize: typography.body,
    lineHeight: lineHeights.body,
    fontWeight: 500,
    color: palette().textPrimary,
  };
}

function relayTipStyle() {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: palette().textTertiary,
  };
}

function relayInputStyle(): InputStyle {
  return {
    height: 32,
    paddingHorizontal: 10,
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

function notificationEmptyStyle() {
  return {
    paddingHorizontal: 14,
    paddingVertical: 14,
  };
}

function notificationEmptyTextStyle() {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: palette().textTertiary,
  };
}

/** Each channel is two quiet lines: identity and switch above, the subtle
 *  icon actions beside the hint, and the single strong Delete on the right. */
function notificationRowStyle() {
  return {
    gap: 2,
    paddingHorizontal: 14,
    paddingTop: 11,
    paddingBottom: 10,
  };
}

function notificationTopRowStyle() {
  return {
    flexDirection: "row" as const,
    alignItems: "center" as const,
    justifyContent: "space-between" as const,
    gap: 12,
  };
}

function notificationBottomRowStyle() {
  return {
    flexDirection: "row" as const,
    alignItems: "center" as const,
    justifyContent: "space-between" as const,
    gap: 10,
  };
}

function notificationHintGroupStyle() {
  return {
    flex: 1,
    minWidth: 0,
    flexDirection: "row" as const,
    alignItems: "center" as const,
    gap: 2,
  };
}

function channelTitleRowStyle() {
  return {
    minWidth: 0,
    flexDirection: "row" as const,
    alignItems: "center" as const,
    gap: 8,
  };
}

/** The channel name is the edit trigger: no separate edit glyph is needed. */
function channelTitleButtonStyle() {
  return {
    flexShrink: 1,
    minWidth: 0,
    paddingHorizontal: 0,
    paddingVertical: 0,
    borderRadius: 4,
    backgroundColor: "transparent",
    alignItems: "flex-start" as const,
    justifyContent: "center" as const,
  };
}

function channelNameStyle() {
  return {
    minWidth: 0,
    fontSize: typography.body,
    lineHeight: lineHeights.body,
    fontWeight: 500,
    color: palette().textPrimary,
    numberOfLines: 1,
  };
}

function channelNameHoverStyle() {
  return {
    textDecorationLine: "underline" as const,
    textDecorationColor: palette().textPrimary,
  };
}

function channelHintStyle() {
  return {
    flexShrink: 1,
    minWidth: 0,
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: palette().textTertiary,
    numberOfLines: 1,
  };
}

function deleteConfirmTitleStyle() {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 550,
    color: palette().textPrimary,
  };
}

function channelActionsStyle() {
  return {
    flexShrink: 0,
    flexDirection: "row" as const,
    alignItems: "center" as const,
    gap: 3,
  };
}

function iconActionStyle() {
  return {
    width: 20,
    height: 20,
    paddingHorizontal: 0,
    paddingVertical: 0,
    borderRadius: 5,
    borderWidth: 0,
    backgroundColor: "transparent",
    alignItems: "center" as const,
    justifyContent: "center" as const,
    flexShrink: 0,
  };
}

function iconActionGlyphStyle(): ImageStyle {
  return {
    width: 12,
    height: 12,
    tintColor: palette().textTertiary,
  };
}

function iconBusyStyle() {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 600,
    color: palette().textTertiary,
  };
}

function dangerTextColor(): string {
  return resolvedScheme() === "light" ? "#B54646" : "#E58F8F";
}

function dangerBackground(): string {
  return resolvedScheme() === "light" ? "#D9777724" : "#D977772E";
}

function dangerHoverBackground(): string {
  return resolvedScheme() === "light" ? "#D9777734" : "#D977773D";
}

function dangerActionStyle() {
  return {
    height: 26,
    paddingHorizontal: 9,
    paddingVertical: 0,
    borderRadius: radii.control,
    borderWidth: 0,
    backgroundColor: dangerBackground(),
    alignItems: "center" as const,
    justifyContent: "center" as const,
    flexShrink: 0,
  };
}

function dangerActionTextStyle() {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 600,
    color: dangerTextColor(),
    numberOfLines: 1,
  };
}

function addChannelRowStyle() {
  return {
    paddingHorizontal: 10,
    paddingVertical: 8,
  };
}

function addChannelButtonStyle() {
  return {
    alignSelf: "flex-start" as const,
    paddingHorizontal: 6,
    paddingVertical: 4,
    borderRadius: radii.control,
    backgroundColor: "transparent",
  };
}

function addChannelTextStyle() {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 550,
    color: palette().accentText,
    numberOfLines: 1,
  };
}

function popupStyle(p: Palette) {
  return {
    backgroundColor: p.overlay,
    borderWidth: 1,
    borderColor: p.border,
    borderRadius: radii.card,
    padding: 6,
    boxShadow: "0 18px 40px #00000040",
  };
}

function itemStyle(p: Palette) {
  return {
    fontSize: typography.caption,
    color: p.textPrimary,
    paddingHorizontal: 8,
    paddingVertical: 8,
    borderRadius: 7,
  };
}
