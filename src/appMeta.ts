import { appInfo } from "nsh";

/**
 * The app version as the interface shows it (`v1.0.0`). `nsh.json` remains
 * the single source of truth; the fallback only covers an unversioned build.
 */
export function appVersionLabel(): string {
  return `v${appInfo().version ?? "0.0.3"}`;
}
