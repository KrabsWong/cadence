/**
 * The trigger-time picker under the document field: either let the assistant
 * read the time from the user's words, or set it by hand with compact hour
 * and minute Selects, weekdays, day-of-month Select and DatePicker.
 */

import { Text, View } from "nsh";
import type { TextStyle, ViewStyle } from "nsh";
import { DatePicker, Select, Tab, Tabs } from "nsh/base";
import { t } from "nsh/i18n";
import { palette, resolvedScheme } from "../state/appStore";
import { SCHEDULE_WEEKDAYS } from "../state/scheduleBuilder";
import type {
  ManualScheduleConfig,
  ScheduleFrequency,
  ScheduleWeekday,
} from "../state/scheduleBuilder";
import { lineHeights, radii, typography } from "../theme/tokens";

export type ScheduleMode = "auto" | "manual";

/** Props for the reusable trigger-time picker: the owner supplies its own
 *  signals and callbacks, so both New and Edit can embed the same UI. */
export interface SchedulePickerProps {
  mode: ScheduleMode;
  manual: ManualScheduleConfig;
  scheduleText: string;
  onModeChange: (mode: ScheduleMode) => void;
  onManualChange: (patch: Partial<ManualScheduleConfig>) => void;
  testIdPrefix?: string;
}

function testId(prefix: string | undefined, name: string): string {
  return prefix !== undefined && prefix.length > 0 ? `${prefix}${name}` : name;
}

const FREQUENCIES: Array<{
  value: ScheduleFrequency;
  labelKey:
    | "scheduleFrequencyDaily"
    | "scheduleFrequencyWeekdays"
    | "scheduleFrequencyWeekly"
    | "scheduleFrequencyMonthly"
    | "scheduleFrequencyDate";
}> = [
  { value: "daily", labelKey: "scheduleFrequencyDaily" },
  { value: "weekdays", labelKey: "scheduleFrequencyWeekdays" },
  { value: "weekly", labelKey: "scheduleFrequencyWeekly" },
  { value: "monthly", labelKey: "scheduleFrequencyMonthly" },
  { value: "date", labelKey: "scheduleFrequencyDate" },
];

const WEEKDAY_LABEL_KEYS: Record<
  ScheduleWeekday,
  | "scheduleWeekdayMon"
  | "scheduleWeekdayTue"
  | "scheduleWeekdayWed"
  | "scheduleWeekdayThu"
  | "scheduleWeekdayFri"
  | "scheduleWeekdaySat"
  | "scheduleWeekdaySun"
> = {
  mon: "scheduleWeekdayMon",
  tue: "scheduleWeekdayTue",
  wed: "scheduleWeekdayWed",
  thu: "scheduleWeekdayThu",
  fri: "scheduleWeekdayFri",
  sat: "scheduleWeekdaySat",
  sun: "scheduleWeekdaySun",
};

const DAY_ITEMS = Array.from({ length: 31 }, (_, index) => {
  const day = index + 1;
  return { value: String(day), title: String(day) };
});

function pad2(value: number): string {
  return value < 10 ? `0${value}` : `${value}`;
}

const HOUR_ITEMS = Array.from({ length: 24 }, (_, index) => {
  const value = pad2(index);
  return { value, title: value };
});

const MINUTE_ITEMS = Array.from({ length: 60 }, (_, index) => {
  const value = pad2(index);
  return { value, title: value };
});

/** Splits an `HH:mm` time into zero-padded parts, clamping bad input to 09:00. */
function timeParts(time: string): { hour: string; minute: string } {
  const match = /^(\d{1,2}):(\d{2})$/.exec(time.trim());
  if (match === null) return { hour: "09", minute: "00" };
  const hour = Number.parseInt(match[1], 10);
  const minute = Number.parseInt(match[2], 10);
  const validHour = Number.isFinite(hour) && hour >= 0 && hour <= 23;
  const validMinute = Number.isFinite(minute) && minute >= 0 && minute <= 59;
  return {
    hour: validHour ? pad2(hour) : "09",
    minute: validMinute ? pad2(minute) : "00",
  };
}

function setTimePart(
  onManualChange: (patch: Partial<ManualScheduleConfig>) => void,
  time: string,
  part: "hour" | "minute",
  value: string,
): void {
  const parts = timeParts(time);
  onManualChange({
    time: part === "hour" ? `${value}:${parts.minute}` : `${parts.hour}:${value}`,
  });
}

function toggleWeekday(
  manual: ManualScheduleConfig,
  onManualChange: (patch: Partial<ManualScheduleConfig>) => void,
  day: ScheduleWeekday,
): void {
  const current = manual.weekdays;
  const active = current.includes(day);
  if (active && current.length === 1) return;
  const next = active
    ? current.filter((entry) => entry !== day)
    : [...current, day];
  const ordered = SCHEDULE_WEEKDAYS.filter((entry) => next.includes(entry));
  onManualChange({ weekdays: ordered.length > 0 ? ordered : [day] });
}

function setFrequency(
  onManualChange: (patch: Partial<ManualScheduleConfig>) => void,
  frequency: ScheduleFrequency,
): void {
  onManualChange({ frequency });
}

function setDayOfMonth(
  onManualChange: (patch: Partial<ManualScheduleConfig>) => void,
  day: number,
): void {
  if (!Number.isFinite(day)) return;
  onManualChange({ dayOfMonth: Math.min(31, Math.max(1, day)) });
}

function setDate(
  onManualChange: (patch: Partial<ManualScheduleConfig>) => void,
  date: string,
): void {
  onManualChange({ date });
}

export default function SchedulePicker(props: SchedulePickerProps) {
  const tid = (name: string): string => testId(props.testIdPrefix, name);
  const manual = () => props.manual;
  const change = (patch: Partial<ManualScheduleConfig>): void =>
    props.onManualChange(patch);
  return (
    <View testID={tid("schedule-picker")} style={pickerStyle()}>
      <View style={modeRowStyle()}>
        <ModeSwitch
          mode={props.mode}
          onModeChange={props.onModeChange}
          tid={tid}
        />
        <Text testID={tid("schedule-mode-preview")} style={modePreviewStyle()}>
          {props.scheduleText}
        </Text>
      </View>

      <If when={props.mode === "auto"}>
        <Text testID={tid("schedule-auto-hint")} style={hintStyle()}>
          {t("scheduleAutoHint")}
        </Text>
      </If>

      <If when={props.mode === "manual"}>
        <View testID={tid("schedule-manual")} style={manualPanelStyle()}>
          <View style={controlGroupStyle()}>
            <Text style={subLabelStyle()}>{t("scheduleFrequencyLabel")}</Text>
            <View testID={tid("schedule-frequency-picker")} style={pillWrapStyle()}>
              <Each of={FREQUENCIES} key={(item) => item.value}>
                {(item) => {
                  const active = () => manual().frequency === item().value;
                  return (
                    <View
                      testID={tid(`schedule-freq-${item().value}`)}
                      role="button"
                      accessibilityLabel={t(item().labelKey)}
                      accessibilityState={{ selected: active() }}
                      onPress={() => setFrequency(change, item().value)}
                      style={frequencyPillStyle(active())}
                      hoverStyle={{
                        backgroundColor: active()
                          ? palette().accentSoft
                          : palette().cardHover,
                      }}
                    >
                      <Text style={frequencyPillTextStyle(active())}>
                        {t(item().labelKey)}
                      </Text>
                    </View>
                  );
                }}
              </Each>
            </View>
          </View>

          <If when={manual().frequency === "weekly"}>
            <View style={controlGroupStyle()}>
              <Text style={subLabelStyle()}>{t("scheduleWeekdayLabel")}</Text>
              <View testID={tid("schedule-weekday-picker")} style={pillWrapStyle()}>
                <Each of={SCHEDULE_WEEKDAYS} key={(day) => day}>
                  {(day) => {
                    const active = () => manual().weekdays.includes(day());
                    return (
                      <View
                        testID={tid(`schedule-weekday-${day()}`)}
                        role="button"
                        accessibilityLabel={t(WEEKDAY_LABEL_KEYS[day()])}
                        accessibilityState={{ selected: active() }}
                        onPress={() => toggleWeekday(manual(), change, day())}
                        style={weekdayPillStyle(active())}
                        hoverStyle={{
                          backgroundColor: active()
                            ? palette().accentSoft
                            : palette().cardHover,
                        }}
                      >
                        <Text style={weekdayPillTextStyle(active())}>
                          {t(WEEKDAY_LABEL_KEYS[day()])}
                        </Text>
                      </View>
                    );
                  }}
                </Each>
              </View>
            </View>
          </If>

          <If when={manual().frequency === "monthly"}>
            <View style={controlGroupStyle()}>
              <Text style={subLabelStyle()}>{t("scheduleDayOfMonthLabel")}</Text>
              <Select
                testID={tid("schedule-day-select")}
                items={DAY_ITEMS}
                value={String(manual().dayOfMonth)}
                accessibilityLabel={t("scheduleDayOfMonthLabel")}
                cover={false}
                placement="bottom"
                offset={4}
                popupStyle={selectPopupStyle()}
                listStyle={selectListStyle()}
                itemStyle={selectItemStyle()}
                itemClass={selectItemClass()}
                onChange={(event) => {
                  if (event.value !== null) {
                    setDayOfMonth(change, Number.parseInt(event.value, 10));
                  }
                }}
                trigger={
                  <View testID={tid("schedule-day-trigger")} style={triggerStyle()}>
                    <Text style={triggerTextStyle()}>
                      {t("scheduleDayValue", {
                        day: manual().dayOfMonth,
                      })}
                    </Text>
                    <Text style={triggerCaretStyle()}>▾</Text>
                  </View>
                }
              />
            </View>
          </If>

          <If when={manual().frequency === "date"}>
            <View style={controlGroupStyle()}>
              <Text style={subLabelStyle()}>{t("scheduleDateLabel")}</Text>
              <DatePicker
                testID={tid("schedule-date-picker")}
                value={manual().date}
                dateFormat="%Y-%m-%d"
                accessibilityLabel={t("scheduleDateLabel")}
                previousAccessibilityLabel={t("schedulePrevMonth")}
                nextAccessibilityLabel={t("scheduleNextMonth")}
                popupStyle={datePopupStyle()}
                calendarStyle={dateCalendarStyle()}
                headerStyle={dateHeaderStyle()}
                itemStyle={dateItemStyle()}
                itemClass={dateItemClass()}
                onChange={(event) => {
                  const value = event.value;
                  if (typeof value === "string" && value.length >= 10) {
                    setDate(change, value.slice(0, 10));
                  }
                }}
                trigger={
                  <View
                    testID={tid("schedule-date-trigger")}
                    accessibilityLabel={t("scheduleDateLabel")}
                    style={triggerStyle()}
                  >
                    <Text style={triggerTextStyle()}>{manual().date}</Text>
                    <Text style={triggerCaretStyle()}>▾</Text>
                  </View>
                }
              />
            </View>
          </If>

          <View style={controlGroupStyle()}>
            <Text style={subLabelStyle()}>{t("scheduleTimeLabel")}</Text>
            <View testID={tid("schedule-time-controls")} style={timeControlsStyle()}>
              <Select
                testID={tid("schedule-hour-select")}
                items={HOUR_ITEMS}
                value={timeParts(manual().time).hour}
                accessibilityLabel={t("scheduleHourLabel")}
                cover={false}
                placement="bottom"
                offset={4}
                popupStyle={selectPopupStyle()}
                listStyle={selectListStyle()}
                itemStyle={selectItemStyle()}
                itemClass={selectItemClass()}
                onChange={(event) => {
                  if (event.value !== null) {
                    setTimePart(change, manual().time, "hour", event.value);
                  }
                }}
                trigger={
                  <View
                    testID={tid("schedule-hour-trigger")}
                    accessibilityLabel={t("scheduleHourLabel")}
                    style={triggerStyle(true)}
                  >
                    <Text style={triggerTextStyle(true)}>
                      {timeParts(manual().time).hour}
                    </Text>
                    <Text style={triggerCaretStyle()}>▾</Text>
                  </View>
                }
              />
              <Text testID={tid("schedule-time-colon")} style={timeColonStyle()}>
                :
              </Text>
              <Select
                testID={tid("schedule-minute-select")}
                items={MINUTE_ITEMS}
                value={timeParts(manual().time).minute}
                accessibilityLabel={t("scheduleMinuteLabel")}
                cover={false}
                placement="bottom"
                offset={4}
                popupStyle={selectPopupStyle()}
                listStyle={selectListStyle()}
                itemStyle={selectItemStyle()}
                itemClass={selectItemClass()}
                onChange={(event) => {
                  if (event.value !== null) {
                    setTimePart(change, manual().time, "minute", event.value);
                  }
                }}
                trigger={
                  <View
                    testID={tid("schedule-minute-trigger")}
                    accessibilityLabel={t("scheduleMinuteLabel")}
                    style={triggerStyle(true)}
                  >
                    <Text style={triggerTextStyle(true)}>
                      {timeParts(manual().time).minute}
                    </Text>
                    <Text style={triggerCaretStyle()}>▾</Text>
                  </View>
                }
              />
            </View>
          </View>
        </View>
      </If>
    </View>
  );
}

function ModeSwitch(props: {
  mode: ScheduleMode;
  onModeChange: (mode: ScheduleMode) => void;
  tid: (name: string) => string;
}) {
  const isAuto = () => props.mode === "auto";
  const isManual = () => props.mode === "manual";
  return (
    <Tabs
      orientation="horizontal"
      accessibilityLabel={t("scheduleModeLabel")}
      style={modeTrackStyle()}
      indicatorStyle={{
        top: 2,
        bottom: 2,
        borderRadius: 5,
        backgroundColor:
          resolvedScheme() === "light"
            ? palette().card
            : palette().cardSelected,
        boxShadow: "0 1px 2px #0000001F",
      }}
    >
      <Tab
        testID={props.tid("schedule-mode-auto")}
        selected={isAuto()}
        accessibilityLabel={t("scheduleModeAuto")}
        onPress={() => props.onModeChange("auto")}
        style={modeTabStyle()}
        hoverStyle={isAuto() ? undefined : { opacity: 0.85 }}
      >
        <Text style={modeTabTextStyle(isAuto())}>{t("scheduleModeAuto")}</Text>
      </Tab>
      <Tab
        testID={props.tid("schedule-mode-manual")}
        selected={isManual()}
        accessibilityLabel={t("scheduleModeManual")}
        onPress={() => props.onModeChange("manual")}
        style={modeTabStyle()}
        hoverStyle={isManual() ? undefined : { opacity: 0.85 }}
      >
        <Text style={modeTabTextStyle(isManual())}>
          {t("scheduleModeManual")}
        </Text>
      </Tab>
    </Tabs>
  );
}

/* ------------------------------------------------------------------ */
/* Styles                                                              */
/* ------------------------------------------------------------------ */

function pickerStyle(): ViewStyle {
  return { gap: 8 };
}

function modeRowStyle(): ViewStyle {
  return {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  };
}

function modeTrackStyle(): ViewStyle {
  return {
    flexShrink: 0,
    flexDirection: "row",
    alignItems: "center",
    padding: 2,
    borderRadius: radii.control,
    backgroundColor: palette().segment,
  };
}

function modeTabStyle(): ViewStyle {
  return {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 5,
    backgroundColor: "transparent",
  };
}

function modeTabTextStyle(active: boolean): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: active ? 600 : 500,
    color: active ? palette().textPrimary : palette().textSecondary,
  };
}

function modePreviewStyle(): TextStyle {
  return {
    flex: 1,
    minWidth: 0,
    textAlign: "right",
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: palette().textTertiary,
    numberOfLines: 1,
  };
}

function hintStyle(): TextStyle {
  return {
    paddingHorizontal: 1,
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: palette().textTertiary,
  };
}

function manualPanelStyle(): ViewStyle {
  return {
    gap: 12,
    paddingHorizontal: 12,
    paddingVertical: 12,
    borderRadius: radii.card,
    backgroundColor: palette().card,
    borderWidth: 1,
    borderColor: palette().border,
  };
}

function controlGroupStyle(): ViewStyle {
  return { gap: 6 };
}

function subLabelStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: 500,
    color: palette().textSecondary,
  };
}

function pillWrapStyle(): ViewStyle {
  return {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  };
}

function frequencyPillStyle(active: boolean): ViewStyle {
  return {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: active ? palette().accent : palette().wellBorder,
    backgroundColor: active ? palette().accentSoft : palette().well,
  };
}

function frequencyPillTextStyle(active: boolean): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: active ? 600 : 500,
    color: active ? palette().accentText : palette().textSecondary,
  };
}

function weekdayPillStyle(active: boolean): ViewStyle {
  return {
    minWidth: 44,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: active ? palette().accent : palette().wellBorder,
    backgroundColor: active ? palette().accentSoft : palette().well,
  };
}

function weekdayPillTextStyle(active: boolean): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    fontWeight: active ? 600 : 500,
    color: active ? palette().accentText : palette().textSecondary,
  };
}

function triggerStyle(compact = false): ViewStyle {
  return {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: compact ? "center" : "space-between",
    gap: compact ? 6 : 10,
    height: 34,
    minWidth: compact ? 58 : 128,
    maxWidth: compact ? 68 : 190,
    paddingHorizontal: compact ? 10 : 12,
    paddingVertical: 0,
    borderRadius: radii.control,
    backgroundColor: palette().well,
    borderWidth: 1,
    borderColor: palette().wellBorder,
  };
}

function triggerTextStyle(tabular = false): TextStyle {
  return {
    fontSize: typography.body,
    lineHeight: lineHeights.body,
    fontWeight: 500,
    fontVariant: tabular ? ["tabular-nums"] : undefined,
    color: palette().textPrimary,
  };
}

function triggerCaretStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: palette().textTertiary,
  };
}

function timeControlsStyle(): ViewStyle {
  return {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  };
}

function timeColonStyle(): TextStyle {
  return {
    fontSize: typography.body,
    lineHeight: lineHeights.body,
    fontWeight: 600,
    fontVariant: ["tabular-nums"],
    color: palette().textSecondary,
  };
}

function selectListStyle(): ViewStyle {
  return { maxHeight: 196 };
}

function selectPopupStyle(): ViewStyle {
  return {
    minWidth: 68,
    backgroundColor: palette().overlay,
    borderWidth: 1,
    borderColor: palette().border,
    borderRadius: radii.card,
    padding: 6,
    boxShadow: "0 18px 40px #00000040",
  };
}

function selectItemClass(): string {
  return resolvedScheme() === "light"
    ? "focus:bg-black/8 hover:bg-black/8 selected:bg-emerald-500/15 selected:text-emerald-700"
    : "focus:bg-white/12 hover:bg-white/12 selected:bg-emerald-500/20 selected:text-emerald-300";
}

function dateItemClass(): string {
  return resolvedScheme() === "light"
    ? "hover:bg-black/8 focus-visible:bg-black/8 selected:bg-emerald-500/15 selected:text-emerald-700"
    : "hover:bg-white/12 focus-visible:bg-white/12 selected:bg-emerald-500/20 selected:text-emerald-300";
}

function selectItemStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: palette().textPrimary,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 7,
  };
}

function datePopupStyle(): ViewStyle {
  return {
    backgroundColor: palette().overlay,
    borderWidth: 1,
    borderColor: palette().border,
    borderRadius: radii.card,
    padding: 10,
    boxShadow: "0 18px 40px #00000040",
  };
}

function dateCalendarStyle(): ViewStyle {
  return {
    gap: 8,
  };
}

function dateHeaderStyle(): ViewStyle {
  return {
    paddingHorizontal: 6,
    paddingVertical: 4,
    borderRadius: radii.control,
    backgroundColor: palette().well,
  };
}

function dateItemStyle(): TextStyle {
  return {
    fontSize: typography.caption,
    lineHeight: lineHeights.caption,
    color: palette().textPrimary,
    paddingHorizontal: 6,
    paddingVertical: 5,
    borderRadius: radii.control,
  };
}
