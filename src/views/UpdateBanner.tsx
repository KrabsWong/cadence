/**
 * The floating bottom-right update banner.
 *
 * It has three faces, all anchored in the same corner and never blocking the
 * rest of the window:
 *  - a green-accented "ready to update" pill with an Update Now button,
 *  - a compact downloading pill with a live progress bar (outside Settings),
 *  - a compact "available" pill whose button starts the download or opens
 *    the release page when the app cannot install itself.
 */

import { Image, Text, View } from "nsh";
import { Button, Progress } from "nsh/base";
import { t } from "nsh/i18n";
import updateCheckIcon from "../../assets/update-check.svg";
import updateCloseIcon from "../../assets/update-close.svg";
import {
  activeTab,
  palette,
  resolvedScheme,
} from "../state/appStore";
import { lineHeights, radii, typography } from "../theme/tokens";
import {
  availableUpdate,
  dismissUpdateBanner,
  downloadProgress,
  installUpdateNow,
  startDownloadUpdate,
  updateBannerDismissed,
  updatePhase,
  versionLabel,
} from "../updater";

function readyTheme() {
  const light = resolvedScheme() === "light";
  return light
    ? {
        iconBg: "#22A447",
        iconTint: "#FFFFFF",
        label: "#1A8838",
        actionBg: "#22A4471A",
        actionHover: "#22A4472B",
        actionText: "#1A8838",
        dismissBg: "#1C19170D",
        dismissHover: "#1C191718",
        dismissTint: "#57534E",
      }
    : {
        iconBg: "#30C258",
        iconTint: "#0D1A12",
        label: "#34C759",
        actionBg: "#30C25824",
        actionHover: "#30C25838",
        actionText: "#34C759",
        dismissBg: "#FFFFFF12",
        dismissHover: "#FFFFFF22",
        dismissTint: "#D4D4D8",
      };
}

function neutralChipTheme() {
  const light = resolvedScheme() === "light";
  return light
    ? { background: "#1C19170D", hover: "#1C191718", tint: "#57534E" }
    : { background: "#FFFFFF12", hover: "#FFFFFF22", tint: "#D4D4D8" };
}

function availableActionTheme() {
  const light = resolvedScheme() === "light";
  return light
    ? {
        background: palette().accentSoft,
        hover: "#3D8B6C2B",
        text: palette().accentText,
      }
    : {
        background: palette().accentSoft,
        hover: "#4E9F7E38",
        text: palette().accentText,
      };
}

function glassCapsuleStyle(paddingLeft: number) {
  return {
    glassEffect: "regular" as const,
    backdropFilter: "blur(20px)",
    backgroundColor: "transparent",
    flexDirection: "row" as const,
    alignItems: "center" as const,
    gap: 8,
    paddingLeft,
    paddingRight: 6,
    paddingVertical: 6,
    borderRadius: radii.pill,
    boxShadow:
      resolvedScheme() === "light"
        ? "0 8px 24px #1C191716"
        : "0 10px 28px #00000048",
  };
}

function actionButtonStyle(background: string) {
  return {
    height: 26,
    paddingHorizontal: 11,
    paddingVertical: 0,
    borderRadius: radii.pill,
    backgroundColor: background,
    alignItems: "center" as const,
    justifyContent: "center" as const,
    flexShrink: 0,
  };
}

function actionTextStyle(color: string) {
  return {
    fontSize: typography.caption,
    lineHeight: 16,
    fontWeight: 600,
    color,
    numberOfLines: 1,
  };
}

function dismissButtonStyle(background: string) {
  return {
    width: 26,
    height: 26,
    paddingHorizontal: 0,
    paddingVertical: 0,
    borderRadius: 13,
    backgroundColor: background,
    alignItems: "center" as const,
    justifyContent: "center" as const,
    flexShrink: 0,
  };
}

function DismissButton(props: {
  testID: string;
  background: string;
  hoverBackground: string;
  tint: string;
  onPress: () => void;
}) {
  return (
    <Button
      testID={props.testID}
      accessibilityLabel={t("updateBannerDismiss")}
      onPress={props.onPress}
      style={dismissButtonStyle(props.background)}
      hoverStyle={{ backgroundColor: props.hoverBackground }}
    >
      <Image
        src={updateCloseIcon}
        style={{ width: 11, height: 11, tintColor: props.tint }}
      />
    </Button>
  );
}

export default function UpdateBanner() {
  const showReady = () =>
    (updatePhase() === "ready" || updatePhase() === "restarting") &&
    !updateBannerDismissed();
  const showDownloading = () =>
    updatePhase() === "downloading" &&
    activeTab() !== "settings" &&
    !updateBannerDismissed();
  const showAvailable = () =>
    updatePhase() === "available" &&
    activeTab() !== "settings" &&
    !updateBannerDismissed();

  const version = () => versionLabel(availableUpdate()?.version ?? "");

  return (
    <View
      style={{
        position: "absolute",
        right: 16,
        bottom: 16,
        alignItems: "flex-end",
        pointerEvents: "box-none",
      }}
    >
      <If when={showReady()}>
        <View testID="update-ready-banner" style={glassCapsuleStyle(10)}>
          <View
            style={{
              width: 20,
              height: 20,
              borderRadius: 10,
              backgroundColor: readyTheme().iconBg,
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
            }}
          >
            <Image
              src={updateCheckIcon}
              style={{
                width: 11,
                height: 11,
                tintColor: readyTheme().iconTint,
              }}
            />
          </View>
          <Text
            style={{
              fontSize: typography.body,
              lineHeight: 18,
              fontWeight: 500,
              color: readyTheme().label,
              numberOfLines: 1,
            }}
          >
            {t("updateReadyBannerLabel", { version: version() })}
          </Text>
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              marginLeft: 4,
            }}
          >
            <Button
              testID="update-banner-action"
              accessibilityLabel={
                updatePhase() === "restarting"
                  ? t("updateBannerRestarting")
                  : t("updateBannerUpdateNow")
              }
              busy={updatePhase() === "restarting"}
              disabled={updatePhase() === "restarting"}
              onPress={() => {
                void installUpdateNow();
              }}
              style={actionButtonStyle(readyTheme().actionBg)}
              hoverStyle={{ backgroundColor: readyTheme().actionHover }}
              disabledStyle={{ opacity: 0.72 }}
            >
              <Text style={actionTextStyle(readyTheme().actionText)}>
                {updatePhase() === "restarting"
                  ? t("updateBannerRestarting")
                  : t("updateBannerUpdateNow")}
              </Text>
            </Button>
            <DismissButton
              testID="update-banner-dismiss"
              background={readyTheme().dismissBg}
              hoverBackground={readyTheme().dismissHover}
              tint={readyTheme().dismissTint}
              onPress={dismissUpdateBanner}
            />
          </View>
        </View>
      </If>

      <If when={showDownloading()}>
        <View testID="update-downloading-banner" style={glassCapsuleStyle(12)}>
          <Text
            style={{
              fontSize: typography.caption,
              lineHeight: lineHeights.caption,
              fontWeight: 500,
              color: palette().textPrimary,
              numberOfLines: 1,
            }}
          >
            {downloadProgress().percent === null
              ? t("updateDownloadingBannerUnknown", { version: version() })
              : t("updateDownloadingBanner", {
                  version: version(),
                  percent: downloadProgress().percent ?? 0,
                })}
          </Text>
          <Progress
            testID="update-downloading-progress"
            value={downloadProgress().percent ?? 0}
            indeterminate={downloadProgress().percent === null}
            accessibilityLabel={t("updateProgressLabel")}
            style={{ width: 64, height: 4 }}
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
          <DismissButton
            testID="update-downloading-dismiss"
            background={neutralChipTheme().background}
            hoverBackground={neutralChipTheme().hover}
            tint={neutralChipTheme().tint}
            onPress={dismissUpdateBanner}
          />
        </View>
      </If>

      <If when={showAvailable()}>
        <View testID="update-available-banner" style={glassCapsuleStyle(12)}>
          <Text
            style={{
              fontSize: typography.caption,
              lineHeight: lineHeights.caption,
              fontWeight: 500,
              color: palette().textPrimary,
              numberOfLines: 1,
            }}
          >
            {t("updateAvailableBanner", { version: version() })}
          </Text>
          <Button
            testID="update-available-action"
            accessibilityLabel={
              availableUpdate()?.canInstall === false
                ? t("updateBannerOpenRelease")
                : t("updateBannerDownload")
            }
            onPress={() => {
              const update = availableUpdate();
              if (update === null) return;
              if (update.canInstall) {
                void startDownloadUpdate();
              } else {
                void installUpdateNow();
              }
            }}
            style={actionButtonStyle(availableActionTheme().background)}
            hoverStyle={{
              backgroundColor: availableActionTheme().hover,
            }}
          >
            <Text style={actionTextStyle(availableActionTheme().text)}>
              {availableUpdate()?.canInstall === false
                ? t("updateBannerOpenRelease")
                : t("updateBannerDownload")}
            </Text>
          </Button>
          <DismissButton
            testID="update-available-dismiss"
            background={neutralChipTheme().background}
            hoverBackground={neutralChipTheme().hover}
            tint={neutralChipTheme().tint}
            onPress={dismissUpdateBanner}
          />
        </View>
      </If>
    </View>
  );
}
