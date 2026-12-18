/**
 * In-app automatic update integration backed by `nsh/updater`.
 *
 * The app checks the signed GitHub Releases manifest configured in `nsh.json`
 * and keeps the whole flow in one reactive state machine: checking, finding
 * an update, downloading it in the background with real progress, and then
 * either installing it when Cadence quits or restarting on the user's word.
 * In development (`nsh run`) and headless tests, checks are a no-op or show a
 * calm toast so the menu item always gives feedback.
 */

import { openUrl, signal } from "nsh";
import { t } from "nsh/i18n";
import { checkForUpdate, downloadUpdate, installAndRestart, installOnQuit, shellInfo } from "nsh/updater";
import type { AppUpdate, UpdateProgress } from "nsh/updater";
import { activeTab, settings, showToast } from "./state/appStore";

/* ------------------------------------------------------------------ */
/* Signals                                                             */
/* ------------------------------------------------------------------ */

export type UpdatePhase =
  | "idle"
  | "checking"
  | "up-to-date"
  | "available"
  | "downloading"
  | "ready"
  | "restarting"
  | "error";

/** Where the update flow currently stands. */
export const updatePhase = signal<UpdatePhase>("idle");

/** The update the last check found, if any. */
export const availableUpdate = signal<AppUpdate | null>(null);

/** The latest download progress, in bytes and as a whole percent when known. */
export const downloadProgress = signal<{
  received: number;
  total: number | null;
  percent: number | null;
}>({ received: 0, total: null, percent: null });

/** When the last successful check finished (epoch milliseconds). */
export const lastCheckedAt = signal<number | null>(null);

/** Whether `installOnQuit()` is waiting to install the ready update on quit. */
export const installOnQuitArmed = signal(false);

/** The last error message from a check, download, or install. */
export const updateError = signal<string | null>(null);

/** Whether the floating bottom-right update banner was dismissed. */
export const updateBannerDismissed = signal(false);

/* ------------------------------------------------------------------ */
/* Internal state                                                      */
/* ------------------------------------------------------------------ */

let activeDownload: AbortController | null = null;
let quietCheckStarted = false;

function currentLocale(): string {
  return settings()?.locale === "en" ? "en" : "zh-CN";
}

function isBusyPhase(phase: UpdatePhase): boolean {
  return phase === "checking" || phase === "downloading" || phase === "restarting";
}

function percentOf(received: number, total: number | null): number | null {
  if (total === null || total <= 0) return null;
  return Math.max(0, Math.min(100, Math.round((received / total) * 100)));
}

function isAbortError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const candidate = error as { name?: unknown; code?: unknown };
  return candidate.name === "AbortError" || candidate.code === "ABORT_ERR";
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) return error.message;
  if (typeof error === "string" && error.length > 0) return error;
  return t("updateUnknownError");
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

/** True for a packaged app whose shell reports a version; false in dev/web. */
export function isPackagedBuild(): boolean {
  try {
    const info = shellInfo();
    return typeof info.version === "string" && info.version.length > 0;
  } catch {
    return false;
  }
}

/** `0.2.2` or `v0.2.2` as the interface writes versions: always `vX.Y.Z`. */
export function versionLabel(version: string): string {
  const trimmed = version.trim();
  if (trimmed.length === 0) return "";
  return /^v/i.test(trimmed) ? trimmed : `v${trimmed}`;
}

/** Formats a byte count for the compact progress line (`12.4 MB`, `850 KB`). */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) {
    return `${kb >= 100 ? Math.round(kb).toString() : kb.toFixed(1)} KB`;
  }
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(1)} GB`;
}

/* ------------------------------------------------------------------ */
/* Actions                                                             */
/* ------------------------------------------------------------------ */

async function performQuietCheck(): Promise<void> {
  updatePhase.set("checking");
  updateError.set(null);
  try {
    const update = await checkForUpdate({ locale: currentLocale() });
    lastCheckedAt.set(Date.now());
    if (update === null) {
      availableUpdate.set(null);
      updatePhase.set("up-to-date");
      return;
    }
    availableUpdate.set(update);
    updateBannerDismissed.set(false);
    if (update.canInstall && settings()?.autoDownloadUpdates !== false) {
      await startDownloadUpdate();
    } else {
      updatePhase.set("available");
    }
  } catch {
    // Background checks stay silent on network errors.
    updateError.set(null);
    updatePhase.set("idle");
  }
}

/**
 * Silent startup check: runs once, and only starts downloading in the
 * background when automatic downloads are on.
 */
export function checkForUpdatesQuietly(): void {
  if (!isPackagedBuild()) return;
  if (quietCheckStarted) return;
  const phase = updatePhase();
  if (isBusyPhase(phase) || phase === "ready") return;
  quietCheckStarted = true;
  // Defer out of the caller's effect so no signal is written synchronously
  // while the effect itself is running.
  queueMicrotask(() => {
    const next = updatePhase();
    if (isBusyPhase(next) || next === "ready") return;
    void performQuietCheck();
  });
}

/** User-initiated "Check for Updates…" from the menu bar or Settings. */
export async function checkForUpdatesInteractive(
  options: { fromMenu?: boolean } = {},
): Promise<void> {
  if (!isPackagedBuild()) {
    showToast(t("updateDevModeToast"));
    return;
  }
  const phase = updatePhase();
  if (phase === "ready" || phase === "downloading") {
    updateBannerDismissed.set(false);
    return;
  }
  if (isBusyPhase(phase)) return;

  updatePhase.set("checking");
  updateError.set(null);
  try {
    const update = await checkForUpdate({ locale: currentLocale() });
    lastCheckedAt.set(Date.now());
    if (update === null) {
      availableUpdate.set(null);
      updatePhase.set("up-to-date");
      if (options.fromMenu || activeTab() !== "settings") {
        showToast(t("updateUpToDateToast"));
      }
      return;
    }
    availableUpdate.set(update);
    updateBannerDismissed.set(false);
    if (update.canInstall && settings()?.autoDownloadUpdates !== false) {
      await startDownloadUpdate();
    } else {
      updatePhase.set("available");
    }
  } catch (error) {
    updatePhase.set("error");
    updateError.set(errorMessage(error));
    if (options.fromMenu || activeTab() !== "settings") {
      showToast(t("updateCheckFailedToast"));
    }
  }
}

/** Starts downloading the available update with live progress. */
export async function startDownloadUpdate(): Promise<void> {
  if (!isPackagedBuild()) return;
  const phase = updatePhase();
  if (phase === "downloading" || phase === "ready" || phase === "restarting") return;
  const update = availableUpdate();
  if (update === null || !update.canInstall) {
    if (update !== null) updatePhase.set("available");
    return;
  }

  const controller = new AbortController();
  activeDownload = controller;
  installOnQuitArmed.set(false);
  downloadProgress.set({ received: 0, total: null, percent: null });
  updateError.set(null);
  updatePhase.set("downloading");

  try {
    await downloadUpdate(
      (progress: UpdateProgress) => {
        if (activeDownload !== controller) return;
        const received = progress.received ?? 0;
        const total = progress.total ?? null;
        downloadProgress.set({
          received,
          total,
          percent: percentOf(received, total),
        });
      },
      { signal: controller.signal },
    );
    if (activeDownload !== controller) return;
    activeDownload = null;
    const final = downloadProgress();
    downloadProgress.set({
      received: final.total ?? final.received,
      total: final.total,
      percent: 100,
    });
    updatePhase.set("ready");
    updateBannerDismissed.set(false);
    if (settings()?.installUpdatesOnQuit !== false) {
      try {
        await installOnQuit();
        installOnQuitArmed.set(true);
      } catch {
        installOnQuitArmed.set(false);
      }
    }
  } catch (error) {
    if (activeDownload !== controller) return;
    activeDownload = null;
    if (isAbortError(error)) {
      downloadProgress.set({ received: 0, total: null, percent: null });
      updatePhase.set("available");
      return;
    }
    updatePhase.set("error");
    updateError.set(errorMessage(error));
  }
}

/** Cancels the in-flight download; the flow returns to `available`. */
export function cancelUpdateDownload(): void {
  activeDownload?.abort();
}

/** Arms install-on-quit for an already downloaded update when the setting allows. */
export async function armInstallOnQuitIfReady(): Promise<void> {
  if (updatePhase() !== "ready") return;
  if (!settings()?.installUpdatesOnQuit) return;
  if (installOnQuitArmed()) return;
  try {
    await installOnQuit();
    installOnQuitArmed.set(true);
  } catch (error) {
    updateError.set(errorMessage(error));
  }
}

/** Installs the ready update now and restarts, or opens the release page. */
export async function installUpdateNow(): Promise<void> {
  const update = availableUpdate();
  if (update === null) return;
  if (!update.canInstall) {
    try {
      await openUrl(update.url);
    } catch (error) {
      updateError.set(errorMessage(error));
      showToast(t("updateInstallFailedToast"));
    }
    return;
  }
  updatePhase.set("restarting");
  updateError.set(null);
  try {
    await installAndRestart();
  } catch (error) {
    updatePhase.set("ready");
    updateError.set(errorMessage(error));
    showToast(t("updateInstallFailedToast"));
  }
}

/** Hides the floating bottom-right update banner until the next event. */
export function dismissUpdateBanner(): void {
  updateBannerDismissed.set(true);
}
