/**
 * Settings: language, appearance, the OpenCode engine, and how Cadence
 * behaves when the window closes or a quick link arrives.
 *
 * Every row writes through the store, which persists to the Rust core, so
 * the choice survives a restart without a save button. Signals are read
 * inside JSX expressions only, so each binding follows the store on its own.
 */

import { Scroll, Text, View, signal } from "nsh";
import { Button, Input, Popover, Select, Switch } from "nsh/base";
import { t } from "nsh/i18n";
import { DEFAULT_SETTINGS } from "../api/chrono";
import type { Settings } from "../api/chrono";
import type { JSX } from "nsh";
import { appVersionLabel } from "../appMeta";
import { checkForUpdatesInteractive } from "../updater";
import {
  env,
  models,
  openAbout,
  palette,
  refreshModels,
  refreshingModels,
  settings,
  updateSettings,
} from "../state/appStore";
import type { Palette, ThemePreference } from "../theme/tokens";
import { lineHeights, radii, typography } from "../theme/tokens";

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
        width: 316,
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
  return (
    <View testID="settings-view" style={{ gap: 28, paddingTop: 4, paddingBottom: 32 }}>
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

      {/* Quiet footer actions: check for updates and About, no extra boxes. */}
      <View style={{ gap: 2 }}>
        <Button
          testID="settings-check-update-row"
          accessibilityLabel={t("settingsCheckUpdates")}
          onPress={checkForUpdatesInteractive}
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            minHeight: 42,
            paddingHorizontal: 14,
            paddingVertical: 10,
            borderRadius: radii.card,
            backgroundColor: "transparent",
          }}
          hoverStyle={{ backgroundColor: palette().well }}
        >
          <Text
            style={{
              fontSize: typography.body,
              lineHeight: lineHeights.body,
              fontWeight: 500,
              color: palette().textPrimary,
            }}
          >
            {t("settingsCheckUpdates")}
          </Text>
          <Text
            style={{
              fontSize: typography.caption,
              lineHeight: lineHeights.caption,
              color: palette().textTertiary,
            }}
          >
            ›
          </Text>
        </Button>

        <Button
          testID="settings-about-row"
          accessibilityLabel={t("aboutTitle")}
          onPress={openAbout}
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            minHeight: 42,
            paddingHorizontal: 14,
            paddingVertical: 10,
            borderRadius: radii.card,
            backgroundColor: "transparent",
          }}
          hoverStyle={{ backgroundColor: palette().well }}
        >
          <Text
            style={{
              fontSize: typography.body,
              lineHeight: lineHeights.body,
              fontWeight: 500,
              color: palette().textPrimary,
            }}
          >
            {t("aboutTitle")}
          </Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
            <Text
              style={{
                fontSize: typography.caption,
                lineHeight: lineHeights.caption,
                color: palette().textTertiary,
              }}
            >
              {appVersionLabel()}
            </Text>
            <Text
              style={{
                fontSize: typography.caption,
                lineHeight: lineHeights.caption,
                color: palette().textTertiary,
              }}
            >
              ›
            </Text>
          </View>
        </Button>
      </View>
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

/** The recessed track of an in-place mode switch. */
function SegmentTrack(props: { accessibilityLabel: string; children?: JSX.Element }) {
  return (
    <View
      role="tablist"
      accessibilityLabel={props.accessibilityLabel}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 2,
        padding: 2,
        borderRadius: radii.control,
        backgroundColor: palette().segment,
      }}
    >
      {props.children}
    </View>
  );
}

/** One segment: a filled pill on the track, never a navigation underline. */
function Segment(props: { value: ThemePreference; label: string }) {
  return (
    <Button
      role="tab"
      selected={themePreference() === props.value}
      accessibilityLabel={props.label}
      onPress={() => {
        void updateSettings({ theme: props.value });
      }}
      style={{
        paddingHorizontal: 10,
        paddingVertical: 4,
        borderRadius: 5,
        backgroundColor:
          themePreference() === props.value ? palette().segmentActive : "transparent",
      }}
      hoverStyle={
        themePreference() === props.value
          ? undefined
          : { backgroundColor: palette().cardHover }
      }
    >
      <Text
        style={{
          fontSize: typography.caption,
          lineHeight: lineHeights.caption,
          fontWeight: themePreference() === props.value ? 600 : 500,
          color:
            themePreference() === props.value
              ? palette().segmentActiveText
              : palette().textSecondary,
        }}
      >
        {props.label}
      </Text>
    </Button>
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
      trackStyle={{
        width: 38,
        height: 22,
        borderRadius: 11,
        padding: 3,
        flexDirection: "row",
        alignItems: "center",
        backgroundColor: props.checked ? palette().toggleOn : palette().toggleOff,
      }}
      thumbStyle={{
        width: 16,
        height: 16,
        borderRadius: 8,
        backgroundColor: "#FFFFFF",
        transform: props.checked ? "translateX(16px)" : "translateX(0px)",
      }}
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
