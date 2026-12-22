/**
 * Human-friendly run times for the task board.
 *
 * Sub-daily routines (minute/hour cron fields that repeat) read as live
 * relative moments within a day; daily and sparser routines stay on calendar
 * days so a "Tomorrow 09:00" never turns into a vague "in 15h".
 */

import { t } from "nsh/i18n";

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

/** A local calendar day as a comparable integer, unaffected by DST. */
function localDayNumber(date: Date): number {
  return Math.floor(
    Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS,
  );
}

/** Whether two epoch timestamps land on the same local calendar day. */
export function isSameLocalDay(left: number, right: number): boolean {
  return localDayNumber(new Date(left)) === localDayNumber(new Date(right));
}

/** Whole local calendar days between `ms` and `now`, positive for the past. */
export function calendarDaysAgo(ms: number, now: number): number {
  return localDayNumber(new Date(now)) - localDayNumber(new Date(ms));
}

/**
 * Whether a five-field cron expression fires more than once a day.
 *
 * Any repetition syntax in the minute or hour field (`*`, `/`, `,`, `-`)
 * means a sub-daily schedule. Missing or unparseable rules stay daily-like.
 */
export function isSubDailyCron(cronExpr: string): boolean {
  const trimmed = cronExpr.trim();
  if (trimmed.length === 0) return false;
  const fields = trimmed.split(/\s+/);
  if (fields.length !== 5) return false;
  const minute = fields[0] ?? "";
  const hour = fields[1] ?? "";
  const hasRepeat = (field: string): boolean => /[*\/,\-]/.test(field);
  return hasRepeat(minute) || hasRepeat(hour);
}

function clockTime(date: Date): string {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function monthDayTime(date: Date): string {
  return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${clockTime(date)}`;
}

function fullDateTime(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${clockTime(date)}`;
}

/** The exact local timestamp for a hover tooltip: `YYYY-MM-DD HH:mm:ss`. */
export function formatFullTimestamp(ms: number): string {
  const date = new Date(ms);
  return `${fullDateTime(date)}:${pad2(date.getSeconds())}`;
}

function relativeAge(delta: number): string {
  if (delta < MINUTE_MS) return t("runTimeJustNow");
  if (delta < HOUR_MS) {
    return t("runTimeMinutesAgo", { count: Math.floor(delta / MINUTE_MS) });
  }
  return t("runTimeHoursAgo", { count: Math.floor(delta / HOUR_MS) });
}

/**
 * A run time split for display: a `pill` is the today highlight, `rest` is the
 * plain text beside or instead of it, and `isToday` says whether the timestamp
 * lands on the current local calendar day.
 */
export interface RunTimeDisplay {
  pill?: string;
  rest?: string;
  isToday: boolean;
}

/** The flat text form, keeping the original string helpers backward compatible. */
function displayText(display: RunTimeDisplay): string {
  if (display.pill !== undefined && display.rest !== undefined) {
    return `${display.pill} ${display.rest}`;
  }
  return display.pill ?? display.rest ?? "";
}

function todayLabel(time: string): RunTimeDisplay {
  return { pill: t("runTimeToday", { time }), isToday: true };
}

/** Latest run parts: relative inside a day for sub-daily routines, else calendar day. */
export function formatLatestRunDisplay(
  ms: number,
  now: number,
  subDaily: boolean,
): RunTimeDisplay {
  const delta = now - ms;
  if (subDaily && delta >= 0 && delta < DAY_MS) {
    const label = relativeAge(delta);
    return isSameLocalDay(ms, now)
      ? { pill: label, isToday: true }
      : { rest: label, isToday: false };
  }

  const date = new Date(ms);
  const today = new Date(now);
  const dayDiff = localDayNumber(date) - localDayNumber(today);
  const time = clockTime(date);
  if (dayDiff === 0) return todayLabel(time);
  if (dayDiff === -1) return { rest: t("runTimeYesterday", { time }), isToday: false };
  if (date.getFullYear() === today.getFullYear()) {
    return { rest: monthDayTime(date), isToday: false };
  }
  return { rest: fullDateTime(date), isToday: false };
}

/** Next run parts: relative inside a day for sub-daily routines, else calendar day. */
export function formatNextRunDisplay(
  ms: number,
  now: number,
  subDaily: boolean,
): RunTimeDisplay {
  const delta = ms - now;
  if (subDaily && delta >= 0 && delta < DAY_MS) {
    let label: string;
    if (delta < MINUTE_MS) {
      label = t("runTimeInSoon");
    } else if (delta < HOUR_MS) {
      label = t("runTimeInMinutes", {
        count: Math.max(1, Math.floor(delta / MINUTE_MS)),
      });
    } else {
      const totalMinutes = Math.floor(delta / MINUTE_MS);
      const hours = Math.floor(totalMinutes / 60);
      const minutes = totalMinutes % 60;
      label =
        minutes === 0
          ? t("runTimeInHours", { hours })
          : t("runTimeInHoursMinutes", { hours, minutes });
    }
    return isSameLocalDay(ms, now)
      ? { pill: label, isToday: true }
      : { rest: label, isToday: false };
  }

  const date = new Date(ms);
  const today = new Date(now);
  const dayDiff = localDayNumber(date) - localDayNumber(today);
  const time = clockTime(date);
  if (dayDiff === 0) return todayLabel(time);
  if (dayDiff === 1) return { rest: t("runTimeTomorrow", { time }), isToday: false };
  if (date.getFullYear() === today.getFullYear()) {
    return { rest: monthDayTime(date), isToday: false };
  }
  return { rest: fullDateTime(date), isToday: false };
}

/** Latest run: relative inside a day for sub-daily routines, else calendar day. */
export function formatLatestRun(
  ms: number,
  now: number,
  subDaily: boolean,
): string {
  return displayText(formatLatestRunDisplay(ms, now, subDaily));
}

/** Next run: relative inside a day for sub-daily routines, else calendar day. */
export function formatNextRun(
  ms: number,
  now: number,
  subDaily: boolean,
): string {
  return displayText(formatNextRunDisplay(ms, now, subDaily));
}
