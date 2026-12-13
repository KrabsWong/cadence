/**
 * Cadence's window: a compact 528 × 740 canvas with one blocking preflight
 * view and three top-level sections behind it.
 *
 * Tasks is the routine board, with each card opening its own detail page;
 * New and Settings are complete. Branches go through `<If>` and every signal
 * is read inside JSX so the bindings follow the store on their own.
 */

import { Scroll, Text, View, effect, mount } from "nsh";
import { Button, Dialog, Tab, Tabs, TitleBar } from "nsh/base";
import { Window } from "nsh/desktop";
import { t } from "nsh/i18n";
import {
  activeTab,
  booting,
  bootstrap,
  cancelDeleteTask,
  confirmDeleteTask,
  deletingTask,
  opencodeInstalled,
  palette,
  pendingDeleteTask,
  selectedTaskId,
  setActiveTab,
  startEventPolling,
  toast,
} from "./src/state/appStore";
import type { TabKey } from "./src/state/appStore";
import { setupApplicationMenu } from "./src/appMenu";
import { checkForUpdatesQuietly } from "./src/updater";
import { lineHeights, radii, typography } from "./src/theme/tokens";
import AboutDialog from "./src/views/AboutDialog";
import CreateTaskView from "./src/views/CreateTaskView";
import EditTaskDialog from "./src/views/EditTaskDialog";
import PreflightView from "./src/views/PreflightView";
import SettingsView from "./src/views/SettingsView";
import TaskDetailView from "./src/views/TaskDetailView";
import TaskListView from "./src/views/TaskListView";

function App() {
  // Runs once after the first frame; `bootstrap` ignores later calls.
  effect(() => {
    void bootstrap();
  });

  // Keep the board in step with runs the background scheduler starts and
  // finishes. The effect's cleanup stops the timer when the app goes away.
  effect(() => {
    return startEventPolling();
  });

  // The macOS app menu's About and Check for Updates items.
  setupApplicationMenu();

  // Check for packaged updates quietly in the background once started.
  effect(() => {
    if (!booting() && opencodeInstalled()) {
      checkForUpdatesQuietly();
    }
  });

  return (
    <If when={!booting()} else={<LoadingCanvas />}>
      <If when={opencodeInstalled()} else={<PreflightCanvas />}>
        <MainCanvas />
      </If>
    </If>
  );
}

function LoadingCanvas() {
  return (
    <View
      style={{
        flex: 1,
        backgroundColor: palette().background,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Text
        style={{
          fontSize: typography.body,
          lineHeight: lineHeights.body,
          color: palette().textSecondary,
        }}
      >
        {t("loading")}
      </Text>
    </View>
  );
}

function PreflightCanvas() {
  return (
    <View style={{ flex: 1, backgroundColor: palette().background }}>
      <StatusTitleBar />
      <PreflightView />
      <AboutDialog />
      <ToastLayer />
    </View>
  );
}

/**
 * The window's own title bar with the OpenCode status tucked into the far
 * right. The dot carries the color; the label stays quiet.
 */
function StatusTitleBar(props: { onPress?: () => void }) {
  return (
    <TitleBar style={{ height: 38, flexShrink: 0 }}>
      <View
        style={{
          flex: 1,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "flex-end",
          paddingRight: 16,
        }}
      >
        <OpenCodeStatus onPress={props.onPress} />
      </View>
    </TitleBar>
  );
}

function OpenCodeStatus(props: { onPress?: () => void }) {
  const statusText = () => (opencodeInstalled() ? t("engineReady") : t("statusMissing"));
  const dotColor = () => (opencodeInstalled() ? palette().accent : palette().warnText);

  const content = (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
      <View
        testID="opencode-status-dot"
        style={{
          width: 6,
          height: 6,
          borderRadius: 3,
          backgroundColor: dotColor(),
        }}
      />
      <Text
        testID="opencode-status-label"
        style={{
          fontSize: typography.caption,
          lineHeight: lineHeights.caption,
          color: palette().textSecondary,
        }}
      >
        {statusText()}
      </Text>
    </View>
  );

  if (!props.onPress) {
    return <View testID="opencode-status">{content}</View>;
  }

  return (
    <Button
      testID="opencode-status"
      accessibilityLabel={statusText()}
      onPress={props.onPress}
      style={{ paddingVertical: 4 }}
      hoverStyle={{ opacity: 0.72 }}
    >
      {content}
    </Button>
  );
}

function MainCanvas() {
  const inDetail = () => activeTab() === "tasks" && selectedTaskId() !== null;
  return (
    <View testID="app-root" style={{ flex: 1, backgroundColor: palette().background }}>
      <StatusTitleBar onPress={() => setActiveTab("settings")} />
      <If when={!inDetail()}>
        <Header />
        {/* The scroll edge: a full-width hairline between the fixed header
            and the scrolling board, so the content passes beneath it. */}
        <View
          testID="header-divider"
          style={{ height: 1, flexShrink: 0, backgroundColor: palette().divider }}
        />
        <View style={{ flex: 1, paddingHorizontal: 22 }}>
          <Scroll style={{ flex: 1 }} testID="main-scroll" scrollbar={false}>
            <View style={{ paddingTop: 12 }}>
              <If when={activeTab() === "tasks"}>
                <TaskListView />
              </If>
              <If when={activeTab() === "create"}>
                <CreateTaskView />
              </If>
              <If when={activeTab() === "settings"}>
                <SettingsView />
              </If>
            </View>
          </Scroll>
        </View>
      </If>
      {/* The detail page owns the whole canvas: its fixed top bar stays put
          while only the reading area inside `TaskDetailView` scrolls. It is
          never wrapped in the board's Scroll. */}
      <If when={inDetail()}>
        <TaskDetailView />
      </If>
      <DeleteTaskDialog />
      <EditTaskDialog />
      <AboutDialog />
      <ToastLayer />
    </View>
  );
}

function Header() {
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 12,
        paddingHorizontal: 22,
        paddingTop: 4,
        paddingBottom: 14,
        flexShrink: 0,
      }}
    >
      <View style={{ flexShrink: 1 }}>
        <Text
          style={{
            fontSize: typography.display,
            lineHeight: lineHeights.display,
            fontWeight: 600,
            letterSpacing: -0.4,
            color: palette().textPrimary,
          }}
        >
          {t("appName")}
        </Text>
        <Text
          style={{
            marginTop: 2,
            fontSize: typography.caption,
            lineHeight: lineHeights.caption,
            color: palette().textTertiary,
          }}
        >
          {t("appSubtitle")}
        </Text>
      </View>

      <Tabs
        class="flex-row"
        orientation="horizontal"
        accessibilityLabel={t("appName")}
        indicatorStyle={{
          bottom: 0,
          height: 2,
          borderRadius: 1,
          backgroundColor: palette().accent,
        }}
        style={{
          flexDirection: "row",
          alignItems: "center",
          flexShrink: 0,
          gap: 18,
        }}
      >
        <NavTab tab="tasks" label={t("tabTasks")} />
        <NavTab tab="create" label={t("tabCreate")} />
        <NavTab tab="settings" label={t("tabSettings")} />
      </Tabs>
    </View>
  );
}

function NavTab(props: { tab: TabKey; label: string }) {
  const selected = () => activeTab() === props.tab;
  return (
    <Tab
      selected={selected()}
      accessibilityLabel={props.label}
      onPress={() => setActiveTab(props.tab)}
      style={{
        paddingHorizontal: 2,
        paddingTop: 6,
        paddingBottom: 8,
        borderRadius: radii.control,
      }}
      hoverStyle={selected() ? undefined : { opacity: 0.72 }}
    >
      <Text
        style={{
          fontSize: typography.caption,
          lineHeight: lineHeights.caption,
          fontWeight: selected() ? 600 : 500,
          color: selected() ? palette().textPrimary : palette().textTertiary,
        }}
      >
        {props.label}
      </Text>
    </Tab>
  );
}

function DeleteTaskDialog() {
  const target = () => pendingDeleteTask();
  return (
    <Dialog
      testID="delete-confirm"
      open={target() !== null}
      role="alertdialog"
      animation="fade"
      accessibilityLabel={t("deleteConfirmTitle", { title: target()?.title ?? "" })}
      accessibilityDescription={t("deleteConfirmDesc")}
      onOpenChange={(event) => {
        if (!event.open) cancelDeleteTask();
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
          width: 348,
          maxWidth: "100%",
          padding: 20,
          gap: 10,
          borderRadius: radii.card,
          backgroundColor: palette().overlay,
          borderWidth: 1,
          borderColor: palette().border,
          boxShadow: "0 20px 56px #00000070",
        }}
      >
        <Text
          style={{
            fontSize: typography.title,
            lineHeight: lineHeights.title,
            fontWeight: 600,
            color: palette().textPrimary,
          }}
        >
          {t("deleteConfirmTitle", { title: target()?.title ?? "" })}
        </Text>
        <Text
          style={{
            fontSize: typography.body,
            lineHeight: lineHeights.body,
            color: palette().textSecondary,
          }}
        >
          {t("deleteConfirmDesc")}
        </Text>
        <View
          style={{
            marginTop: 10,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "flex-end",
            gap: 8,
          }}
        >
          <Button
            testID="detail-delete-cancel"
            accessibilityLabel={t("deleteCancel")}
            disabled={deletingTask()}
            onPress={cancelDeleteTask}
            style={{
              height: 30,
              paddingHorizontal: 12,
              borderRadius: radii.control,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: palette().card,
              borderWidth: 1,
              borderColor: palette().border,
            }}
            hoverStyle={{ backgroundColor: palette().cardHover }}
            disabledStyle={{ opacity: 0.5 }}
          >
            <Text
              style={{
                fontSize: typography.caption,
                lineHeight: lineHeights.caption,
                fontWeight: 500,
                color: palette().textPrimary,
              }}
            >
              {t("deleteCancel")}
            </Text>
          </Button>
          <Button
            testID="detail-delete-confirm"
            accessibilityLabel={t("deleteConfirmAction")}
            busy={deletingTask()}
            disabled={deletingTask()}
            onPress={() => {
              void confirmDeleteTask();
            }}
            style={{
              height: 30,
              paddingHorizontal: 14,
              borderRadius: radii.control,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: "#DC2626",
            }}
            hoverStyle={{ backgroundColor: "#B91C1C" }}
            disabledStyle={{ opacity: 0.55 }}
          >
            <Text
              style={{
                fontSize: typography.caption,
                lineHeight: lineHeights.caption,
                fontWeight: 600,
                color: "#FFFFFF",
              }}
            >
              {deletingTask() ? t("deleteDeleting") : t("deleteConfirmAction")}
            </Text>
          </Button>
        </View>
      </View>
    </Dialog>
  );
}

function ToastLayer() {
  return (
    <If when={toast() !== null}>
      <View
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          bottom: 24,
          alignItems: "center",
          pointerEvents: "none",
        }}
      >
        <View
          style={{
            paddingHorizontal: 16,
            paddingVertical: 9,
            borderRadius: radii.pill,
            backgroundColor: palette().toastBackground,
            boxShadow: "0 10px 28px #00000040",
          }}
        >
          <Text
            style={{
              fontSize: typography.caption,
              lineHeight: lineHeights.caption,
              color: palette().toastText,
            }}
          >
            {toast() ?? ""}
          </Text>
        </View>
      </View>
    </If>
  );
}

mount(() => (
  <Window
    id="main"
    title={t("appName")}
    titleBar={{ style: "hidden", height: 38 }}
    defaultSize={{ width: 528, height: 740 }}
    minSize={{ width: 480, height: 620 }}
    defaultPosition="center"
  >
    <App />
  </Window>
));
