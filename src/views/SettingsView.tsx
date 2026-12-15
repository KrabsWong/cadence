/**
 * Settings: language, appearance, the OpenCode engine, and how Cadence
 * behaves when the window closes or a quick link arrives.
 *
 * Every row writes through the store, which persists to the Rust core, so
 * the choice survives a restart without a save button. Signals are read
 * inside JSX expressions only, so each binding follows the store on its own.
 */

import { Scroll, Text, View, signal } from "nsh";
import { Button, Input, Popover, Select, Switch, Tab, Tabs } from "nsh/base";
import { t } from "nsh/i18n";
import { DEFAULT_SETTINGS } from "../api/chrono";
import type { Settings } from "../api/chrono";
import type { JSX } from "nsh";
import {
  env,
  exitSettings,
  models,
  palette,
  refreshModels,
  refreshingModels,
  resolvedScheme,
  settings,
  updateSettings,
} from "../state/appStore";
import type { Palette, ThemePreference } from "../theme/tokens";
import { lineHeights, radii, typography } from "../theme/tokens";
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
            minWidth: 132,
            maxWidth: 184,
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

export default function SettingsView() {
  const enterMotion = createPageEnterMotion();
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
        </Section>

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
      </Scroll>
    </View>
  );
}

/* ------------------------------------------------------------------ */
/* Pieces                                                              */
/* ------------------------------------------------------------------ */

function Section(props: { title: string; children?: JSX.Element }) {
  return (
    <View>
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
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <Switch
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
