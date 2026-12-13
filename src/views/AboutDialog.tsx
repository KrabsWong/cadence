/**
 * The About dialog: a quiet, Pake/Linear-style card that names the app,
 * its version, and the open-source projects it stands on.
 *
 * It is rendered at the canvas root, not inside the Settings scroll, so the
 * centered overlay never moves with the page. Escape and a backdrop press
 * close it through the platform Dialog's defaults.
 */

import { Image, Text, View } from "nsh";
import { Button, Dialog } from "nsh/base";
import { t } from "nsh/i18n";
import type { TranslationKey } from "nsh/i18n";
import appIcon from "../../assets/icon.png";
import { appVersionLabel } from "../appMeta";
import { aboutOpen, closeAbout, palette } from "../state/appStore";
import { lineHeights, radii, typography } from "../theme/tokens";

/** The projects the app is built on, named once and described per locale. */
const DEPENDENCIES: Array<{ name: string; descriptionKey: TranslationKey }> = [
  { name: "nsh", descriptionKey: "aboutDepNsh" },
  { name: "OpenCode", descriptionKey: "aboutDepOpenCode" },
  { name: "SQLite (rusqlite)", descriptionKey: "aboutDepSqlite" },
  { name: "cron & chrono", descriptionKey: "aboutDepCron" },
  { name: "tiny_http", descriptionKey: "aboutDepTinyHttp" },
  { name: "Ego Lite", descriptionKey: "aboutDepEgoLite" },
];

export default function AboutDialog() {
  return (
    <Dialog
      testID="about-dialog"
      open={aboutOpen()}
      role="dialog"
      animation="fade"
      accessibilityLabel={t("aboutTitle")}
      accessibilityDescription={t("aboutTagline")}
      onOpenChange={(event) => {
        if (!event.open) closeAbout();
      }}
      backdropStyle={{
        backgroundColor: "#00000080",
      }}
      style={{
        position: "absolute",
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        alignItems: "center",
        justifyContent: "center",
        paddingHorizontal: 24,
        backgroundColor: "transparent",
      }}
    >
      <View
        style={{
          width: 360,
          maxWidth: "100%",
          padding: 24,
          gap: 20,
          borderRadius: radii.card,
          backgroundColor: palette().overlay,
          borderWidth: 1,
          borderColor: palette().border,
          boxShadow: "0 24px 64px #00000070",
        }}
      >
        <View style={{ gap: 10 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
            <Image
              src={appIcon}
              style={{
                width: 44,
                height: 44,
                borderRadius: 10,
                flexShrink: 0,
              }}
            />
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <Text
                style={{
                  fontSize: typography.heading,
                  lineHeight: lineHeights.heading,
                  fontWeight: 600,
                  letterSpacing: -0.2,
                  color: palette().textPrimary,
                }}
              >
                {t("appName")}
              </Text>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
                <Text
                  style={{
                    fontSize: typography.caption,
                    lineHeight: lineHeights.caption,
                    color: palette().textTertiary,
                  }}
                >
                  {t("appNameSecondary")}
                </Text>
                <Text
              style={{
                fontSize: typography.caption,
                lineHeight: lineHeights.caption,
                color: palette().textTertiary,
              }}
            >
              ·
            </Text>
            <Text
              style={{
                fontSize: typography.caption,
                lineHeight: lineHeights.caption,
                color: palette().textTertiary,
              }}
            >
              {appVersionLabel()}
            </Text>
              </View>
            </View>
          </View>
          <Text
            style={{
              marginTop: 2,
              fontSize: typography.body,
              lineHeight: lineHeights.body,
              color: palette().textSecondary,
            }}
          >
            {t("aboutTagline")}
          </Text>
        </View>

        <View style={{ height: 1, backgroundColor: palette().divider }} />

        <View style={{ gap: 10 }}>
          <Text
            style={{
              fontSize: typography.caption,
              lineHeight: lineHeights.caption,
              fontWeight: 550,
              letterSpacing: 0.1,
              color: palette().textSecondary,
            }}
          >
            {t("aboutOpenSource")}
          </Text>
          <View style={{ gap: 7 }}>
            <Each of={DEPENDENCIES} key={(dependency) => dependency.name}>
              {(dependency) => (
                <Dependency
                  name={dependency().name}
                  descriptionKey={dependency().descriptionKey}
                />
              )}
            </Each>
          </View>
        </View>

        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "flex-end",
          }}
        >
          <Button
            testID="about-close"
            accessibilityLabel={t("aboutClose")}
            onPress={closeAbout}
            style={{
              height: 30,
              paddingHorizontal: 14,
              borderRadius: radii.control,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: palette().card,
              borderWidth: 1,
              borderColor: palette().border,
            }}
            hoverStyle={{ backgroundColor: palette().cardHover }}
          >
            <Text
              style={{
                fontSize: typography.caption,
                lineHeight: lineHeights.caption,
                fontWeight: 500,
                color: palette().textPrimary,
              }}
            >
              {t("aboutClose")}
            </Text>
          </Button>
        </View>
      </View>
    </Dialog>
  );
}

/** One credit line: the project on the left, its role on the right. */
function Dependency(props: { name: string; descriptionKey: TranslationKey }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "baseline", gap: 10 }}>
      <Text
        style={{
          width: 118,
          flexShrink: 0,
          fontSize: typography.caption,
          lineHeight: lineHeights.caption,
          fontWeight: 600,
          color: palette().textPrimary,
          numberOfLines: 1,
        }}
      >
        {props.name}
      </Text>
      <Text
        style={{
          flex: 1,
          fontSize: typography.caption,
          lineHeight: lineHeights.caption,
          color: palette().textTertiary,
        }}
      >
        {t(props.descriptionKey)}
      </Text>
    </View>
  );
}
