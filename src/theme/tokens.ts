/**
 * Cadence's design tokens: the warm dark / warm light palette from the
 * prototype (`docs/prototype.html`) and a typography scale that never goes
 * below 12px.
 */

/** The appearance the app shows, once a `system` preference is resolved. */
export type ResolvedScheme = "light" | "dark";

/** What the user picked in Settings: follow the system, or force one look. */
export type ThemePreference = "system" | "light" | "dark";

/** Every color the app draws itself, named by what it is used for. */
export interface Palette {
  /** The window canvas. */
  background: string;
  /** A raised surface: a grouped list or settings block. */
  card: string;
  /** A surface or row under the pointer. */
  cardHover: string;
  /** A row that is selected within its surface. */
  cardSelected: string;
  /** A floating layer: popovers, menus and the model picker. */
  overlay: string;
  /** Hairlines around surfaces and controls. */
  border: string;
  /** Lines between rows inside one surface. */
  divider: string;
  /** A recessed field: inputs, triggers and compact strips. */
  well: string;
  /** The edge of a recessed field. */
  wellBorder: string;
  textPrimary: string;
  textSecondary: string;
  textTertiary: string;
  /** Long-form prose and list reading: softer than a wall of pure white. */
  textBody: string;
  /** A barely-there tint behind inline code, never a dirty gray chip. */
  inlineCodeBg: string;
  /** Sage green: status dots, ready badges, the on switch. */
  accent: string;
  /** A tint of the accent behind a badge. */
  accentSoft: string;
  /** The accent as text on `accentSoft`. */
  accentText: string;
  /** A soft blue tint for neutral notices. */
  infoSoft: string;
  infoText: string;
  /** A warm amber tint for warnings and the preflight mark. */
  warnSoft: string;
  warnText: string;
  /** A solid blue fill for a run currently in progress. */
  runningBg: string;
  /** Crisp white text on `runningBg`. */
  runningText: string;
  /** The solid vivid-purple fill for moments happening today. */
  todayBg: string;
  /** Crisp white text on `todayBg`. */
  todayText: string;
  /** A soft purple fill for a run finished one to three days ago. */
  recentBg: string;
  /** Purple text on `recentBg`. */
  recentText: string;
  /** A neutral gray fill for an older run or a routine still waiting. */
  staleBg: string;
  /** Muted gray text on `staleBg`. */
  staleText: string;
  /** A solid red-orange fill for a failed or interrupted run. */
  errorBg: string;
  /** Crisp white text on `errorBg`. */
  errorText: string;
  /** The main action button. */
  primaryButton: string;
  primaryButtonText: string;
  primaryButtonHover: string;
  /** A quieter action button. */
  secondaryButton: string;
  secondaryButtonText: string;
  secondaryButtonHover: string;
  /** The track of a segmented control. */
  segment: string;
  /** The chosen segment. */
  segmentActive: string;
  segmentActiveText: string;
  /** A switch whose value is off. */
  toggleOff: string;
  /** A switch whose value is on. */
  toggleOn: string;
  /** The little toast at the bottom of the window. */
  toastBackground: string;
  toastText: string;
}

/** Warm Charcoal: Pake / Linear inspired, easy on the eyes at night. */
export const warmDark: Palette = {
  background: "#151618",
  card: "#1D1F23",
  cardHover: "#26282D",
  cardSelected: "#2B2E34",
  overlay: "#24262B",
  border: "#ffffff14",
  divider: "#ffffff0e",
  well: "#101113",
  wellBorder: "#ffffff13",
  textPrimary: "#F3F4F6",
  textSecondary: "#A1A1AA",
  textTertiary: "#84868E",
  textBody: "#D0D2D8",
  inlineCodeBg: "#ffffff0a",
  accent: "#4E9F7E",
  accentSoft: "#4E9F7E24",
  accentText: "#72C4A1",
  infoSoft: "#7DA5E024",
  infoText: "#93B8F0",
  warnSoft: "#D9A55C24",
  warnText: "#E4B876",
  runningBg: "#3B82F6",
  runningText: "#FFFFFF",
  todayBg: "#7C4DFF",
  todayText: "#FFFFFF",
  recentBg: "#7C4DFF33",
  recentText: "#C4B5FD",
  staleBg: "#FFFFFF14",
  staleText: "#A1A1AA",
  errorBg: "#DC5049",
  errorText: "#FFFFFF",
  primaryButton: "#F3F4F6",
  primaryButtonText: "#141517",
  primaryButtonHover: "#FFFFFF",
  secondaryButton: "#26272B",
  secondaryButtonText: "#E4E4E7",
  secondaryButtonHover: "#2F3036",
  segment: "#1F2024",
  segmentActive: "#F4F4F5",
  segmentActiveText: "#141416",
  toggleOff: "#32343A",
  toggleOn: "#4E9F7E",
  toastBackground: "#26272B",
  toastText: "#F3F4F6",
};

/** Warm Editorial Alabaster: Craft / Notion inspired paper warmth. */
export const warmLight: Palette = {
  background: "#F6F5F1",
  card: "#FFFFFF",
  cardHover: "#FAF9F6",
  cardSelected: "#F2F0EA",
  overlay: "#FFFFFF",
  border: "#1c191714",
  divider: "#1c19170f",
  well: "#F0EEE8",
  wellBorder: "#1c191714",
  textPrimary: "#1C1917",
  textSecondary: "#57534E",
  textTertiary: "#6F6A62",
  textBody: "#37352F",
  inlineCodeBg: "#1c19170a",
  accent: "#3D8B6C",
  accentSoft: "#3D8B6C1C",
  accentText: "#2E7156",
  infoSoft: "#4876BA1A",
  infoText: "#3A64A3",
  warnSoft: "#BA802E1C",
  warnText: "#9A6620",
  runningBg: "#2563EB",
  runningText: "#FFFFFF",
  todayBg: "#7C4DFF",
  todayText: "#FFFFFF",
  recentBg: "#7C4DFF1F",
  recentText: "#5B3FE0",
  staleBg: "#1C191712",
  staleText: "#66605A",
  errorBg: "#D94841",
  errorText: "#FFFFFF",
  primaryButton: "#1C1917",
  primaryButtonText: "#FFFFFF",
  primaryButtonHover: "#312D2A",
  secondaryButton: "#ECEAE4",
  secondaryButtonText: "#292524",
  secondaryButtonHover: "#E2DFD8",
  segment: "#ECEAE4",
  segmentActive: "#1C1917",
  segmentActiveText: "#FFFFFF",
  toggleOff: "#D6D3CD",
  toggleOn: "#3D8B6C",
  toastBackground: "#1C1917",
  toastText: "#FFFFFF",
};

/** The palette for one resolved appearance. */
export function paletteFor(scheme: ResolvedScheme): Palette {
  return scheme === "light" ? warmLight : warmDark;
}

/**
 * Text sizes in points, tuned to a macOS desktop tool's proportions: one
 * tight scale from helper text to the page title, so no screen reads as a
 * blown-up phone app. The smallest is 12 on purpose.
 */
export const typography = {
  /** Captions, helper lines, badges. */
  caption: 12,
  /** Body copy and table rows. */
  body: 13,
  /** Emphasised body, the natural-language composer. */
  base: 14,
  /** Task titles and card headings. */
  title: 15,
  /** Page titles such as the preflight heading. */
  heading: 17,
  /** The app name in the header and the headline numbers in a report. */
  display: 17,
} as const;

/** The smallest text the app may draw. */
export const minFontSize = typography.caption;

/** Line heights that pair with the scale above (1.4–1.6× of the size). */
export const lineHeights = {
  caption: 18,
  body: 21,
  base: 21,
  title: 22,
  heading: 24,
  display: 24,
} as const;

/** Corner radii: taut macOS desktop proportions (avoid puffy nested pills). */
export const radii = {
  window: 14,
  card: 10,
  control: 6,
  pill: 999,
} as const;

/** Spacing steps used across the views. */
export const spacing = {
  xxs: 4,
  xs: 6,
  sm: 8,
  md: 12,
  lg: 14,
  xl: 18,
  xxl: 22,
  page: 22,
} as const;
