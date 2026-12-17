/**
 * The centered add/edit dialog for one completion-notification channel.
 *
 * Like EditTaskDialog and AboutDialog it is mounted at the canvas root and
 * centers one `overlay` card with a hairline and a shadow. Provider-specific
 * fields swap in place below a segmented type picker, and when editing an
 * existing channel the saved secret is fetched into a masked input so it can
 * be inspected or replaced without opening blank.
 */

import { Image, Scroll, Text, View, effect, signal } from "nsh";
import type { ImageStyle, InputStyle, TextStyle, ViewStyle } from "nsh";
import { Button, Dialog, Input, Tab, Tabs, Tooltip } from "nsh/base";
import { t } from "nsh/i18n";
import eyeIcon from "../../assets/eye.svg";
import eyeOffIcon from "../../assets/eye-off.svg";
import type { NotificationChannelKind, TelegramChatCandidate } from "../api/chrono";
import {
  closeNotificationChannelDialog,
  detectTelegramChats,
  editingNotificationChannel,
  getNotificationChannelSecret,
  notificationChannelDialogOpen,
  palette,
  resolvedScheme,
  saveNotificationChannel,
} from "../state/appStore";
import { lineHeights, radii, typography } from "../theme/tokens";

const WEBHOOK_PREFIXES = [
  "https://discord.com/api/webhooks/",
  "https://discordapp.com/api/webhooks/",
  "https://ptb.discord.com/api/webhooks/",
  "https://canary.discord.com/api/webhooks/",
];

function isDigitsOnly(value: string): boolean {
  return /^[0-9]+$/.test(value);
}

function isValidTelegramChatId(value: string): boolean {
  return /^-?[0-9]+$/.test(value) || /^@[A-Za-z0-9_]{3,64}$/.test(value);
}

export default function NotificationChannelDialog() {
  const name = signal("");
  const kind = signal<NotificationChannelKind>("discord_webhook");
  const webhookUrl = signal("");
  const threadId = signal("");
  const botToken = signal("");
  const defaultChannelId = signal("");
  const defaultChatId = signal("");
  const notice = signal<string | null>(null);
  const saving = signal(false);
  const detecting = signal(false);
  const chatCandidates = signal<TelegramChatCandidate[]>([]);
  const detectNotice = signal<string | null>(null);
  const secretVisible = signal(false);
  let secretLoadSeq = 0;

  function loadEditingSecret(
    editing: NonNullable<ReturnType<typeof editingNotificationChannel>>,
    targetKind: NotificationChannelKind,
    seq: number,
  ): void {
    void getNotificationChannelSecret(editing.id).then((secret) => {
      if (!notificationChannelDialogOpen() || secretLoadSeq !== seq) return;
      const current = editingNotificationChannel();
      if (current === null || current.id !== editing.id || kind() !== targetKind) return;
      if (!secret.ok) return;
      if (targetKind === "discord_webhook") {
        webhookUrl.set(secret.webhookUrl);
      } else {
        botToken.set(secret.botToken);
      }
    });
  }

  // Each open starts clean from the channel being edited (or a blank webhook
  // form for a new one); an existing channel's saved secret is prefilled into
  // its masked input.
  effect(() => {
    const open = notificationChannelDialogOpen();
    const editing = editingNotificationChannel();
    if (!open) return;
    const seq = ++secretLoadSeq;
    name.set(editing?.name ?? "");
    const openingKind = editing?.kind ?? "discord_webhook";
    kind.set(openingKind);
    webhookUrl.set("");
    threadId.set(editing?.threadId ?? "");
    botToken.set("");
    defaultChannelId.set(editing?.defaultChannelId ?? "");
    defaultChatId.set(editing?.defaultChatId ?? "");
    notice.set(null);
    saving.set(false);
    detecting.set(false);
    chatCandidates.set([]);
    detectNotice.set(null);
    secretVisible.set(false);
    if (editing !== null) loadEditingSecret(editing, openingKind, seq);
  });

  function pickKind(next: NotificationChannelKind): void {
    if (next === kind()) return;
    secretVisible.set(false);
    kind.set(next);
    webhookUrl.set("");
    botToken.set("");
    const seq = ++secretLoadSeq;
    const editing = editingNotificationChannel();
    if (editing !== null && editing.kind === next) {
      loadEditingSecret(editing, next, seq);
    }
  }

  function keepsExistingSecret(): boolean {
    const editing = editingNotificationChannel();
    return editing !== null && editing.hasSecret && editing.kind === kind();
  }

  function validationError(): string | null {
    if (name().trim().length === 0) return t("notificationValidationName");
    if (kind() === "discord_webhook") {
      const url = webhookUrl().trim();
      const keeping = keepsExistingSecret();
      if (
        (!keeping && url.length === 0) ||
        (url.length > 0 && !WEBHOOK_PREFIXES.some((prefix) => url.startsWith(prefix)))
      ) {
        return t("notificationValidationWebhook");
      }
      const thread = threadId().trim();
      if (thread.length > 0 && !isDigitsOnly(thread)) {
        return t("notificationValidationThread");
      }
    } else if (kind() === "discord_bot") {
      if (!keepsExistingSecret() && botToken().trim().length === 0) {
        return t("notificationValidationBotToken");
      }
      const channel = defaultChannelId().trim();
      if (channel.length > 0 && !isDigitsOnly(channel)) {
        return t("notificationValidationChannelId");
      }
    } else {
      const token = botToken().trim();
      if (
        (!keepsExistingSecret() && token.length === 0) ||
        (token.length > 0 && /\s/.test(token))
      ) {
        return t("notificationValidationTelegramToken");
      }
      const chat = defaultChatId().trim();
      if (chat.length > 0 && !isValidTelegramChatId(chat)) {
        return t("notificationValidationTelegramChatId");
      }
      const topic = threadId().trim();
      if (topic.length > 0 && !isDigitsOnly(topic)) {
        return t("notificationValidationThread");
      }
    }
    return null;
  }

  async function detectChats(): Promise<void> {
    if (detecting()) return;
    const editing = editingNotificationChannel();
    const token = botToken().trim();
    const channelId = editing?.kind === "telegram_bot" ? editing.id : "";
    if (token.length === 0 && channelId.length === 0) {
      chatCandidates.set([]);
      detectNotice.set(t("notificationTelegramDetectNeedToken"));
      return;
    }
    detecting.set(true);
    detectNotice.set(null);
    const result = await detectTelegramChats(token, channelId);
    detecting.set(false);
    if (!result.ok) {
      chatCandidates.set([]);
      detectNotice.set(result.errorMessage || t("notificationTelegramDetectFailed"));
      return;
    }
    chatCandidates.set(result.candidates);
    detectNotice.set(
      result.candidates.length === 0 ? t("notificationTelegramDetectEmpty") : null,
    );
  }

  async function save(): Promise<void> {
    if (saving()) return;
    const error = validationError();
    if (error !== null) {
      notice.set(error);
      return;
    }
    const editing = editingNotificationChannel();
    const kindValue = kind();
    const input =
      kindValue === "discord_webhook"
        ? {
            name: name().trim(),
            kind: kindValue,
            enabled: editing?.enabled ?? true,
            config: {
              webhookUrl: webhookUrl().trim(),
              threadId: threadId().trim(),
            },
          }
        : kindValue === "discord_bot"
          ? {
              name: name().trim(),
              kind: kindValue,
              enabled: editing?.enabled ?? true,
              config: {
                botToken: botToken().trim(),
                defaultChannelId: defaultChannelId().trim(),
              },
            }
          : {
              name: name().trim(),
              kind: kindValue,
              enabled: editing?.enabled ?? true,
              config: {
                botToken: botToken().trim(),
                defaultChatId: defaultChatId().trim(),
                threadId: threadId().trim(),
              },
            };
    saving.set(true);
    notice.set(null);
    const result = await saveNotificationChannel(input);
    saving.set(false);
    if (!result.ok) {
      notice.set(result.errorMessage || t("notificationChannelSaveFailed"));
    }
  }

  function dialogTitle(): string {
    return t(
      editingNotificationChannel() === null
        ? "notificationChannelDialogTitleCreate"
        : "notificationChannelDialogTitleEdit",
    );
  }

  return (
    <Dialog
      testID="notification-channel-dialog"
      open={notificationChannelDialogOpen()}
      role="dialog"
      animation="fade"
      accessibilityLabel={dialogTitle()}
      onOpenChange={(event) => {
        if (!event.open && !saving()) closeNotificationChannelDialog();
      }}
      backdropStyle={{ backgroundColor: "#00000080" }}
      style={dialogLayerStyle()}
    >
      <View style={dialogCardStyle()}>
        <Text testID="notification-dialog-title" style={dialogTitleStyle()}>
          {dialogTitle()}
        </Text>

        <Scroll
          testID="notification-channel-form-scroll"
          style={{ flexShrink: 1 }}
          contentStyle={{ gap: 16 }}
          bounces={false}
          scrollbar={false}
        >
          <View style={{ gap: 6 }}>
            <Text style={fieldLabelStyle()}>{t("notificationProviderLabel")}</Text>
            <ProviderPicker kind={kind()} onPick={pickKind} />
          </View>

          <View style={{ gap: 6 }}>
            <Text style={fieldLabelStyle()}>{t("notificationNameLabel")}</Text>
            <Input
              testID="notification-name-input"
              value={name()}
              placeholder={t("notificationNamePlaceholder")}
              accessibilityLabel={t("notificationNameLabel")}
              onChange={(event) => name.set(event.value)}
              style={singleLineInputStyle()}
            />
          </View>

          <If when={kind() === "discord_webhook"}>
            <View style={{ gap: 6 }}>
              <Text style={fieldLabelStyle()}>{t("notificationWebhookUrlLabel")}</Text>
              <SecretInput
                testID="notification-webhook-url-input"
                value={webhookUrl()}
                placeholder={t("notificationWebhookUrlPlaceholder")}
                accessibilityLabel={t("notificationWebhookUrlLabel")}
                visible={secretVisible()}
                onToggleVisible={() => secretVisible.set(!secretVisible())}
                onChange={(value) => webhookUrl.set(value)}
              />
              <Text style={tipStyle()}>{t("notificationWebhookUrlTip")}</Text>
            </View>

            <View style={{ gap: 6 }}>
              <Text style={fieldLabelStyle()}>{t("notificationThreadIdLabel")}</Text>
              <Input
                testID="notification-thread-id-input"
                value={threadId()}
                placeholder={t("notificationThreadIdPlaceholder")}
                accessibilityLabel={t("notificationThreadIdLabel")}
                onChange={(event) => threadId.set(event.value)}
                style={singleLineInputStyle()}
              />
            </View>
          </If>

          <If when={kind() === "discord_bot"}>
            <View style={{ gap: 6 }}>
              <Text style={fieldLabelStyle()}>{t("notificationBotTokenLabel")}</Text>
              <SecretInput
                testID="notification-bot-token-input"
                value={botToken()}
                placeholder={t("notificationBotTokenPlaceholder")}
                accessibilityLabel={t("notificationBotTokenLabel")}
                visible={secretVisible()}
                onToggleVisible={() => secretVisible.set(!secretVisible())}
                onChange={(value) => botToken.set(value)}
              />
              <Text style={tipStyle()}>{t("notificationBotTokenTip")}</Text>
            </View>

            <View style={{ gap: 6 }}>
              <Text style={fieldLabelStyle()}>{t("notificationDefaultChannelIdLabel")}</Text>
              <Input
                testID="notification-default-channel-id-input"
                value={defaultChannelId()}
                placeholder={t("notificationDefaultChannelIdPlaceholder")}
                accessibilityLabel={t("notificationDefaultChannelIdLabel")}
                onChange={(event) => defaultChannelId.set(event.value)}
                style={singleLineInputStyle()}
              />
            </View>
          </If>

          <If when={kind() === "telegram_bot"}>
            <View style={{ gap: 6 }}>
              <Text style={fieldLabelStyle()}>{t("notificationBotTokenLabel")}</Text>
              <SecretInput
                testID="notification-telegram-bot-token-input"
                value={botToken()}
                placeholder={t("notificationTelegramBotTokenPlaceholder")}
                accessibilityLabel={t("notificationBotTokenLabel")}
                visible={secretVisible()}
                onToggleVisible={() => secretVisible.set(!secretVisible())}
                onChange={(value) => botToken.set(value)}
              />
              <Text style={tipStyle()}>{t("notificationTelegramBotTokenTip")}</Text>
            </View>

            <View style={{ gap: 6 }}>
              <Text style={fieldLabelStyle()}>{t("notificationTelegramChatIdLabel")}</Text>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <Input
                  testID="notification-telegram-chat-id-input"
                  value={defaultChatId()}
                  placeholder={t("notificationTelegramChatIdPlaceholder")}
                  accessibilityLabel={t("notificationTelegramChatIdLabel")}
                  onChange={(event) => defaultChatId.set(event.value)}
                  style={{ ...singleLineInputStyle(), flex: 1, minWidth: 0 }}
                />
                <Button
                  testID="notification-detect-telegram-chats"
                  accessibilityLabel={t("notificationTelegramDetect")}
                  busy={detecting()}
                  disabled={detecting()}
                  onPress={() => {
                    void detectChats();
                  }}
                  style={detectButtonStyle()}
                  hoverStyle={{ backgroundColor: palette().cardHover }}
                  disabledStyle={{ opacity: 0.55 }}
                >
                  <Text style={detectButtonTextStyle()}>
                    {detecting()
                      ? t("notificationTelegramDetecting")
                      : t("notificationTelegramDetect")}
                  </Text>
                </Button>
              </View>
              <Text style={tipStyle()}>{t("notificationTelegramDetectSetupTip")}</Text>
              <If when={detectNotice() !== null}>
                <Text testID="notification-telegram-detect-notice" style={tipStyle()}>
                  {detectNotice() ?? ""}
                </Text>
              </If>
              <If when={chatCandidates().length > 0}>
                <View testID="notification-telegram-chat-candidates" style={{ gap: 6 }}>
                  <Each
                    of={chatCandidates()}
                    key={(candidate) => `${candidate.chatId}:${candidate.title}`}
                  >
                    {(candidate) => (
                      <Button
                        testID={`notification-telegram-chat-candidate-${candidate().chatId}`}
                        accessibilityLabel={`${candidate().title} ${candidate().chatId}`}
                        onPress={() => defaultChatId.set(candidate().chatId)}
                        style={candidateRowStyle()}
                        hoverStyle={{ backgroundColor: palette().cardHover }}
                      >
                        <View style={{ gap: 2 }}>
                          <Text style={candidateTitleStyle()}>{candidate().title}</Text>
                          <Text style={candidateMetaStyle()}>
                            {candidate().chatId}
                            {candidate().chatType.length > 0
                              ? ` · ${candidate().chatType}`
                              : ""}
                          </Text>
                        </View>
                      </Button>
                    )}
                  </Each>
                </View>
              </If>
            </View>

            <View style={{ gap: 6 }}>
              <Text style={fieldLabelStyle()}>{t("notificationTelegramThreadIdLabel")}</Text>
              <Input
                testID="notification-telegram-thread-id-input"
                value={threadId()}
                placeholder={t("notificationTelegramThreadIdPlaceholder")}
                accessibilityLabel={t("notificationTelegramThreadIdLabel")}
                onChange={(event) => threadId.set(event.value)}
                style={singleLineInputStyle()}
              />
            </View>
          </If>

          <If when={notice() !== null}>
            <View testID="notification-dialog-notice" style={noticeStyle()}>
              <Text style={noticeTextStyle()}>{notice() ?? ""}</Text>
            </View>
          </If>
        </Scroll>

        <View style={{ height: 1, flexShrink: 0, backgroundColor: palette().divider }} />

        <View style={footerStyle()}>
          <Button
            testID="notification-cancel"
            accessibilityLabel={t("notificationCancel")}
            disabled={saving()}
            onPress={closeNotificationChannelDialog}
            style={cancelButtonStyle()}
            hoverStyle={{ backgroundColor: palette().cardHover }}
            disabledStyle={{ opacity: 0.5 }}
          >
            <Text style={cancelButtonTextStyle()}>{t("notificationCancel")}</Text>
          </Button>
          <Button
            testID="notification-save"
            accessibilityLabel={t("notificationSave")}
            busy={saving()}
            disabled={saving()}
            onPress={() => {
              void save();
            }}
            style={saveButtonStyle()}
            hoverStyle={{ backgroundColor: palette().primaryButtonHover }}
            disabledStyle={{ opacity: 0.55 }}
          >
            <Text style={saveButtonTextStyle()}>
              {saving() ? t("notificationSaving") : t("notificationSave")}
            </Text>
          </Button>
        </View>
      </View>
    </Dialog>
  );
}

function ProviderPicker(props: {
  kind: NotificationChannelKind;
  onPick: (kind: NotificationChannelKind) => void;
}) {
  return (
    <Tabs
      orientation="horizontal"
      accessibilityLabel={t("notificationProviderLabel")}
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
      <ProviderSegment
        testID="notification-kind-webhook"
        value="discord_webhook"
        label={t("notificationKindWebhook")}
        kind={props.kind}
        onPick={props.onPick}
      />
      <ProviderSegment
        testID="notification-kind-bot"
        value="discord_bot"
        label={t("notificationKindBot")}
        kind={props.kind}
        onPick={props.onPick}
      />
      <ProviderSegment
        testID="notification-kind-telegram"
        value="telegram_bot"
        label={t("notificationKindTelegram")}
        kind={props.kind}
        onPick={props.onPick}
      />
    </Tabs>
  );
}

function ProviderSegment(props: {
  testID: string;
  value: NotificationChannelKind;
  label: string;
  kind: NotificationChannelKind;
  onPick: (kind: NotificationChannelKind) => void;
}) {
  const selected = () => props.kind === props.value;
  return (
    <Tab
      testID={props.testID}
      selected={selected()}
      accessibilityLabel={props.label}
      onPress={() => props.onPick(props.value)}
      style={{
        paddingHorizontal: 10,
        paddingVertical: 5,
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
          color: selected() ? palette().textPrimary : palette().textSecondary,
        }}
      >
        {props.label}
      </Text>
    </Tab>
  );
}

function SecretInput(props: {
  testID: string;
  value: string;
  placeholder: string;
  accessibilityLabel: string;
  visible: boolean;
  onToggleVisible: () => void;
  onChange: (value: string) => void;
}) {
  const toggleLabel = () =>
    props.visible ? t("notificationSecretHide") : t("notificationSecretShow");
  return (
    <View style={secretWellStyle()}>
      <Input
        testID={props.testID}
        value={props.value}
        placeholder={props.placeholder}
        accessibilityLabel={props.accessibilityLabel}
        accessibilityDescription={
          props.visible
            ? t("notificationSecretVisible")
            : t("notificationSecretHidden")
        }
        masked={!props.visible}
        onChange={(event) => props.onChange(event.value)}
        style={secretInputStyle()}
      />
      <Button
        testID="notification-secret-toggle"
        role="button"
        accessibilityLabel={toggleLabel()}
        accessibilityState={{ pressed: props.visible }}
        tooltip={<SecretToggleTooltip label={toggleLabel} />}
        onPress={props.onToggleVisible}
        style={secretToggleButtonStyle()}
        hoverStyle={{ backgroundColor: palette().cardHover }}
      >
        <Image
          src={props.visible ? eyeOffIcon : eyeIcon}
          style={secretToggleIconStyle()}
        />
      </Button>
    </View>
  );
}

function SecretToggleTooltip(props: { label: () => string }) {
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

/* ------------------------------------------------------------------ */
/* Styles                                                              */
/* ------------------------------------------------------------------ */

function secretWellStyle(): ViewStyle {
  return {
    flexDirection: "row",
    alignItems: "center",
    height: 32,
    borderRadius: radii.control,
    backgroundColor: palette().well,
    borderWidth: 1,
    borderColor: palette().wellBorder,
  };
}

function secretInputStyle(): InputStyle {
  return {
    flex: 1,
    minWidth: 0,
    height: 30,
    paddingHorizontal: 10,
    paddingVertical: 0,
    backgroundColor: "transparent",
    borderWidth: 0,
    fontSize: typography.body,
    lineHeight: lineHeights.body,
    color: palette().textPrimary,
    placeholderColor: palette().textTertiary,
    caretColor: palette().accentText,
  };
}

function secretToggleButtonStyle(): ViewStyle {
  return {
    width: 26,
    height: 26,
    marginRight: 3,
    paddingHorizontal: 0,
    paddingVertical: 0,
    borderRadius: 5,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    backgroundColor: "transparent",
  };
}

function secretToggleIconStyle(): ImageStyle {
  return {
    width: 15,
    height: 15,
    tintColor: palette().textTertiary,
  };
}

function dialogLayerStyle(): ViewStyle {
  return {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 24,
    backgroundColor: "transparent",
  };
}

function detectButtonStyle(): ViewStyle {
  return {
    height: 32,
    paddingHorizontal: 10,
    paddingVertical: 0,
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: palette().border,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    backgroundColor: palette().card,
  };
}

function detectButtonTextStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 550,
    color: palette().textPrimary,
    numberOfLines: 1,
  };
}

function candidateRowStyle(): ViewStyle {
  return {
    width: "100%",
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: radii.control,
    backgroundColor: palette().well,
    alignItems: "flex-start",
    justifyContent: "center",
  };
}

function candidateTitleStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 550,
    color: palette().textPrimary,
    numberOfLines: 1,
  };
}

function candidateMetaStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: palette().textTertiary,
    numberOfLines: 1,
  };
}

function dialogCardStyle(): ViewStyle {
  return {
    width: 420,
    maxWidth: "100%",
    maxHeight: "90%",
    padding: 22,
    gap: 16,
    borderRadius: radii.card,
    backgroundColor: palette().overlay,
    borderWidth: 1,
    borderColor: palette().border,
    boxShadow: "0 24px 64px #00000070",
  };
}

function dialogTitleStyle(): TextStyle {
  return {
    fontSize: typography.heading,
    lineHeight: lineHeights.heading,
    fontWeight: 600,
    letterSpacing: -0.2,
    color: palette().textPrimary,
  };
}

function fieldLabelStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 550,
    color: palette().textSecondary,
  };
}

function tipStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: palette().textTertiary,
  };
}

function singleLineInputStyle(): InputStyle {
  return {
    height: 32,
    paddingHorizontal: 10,
    paddingVertical: 0,
    borderRadius: radii.control,
    backgroundColor: palette().well,
    borderWidth: 1,
    borderColor: palette().wellBorder,
    fontSize: typography.body,
    lineHeight: lineHeights.body,
    color: palette().textPrimary,
    placeholderColor: palette().textTertiary,
    caretColor: palette().accentText,
  };
}

function noticeStyle(): ViewStyle {
  return {
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 8,
    backgroundColor: palette().warnSoft,
  };
}

function noticeTextStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: palette().warnText,
  };
}

function footerStyle(): ViewStyle {
  return {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  };
}

function cancelButtonStyle(): ViewStyle {
  return {
    height: 32,
    paddingHorizontal: 12,
    paddingVertical: 0,
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: palette().border,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    backgroundColor: palette().card,
  };
}

function cancelButtonTextStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 500,
    color: palette().textPrimary,
    numberOfLines: 1,
  };
}

function saveButtonStyle(): ViewStyle {
  return {
    height: 32,
    paddingHorizontal: 12,
    paddingVertical: 0,
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: "transparent",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    backgroundColor: palette().primaryButton,
  };
}

function saveButtonTextStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 600,
    color: palette().primaryButtonText,
    numberOfLines: 1,
  };
}
