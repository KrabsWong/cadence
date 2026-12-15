/**
 * The manual schedule rule builder: turns a small, typed configuration into
 * the 5-field Crontab the core stores plus the plain-language Chinese and
 * English sentences shown in the UI, and reads common Crontab rules back into
 * that configuration so a generated plan can be fine-tuned by hand.
 */

export type ScheduleFrequency = "daily" | "weekdays" | "weekly" | "monthly" | "date";

export type ScheduleWeekday = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";

/** The weekdays in week order, for pills and for stable Crontab lists. */
export const SCHEDULE_WEEKDAYS: ScheduleWeekday[] = [
  "mon",
  "tue",
  "wed",
  "thu",
  "fri",
  "sat",
  "sun",
];

/** One manual trigger configuration; only fields used by the frequency matter. */
export interface ManualScheduleConfig {
  frequency: ScheduleFrequency;
  /** `HH:mm` in 24-hour form. */
  time: string;
  /** Selected days for `weekly`; week order, at least one. */
  weekdays: ScheduleWeekday[];
  /** Day of the month for `monthly`, 1–31. */
  dayOfMonth: number;
  /** ISO date `YYYY-MM-DD` for `date`. */
  date: string;
}

/** The three values a built schedule contributes to a task draft. */
export interface BuiltSchedule {
  cronExpr: string;
  scheduleHumanZh: string;
  scheduleHumanEn: string;
}

const WEEKDAY_ORDER: Record<ScheduleWeekday, number> = {
  mon: 1,
  tue: 2,
  wed: 3,
  thu: 4,
  fri: 5,
  sat: 6,
  sun: 0,
};

const WEEKDAY_NAME_TO_KEY: Record<string, ScheduleWeekday> = {
  sun: "sun",
  mon: "mon",
  tue: "tue",
  wed: "wed",
  thu: "thu",
  fri: "fri",
  sat: "sat",
};

const WEEKDAY_NUMBER_TO_KEY: Record<number, ScheduleWeekday> = {
  0: "sun",
  1: "mon",
  2: "tue",
  3: "wed",
  4: "thu",
  5: "fri",
  6: "sat",
  7: "sun",
};

const WEEKDAY_ZH: Record<ScheduleWeekday, string> = {
  mon: "一",
  tue: "二",
  wed: "三",
  thu: "四",
  fri: "五",
  sat: "六",
  sun: "日",
};

const WEEKDAY_EN: Record<ScheduleWeekday, string> = {
  mon: "Mon",
  tue: "Tue",
  wed: "Wed",
  thu: "Thu",
  fri: "Fri",
  sat: "Sat",
  sun: "Sun",
};

const MONTH_EN = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

function pad2(value: number): string {
  return value < 10 ? `0${value}` : `${value}`;
}

function todayIsoDate(): string {
  const now = new Date();
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

/** A fresh valid manual configuration: every day at 09:00. */
export function createDefaultManualSchedule(): ManualScheduleConfig {
  return {
    frequency: "daily",
    time: "09:00",
    weekdays: ["mon"],
    dayOfMonth: 1,
    date: todayIsoDate(),
  };
}

/** Shared immutable-feeling default used when the draft is reset. */
export function defaultManualSchedule(): ManualScheduleConfig {
  return createDefaultManualSchedule();
}

function parseTime(time: string): { hour: number; minute: number } {
  const match = /^(\d{1,2}):(\d{2})$/.exec(time.trim());
  if (match === null) return { hour: 9, minute: 0 };
  const hour = Number.parseInt(match[1], 10);
  const minute = Number.parseInt(match[2], 10);
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return { hour: 9, minute: 0 };
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return { hour: 9, minute: 0 };
  return { hour, minute };
}

function parseDateParts(date: string): { year: number; month: number; day: number } {
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(date.trim());
  if (match === null) {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() };
  }
  const year = Number.parseInt(match[1], 10);
  let month = Number.parseInt(match[2], 10);
  let day = Number.parseInt(match[3], 10);
  if (month < 1 || month > 12) month = 1;
  if (day < 1 || day > 31) day = 1;
  return { year, month, day };
}

function orderedWeekdays(weekdays: ScheduleWeekday[]): ScheduleWeekday[] {
  const chosen = new Set(weekdays);
  const ordered = SCHEDULE_WEEKDAYS.filter((day) => chosen.has(day));
  return ordered.length > 0 ? ordered : ["mon"];
}

function clampDayOfMonth(dayOfMonth: number): number {
  if (!Number.isFinite(dayOfMonth)) return 1;
  return Math.min(31, Math.max(1, Math.round(dayOfMonth)));
}

function formatTime24(hour: number, minute: number): string {
  return `${pad2(hour)}:${pad2(minute)}`;
}

function formatDailyZh(hour: number, minute: number): string {
  const period = hour < 12 ? "上午" : "下午";
  const hour12 = hour % 12 === 0 ? 12 : hour % 12;
  return `${period} ${hour12}:${pad2(minute)}`;
}

/**
 * Builds the Crontab rule and both readable sentences from a manual config.
 * Unused fields never affect the result, so switching frequency keeps the
 * user's other choices for when they switch back.
 */
export function buildScheduleFromManual(config: ManualScheduleConfig): BuiltSchedule {
  const { hour, minute } = parseTime(config.time);
  const time24 = formatTime24(hour, minute);
  const dayOfMonth = clampDayOfMonth(config.dayOfMonth);
  const dateParts = parseDateParts(config.date);

  switch (config.frequency) {
    case "weekdays":
      return {
        cronExpr: `${minute} ${hour} * * mon-fri`,
        scheduleHumanZh: `工作日 ${time24}`,
        scheduleHumanEn: `Weekdays at ${time24}`,
      };
    case "weekly": {
      const weekdays = orderedWeekdays(config.weekdays);
      const zhDays = weekdays.map((day) => WEEKDAY_ZH[day]).join("、");
      const enDays = weekdays.map((day) => WEEKDAY_EN[day]).join(", ");
      return {
        cronExpr: `${minute} ${hour} * * ${weekdays.join(",")}`,
        scheduleHumanZh: `每周${zhDays} ${time24}`,
        scheduleHumanEn: `Weekly on ${enDays} at ${time24}`,
      };
    }
    case "monthly":
      return {
        cronExpr: `${minute} ${hour} ${dayOfMonth} * *`,
        scheduleHumanZh: `每月 ${dayOfMonth} 日 ${time24}`,
        scheduleHumanEn: `Monthly on day ${dayOfMonth} at ${time24}`,
      };
    case "date":
      return {
        cronExpr: `${minute} ${hour} ${dateParts.day} ${dateParts.month} *`,
        scheduleHumanZh: `${dateParts.month}月${dateParts.day}日 ${time24}`,
        scheduleHumanEn: `${MONTH_EN[dateParts.month - 1]} ${dateParts.day} at ${time24}`,
      };
    case "daily":
    default:
      return {
        cronExpr: `${minute} ${hour} * * *`,
        scheduleHumanZh: `每天 ${formatDailyZh(hour, minute)}`,
        scheduleHumanEn: `Daily at ${time24}`,
      };
  }
}

function weekdayFromToken(token: string): ScheduleWeekday | null {
  const name = WEEKDAY_NAME_TO_KEY[token];
  if (name !== undefined) return name;
  if (/^\d+$/.test(token)) {
    return WEEKDAY_NUMBER_TO_KEY[Number.parseInt(token, 10)] ?? null;
  }
  return null;
}

function parseWeekdayRange(token: string): ScheduleWeekday[] | null {
  const parts = token.split("-");
  if (parts.length !== 2) return null;
  const start = weekdayFromToken(parts[0]);
  const end = weekdayFromToken(parts[1]);
  if (start === null || end === null) return null;
  const startOrder = WEEKDAY_ORDER[start];
  const endOrder = WEEKDAY_ORDER[end];
  const result: ScheduleWeekday[] = [];
  let cursor = startOrder;
  for (let step = 0; step < 7; step += 1) {
    const key = Object.keys(WEEKDAY_ORDER).find(
      (candidate) => WEEKDAY_ORDER[candidate as ScheduleWeekday] === cursor,
    ) as ScheduleWeekday | undefined;
    if (key !== undefined) result.push(key);
    if (cursor === endOrder) break;
    cursor = (cursor + 1) % 7;
  }
  return result;
}

function parseDayOfWeek(field: string): ScheduleWeekday[] | "*" | null {
  if (field === "*") return "*";
  const result = new Set<ScheduleWeekday>();
  for (const token of field.split(",")) {
    if (token.length === 0) return null;
    if (token.includes("-")) {
      const range = parseWeekdayRange(token);
      if (range === null) return null;
      for (const day of range) result.add(day);
    } else {
      const day = weekdayFromToken(token);
      if (day === null) return null;
      result.add(day);
    }
  }
  if (result.size === 0) return null;
  return SCHEDULE_WEEKDAYS.filter((day) => result.has(day));
}

function isEveryWeekday(weekdays: ScheduleWeekday[]): boolean {
  return (
    weekdays.length === 5 &&
    weekdays.every((day) => day !== "sat" && day !== "sun")
  );
}

function parseNumericField(field: string, min: number, max: number): number | null {
  if (!/^\d{1,2}$/.test(field)) return null;
  const value = Number.parseInt(field, 10);
  if (value < min || value > max) return null;
  return value;
}

/**
 * Best-effort conversion of a standard 5-field Crontab back to the manual
 * configuration. Anything outside the five supported shapes falls back to
 * every day at 09:00 rather than guessing a surprising schedule.
 */
export function parseCronToManual(cronExpr: string): ManualScheduleConfig {
  const fallback = createDefaultManualSchedule();
  const fields = cronExpr.trim().toLowerCase().split(/\s+/);
  if (fields.length !== 5) return fallback;
  const [minuteField, hourField, dayField, monthField, dowField] = fields;

  const minute = parseNumericField(minuteField, 0, 59);
  const hour = parseNumericField(hourField, 0, 23);
  if (minute === null || hour === null) return fallback;

  const time = formatTime24(hour, minute);
  const dow = parseDayOfWeek(dowField);
  if (dow === null) return fallback;

  if (dayField === "*" && monthField === "*" && dow === "*") {
    return { ...fallback, frequency: "daily", time };
  }

  if (dow === "*" && monthField === "*") {
    const dayOfMonth = parseNumericField(dayField, 1, 31);
    if (dayOfMonth === null) return fallback;
    return { ...fallback, frequency: "monthly", dayOfMonth, time };
  }

  if (dow === "*") {
    const dayOfMonth = parseNumericField(dayField, 1, 31);
    const month = parseNumericField(monthField, 1, 12);
    if (dayOfMonth === null || month === null) return fallback;
    const year = new Date().getFullYear();
    return {
      ...fallback,
      frequency: "date",
      date: `${year}-${pad2(month)}-${pad2(dayOfMonth)}`,
      time,
    };
  }

  if (dayField === "*" && monthField === "*") {
    const weekdays = dow;
    if (isEveryWeekday(weekdays)) {
      return { ...fallback, frequency: "weekdays", time };
    }
    return {
      ...fallback,
      frequency: "weekly",
      weekdays: orderedWeekdays(weekdays),
      time,
    };
  }

  return fallback;
}

/**
 * The localized weekday label used by the weekly pills and as their
 * accessibility name. Kept here so the schedule rules and the picker agree.
 */
export function weekdayShortLabel(day: ScheduleWeekday, locale: "zh" | "en"): string {
  return locale === "en" ? WEEKDAY_EN[day] : `周${WEEKDAY_ZH[day]}`;
}
