/**
 * In-app automatic update integration backed by `nsh/updater`.
 *
 * Packaged macOS builds check the signed GitHub Releases manifest configured
 * in `nsh.json` and present nsh's native Sparkle-style update prompt. In
 * development (`nsh run`) and headless tests, quiet checks are a no-op and
 * interactive checks show a calm toast so the button always gives feedback.
 */

import { t } from "nsh/i18n";
import { promptForUpdate, shellInfo } from "nsh/updater";
import { settings, showToast } from "./state/appStore";

function currentLocale(): string {
  return settings()?.locale === "en" ? "en" : "zh-CN";
}

function isPackagedBuild(): boolean {
  try {
    const info = shellInfo();
    return typeof info.version === "string" && info.version.length > 0;
  } catch {
    return false;
  }
}

/** Silent startup check: shows nothing unless a new version is ready. */
export function checkForUpdatesQuietly(): void {
  if (!isPackagedBuild()) return;
  void promptForUpdate({ quiet: true, locale: currentLocale() }).catch(() => {
    // Background checks stay silent on network errors.
  });
}

/** User-initiated "Check for Updates…" from the menu bar or Settings. */
export function checkForUpdatesInteractive(): void {
  if (!isPackagedBuild()) {
    showToast(t("updateDevModeToast"));
    return;
  }
  void promptForUpdate({ quiet: false, locale: currentLocale() }).catch(() => {
    // `promptForUpdate` handles its own UI; never surface unhandled rejections.
  });
}
