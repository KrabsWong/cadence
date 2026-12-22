/**
 * The optional colorful task icons (Microsoft Fluent Emoji Flat). A task's
 * stored `icon` is one of these ids; unknown or empty values resolve to null
 * so the UI falls back to plain title text without a placeholder.
 */

import type { ImageAsset } from "nsh";
import memoIcon from "../assets/task-icons/memo.svg";
import calendarIcon from "../assets/task-icons/calendar.svg";
import alarmClockIcon from "../assets/task-icons/alarm_clock.svg";
import bellIcon from "../assets/task-icons/bell.svg";
import envelopeIcon from "../assets/task-icons/envelope.svg";
import clipboardIcon from "../assets/task-icons/clipboard.svg";
import fileFolderIcon from "../assets/task-icons/file_folder.svg";
import booksIcon from "../assets/task-icons/books.svg";
import laptopIcon from "../assets/task-icons/laptop.svg";
import gearIcon from "../assets/task-icons/gear.svg";
import magnifyingGlassIcon from "../assets/task-icons/magnifying_glass.svg";
import chartIncreasingIcon from "../assets/task-icons/chart_increasing.svg";
import chartDecreasingIcon from "../assets/task-icons/chart_decreasing.svg";
import barChartIcon from "../assets/task-icons/bar_chart.svg";
import moneyBagIcon from "../assets/task-icons/money_bag.svg";
import currencyExchangeIcon from "../assets/task-icons/currency_exchange.svg";
import shoppingCartIcon from "../assets/task-icons/shopping_cart.svg";
import fuelPumpIcon from "../assets/task-icons/fuel_pump.svg";
import newspaperIcon from "../assets/task-icons/newspaper.svg";
import globeWithMeridiansIcon from "../assets/task-icons/globe_with_meridians.svg";
import rocketIcon from "../assets/task-icons/rocket.svg";
import lightBulbIcon from "../assets/task-icons/light_bulb.svg";
import bullseyeIcon from "../assets/task-icons/bullseye.svg";
import shieldIcon from "../assets/task-icons/shield.svg";
import starIcon from "../assets/task-icons/star.svg";
import fireIcon from "../assets/task-icons/fire.svg";
import hotBeverageIcon from "../assets/task-icons/hot_beverage.svg";
import sunBehindCloudIcon from "../assets/task-icons/sun_behind_cloud.svg";

/** One selectable task icon: its stable stored id and imported SVG asset. */
export interface TaskIconOption {
  id: string;
  asset: ImageAsset;
}

/** Every selectable task icon, grouped loosely from routine to expressive. */
export const TASK_ICONS: TaskIconOption[] = [
  { id: "memo", asset: memoIcon },
  { id: "calendar", asset: calendarIcon },
  { id: "alarm_clock", asset: alarmClockIcon },
  { id: "bell", asset: bellIcon },
  { id: "envelope", asset: envelopeIcon },
  { id: "clipboard", asset: clipboardIcon },
  { id: "file_folder", asset: fileFolderIcon },
  { id: "books", asset: booksIcon },
  { id: "laptop", asset: laptopIcon },
  { id: "gear", asset: gearIcon },
  { id: "magnifying_glass", asset: magnifyingGlassIcon },
  { id: "chart_increasing", asset: chartIncreasingIcon },
  { id: "chart_decreasing", asset: chartDecreasingIcon },
  { id: "bar_chart", asset: barChartIcon },
  { id: "money_bag", asset: moneyBagIcon },
  { id: "currency_exchange", asset: currencyExchangeIcon },
  { id: "shopping_cart", asset: shoppingCartIcon },
  { id: "fuel_pump", asset: fuelPumpIcon },
  { id: "newspaper", asset: newspaperIcon },
  { id: "globe_with_meridians", asset: globeWithMeridiansIcon },
  { id: "rocket", asset: rocketIcon },
  { id: "light_bulb", asset: lightBulbIcon },
  { id: "bullseye", asset: bullseyeIcon },
  { id: "shield", asset: shieldIcon },
  { id: "star", asset: starIcon },
  { id: "fire", asset: fireIcon },
  { id: "hot_beverage", asset: hotBeverageIcon },
  { id: "sun_behind_cloud", asset: sunBehindCloudIcon },
];

/** The icon asset for a stored id, or null when no known icon is selected. */
export function resolveTaskIcon(icon: string | null | undefined): ImageAsset | null {
  if (typeof icon !== "string") return null;
  const id = icon.trim();
  if (id.length === 0) return null;
  return TASK_ICONS.find((option) => option.id === id)?.asset ?? null;
}
