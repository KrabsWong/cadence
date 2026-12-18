/**
 * The macOS application menu, kept in step with the interface language.
 *
 * nsh exposes the menu bar through `Menu.setApplicationMenu`, and a custom
 * item with `onSelect` can take over the standard About entry. The app menu
 * here keeps the usual macOS roles (hide, quit) and the Edit and Window
 * menus, so nothing the platform gives for free is lost.
 */

import { effect, platform } from "nsh";
import { Menu, isAvailable } from "nsh/desktop";
import type { MenuItem } from "nsh/desktop";
import { t } from "nsh/i18n";
import { appVersionLabel } from "./appMeta";
import { openAbout, settings } from "./state/appStore";
import {
  availableUpdate,
  checkForUpdatesInteractive,
  installUpdateNow,
  updatePhase,
  versionLabel,
} from "./updater";

/** Installs the app menu and rebuilds it when the interface language changes. */
export function setupApplicationMenu(): void {
  effect(() => {
    if (!isAvailable || platform.os !== "macos") return;

    // Read the stored settings so a language change re-runs this effect, and
    // follow the updater so the Restart to Update item appears once ready.
    settings();
    const phase = updatePhase();
    const update = availableUpdate();

    const appSubmenu: MenuItem[] = [
      { label: `${t("aboutMenu")} (${appVersionLabel()})`, onSelect: openAbout },
      {
        label: t("checkUpdatesMenu"),
        onSelect: () => {
          void checkForUpdatesInteractive({ fromMenu: true });
        },
      },
    ];
    if (phase === "ready" && update !== null) {
      appSubmenu.push({
        label: t("restartToUpdateMenu", {
          version: versionLabel(update.version),
        }),
        onSelect: () => {
          void installUpdateNow();
        },
      });
    }
    appSubmenu.push(
      { type: "separator" },
      { role: "hide" },
      { role: "hideOthers" },
      { role: "showAll" },
      { type: "separator" },
      { role: "quit" },
    );

    const editSubmenu: MenuItem[] = [
      { role: "undo" },
      { role: "redo" },
      { type: "separator" },
      { role: "cut" },
      { role: "copy" },
      { role: "paste" },
      { role: "selectAll" },
    ];

    const windowSubmenu: MenuItem[] = [
      { role: "minimize" },
      { role: "zoom" },
      { type: "separator" },
      { role: "close" },
    ];

    Menu.setApplicationMenu([
      { label: t("appName"), submenu: appSubmenu },
      { label: t("menuEdit"), submenu: editSubmenu },
      { label: t("menuWindow"), submenu: windowSubmenu },
    ]);

    return () => Menu.setApplicationMenu(null);
  });
}
