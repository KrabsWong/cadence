/**
 * Cadence's window: an 888 × 740 canvas with one blocking preflight
 * view and the top-level sections behind it.
 *
 * Tasks is the routine board, with each card opening its own detail page;
 * New is the composer. Settings lives behind the gear in the title bar so it
 * stays one short press away from any section. Branches go through `<If>` and
 * every signal is read inside JSX so the bindings follow the store on their
 * own.
 */

import { Image, Scroll, Text, View, effect, mount, signal } from "nsh";
import type { ScrollRef } from "nsh";
import { Button, Dialog, Tab, Tabs, TitleBar } from "nsh/base";
import { Application, Window } from "nsh/desktop";
import type { WindowRef } from "nsh/desktop";
import { t } from "nsh/i18n";
import appIcon from "./assets/icon.png";
import {
  activeTab,
  booting,
  bootstrap,
  cancelDeleteTask,
  cancelRunTask,
  confirmDeleteTask,
  confirmRunTask,
  deletingTask,
  exitSettings,
  mainScrollTopTick,
  opencodeInstalled,
  palette,
  pendingDeleteTask,
  pendingRunTask,
  selectedTaskId,
  setActiveTab,
  settings,
  startingRunTask,
  startEventPolling,
  toast,
} from "./src/state/appStore";
import type { TabKey } from "./src/state/appStore";
import { createGenerating, stopCreateTimer } from "./src/state/createDraftStore";
import { setupApplicationMenu } from "./src/appMenu";
import { checkForUpdatesQuietly } from "./src/updater";
import { lineHeights, radii, typography } from "./src/theme/tokens";
import AboutDialog from "./src/views/AboutDialog";
import CreateTaskView from "./src/views/CreateTaskView";
import EditTaskDialog from "./src/views/EditTaskDialog";
import NotificationChannelDialog from "./src/views/NotificationChannelDialog";
import PreflightView from "./src/views/PreflightView";
import SettingsView from "./src/views/SettingsView";
import TaskDetailView from "./src/views/TaskDetailView";
import TaskListView from "./src/views/TaskListView";
import UpdateBanner from "./src/views/UpdateBanner";
import { createPageEnterMotion } from "./src/views/pageMotion";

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

  // The New tab's busy clocks live in the store so they survive tab switches;
  // the window stops them when it goes away.
  effect(() => {
    return stopCreateTimer;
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
 * right. The dot carries the color; the label stays quiet. The main canvas
 * puts a compact gear beside the status so Settings is one short press away
 * from any section, TaskDetail included.
 */
function StatusTitleBar(props: {
  onPress?: () => void;
  onSettingsPress?: () => void;
}) {
  const settingsOpen = () => activeTab() === "settings";
  return (
    <TitleBar style={{ height: 38, flexShrink: 0 }}>
      <View
        style={{
          flex: 1,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "flex-end",
          gap: 10,
          paddingRight: 16,
        }}
      >
        <OpenCodeStatus onPress={props.onPress} />
        <If when={props.onSettingsPress !== undefined}>
          <Button
            testID="nav-settings-btn"
            accessibilityLabel={t("tabSettings")}
            onPress={props.onSettingsPress}
            style={{
              width: 28,
              height: 28,
              alignItems: "center",
              justifyContent: "center",
              borderRadius: radii.control,
              backgroundColor: settingsOpen() ? palette().accentSoft : "transparent",
              borderWidth: 1,
              borderColor: settingsOpen() ? palette().accent : "transparent",
            }}
            hoverStyle={
              settingsOpen() ? undefined : { backgroundColor: palette().cardHover }
            }
          >
            <Text
              style={{
                fontSize: 18,
                lineHeight: 18,
                color: settingsOpen() ? palette().accentText : palette().textSecondary,
              }}
            >
              {"\u2699\uFE0E"}
            </Text>
          </Button>
        </If>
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
  const inSettings = () => activeTab() === "settings";
  let mainScroll: ScrollRef | null = null;
  // The first frame stays still, so starting up never blinks. Once the user
  // has opened a detail page, Settings or another tab, every page that takes
  // over the canvas — and every page returned to — fades in on mount.
  const hasNavigated = signal(false);
  let lastTab: TabKey = activeTab();
  effect(() => {
    const tab = activeTab();
    if (tab === "settings" || selectedTaskId() !== null || tab !== lastTab) {
      hasNavigated.set(true);
    }
    lastTab = tab;
  });

  effect(() => {
    activeTab();
    mainScrollTopTick();
    mainScroll?.scrollTo({ x: 0, y: 0, animated: false });
  });

  // The gear opens Settings from any section — a detail page included, which
  // stays selected behind Settings — and closes it back to the section the
  // user came from on a second press.
  function toggleSettings(): void {
    if (inSettings()) {
      exitSettings();
    } else {
      setActiveTab("settings");
    }
  }

  return (
    <View testID="app-root" style={{ flex: 1, backgroundColor: palette().background }}>
      <StatusTitleBar
        onPress={() => {
          setActiveTab("settings");
        }}
        onSettingsPress={toggleSettings}
      />
      {/* The board and the composer share the fixed Header. Settings is its
          own full-canvas page, so it hides both the Header and this canvas.
          The whole branch fades in when a detail or Settings page closes. */}
      <If when={!inDetail() && !inSettings()}>
        {() => (
          <HomeShell
            animate={hasNavigated()}
            navigated={() => hasNavigated()}
            onScrollRef={(node) => {
              mainScroll = node;
            }}
          />
        )}
      </If>
      {/* The detail page owns the whole canvas: its fixed top bar stays put
          while only the reading area inside `TaskDetailView` scrolls. It is
          never wrapped in the board's Scroll. */}
      <If when={inDetail()}>
        <TaskDetailView />
      </If>
      {/* Settings fills the canvas the same way: its own fixed top bar and
          internal Scroll, never the board's Header or Scroll. */}
      <If when={inSettings()}>
        <SettingsView />
      </If>
      <DeleteTaskDialog />
      <RunTaskDialog />
      <EditTaskDialog />
      <NotificationChannelDialog />
      <AboutDialog />
      <UpdateBanner />
      <ToastLayer />
    </View>
  );
}

/**
 * The board and the composer behind one fixed Header. It mounts whenever
 * neither a detail page nor Settings owns the canvas, so `animate` lets the
 * very first startup stay still while every return from a page fades in.
 */
function HomeShell(props: {
  animate: boolean;
  navigated: () => boolean;
  onScrollRef: (node: ScrollRef | null) => void;
}) {
  const enterMotion = props.animate ? createPageEnterMotion() : null;
  return (
    <View
      testID="home-view"
      style={{ flex: 1, ...(enterMotion ? enterMotion.style : {}) }}
    >
      <Header />
      {/* The scroll edge: a full-width hairline between the fixed header
          and the scrolling board, so the content passes beneath it. */}
      <View
        testID="header-divider"
        style={{ height: 1, flexShrink: 0, backgroundColor: palette().divider }}
      />
      <If when={activeTab() !== "create"}>
        <View style={{ flex: 1, paddingHorizontal: 22 }}>
          <Scroll
            ref={props.onScrollRef}
            style={{ flex: 1 }}
            testID="main-scroll"
            scrollbar={false}
          >
            <View style={{ paddingTop: 12 }}>
              <If when={activeTab() === "tasks"}>
                {() => <TaskListView animate={props.navigated()} />}
              </If>
            </View>
          </Scroll>
        </View>
      </If>
      <If when={activeTab() === "create"}>
        <CreateTaskView />
      </If>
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
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flexShrink: 1, minWidth: 0 }}>
        <Image
          testID="header-app-icon"
          src={appIcon}
          style={{ width: 40, height: 40, borderRadius: 9, flexShrink: 0 }}
        />
        <View style={{ flexShrink: 1, minWidth: 0 }}>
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
      </Tabs>
    </View>
  );
}

function NavTab(props: { tab: TabKey; label: string }) {
  const selected = () => activeTab() === props.tab;
  // A quiet marker on the New tab while a plan keeps generating in the
  // background, so browsing another tab never hides the work in progress.
  const backgroundBusy = () => props.tab === "create" && createGenerating() && !selected();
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
      <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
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
        <If when={backgroundBusy()}>
          <View
            testID="nav-create-busy-dot"
            style={{
              width: 5,
              height: 5,
              borderRadius: 2.5,
              backgroundColor: palette().accent,
            }}
          />
        </If>
      </View>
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

function RunTaskDialog() {
  const target = () => pendingRunTask();
  return (
    <Dialog
      testID="run-confirm"
      open={target() !== null}
      role="alertdialog"
      animation="fade"
      accessibilityLabel={t("runConfirmTitle", { title: target()?.title ?? "" })}
      accessibilityDescription={t("runConfirmDesc")}
      onOpenChange={(event) => {
        if (!event.open) cancelRunTask();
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
          {t("runConfirmTitle", { title: target()?.title ?? "" })}
        </Text>
        <Text
          style={{
            fontSize: typography.body,
            lineHeight: lineHeights.body,
            color: palette().textSecondary,
          }}
        >
          {t("runConfirmDesc")}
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
            testID="run-confirm-cancel"
            accessibilityLabel={t("runConfirmCancel")}
            disabled={startingRunTask()}
            onPress={cancelRunTask}
            style={{
              height: 30,
              paddingHorizontal: 12,
              paddingVertical: 0,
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
              {t("runConfirmCancel")}
            </Text>
          </Button>
          <Button
            testID="run-confirm-action"
            accessibilityLabel={t("runConfirmAction")}
            busy={startingRunTask()}
            disabled={startingRunTask()}
            onPress={() => {
              void confirmRunTask();
            }}
            style={{
              height: 30,
              paddingHorizontal: 14,
              paddingVertical: 0,
              borderRadius: radii.control,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: palette().primaryButton,
              borderWidth: 1,
              borderColor: "transparent",
            }}
            hoverStyle={{ backgroundColor: palette().primaryButtonHover }}
            disabledStyle={{ opacity: 0.55 }}
          >
            <Text
              style={{
                fontSize: typography.caption,
                lineHeight: lineHeights.caption,
                fontWeight: 600,
                color: palette().primaryButtonText,
              }}
            >
              {t("runConfirmAction")}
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

/**
 * The app root: owns the main window's life cycle.
 *
 * On macOS, closing the window's traffic lights keeps the process in the
 * Dock when `hideOnClose` is on, so the scheduler keeps running routines in
 * the background; clicking the Dock icon then brings the window back. With
 * `hideOnClose` off, closing the window quits the app instead.
 */
function Root() {
  const mainOpen = signal(true);
  let mainWindow: WindowRef | null = null;

  // Follow the stored setting: `explicit` keeps the app alive with no window
  // open, `lastWindowClosed` quits on the close itself. Before the settings
  // load, the friendlier behavior of staying in the background holds.
  effect(() => {
    const keepInBackground = settings()?.hideOnClose ?? true;
    Application.setQuitMode(keepInBackground ? "explicit" : "lastWindowClosed");
  });

  // A Dock click (or a Finder reopen) asks the app to show itself: reopen the
  // main window if it was closed, otherwise restore it if minimized and raise
  // it to the front.
  effect(() => {
    return Application.on("reopen", () => {
      if (!mainOpen()) {
        mainOpen.set(true);
      }
      const win = mainWindow ?? Window.get("main");
      if (win === null) return;
      if (win.state()?.minimized === true) {
        win.restore();
      }
      win.show();
      win.focus();
    });
  });

  return (
    <Window
      id="main"
      open={mainOpen()}
      onOpenChange={(event) => {
        mainOpen.set(event.open);
        if (!event.open) mainWindow = null;
      }}
      ref={(node) => {
        mainWindow = node;
      }}
      title={t("appName")}
      titleBar={{ style: "hidden", height: 38 }}
      defaultSize={{ width: 888, height: 740 }}
      minSize={{ width: 528, height: 620 }}
      defaultPosition="center"
    >
      <App />
    </Window>
  );
}

mount(() => <Root />);
