/**
 * A tiny test harness that mounts the real SettingsView and UpdateBanner and
 * exposes buttons to move the updater into each presentation state. Headless
 * module stand-ins cannot receive callback arguments, so this drives the
 * reactive signals directly while still rendering the production views.
 */

import { Text, View, mount } from "nsh";
import { Button } from "nsh/base";
import { setLocale } from "nsh/i18n";
import { DEFAULT_SETTINGS } from "./src/api/chrono";
import { env, palette, settings, setActiveTab } from "./src/state/appStore";
import {
  availableUpdate,
  downloadProgress,
  installOnQuitArmed,
  updateBannerDismissed,
  updateError,
  updatePhase,
} from "./src/updater";
import SettingsView from "./src/views/SettingsView";
import UpdateBanner from "./src/views/UpdateBanner";

setLocale("zh-CN");
settings.set(DEFAULT_SETTINGS);
env.set({
  opencodeInstalled: true,
  opencodePath: "/usr/local/bin/opencode",
  egoLiteInstalled: false,
  egoLitePath: null,
});

const TOTAL_BYTES = 20 * 1024 * 1024;

function sampleUpdate() {
  return {
    version: "0.2.2",
    notes: "Bug fixes and polish",
    url: "https://github.com/KrabsWong/cadence/releases/tag/v0.2.2",
    canInstall: true,
    shell: false,
  };
}

function controlStyle() {
  return {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    backgroundColor: palette().card,
    borderWidth: 1,
    borderColor: palette().border,
  };
}

function controlTextStyle() {
  return {
    fontSize: 12,
    lineHeight: 16,
    color: palette().textPrimary,
  };
}

function Harness() {
  function setDownloading(received: number, percent: number): void {
    availableUpdate.set(sampleUpdate());
    updateError.set(null);
    updateBannerDismissed.set(false);
    downloadProgress.set({ received, total: TOTAL_BYTES, percent });
    updatePhase.set("downloading");
  }

  function setReady(): void {
    availableUpdate.set(sampleUpdate());
    updateError.set(null);
    installOnQuitArmed.set(true);
    updateBannerDismissed.set(false);
    downloadProgress.set({
      received: TOTAL_BYTES,
      total: TOTAL_BYTES,
      percent: 100,
    });
    updatePhase.set("ready");
  }

  function setAvailable(): void {
    availableUpdate.set(sampleUpdate());
    updateError.set(null);
    installOnQuitArmed.set(false);
    updateBannerDismissed.set(false);
    updatePhase.set("available");
  }

  return (
    <View style={{ flex: 1, backgroundColor: palette().background }}>
      <View
        testID="harness-controls"
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          gap: 4,
          padding: 6,
          flexShrink: 0,
        }}
      >
        <Button
          testID="harness-tasks-tab"
          onPress={() => setActiveTab("tasks")}
          style={controlStyle()}
        >
          <Text style={controlTextStyle()}>tasks</Text>
        </Button>
        <Button
          testID="harness-downloading-0"
          onPress={() => setDownloading(0, 0)}
          style={controlStyle()}
        >
          <Text style={controlTextStyle()}>0%</Text>
        </Button>
        <Button
          testID="harness-downloading-42"
          onPress={() => setDownloading(8.4 * 1024 * 1024, 42)}
          style={controlStyle()}
        >
          <Text style={controlTextStyle()}>42%</Text>
        </Button>
        <Button
          testID="harness-downloading-100"
          onPress={() => setDownloading(TOTAL_BYTES, 100)}
          style={controlStyle()}
        >
          <Text style={controlTextStyle()}>100%</Text>
        </Button>
        <Button testID="harness-ready" onPress={setReady} style={controlStyle()}>
          <Text style={controlTextStyle()}>ready</Text>
        </Button>
        <Button
          testID="harness-available"
          onPress={setAvailable}
          style={controlStyle()}
        >
          <Text style={controlTextStyle()}>available</Text>
        </Button>
      </View>
      <View style={{ flex: 1 }}>
        <SettingsView />
      </View>
      <UpdateBanner />
    </View>
  );
}

mount(() => <Harness />);
