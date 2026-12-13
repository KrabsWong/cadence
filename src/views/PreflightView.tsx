/**
 * The blocking first screen: Cadence cannot do anything useful without
 * OpenCode, so it explains the situation in plain language and offers one
 * quiet action — check again.
 *
 * The page is editorial: a heading, a paragraph and three numbered lines on
 * the bare canvas, with no decorative box or card around them.
 */

import { Text, View } from "nsh";
import { Button } from "nsh/base";
import { t } from "nsh/i18n";
import { checking, palette, recheckEnvironment } from "../state/appStore";
import { lineHeights, radii, typography } from "../theme/tokens";

export default function PreflightView() {
  return (
    <View
      testID="preflight"
      style={{
        flex: 1,
        alignItems: "center",
        justifyContent: "center",
        paddingHorizontal: 36,
        paddingVertical: 40,
      }}
    >
      <View style={{ width: "100%", maxWidth: 400, alignItems: "center", gap: 12 }}>
        <Text
          style={{
            fontSize: typography.heading,
            lineHeight: lineHeights.heading,
            fontWeight: 600,
            letterSpacing: -0.2,
            color: palette().textPrimary,
            textAlign: "center",
          }}
        >
          {t("preflightTitle")}
        </Text>

        <Text
          style={{
            fontSize: typography.body,
            lineHeight: lineHeights.body,
            color: palette().textSecondary,
            textAlign: "center",
          }}
        >
          {t("preflightDesc")}
        </Text>

        <View style={{ width: "100%", gap: 14, marginTop: 14, marginBottom: 12 }}>
          <Step number="1" text={t("preflightStep1")} />
          <Step number="2" text={t("preflightStep2")} />
          <Step number="3" text={t("preflightStep3")} />
        </View>

        <Button
          testID="recheck-button"
          accessibilityLabel={t("recheck")}
          disabled={checking()}
          onPress={() => {
            void recheckEnvironment();
          }}
          style={{
            paddingHorizontal: 20,
            paddingVertical: 10,
            borderRadius: radii.control,
            backgroundColor: palette().primaryButton,
          }}
          hoverStyle={{ backgroundColor: palette().primaryButtonHover }}
          disabledStyle={{ opacity: 0.6 }}
        >
          <Text
            style={{
              fontSize: typography.body,
              lineHeight: lineHeights.body,
              fontWeight: 550,
              color: palette().primaryButtonText,
            }}
          >
            {checking() ? t("rechecking") : t("recheck")}
          </Text>
        </Button>
      </View>
    </View>
  );
}

function Step(props: { number: string; text: string }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 12 }}>
      <Text
        style={{
          width: 14,
          flexShrink: 0,
          fontSize: typography.caption,
          lineHeight: lineHeights.body,
          fontWeight: 600,
          color: palette().accentText,
          textAlign: "right",
        }}
      >
        {props.number}
      </Text>
      <Text
        style={{
          flex: 1,
          fontSize: typography.body,
          lineHeight: lineHeights.body,
          color: palette().textSecondary,
        }}
      >
        {props.text}
      </Text>
    </View>
  );
}
