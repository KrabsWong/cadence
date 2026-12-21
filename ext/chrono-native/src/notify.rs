//! Task-completion notification delivery.
//!
//! Cadence turns a finished run into one compact Discord Embed or one
//! Telegram HTML message and delivers it through the channel provider the user
//! configured. Notifications are always a single lightweight JSON request —
//! no tables, no full Markdown dumps, and no file attachments. The full result
//! stays in Cadence.

use std::thread;
use std::time::Duration;

use chrono::{Local, TimeZone};
use serde_json::{Value, json};

use crate::db::NotificationChannel;
use crate::opencode::{ReportResult, TableResult};

/// The display name every Discord webhook message carries.
pub const DISCORD_USERNAME: &str = "Cadence";

/// The User-Agent sent to the Discord Bot REST API.
pub const DISCORD_USER_AGENT: &str = "Cadence (https://github.com/KrabsWong/cadence, 0.1.0)";

/// The default Discord Bot API base URL.
pub const DISCORD_API_BASE: &str = "https://discord.com/api/v10";

/// The default Telegram Bot API base URL.
pub const TELEGRAM_API_BASE: &str = "https://api.telegram.org";

/// The header carrying the user's shared key on every relayed request.
pub const RELAY_KEY_HEADER: &str = "X-Cadence-Relay-Key";

/// Error message returned by notification delivery and report upload helpers.
pub type NotifyError = String;

/// Optional notification relay: a base URL and an optional shared key.
#[derive(Debug, Clone, Default)]
pub struct RelayConfig {
    /// Relay base URL, e.g. `https://relay.example.com`.
    pub url: String,
    /// Shared key sent as `X-Cadence-Relay-Key`; empty sends no header.
    pub key: String,
}

impl RelayConfig {
    fn base(&self) -> Option<&str> {
        let base = self.url.trim().trim_end_matches('/');
        if base.is_empty() { None } else { Some(base) }
    }

    fn key(&self) -> Option<&str> {
        let key = self.key.trim();
        if key.is_empty() { None } else { Some(key) }
    }
}

fn active_relay(relay: Option<&RelayConfig>) -> Option<&RelayConfig> {
    relay.filter(|relay| relay.base().is_some())
}

/// Keeps only the path and query of an absolute URL.
fn path_and_query(url: &str) -> String {
    let after_scheme = url
        .find("://")
        .map(|index| &url[index + 3..])
        .unwrap_or(url);
    match after_scheme.find(['/', '?', '#']) {
        Some(index) => {
            let rest = &after_scheme[index..];
            if rest.starts_with('/') {
                rest.to_owned()
            } else {
                format!("/{rest}")
            }
        }
        None => "/".to_owned(),
    }
}

/// Rewrites a Discord request URL onto the relay base, keeping path+query.
fn relayed_discord_url(url: &str, relay: Option<&RelayConfig>) -> String {
    let Some(base) = active_relay(relay).and_then(RelayConfig::base) else {
        return url.to_owned();
    };
    format!("{base}{}", path_and_query(url))
}

/// The longest summary Cadence puts in a notification card.
pub const SUMMARY_MAX_CHARS: usize = 360;

/// Keeps every rendered notification card safely below 900 characters.
pub const CARD_MAX_CHARS: usize = 900;

/// Embed colour for a successful run.
pub const SUCCESS_COLOR: u32 = 0x57F287;

/// Embed colour for a failed run.
pub const FAILED_COLOR: u32 = 0xED4245;

/// Whether a task binding with `trigger_on` should fire for a run `status`.
pub fn trigger_matches(trigger_on: &str, status: &str) -> bool {
    match trigger_on.trim() {
        "always" => true,
        "success" => status == "success",
        "failed" => status == "failed",
        _ => false,
    }
}

/// Everything the notifier needs about one finished run.
#[derive(Debug, Clone, Default)]
pub struct RunNotificationPayload {
    /// The task's id.
    pub task_id: String,
    /// The run's id.
    pub run_id: String,
    /// The task's title.
    pub task_title: String,
    /// `success` or `failed`.
    pub status: String,
    /// `schedule`, `manual`, or `webhook`.
    pub trigger_type: String,
    /// How long the run took, in milliseconds.
    pub duration_ms: Option<i64>,
    /// When the run finished, in epoch milliseconds.
    pub finished_at: Option<i64>,
    /// `table`, `report`, `markdown`, or `error`.
    pub result_type: Option<String>,
    /// The structured JSON or Markdown result payload.
    pub result_payload: Option<String>,
    /// The one-line summary shown in history.
    pub summary_line: Option<String>,
    /// The task's localized planned schedule, when one exists.
    pub schedule_human: Option<String>,
    /// The UI locale (`zh-CN` or `en`).
    pub locale: String,
    /// The sender's device name, when one is configured or detected.
    pub device_name: Option<String>,
    /// Stable ASCII device id used in hosted report paths.
    pub device_id: Option<String>,
    /// Hosted report URL returned by the report base URL, when uploaded.
    pub report_url: Option<String>,
}

/// One embed field.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DiscordEmbedField {
    pub name: String,
    pub value: String,
    pub inline: bool,
}

/// The embed Cadence builds for a run or a test.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DiscordEmbed {
    pub title: String,
    pub description: String,
    pub color: u32,
    pub fields: Vec<DiscordEmbedField>,
    pub footer: String,
}

impl DiscordEmbed {
    fn to_json(&self) -> Value {
        let fields: Vec<Value> = self
            .fields
            .iter()
            .map(|field| {
                json!({
                    "name": field.name,
                    "value": field.value,
                    "inline": field.inline,
                })
            })
            .collect();
        json!({
            "title": self.title,
            "description": self.description,
            "color": self.color,
            "fields": fields,
            "footer": { "text": self.footer },
        })
    }
}

/// A formatted Discord message: one embed, always sent as plain JSON.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DiscordMessage {
    pub embed: DiscordEmbed,
    pub locale: String,
}

impl DiscordMessage {
    /// The JSON body sent to Discord. Webhooks carry `username: "Cadence"`.
    pub fn payload_json(&self, include_username: bool) -> String {
        let mut body = json!({ "embeds": [self.embed.to_json()] });
        if include_username {
            body["username"] = json!(DISCORD_USERNAME);
        }
        body.to_string()
    }
}

/// A formatted Telegram message: one HTML card, always sent with `sendMessage`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TelegramMessage {
    /// HTML text for `sendMessage`.
    pub html: String,
    pub locale: String,
}

pub(crate) fn is_english(locale: &str) -> bool {
    locale.trim().to_ascii_lowercase().starts_with("en")
}

pub(crate) fn localized(locale: &str, zh: &str, en: &str) -> String {
    if is_english(locale) {
        en.to_owned()
    } else {
        zh.to_owned()
    }
}

fn normalized_locale(locale: &str) -> &str {
    let trimmed = locale.trim();
    if trimmed.is_empty() { "zh-CN" } else { trimmed }
}

fn status_is_success(status: &str) -> bool {
    status == "success"
}

fn normalize_whitespace(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn truncate_chars(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        return text.to_owned();
    }
    if max_chars == 0 {
        return String::new();
    }
    let head: String = text.chars().take(max_chars - 1).collect();
    let mut out = head.trim_end().to_owned();
    out.push('…');
    out
}

fn is_horizontal_rule(trimmed: &str) -> bool {
    let compact: String = trimmed
        .chars()
        .filter(|ch| !ch.is_whitespace())
        .collect();
    if compact.len() < 3 {
        return false;
    }
    let first = compact.chars().next().unwrap_or('\0');
    matches!(first, '-' | '*' | '_') && compact.chars().all(|ch| ch == first)
}

/// Extracts the concise opening text from Markdown without dumping tables,
/// code fences, or long sections.
fn strip_markdown_opening(payload: &str) -> String {
    let mut parts: Vec<String> = Vec::new();
    for line in payload.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            continue;
        }
        if is_horizontal_rule(trimmed) || trimmed.starts_with('|') {
            continue;
        }
        let mut content = trimmed.trim_start_matches('#').trim();
        while let Some(rest) = content.strip_prefix('>') {
            content = rest.trim_start();
        }
        if let Some(rest) = content
            .strip_prefix("- ")
            .or_else(|| content.strip_prefix("* "))
        {
            content = rest.trim_start();
        }
        let normalized = normalize_whitespace(content);
        if !normalized.is_empty() {
            parts.push(normalized);
        }
    }
    normalize_whitespace(&parts.join(" "))
}

fn report_note_or_snippet(parsed: &ReportResult) -> String {
    if let Some(note) = parsed
        .note
        .as_deref()
        .map(normalize_whitespace)
        .filter(|note| !note.is_empty())
    {
        return note;
    }
    for section in &parsed.sections {
        let heading = normalize_whitespace(&section.heading);
        let body = normalize_whitespace(&section.body);
        if !heading.is_empty() && !body.is_empty() {
            return format!("{heading} — {body}");
        }
        if !heading.is_empty() {
            return heading;
        }
        if !body.is_empty() {
            return body;
        }
    }
    String::new()
}

fn table_note_or_count(parsed: &TableResult, locale: &str) -> String {
    if let Some(note) = parsed
        .note
        .as_deref()
        .map(normalize_whitespace)
        .filter(|note| !note.is_empty())
    {
        return note;
    }
    let count = parsed.rows.len();
    localized(
        locale,
        &format!("共 {count} 行数据"),
        &format!("{count} rows"),
    )
}

/// Extracts the one-paragraph summary shown in a notification card.
fn summarize_payload(payload: &RunNotificationPayload, locale: &str) -> String {
    if let Some(summary) = payload.summary_line.as_deref() {
        let normalized = normalize_whitespace(summary);
        if !normalized.is_empty() {
            return truncate_chars(&normalized, SUMMARY_MAX_CHARS);
        }
    }

    let raw = payload.result_payload.as_deref().unwrap_or("").trim();
    let kind = payload
        .result_type
        .as_deref()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let extracted = if raw.is_empty() {
        String::new()
    } else {
        match kind.as_str() {
            "report" => match serde_json::from_str::<ReportResult>(raw) {
                Ok(parsed) => report_note_or_snippet(&parsed),
                Err(_) => strip_markdown_opening(raw),
            },
            "table" => match serde_json::from_str::<TableResult>(raw) {
                Ok(parsed) => table_note_or_count(&parsed, locale),
                Err(_) => strip_markdown_opening(raw),
            },
            "error" | "markdown" | "summary" => strip_markdown_opening(raw),
            _ => {
                if let Ok(parsed) = serde_json::from_str::<TableResult>(raw) {
                    if !parsed.columns.is_empty() || !parsed.rows.is_empty() {
                        table_note_or_count(&parsed, locale)
                    } else {
                        strip_markdown_opening(raw)
                    }
                } else if let Ok(parsed) = serde_json::from_str::<ReportResult>(raw) {
                    let snippet = report_note_or_snippet(&parsed);
                    if snippet.is_empty() {
                        strip_markdown_opening(raw)
                    } else {
                        snippet
                    }
                } else {
                    strip_markdown_opening(raw)
                }
            }
        }
    };

    if extracted.is_empty() {
        localized(
            locale,
            "这次执行已经结束，打开 Cadence 查看完整结果。",
            "Run finished. Open Cadence to view the full result.",
        )
    } else {
        truncate_chars(&extracted, SUMMARY_MAX_CHARS)
    }
}

fn report_url_value(payload: &RunNotificationPayload) -> Option<&str> {
    payload
        .report_url
        .as_deref()
        .map(str::trim)
        .filter(|url| !url.is_empty())
}

fn build_discord_description(payload: &RunNotificationPayload, locale: &str) -> String {
    let summary = summarize_payload(payload, locale);
    match report_url_value(payload) {
        Some(url) => format!(
            "{summary}\n\n[{}]({url})",
            localized(locale, "查看完整报告", "View full report")
        ),
        None => summary,
    }
}

/// Escapes Telegram HTML while capping the escaped result to `max_chars`
/// characters on a UTF-8-safe boundary.
fn escape_telegram_truncated(raw: &str, max_chars: usize) -> String {
    let full = escape_telegram_html(raw);
    if full.chars().count() <= max_chars {
        return full;
    }
    if max_chars == 0 {
        return String::new();
    }
    let budget = max_chars - 1;
    let chars: Vec<char> = raw.chars().collect();
    let mut low = 0usize;
    let mut high = chars.len();
    while low < high {
        let mid = (low + high + 1) / 2;
        let candidate: String = chars[..mid].iter().collect();
        if escape_telegram_html(&candidate).chars().count() <= budget {
            low = mid;
        } else {
            high = mid - 1;
        }
    }
    let head: String = chars[..low].iter().collect();
    let mut out = escape_telegram_html(&head).trim_end().to_owned();
    out.push('…');
    out
}

fn build_telegram_body(
    payload: &RunNotificationPayload,
    locale: &str,
    budget: usize,
) -> String {
    let summary = summarize_payload(payload, locale);
    if budget == 0 {
        String::new()
    } else {
        escape_telegram_truncated(&summary, budget)
    }
}

fn display_title(task_title: &str) -> String {
    let trimmed = task_title.trim();
    if trimmed.is_empty() {
        DISCORD_USERNAME.to_owned()
    } else {
        truncate_chars(trimmed, 100)
    }
}

fn is_scheduled_trigger(trigger_type: &str) -> bool {
    matches!(trigger_type.trim(), "schedule" | "scheduled")
}

fn schedule_value(payload: &RunNotificationPayload) -> Option<&str> {
    payload
        .schedule_human
        .as_deref()
        .map(str::trim)
        .filter(|schedule| !schedule.is_empty())
}

fn trigger_value(trigger_type: &str, schedule: Option<&str>, locale: &str) -> String {
    let base = trigger_label(trigger_type, locale);
    if is_scheduled_trigger(trigger_type) {
        if let Some(schedule) = schedule {
            return format!("{base} · {schedule}");
        }
    }
    base
}

fn trimmed_device_name(device_name: Option<&str>) -> Option<&str> {
    device_name
        .map(str::trim)
        .filter(|device_name| !device_name.is_empty())
}

fn device_name_value(payload: &RunNotificationPayload) -> Option<&str> {
    trimmed_device_name(payload.device_name.as_deref())
}

fn footer_text(
    locale: &str,
    scheduled: bool,
    schedule: Option<&str>,
    device_name: Option<&str>,
) -> String {
    if let Some(device_name) = device_name {
        if !scheduled {
            if let Some(schedule) = schedule {
                return localized(
                    locale,
                    &format!("Cadence · {device_name} · {schedule} · 打开应用查看完整内容"),
                    &format!("Cadence · {device_name} · {schedule} · Open Cadence for full details"),
                );
            }
        }
        return localized(
            locale,
            &format!("Cadence · {device_name} · 打开应用查看完整内容"),
            &format!("Cadence · {device_name} · Open Cadence for full details"),
        );
    }
    if !scheduled {
        if let Some(schedule) = schedule {
            return localized(
                locale,
                &format!("Cadence · {schedule} · 打开应用查看完整内容"),
                &format!("Cadence · {schedule} · Open Cadence for full details"),
            );
        }
    }
    localized(
        locale,
        "Cadence · 打开应用查看完整内容",
        "Cadence · Open Cadence for full details",
    )
}

fn build_discord_embed(payload: &RunNotificationPayload) -> DiscordEmbed {
    let locale = normalized_locale(&payload.locale);
    let schedule = schedule_value(payload);
    let scheduled = is_scheduled_trigger(&payload.trigger_type);
    let device_name = device_name_value(payload);
    let success = status_is_success(&payload.status);
    let indicator = if success { "✅" } else { "❌" };
    let title_text = display_title(&payload.task_title);
    let status_label = if success {
        localized(locale, "执行成功", "Completed")
    } else {
        localized(locale, "未能完成", "Failed")
    };
    DiscordEmbed {
        title: format!("{indicator} {title_text} — {status_label}"),
        description: build_discord_description(payload, locale),
        color: if success { SUCCESS_COLOR } else { FAILED_COLOR },
        fields: vec![
            DiscordEmbedField {
                name: localized(locale, "完成时间", "Finished at"),
                value: format_finished_at(payload.finished_at),
                inline: true,
            },
            DiscordEmbedField {
                name: localized(locale, "触发方式", "Trigger"),
                value: trigger_value(&payload.trigger_type, schedule, locale),
                inline: true,
            },
            DiscordEmbedField {
                name: localized(locale, "耗时", "Duration"),
                value: format_duration(payload.duration_ms, locale),
                inline: true,
            },
        ],
        footer: footer_text(locale, scheduled, schedule, device_name),
    }
}

/// Builds the Discord Embed for one finished run.
pub fn build_run_embed(payload: &RunNotificationPayload) -> DiscordEmbed {
    build_discord_embed(payload)
}

/// Builds the complete Discord message for a finished run.
pub fn build_run_message(payload: &RunNotificationPayload) -> DiscordMessage {
    let locale = normalized_locale(&payload.locale).to_owned();
    DiscordMessage {
        embed: build_run_embed(payload),
        locale,
    }
}

/// Builds the complete Telegram HTML card for a finished run.
pub fn build_telegram_run_message(payload: &RunNotificationPayload) -> TelegramMessage {
    let locale = normalized_locale(&payload.locale);
    let schedule = schedule_value(payload);
    let scheduled = is_scheduled_trigger(&payload.trigger_type);
    let device_name = device_name_value(payload);
    let success = status_is_success(&payload.status);
    let indicator = if success { "✅" } else { "❌" };
    let title_text = display_title(&payload.task_title);
    let status_label = if success {
        localized(locale, "执行成功", "Completed")
    } else {
        localized(locale, "未能完成", "Failed")
    };
    let finished_at = format_finished_at(payload.finished_at);
    let trigger_value = trigger_value(&payload.trigger_type, schedule, locale);
    let duration_value = format_duration(payload.duration_ms, locale);
    let header = format!(
        "<b>{indicator} {} — {}</b>",
        escape_telegram_html(&title_text),
        escape_telegram_html(&status_label)
    );
    let meta = match device_name {
        Some(device_name) => format!(
            "<i>{} · {} · {} · {}</i>",
            escape_telegram_html(&finished_at),
            escape_telegram_html(&trigger_value),
            escape_telegram_html(&duration_value),
            escape_telegram_html(device_name)
        ),
        None => format!(
            "<i>{} · {} · {}</i>",
            escape_telegram_html(&finished_at),
            escape_telegram_html(&trigger_value),
            escape_telegram_html(&duration_value)
        ),
    };
    let footer_line = if !scheduled {
        schedule.map(|schedule| {
            format!("<i>Cadence · {}</i>", escape_telegram_html(schedule))
        })
    } else {
        None
    };
    let report_line = report_url_value(payload).map(|url| {
        format!(
            "<a href=\"{}\">{}</a>",
            escape_telegram_href(url),
            escape_telegram_html(&localized(locale, "查看完整报告", "View full report"))
        )
    });
    let footer_len = footer_line
        .as_ref()
        .map(|footer| 2 + footer.chars().count())
        .unwrap_or(0);
    let report_len = report_line
        .as_ref()
        .map(|link| 2 + link.chars().count())
        .unwrap_or(0);
    let fixed_len = header.chars().count()
        + 1
        + meta.chars().count()
        + 2
        + footer_len
        + report_len;
    let budget = CARD_MAX_CHARS.saturating_sub(fixed_len);
    let body = build_telegram_body(payload, locale, budget);
    let mut html = format!("{header}\n{meta}");
    if !body.is_empty() {
        html.push_str("\n\n");
        html.push_str(&body);
    }
    if let Some(footer) = footer_line {
        html.push_str("\n\n");
        html.push_str(&footer);
    }
    if let Some(report) = report_line {
        html.push_str("\n\n");
        html.push_str(&report);
    }
    TelegramMessage {
        html,
        locale: locale.to_owned(),
    }
}

/// Builds the bilingual test message shown when the user presses Test.
#[allow(dead_code)]
pub fn build_test_message(locale: &str) -> DiscordMessage {
    build_test_message_with_device_name(locale, None)
}

/// Like [`build_test_message`], naming the sending device when one is known.
pub fn build_test_message_with_device_name(
    locale: &str,
    device_name: Option<&str>,
) -> DiscordMessage {
    let locale = normalized_locale(locale);
    let device_name = trimmed_device_name(device_name);
    let mut fields = vec![DiscordEmbedField {
        name: localized(locale, "触发方式", "Trigger"),
        value: localized(locale, "测试", "Test"),
        inline: true,
    }];
    if let Some(device_name) = device_name {
        fields.push(DiscordEmbedField {
            name: localized(locale, "设备", "Device"),
            value: device_name.to_owned(),
            inline: true,
        });
    }
    let footer = match device_name {
        Some(device_name) => format!("{DISCORD_USERNAME} · {device_name}"),
        None => DISCORD_USERNAME.to_owned(),
    };
    DiscordMessage {
        embed: DiscordEmbed {
            title: "✅ Cadence 测试通知 / Test Notification".to_owned(),
            description: "通知渠道已配置成功，任务完成时你会在这里收到结果。\n\nYour notification channel is working — routine results will arrive here.".to_owned(),
            color: SUCCESS_COLOR,
            fields,
            footer,
        },
        locale: locale.to_owned(),
    }
}

/// Builds the bilingual HTML test message shown when the user presses Test
/// on a Telegram channel.
#[allow(dead_code)]
pub fn build_telegram_test_message(locale: &str) -> TelegramMessage {
    build_telegram_test_message_with_device_name(locale, None)
}

/// Like [`build_telegram_test_message`], naming the sending device when one
/// is known.
pub fn build_telegram_test_message_with_device_name(
    locale: &str,
    device_name: Option<&str>,
) -> TelegramMessage {
    let locale = normalized_locale(locale);
    let trigger = localized(locale, "测试", "Test");
    let trigger_label = localized(locale, "触发", "Trigger");
    let device_name = trimmed_device_name(device_name);
    let meta = match device_name {
        Some(device_name) => format!(
            "<i>{}: {} · {}</i>",
            escape_telegram_html(&trigger_label),
            escape_telegram_html(&trigger),
            escape_telegram_html(device_name)
        ),
        None => format!(
            "<i>{}: {}</i>",
            escape_telegram_html(&trigger_label),
            escape_telegram_html(&trigger)
        ),
    };
    TelegramMessage {
        html: format!(
            "<b>✅ Cadence 测试通知 / Test Notification</b>\n\n通知渠道已配置成功，任务完成时你会在这里收到结果。\n\nYour notification channel is working — routine results will arrive here.\n\n{meta}"
        ),
        locale: locale.to_owned(),
    }
}

pub(crate) fn format_finished_at(finished_at: Option<i64>) -> String {
    let moment = finished_at
        .and_then(|ms| Local.timestamp_millis_opt(ms).single())
        .unwrap_or_else(Local::now);
    moment.format("%Y-%m-%d %H:%M").to_string()
}

pub(crate) fn format_duration(duration_ms: Option<i64>, locale: &str) -> String {
    let Some(ms) = duration_ms else {
        return "—".to_owned();
    };
    let ms = ms.max(0);
    let seconds = ms / 1000;
    if is_english(locale) {
        if seconds < 60 {
            format!("{seconds}s")
        } else {
            let minutes = seconds / 60;
            let rest = seconds % 60;
            format!("{minutes}m {rest}s")
        }
    } else if seconds < 60 {
        format!("{seconds} 秒")
    } else {
        let minutes = seconds / 60;
        let rest = seconds % 60;
        format!("{minutes} 分 {rest} 秒")
    }
}

pub(crate) fn trigger_label(trigger_type: &str, locale: &str) -> String {
    match trigger_type.trim() {
        "schedule" | "scheduled" => localized(locale, "定时", "Scheduled"),
        "manual" => localized(locale, "手动", "Manual"),
        "webhook" => localized(locale, "快捷链接", "Quick link"),
        other if !other.is_empty() => other.to_owned(),
        _ => "—".to_owned(),
    }
}

/// Escapes the three HTML characters Telegram's `parse_mode = "HTML"` cares
/// about so dynamic task text can never break message formatting.
pub fn escape_telegram_html(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            other => out.push(other),
        }
    }
    out
}

fn escape_telegram_href(url: &str) -> String {
    escape_telegram_html(url).replace('"', "&quot;")
}

fn valid_hosted_report_url(url: &str) -> bool {
    let usable = |rest: &str| !rest.is_empty() && !rest.chars().any(char::is_whitespace);
    if let Some(rest) = url.strip_prefix("https://") {
        return usable(rest);
    }
    #[cfg(test)]
    {
        if let Some(rest) = url
            .strip_prefix("http://127.0.0.1")
            .or_else(|| url.strip_prefix("http://localhost"))
        {
            return usable(rest);
        }
    }
    false
}

/// Uploads one rendered HTML report to `report_base_url` via `POST /reports`
/// and returns the public URL from the server's `{ "url": "..." }` response.
pub fn upload_report_html(
    report_base_url: &str,
    relay_key: Option<&str>,
    payload: &RunNotificationPayload,
    html: &str,
) -> Result<String, NotifyError> {
    let base = report_base_url.trim().trim_end_matches('/');
    if base.is_empty() {
        return Err("report base URL is empty".to_owned());
    }
    let url = format!("{base}/reports");
    let body = json!({
        "device_id": payload
            .device_id
            .as_deref()
            .map(str::trim)
            .unwrap_or(""),
        "device_name": payload
            .device_name
            .as_deref()
            .map(str::trim)
            .unwrap_or(""),
        "task_id": payload.task_id.trim(),
        "run_id": payload.run_id.trim(),
        "timestamp": payload
            .finished_at
            .unwrap_or_else(|| Local::now().timestamp_millis()),
        "content_type": "text/html; charset=utf-8",
        "content": html,
    });
    let agent = ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(15))
        .build();
    let mut request = agent
        .post(&url)
        .set("Content-Type", "application/json")
        .set("User-Agent", DISCORD_USER_AGENT);
    if let Some(key) = relay_key.map(str::trim).filter(|key| !key.is_empty()) {
        request = request.set(RELAY_KEY_HEADER, key);
    }
    let response = match request.send_bytes(body.to_string().as_bytes()) {
        Ok(response) => response,
        Err(ureq::Error::Status(code, _)) => {
            return Err(format!("report host rejected the upload (HTTP {code})"));
        }
        Err(ureq::Error::Transport(error)) => {
            return Err(format!("could not reach report host: {error}"));
        }
    };
    let text = response
        .into_string()
        .map_err(|error| format!("could not read report upload response: {error}"))?;
    let parsed: Value = serde_json::from_str(&text)
        .map_err(|error| format!("report upload returned unreadable JSON: {error}"))?;
    let uploaded_url = parsed
        .get("url")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|url| !url.is_empty())
        .ok_or_else(|| "report upload response omitted url".to_owned())?;
    if !valid_hosted_report_url(uploaded_url) {
        return Err(format!("report upload returned an invalid url: {uploaded_url}"));
    }
    Ok(uploaded_url.to_owned())
}

fn parse_retry_after(body: &str) -> f64 {
    let Ok(value) = serde_json::from_str::<Value>(body) else {
        return 0.0;
    };
    value
        .get("retry_after")
        .and_then(|entry| {
            entry
                .as_f64()
                .or_else(|| entry.as_str().and_then(|text| text.parse::<f64>().ok()))
        })
        .unwrap_or(0.0)
}

/// Posts one JSON body with at most one retry after an HTTP 429, honoring
/// Discord's `retry_after` seconds capped at five seconds.
fn post_json_with_retry(
    url: &str,
    extra_headers: &[(&str, &str)],
    payload_json: &str,
    relay: Option<&RelayConfig>,
) -> Result<(), String> {
    let agent = ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(15))
        .build();

    for attempt in 0..=1 {
        let mut request = agent
            .post(url)
            .set("Content-Type", "application/json")
            .set("User-Agent", DISCORD_USER_AGENT);
        for (name, value) in extra_headers {
            request = request.set(name, value);
        }
        if let Some(key) = active_relay(relay).and_then(RelayConfig::key) {
            request = request.set(RELAY_KEY_HEADER, key);
        }
        match request.send_bytes(payload_json.as_bytes()) {
            Ok(_) => return Ok(()),
            Err(ureq::Error::Status(429, response)) => {
                if attempt == 0 {
                    let retry_after = response
                        .into_string()
                        .map(|text| parse_retry_after(&text))
                        .unwrap_or(0.0);
                    let seconds = retry_after.clamp(0.0, 5.0);
                    if seconds > 0.0 {
                        thread::sleep(Duration::from_secs_f64(seconds));
                    }
                    continue;
                }
                return Err("Discord rate limited the notification (HTTP 429)".to_owned());
            }
            Err(ureq::Error::Status(code, _)) => {
                return Err(format!("Discord rejected the notification (HTTP {code})"));
            }
            Err(ureq::Error::Transport(error)) => {
                return Err(format!("could not reach Discord: {error}"));
            }
        }
    }
    Err("Discord rate limited the notification (HTTP 429)".to_owned())
}

fn deliver_discord_webhook(
    channel: &NotificationChannel,
    target_override: &str,
    message: &DiscordMessage,
    relay: Option<&RelayConfig>,
) -> Result<(), String> {
    let base = channel.webhook_url.trim();
    if base.is_empty() {
        return Err(localized(
            &message.locale,
            "这个 Discord Webhook 渠道还没有保存 Webhook URL。",
            "This Discord webhook channel has no stored webhook URL.",
        ));
    }
    let thread_id = {
        let over = target_override.trim();
        if over.is_empty() {
            channel.thread_id.trim()
        } else {
            over
        }
    };
    let mut url = base.to_owned();
    if !thread_id.is_empty() {
        if url.contains('?') {
            url.push_str("&thread_id=");
        } else {
            url.push_str("?thread_id=");
        }
        url.push_str(thread_id);
    }
    let url = relayed_discord_url(&url, relay);
    let payload_json = message.payload_json(true);
    post_json_with_retry(&url, &[], &payload_json, relay)
}

fn deliver_discord_bot(
    channel: &NotificationChannel,
    target_override: &str,
    message: &DiscordMessage,
    api_base: &str,
    relay: Option<&RelayConfig>,
) -> Result<(), String> {
    let channel_id = {
        let over = target_override.trim();
        if over.is_empty() {
            channel.default_channel_id.trim()
        } else {
            over
        }
    };
    if channel_id.is_empty() {
        return Err(localized(
            &message.locale,
            "没有可用的 Discord 频道 ID：请在渠道里填写默认频道，或在任务中填写频道 ID。",
            "No Discord channel ID is set. Add a default channel to this channel or set a per-task channel ID.",
        ));
    }
    let token = channel.bot_token.trim();
    if token.is_empty() {
        return Err(localized(
            &message.locale,
            "这个 Discord Bot 渠道还没有保存 Bot Token。",
            "This Discord bot channel has no stored bot token.",
        ));
    }
    let base = api_base.trim_end_matches('/');
    let url = format!("{base}/channels/{channel_id}/messages");
    let url = relayed_discord_url(&url, relay);
    let authorization = format!("Bot {token}");
    let headers = [("Authorization", authorization.as_str())];
    let payload_json = message.payload_json(false);
    post_json_with_retry(&url, &headers, &payload_json, relay)
}

fn parse_telegram_error_description(body: &str) -> Option<String> {
    let value: Value = serde_json::from_str(body).ok()?;
    value
        .get("description")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(str::to_owned)
}

fn parse_telegram_retry_after(body: &str) -> f64 {
    let Ok(value) = serde_json::from_str::<Value>(body) else {
        return 0.0;
    };
    let parse_number = |entry: &Value| -> Option<f64> {
        entry
            .as_f64()
            .or_else(|| entry.as_str().and_then(|text| text.parse::<f64>().ok()))
    };
    value
        .get("parameters")
        .and_then(|parameters| parameters.get("retry_after"))
        .and_then(parse_number)
        .or_else(|| value.get("retry_after").and_then(parse_number))
        .unwrap_or(0.0)
}

/// Posts one Telegram Bot API JSON request with at most one retry after an
/// HTTP 429, honoring either `parameters.retry_after` or top-level
/// `retry_after` seconds capped at five seconds. Telegram error descriptions
/// are surfaced as friendly errors.
fn post_telegram_json_with_retry(
    url: &str,
    payload_json: &str,
    locale: &str,
    relay: Option<&RelayConfig>,
) -> Result<(), String> {
    let agent = ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(15))
        .build();

    for attempt in 0..=1 {
        let mut request = agent
            .post(url)
            .set("Content-Type", "application/json")
            .set("User-Agent", DISCORD_USER_AGENT);
        if let Some(key) = active_relay(relay).and_then(RelayConfig::key) {
            request = request.set(RELAY_KEY_HEADER, key);
        }
        match request.send_bytes(payload_json.as_bytes()) {
            Ok(_) => return Ok(()),
            Err(ureq::Error::Status(429, response)) => {
                let text = response.into_string().unwrap_or_default();
                let description = parse_telegram_error_description(&text);
                if attempt == 0 {
                    let seconds = parse_telegram_retry_after(&text).clamp(0.0, 5.0);
                    if seconds > 0.0 {
                        thread::sleep(Duration::from_secs_f64(seconds));
                    }
                    continue;
                }
                let detail = description.unwrap_or_else(|| "HTTP 429".to_owned());
                return Err(localized(
                    locale,
                    &format!("Telegram 限流了通知：{detail}"),
                    &format!("Telegram rate limited the notification: {detail}"),
                ));
            }
            Err(ureq::Error::Status(code, response)) => {
                let text = response.into_string().unwrap_or_default();
                let detail = parse_telegram_error_description(&text)
                    .unwrap_or_else(|| format!("HTTP {code}"));
                return Err(localized(
                    locale,
                    &format!("Telegram 拒绝了通知：{detail}"),
                    &format!("Telegram rejected the notification: {detail}"),
                ));
            }
            Err(ureq::Error::Transport(error)) => {
                return Err(localized(
                    locale,
                    &format!("无法连接 Telegram：{error}"),
                    &format!("could not reach Telegram: {error}"),
                ));
            }
        }
    }
    Err(localized(
        locale,
        "Telegram 限流了通知（HTTP 429）",
        "Telegram rate limited the notification (HTTP 429)",
    ))
}

fn deliver_telegram(
    channel: &NotificationChannel,
    target_override: &str,
    message: &TelegramMessage,
    api_base: &str,
    relay: Option<&RelayConfig>,
) -> Result<(), String> {
    let over = target_override.trim();
    let chat_id = if over.is_empty() {
        channel.default_chat_id.trim()
    } else {
        over
    };
    if chat_id.is_empty() {
        return Err(localized(
            &message.locale,
            "没有可用的 Telegram Chat ID：请在渠道里填写默认 Chat ID，或在任务中填写 Chat ID。",
            "No Telegram chat ID is set. Add a default chat ID to this channel or set a per-task chat ID.",
        ));
    }
    let token = channel.bot_token.trim();
    if token.is_empty() {
        return Err(localized(
            &message.locale,
            "这个 Telegram Bot 渠道还没有保存 Bot Token。",
            "This Telegram bot channel has no stored bot token.",
        ));
    }
    let thread_id = {
        let thread = channel.thread_id.trim();
        if thread.is_empty() {
            None
        } else {
            Some(thread.parse::<i64>().map_err(|_| {
                localized(
                    &message.locale,
                    "Telegram 话题 ID 只能包含数字。",
                    "The Telegram topic ID can only contain digits.",
                )
            })?)
        }
    };
    let base = match active_relay(relay).and_then(RelayConfig::base) {
        Some(base) => base,
        None => api_base.trim_end_matches('/'),
    };
    let url = format!("{base}/bot{token}/sendMessage");
    let mut payload = json!({
        "chat_id": chat_id,
        "text": message.html,
        "parse_mode": "HTML",
        "disable_web_page_preview": true,
    });
    if let Some(thread_id) = thread_id {
        payload["message_thread_id"] = json!(thread_id);
    }
    post_telegram_json_with_retry(&url, &payload.to_string(), &message.locale, relay)
}

/// One Telegram chat discovered through `getUpdates`, for the setup helper
/// that fills a channel's default Chat ID without manual JSON parsing.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TelegramChatCandidate {
    pub chat_id: String,
    pub title: String,
    pub chat_type: String,
    pub username: String,
}

fn telegram_chat_candidate(chat: &Value) -> Option<TelegramChatCandidate> {
    let chat_id = match chat.get("id")? {
        Value::String(text) => text.trim().to_owned(),
        Value::Number(number) => number.to_string(),
        _ => return None,
    };
    if chat_id.is_empty() {
        return None;
    }
    let chat_type = chat
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_owned();
    let username = chat
        .get("username")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .trim_start_matches('@')
        .to_owned();
    let raw_title = chat
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_owned();
    let title = if chat_type == "private" {
        let first_name = chat
            .get("first_name")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        let last_name = chat
            .get("last_name")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        let full_name = [first_name, last_name]
            .into_iter()
            .filter(|part| !part.is_empty())
            .collect::<Vec<_>>()
            .join(" ");
        if !full_name.is_empty() {
            full_name
        } else if !username.is_empty() {
            format!("@{username}")
        } else if !raw_title.is_empty() {
            raw_title
        } else {
            chat_id.clone()
        }
    } else if !raw_title.is_empty() {
        raw_title
    } else if !username.is_empty() {
        format!("@{username}")
    } else {
        chat_id.clone()
    };
    Some(TelegramChatCandidate {
        chat_id,
        title,
        chat_type,
        username,
    })
}

/// Calls Telegram `getUpdates` and returns the unique chats seen in messages,
/// edited messages, channel posts, and chat-member updates, newest last.
#[allow(dead_code)]
pub fn detect_telegram_chats(
    bot_token: &str,
    api_base: &str,
    locale: &str,
) -> Result<Vec<TelegramChatCandidate>, String> {
    detect_telegram_chats_with_relay(bot_token, api_base, locale, None)
}

/// Like [`detect_telegram_chats`], routing `getUpdates` through an optional
/// notification relay when one is configured.
pub fn detect_telegram_chats_with_relay(
    bot_token: &str,
    api_base: &str,
    locale: &str,
    relay: Option<&RelayConfig>,
) -> Result<Vec<TelegramChatCandidate>, String> {
    let token = bot_token.trim();
    if token.is_empty() {
        return Err(localized(
            locale,
            "请先填写 Telegram Bot Token。",
            "Enter a Telegram bot token first.",
        ));
    }
    if token.chars().any(char::is_whitespace) {
        return Err(localized(
            locale,
            "Telegram Bot Token 不能包含空格。",
            "The Telegram bot token must not contain spaces.",
        ));
    }
    let base = match active_relay(relay).and_then(RelayConfig::base) {
        Some(base) => base,
        None => api_base.trim_end_matches('/'),
    };
    let url = format!("{base}/bot{token}/getUpdates?limit=50");
    let agent = ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(10))
        .build();
    let mut request = agent
        .get(&url)
        .set("User-Agent", DISCORD_USER_AGENT);
    if let Some(key) = active_relay(relay).and_then(RelayConfig::key) {
        request = request.set(RELAY_KEY_HEADER, key);
    }
    let body = match request.call() {
        Ok(response) => response.into_string().map_err(|error| {
            localized(
                locale,
                &format!("读取 Telegram 返回内容失败：{error}"),
                &format!("Could not read Telegram's response: {error}"),
            )
        })?,
        Err(ureq::Error::Status(code, response)) => {
            let text = response.into_string().unwrap_or_default();
            let detail = parse_telegram_error_description(&text)
                .unwrap_or_else(|| format!("HTTP {code}"));
            return Err(localized(
                locale,
                &format!("获取 Telegram 会话失败：{detail}"),
                &format!("Couldn't fetch Telegram chats: {detail}"),
            ));
        }
        Err(ureq::Error::Transport(error)) => {
            return Err(localized(
                locale,
                &format!("无法连接 Telegram：{error}"),
                &format!("could not reach Telegram: {error}"),
            ));
        }
    };
    let parsed: Value = serde_json::from_str(&body).map_err(|error| {
        localized(
            locale,
            &format!("Telegram 返回了无法解析的内容：{error}"),
            &format!("Telegram returned an unreadable response: {error}"),
        )
    })?;
    if parsed.get("ok").and_then(Value::as_bool) == Some(false) {
        let detail = parsed
            .get("description")
            .and_then(Value::as_str)
            .unwrap_or("unknown error");
        return Err(localized(
            locale,
            &format!("获取 Telegram 会话失败：{detail}"),
            &format!("Couldn't fetch Telegram chats: {detail}"),
        ));
    }
    let updates = parsed
        .get("result")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut candidates: Vec<TelegramChatCandidate> = Vec::new();
    for update in &updates {
        for key in [
            "message",
            "edited_message",
            "channel_post",
            "edited_channel_post",
            "my_chat_member",
        ] {
            let Some(chat) = update.get(key).and_then(|entry| entry.get("chat")) else {
                continue;
            };
            let Some(candidate) = telegram_chat_candidate(chat) else {
                continue;
            };
            if let Some(index) = candidates
                .iter()
                .position(|existing| existing.chat_id == candidate.chat_id)
            {
                candidates.remove(index);
            }
            candidates.push(candidate);
        }
    }
    Ok(candidates)
}

fn deliver_message(
    channel: &NotificationChannel,
    target_override: &str,
    message: &DiscordMessage,
    api_base: &str,
    relay: Option<&RelayConfig>,
) -> Result<(), String> {
    match channel.kind.trim() {
        "discord_webhook" => deliver_discord_webhook(channel, target_override, message, relay),
        "discord_bot" => deliver_discord_bot(channel, target_override, message, api_base, relay),
        other => Err(localized(
            &message.locale,
            &format!("暂不支持的通知渠道类型：{other}"),
            &format!("Unsupported notification channel kind: {other}"),
        )),
    }
}

/// Returns the default production API base URL for a notification channel kind.
pub fn default_api_base(kind: &str) -> &'static str {
    match kind {
        "telegram_bot" => TELEGRAM_API_BASE,
        _ => DISCORD_API_BASE,
    }
}

/// Delivers one finished run through `channel` using the production API base
/// URL for its channel kind.
#[allow(dead_code)]
pub fn deliver_notification(
    channel: &NotificationChannel,
    target_override: &str,
    payload: &RunNotificationPayload,
) -> Result<(), String> {
    deliver_notification_with_relay(channel, target_override, payload, None)
}

/// Like [`deliver_notification`], routing delivery through `relay` when one
/// is configured.
pub fn deliver_notification_with_relay(
    channel: &NotificationChannel,
    target_override: &str,
    payload: &RunNotificationPayload,
    relay: Option<&RelayConfig>,
) -> Result<(), String> {
    deliver_notification_with_api_and_relay(
        channel,
        target_override,
        payload,
        default_api_base(&channel.kind),
        relay,
    )
}

/// Like [`deliver_notification`], with an injectable Discord Bot API base URL
/// for tests.
#[allow(dead_code)]
pub fn deliver_notification_with_api(
    channel: &NotificationChannel,
    target_override: &str,
    payload: &RunNotificationPayload,
    api_base: &str,
) -> Result<(), String> {
    deliver_notification_with_api_and_relay(channel, target_override, payload, api_base, None)
}

fn deliver_notification_with_api_and_relay(
    channel: &NotificationChannel,
    target_override: &str,
    payload: &RunNotificationPayload,
    api_base: &str,
    relay: Option<&RelayConfig>,
) -> Result<(), String> {
    if channel.kind.trim() == "telegram_bot" {
        let message = build_telegram_run_message(payload);
        return deliver_telegram(channel, target_override, &message, api_base, relay);
    }
    let message = build_run_message(payload);
    deliver_message(channel, target_override, &message, api_base, relay)
}

/// Sends the bilingual test Embed through `channel`.
#[allow(dead_code)]
pub fn send_test_notification(
    channel: &NotificationChannel,
    target_override: &str,
    locale: &str,
) -> Result<(), String> {
    send_test_notification_with_relay(channel, target_override, locale, None)
}

/// Like [`send_test_notification`], naming the sending device when one is
/// known.
#[allow(dead_code)]
pub fn send_test_notification_with_device_name(
    channel: &NotificationChannel,
    target_override: &str,
    locale: &str,
    device_name: Option<&str>,
) -> Result<(), String> {
    send_test_notification_with_api_and_relay(
        channel,
        target_override,
        locale,
        default_api_base(&channel.kind),
        None,
        device_name,
    )
}

/// Like [`send_test_notification`], routing the test through `relay` when one
/// is configured.
pub fn send_test_notification_with_relay(
    channel: &NotificationChannel,
    target_override: &str,
    locale: &str,
    relay: Option<&RelayConfig>,
) -> Result<(), String> {
    send_test_notification_with_relay_and_device_name(
        channel,
        target_override,
        locale,
        relay,
        None,
    )
}

/// Like [`send_test_notification_with_relay`], naming the sending device when
/// one is known.
pub fn send_test_notification_with_relay_and_device_name(
    channel: &NotificationChannel,
    target_override: &str,
    locale: &str,
    relay: Option<&RelayConfig>,
    device_name: Option<&str>,
) -> Result<(), String> {
    send_test_notification_with_api_and_relay(
        channel,
        target_override,
        locale,
        default_api_base(&channel.kind),
        relay,
        device_name,
    )
}

/// Like [`send_test_notification`], with an injectable Discord Bot API base
/// URL for tests.
#[allow(dead_code)]
pub fn send_test_notification_with_api(
    channel: &NotificationChannel,
    target_override: &str,
    locale: &str,
    api_base: &str,
) -> Result<(), String> {
    send_test_notification_with_api_and_relay(
        channel,
        target_override,
        locale,
        api_base,
        None,
        None,
    )
}

#[allow(dead_code)]
fn send_test_notification_with_api_and_device_name(
    channel: &NotificationChannel,
    target_override: &str,
    locale: &str,
    api_base: &str,
    device_name: Option<&str>,
) -> Result<(), String> {
    send_test_notification_with_api_and_relay(
        channel,
        target_override,
        locale,
        api_base,
        None,
        device_name,
    )
}

fn send_test_notification_with_api_and_relay(
    channel: &NotificationChannel,
    target_override: &str,
    locale: &str,
    api_base: &str,
    relay: Option<&RelayConfig>,
    device_name: Option<&str>,
) -> Result<(), String> {
    if channel.kind.trim() == "telegram_bot" {
        let message = build_telegram_test_message_with_device_name(locale, device_name);
        return deliver_telegram(channel, target_override, &message, api_base, relay);
    }
    let message = build_test_message_with_device_name(locale, device_name);
    deliver_message(channel, target_override, &message, api_base, relay)
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Local;
    use std::sync::mpsc::channel;
    use tiny_http::{Header, Response, Server, StatusCode};

    #[derive(Debug, Clone)]
    struct CapturedRequest {
        method: String,
        url: String,
        headers: Vec<(String, String)>,
        body: String,
    }

    impl CapturedRequest {
        fn header(&self, name: &str) -> Option<&str> {
            self.headers
                .iter()
                .find(|(key, _)| key.eq_ignore_ascii_case(name))
                .map(|(_, value)| value.as_str())
        }
    }

    struct MockServer {
        url: String,
        requests: std::sync::mpsc::Receiver<CapturedRequest>,
        stop: std::sync::Arc<std::sync::atomic::AtomicBool>,
        join: Option<std::thread::JoinHandle<()>>,
    }

    impl MockServer {
        fn start(response_for: Vec<(u16, String)>) -> Self {
            let server = Server::http("127.0.0.1:0").expect("bind mock server");
            let port = server.server_addr().to_ip().map(|addr| addr.port()).unwrap_or(0);
            let url = format!("http://127.0.0.1:{port}");
            let (tx, rx) = channel::<CapturedRequest>();
            let stop = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
            let flag = std::sync::Arc::clone(&stop);
            let responses = response_for.into_iter().collect::<Vec<_>>();
            let join = std::thread::spawn(move || {
                let mut index = 0usize;
                while !flag.load(std::sync::atomic::Ordering::SeqCst) {
                    match server.recv_timeout(Duration::from_millis(50)) {
                        Ok(Some(mut request)) => {
                            let mut body_bytes = Vec::new();
                            let _ = request.as_reader().read_to_end(&mut body_bytes);
                            let body = String::from_utf8_lossy(&body_bytes).into_owned();
                            let headers = request
                                .headers()
                                .iter()
                                .map(|header| {
                                    (
                                        header.field.as_str().as_str().to_owned(),
                                        header.value.as_str().to_owned(),
                                    )
                                })
                                .collect();
                            let _ = tx.send(CapturedRequest {
                                method: request.method().as_str().to_owned(),
                                url: request.url().to_owned(),
                                headers,
                                body,
                            });
                            let (status, response_body) = responses
                                .get(index)
                                .cloned()
                                .unwrap_or_else(|| (204, String::new()));
                            index += 1;
                            let response = Response::from_string(response_body)
                                .with_status_code(StatusCode(status))
                                .with_header(
                                    Header::from_bytes(
                                        &b"Content-Type"[..],
                                        &b"application/json"[..],
                                    )
                                    .unwrap(),
                                );
                            let _ = request.respond(response);
                        }
                        Ok(None) => continue,
                        Err(_) => break,
                    }
                }
            });
            MockServer {
                url,
                requests: rx,
                stop,
                join: Some(join),
            }
        }

        fn next(&self) -> CapturedRequest {
            self.requests
                .recv_timeout(Duration::from_secs(3))
                .expect("the mock server captured a request")
        }

        fn url(&self) -> &str {
            &self.url
        }
    }

    impl Drop for MockServer {
        fn drop(&mut self) {
            self.stop
                .store(true, std::sync::atomic::Ordering::SeqCst);
            if let Some(join) = self.join.take() {
                let _ = join.join();
            }
        }
    }

    fn webhook_channel(url: &str, thread_id: &str) -> NotificationChannel {
        NotificationChannel {
            id: "channel-webhook".to_owned(),
            name: "Team Discord".to_owned(),
            kind: "discord_webhook".to_owned(),
            enabled: true,
            thread_id: thread_id.to_owned(),
            default_channel_id: String::new(),
            default_chat_id: String::new(),
            webhook_url: url.to_owned(),
            bot_token: String::new(),
            has_secret: true,
            secret_preview: "…abcd".to_owned(),
            created_at: 1,
            updated_at: 1,
        }
    }

    fn bot_channel(token: &str, channel_id: &str) -> NotificationChannel {
        NotificationChannel {
            id: "channel-bot".to_owned(),
            name: "Bot DM".to_owned(),
            kind: "discord_bot".to_owned(),
            enabled: true,
            thread_id: String::new(),
            default_channel_id: channel_id.to_owned(),
            default_chat_id: String::new(),
            webhook_url: String::new(),
            bot_token: token.to_owned(),
            has_secret: true,
            secret_preview: "…token".to_owned(),
            created_at: 1,
            updated_at: 1,
        }
    }

    fn telegram_channel(token: &str, chat_id: &str, thread_id: &str) -> NotificationChannel {
        NotificationChannel {
            id: "channel-telegram".to_owned(),
            name: "Telegram Alerts".to_owned(),
            kind: "telegram_bot".to_owned(),
            enabled: true,
            thread_id: thread_id.to_owned(),
            default_channel_id: String::new(),
            default_chat_id: chat_id.to_owned(),
            webhook_url: String::new(),
            bot_token: token.to_owned(),
            has_secret: true,
            secret_preview: "…token".to_owned(),
            created_at: 1,
            updated_at: 1,
        }
    }

    fn fixed_timestamp() -> (i64, String) {
        let moment = Local
            .with_ymd_and_hms(2026, 3, 15, 9, 5, 0)
            .single()
            .expect("local timestamp");
        (
            moment.timestamp_millis(),
            moment.format("%Y-%m-%d %H:%M").to_string(),
        )
    }

    fn assert_timestamp_shape(value: &str) {
        let bytes = value.as_bytes();
        assert_eq!(value.chars().count(), 16, "unexpected timestamp: {value}");
        assert!(
            bytes[4] == b'-' && bytes[7] == b'-' && bytes[10] == b' ' && bytes[13] == b':',
            "unexpected timestamp: {value}"
        );
        for &index in &[0, 1, 2, 3, 5, 6, 8, 9, 11, 12, 14, 15] {
            assert!(
                bytes[index].is_ascii_digit(),
                "unexpected timestamp: {value}"
            );
        }
    }

    fn table_payload() -> RunNotificationPayload {
        let (finished_at, _) = fixed_timestamp();
        RunNotificationPayload {
            task_title: "深圳与杭州每日油价查询".to_owned(),
            status: "success".to_owned(),
            trigger_type: "schedule".to_owned(),
            duration_ms: Some(12_000),
            finished_at: Some(finished_at),
            result_type: Some("table".to_owned()),
            result_payload: Some(
                json!({
                    "columns": ["标号", "深圳", "杭州"],
                    "rows": [
                        ["92#", "7.51", "7.46"],
                        ["95#", "8.14", "7.94"]
                    ],
                    "note": "两地油价整体平稳。"
                })
                .to_string(),
            ),
            summary_line: Some("共 2 行数据".to_owned()),
            schedule_human: None,
            locale: "zh-CN".to_owned(),
            task_id: String::new(),
            run_id: String::new(),
            device_id: None,
            report_url: None,
            device_name: None,
        }
    }

    fn report_payload() -> RunNotificationPayload {
        let (finished_at, _) = fixed_timestamp();
        RunNotificationPayload {
            task_title: "美股收盘简报".to_owned(),
            status: "success".to_owned(),
            trigger_type: "manual".to_owned(),
            duration_ms: Some(65_000),
            finished_at: Some(finished_at),
            result_type: Some("report".to_owned()),
            result_payload: Some(
                json!({
                    "kpis": [
                        {"label": "S&P 500", "value": "+0.84%", "trend": "+0.84%"},
                        {"label": "NASDAQ", "value": "+1.12%"}
                    ],
                    "sections": [
                        {"heading": "隔夜大盘概览", "body": "三大指数集体收涨。"},
                        {"heading": "重点标的", "body": "科技与半导体领跑。"}
                    ],
                    "note": "隔夜市场偏强。"
                })
                .to_string(),
            ),
            summary_line: Some("隔夜大盘概览".to_owned()),
            schedule_human: None,
            locale: "en".to_owned(),
            task_id: String::new(),
            run_id: String::new(),
            device_id: None,
            report_url: None,
            device_name: None,
        }
    }

    fn failed_payload() -> RunNotificationPayload {
        let (finished_at, _) = fixed_timestamp();
        RunNotificationPayload {
            task_title: "Daily sync".to_owned(),
            status: "failed".to_owned(),
            trigger_type: "webhook".to_owned(),
            duration_ms: Some(3_500),
            finished_at: Some(finished_at),
            result_type: Some("error".to_owned()),
            result_payload: Some("The network was unavailable.".to_owned()),
            summary_line: None,
            schedule_human: None,
            locale: "en".to_owned(),
            task_id: String::new(),
            run_id: String::new(),
            device_id: None,
            report_url: None,
            device_name: None,
        }
    }

    #[test]
    fn default_api_base_matches_channel_kind() {
        assert_eq!(default_api_base("telegram_bot"), TELEGRAM_API_BASE);
        assert_eq!(default_api_base("discord_bot"), DISCORD_API_BASE);
    }

    #[test]
    fn trigger_on_filters_by_run_status() {
        assert!(trigger_matches("always", "success"));
        assert!(trigger_matches("always", "failed"));
        assert!(trigger_matches("success", "success"));
        assert!(!trigger_matches("success", "failed"));
        assert!(trigger_matches("failed", "failed"));
        assert!(!trigger_matches("failed", "success"));
        assert!(!trigger_matches("bogus", "success"));
    }

    #[test]
    fn summary_prefers_normalized_summary_line() {
        let mut payload = table_payload();
        payload.summary_line = Some("  共 2 行\n数据  ".to_owned());
        let embed = build_run_embed(&payload);
        assert_eq!(embed.description, "共 2 行 数据");
        let telegram = build_telegram_run_message(&payload);
        assert!(telegram.html.contains("共 2 行 数据"));
    }

    #[test]
    fn report_summary_uses_note_without_kpi_bullets() {
        let (finished_at, _) = fixed_timestamp();
        let payload = RunNotificationPayload {
            task_title: "美股收盘简报".to_owned(),
            status: "success".to_owned(),
            trigger_type: "manual".to_owned(),
            duration_ms: Some(65_000),
            finished_at: Some(finished_at),
            result_type: Some("report".to_owned()),
            result_payload: Some(
                json!({
                    "kpis": [
                        {"label": "S&P 500", "value": "+0.84%"},
                        {"label": "NASDAQ", "value": "+1.12%"},
                        {"label": "DOW", "value": "+0.31%"},
                        {"label": "VIX", "value": "15.20"},
                        {"label": "Extra", "value": "omitted"}
                    ],
                    "sections": [
                        {"heading": "隔夜大盘概览", "body": "三大指数集体收涨。"},
                        {"heading": "重点标的", "body": "科技与半导体领跑。"}
                    ],
                    "note": "隔夜市场偏强。"
                })
                .to_string(),
            ),
            summary_line: None,
            schedule_human: None,
            locale: "zh-CN".to_owned(),
            task_id: String::new(),
            run_id: String::new(),
            device_id: None,
            report_url: None,
            device_name: None,
        };

        let embed = build_run_embed(&payload);
        assert_eq!(embed.description, "隔夜市场偏强。");
        assert!(!embed.description.contains("•"));
        assert!(!embed.description.contains("S&P 500"));
        assert!(!embed.description.contains("NASDAQ"));
        assert!(!embed.description.contains("DOW"));
        assert!(!embed.description.contains("VIX"));
        assert!(!embed.description.contains("Extra"));
        assert!(!embed.description.contains("隔夜大盘概览"));
        assert!(!embed.description.contains("三大指数集体收涨"));
        assert!(embed.description.chars().count() < CARD_MAX_CHARS);

        let telegram = build_telegram_run_message(&payload);
        assert!(telegram.html.contains("隔夜市场偏强。"));
        assert!(!telegram.html.contains("•"));
        assert!(!telegram.html.contains("S&amp;P 500"));
        assert!(!telegram.html.contains("NASDAQ"));
        assert!(!telegram.html.contains("<b>Extra</b>"));
        assert!(telegram.html.chars().count() < CARD_MAX_CHARS);
    }

    #[test]
    fn report_summary_falls_back_to_first_section_when_note_is_empty() {
        let (finished_at, _) = fixed_timestamp();
        let payload = RunNotificationPayload {
            task_title: "Report".to_owned(),
            status: "success".to_owned(),
            trigger_type: "schedule".to_owned(),
            duration_ms: Some(2_000),
            finished_at: Some(finished_at),
            result_type: Some("report".to_owned()),
            result_payload: Some(
                json!({
                    "kpis": [],
                    "sections": [
                        {"heading": "Overview", "body": "Markets closed higher."}
                    ]
                })
                .to_string(),
            ),
            summary_line: None,
            schedule_human: None,
            locale: "en".to_owned(),
            task_id: String::new(),
            run_id: String::new(),
            device_id: None,
            report_url: None,
            device_name: None,
        };
        let embed = build_run_embed(&payload);
        assert_eq!(embed.description, "Overview — Markets closed higher.");
    }

    #[test]
    fn table_summary_uses_note_or_localized_row_count() {
        let mut payload = table_payload();
        payload.summary_line = None;
        payload.locale = "zh-CN".to_owned();
        assert_eq!(summarize_payload(&payload, "zh-CN"), "两地油价整体平稳。");

        payload.result_payload = Some(
            json!({
                "columns": ["名称"],
                "rows": [["A"], ["B"], ["C"]]
            })
            .to_string(),
        );
        assert_eq!(summarize_payload(&payload, "zh-CN"), "共 3 行数据");
        assert_eq!(summarize_payload(&payload, "en"), "3 rows");
        assert!(build_run_embed(&payload).description.contains("共 3 行数据"));
    }

    #[test]
    fn error_summary_uses_plain_language_text() {
        let embed = build_run_embed(&failed_payload());
        assert_eq!(embed.description, "The network was unavailable.");
    }

    #[test]
    fn markdown_summary_strips_heading_markers_and_skips_tables() {
        let payload = RunNotificationPayload {
            task_title: "Digest".to_owned(),
            status: "success".to_owned(),
            trigger_type: "manual".to_owned(),
            duration_ms: Some(1_000),
            finished_at: None,
            result_type: Some("markdown".to_owned()),
            result_payload: Some(
                "# 今日摘要\n\n## 要点\n\n- **重点** 内容\n\n| a | b |\n| --- | --- |\n| 1 | 2 |"
                    .to_owned(),
            ),
            summary_line: None,
            schedule_human: None,
            locale: "zh-CN".to_owned(),
            task_id: String::new(),
            run_id: String::new(),
            device_id: None,
            report_url: None,
            device_name: None,
        };
        let summary = summarize_payload(&payload, "zh-CN");
        assert!(summary.contains("今日摘要"));
        assert!(summary.contains("要点"));
        assert!(summary.contains("**重点** 内容"));
        assert!(!summary.contains('#'));
        assert!(!summary.contains('|'));
        assert!(!summary.contains("1 | 2"));
        let embed = build_run_embed(&payload);
        assert_eq!(embed.description, summary);
    }

    #[test]
    fn empty_payload_uses_localized_fallback_summary() {
        let mut payload = failed_payload();
        payload.summary_line = None;
        payload.result_payload = None;
        assert_eq!(
            summarize_payload(&payload, "en"),
            "Run finished. Open Cadence to view the full result."
        );
        assert_eq!(
            summarize_payload(&payload, "zh-CN"),
            "这次执行已经结束，打开 Cadence 查看完整结果。"
        );
    }

    #[test]
    fn long_summary_truncates_on_utf8_boundary_and_never_attaches() {
        let long_body = "长".repeat(5_000);
        let payload = RunNotificationPayload {
            task_title: "长输出".to_owned(),
            status: "success".to_owned(),
            trigger_type: "schedule".to_owned(),
            duration_ms: Some(1_000),
            finished_at: None,
            result_type: Some("markdown".to_owned()),
            result_payload: Some(long_body),
            summary_line: None,
            schedule_human: None,
            locale: "zh-CN".to_owned(),
            task_id: String::new(),
            run_id: String::new(),
            device_id: None,
            report_url: None,
            device_name: None,
        };
        let message = build_run_message(&payload);
        let description = &message.embed.description;
        assert_eq!(description.chars().count(), SUMMARY_MAX_CHARS);
        assert!(description.ends_with('…'));
        assert!(description.chars().all(|ch| ch == '长' || ch == '…'));

        let telegram = build_telegram_run_message(&payload);
        assert!(telegram.html.chars().count() <= CARD_MAX_CHARS);
        assert!(telegram.html.contains('…'));
        assert!(!telegram.html.contains("report.html"));
        assert!(!telegram.html.contains("report.zip"));

        let server = MockServer::start(vec![(204, String::new())]);
        let url = format!("{}/api/webhooks/123/secret", server.url());
        let channel = webhook_channel(&url, "");
        let special = "⊕ <长>".repeat(1_200);
        let special_payload = RunNotificationPayload {
            result_payload: Some(special),
            ..payload.clone()
        };
        deliver_notification_with_api(
            &channel,
            "",
            &special_payload,
            "http://127.0.0.1:1/api/v10",
        )
        .expect("webhook delivery succeeds");
        let request = server.next();
        let content_type = request.header("content-type").unwrap_or("");
        assert!(content_type.starts_with("application/json"));
        assert!(!content_type.contains("multipart"));
        assert!(!request.body.contains("report.zip"));
        assert!(!request.body.contains("report.html"));
        assert!(!request.body.contains("<!DOCTYPE html>"));
        assert!(!request.body.contains("PK\x03\x04"));
        let body: Value = serde_json::from_str(&request.body).expect("valid JSON body");
        let description = body["embeds"][0]["description"].as_str().unwrap();
        assert!(description.chars().count() <= SUMMARY_MAX_CHARS);

        let telegram_server = MockServer::start(vec![(200, json!({"ok": true}).to_string())]);
        let telegram_channel = telegram_channel("123:ABC", "-100999", "");
        deliver_notification_with_api(
            &telegram_channel,
            "",
            &special_payload,
            telegram_server.url(),
        )
        .expect("telegram delivery succeeds");
        let request = telegram_server.next();
        assert_eq!(request.url, "/bot123:ABC/sendMessage");
        let content_type = request.header("content-type").unwrap_or("");
        assert!(content_type.starts_with("application/json"));
        let body: Value = serde_json::from_str(&request.body).expect("valid JSON body");
        let text = body["text"].as_str().unwrap();
        assert!(text.chars().count() <= CARD_MAX_CHARS);
        assert!(!text.contains("report.html"));
    }

    #[test]
    fn embeds_carry_timestamp_trigger_duration_and_status_fields() {
        let (_, expected_time) = fixed_timestamp();
        let success = build_run_embed(&table_payload());
        assert_eq!(success.color, SUCCESS_COLOR);
        assert!(success.title.starts_with("✅ "));
        assert!(success.title.contains("深圳与杭州每日油价查询"));
        assert!(success.title.contains("执行成功"));
        assert_eq!(success.footer, "Cadence · 打开应用查看完整内容");
        assert_eq!(success.description, "共 2 行数据");
        assert_eq!(success.fields.len(), 3);
        assert!(success.fields.iter().all(|field| field.inline));
        assert_eq!(success.fields[0].name, "完成时间");
        assert_eq!(success.fields[0].value, expected_time);
        assert_eq!(success.fields[1].name, "触发方式");
        assert_eq!(success.fields[1].value, "定时");
        assert_eq!(success.fields[2].name, "耗时");
        assert_eq!(success.fields[2].value, "12 秒");

        let failed = build_run_embed(&failed_payload());
        assert_eq!(failed.color, FAILED_COLOR);
        assert!(failed.title.starts_with("❌ "));
        assert!(failed.title.contains("Failed"));
        assert_eq!(failed.fields[0].name, "Finished at");
        assert_eq!(failed.fields[0].value, expected_time);
        assert_eq!(failed.fields[1].name, "Trigger");
        assert_eq!(failed.fields[1].value, "Quick link");
        assert_eq!(failed.fields[2].name, "Duration");
        assert_eq!(failed.fields[2].value, "3s");
        assert_eq!(failed.description, "The network was unavailable.");

        let long = RunNotificationPayload {
            duration_ms: Some(103_000),
            ..failed_payload()
        };
        assert_eq!(build_run_embed(&long).fields[2].value, "1m 43s");
        let mut chinese = long.clone();
        chinese.locale = "zh-CN".to_owned();
        assert_eq!(
            build_run_embed(&chinese).fields[2].value,
            "1 分 43 秒"
        );

        let mut missing = failed_payload();
        missing.finished_at = None;
        assert_timestamp_shape(&build_run_embed(&missing).fields[0].value);
    }

    #[test]
    fn telegram_card_has_clean_html_timestamp_trigger_and_duration() {
        let (_, expected_time) = fixed_timestamp();
        let payload = report_payload();
        let message = build_telegram_run_message(&payload);
        assert!(message.html.starts_with("<b>✅ 美股收盘简报 — Completed</b>"));
        assert!(message.html.contains(&format!(
            "<i>{expected_time} · Manual · 1m 5s</i>"
        )));
        assert!(message.html.contains("隔夜大盘概览"));
        assert!(!message.html.contains("•"));
        assert!(!message.html.contains("S&amp;P 500"));
        assert!(!message.html.contains("<pre>"));
        assert!(!message.html.contains("report.html"));
        assert!(message.html.chars().count() < CARD_MAX_CHARS);

        let mut zh = payload.clone();
        zh.locale = "zh-CN".to_owned();
        zh.trigger_type = "schedule".to_owned();
        zh.duration_ms = Some(103_000);
        let zh_message = build_telegram_run_message(&zh);
        assert!(zh_message.html.starts_with("<b>✅ 美股收盘简报 — 执行成功</b>"));
        assert!(zh_message.html.contains(&format!(
            "<i>{expected_time} · 定时 · 1 分 43 秒</i>"
        )));

        let failed = build_telegram_run_message(&failed_payload());
        assert!(failed.html.contains("<b>❌ Daily sync — Failed</b>"));
        assert!(failed.html.contains(&format!(
            "<i>{expected_time} · Quick link · 3s</i>"
        )));
    }

    #[test]
    fn webhook_delivery_posts_single_json_embed_with_username_and_thread_query() {
        let (_, expected_time) = fixed_timestamp();
        let server = MockServer::start(vec![(204, String::new())]);
        let url = format!("{}/api/webhooks/123/secret", server.url());
        let channel = webhook_channel(&url, "999");
        deliver_notification_with_api(
            &channel,
            "",
            &table_payload(),
            "http://127.0.0.1:1/api/v10",
        )
        .expect("webhook delivery succeeds");

        let request = server.next();
        assert_eq!(request.method, "POST");
        assert_eq!(request.url, "/api/webhooks/123/secret?thread_id=999");
        let content_type = request.header("content-type").unwrap_or("");
        assert!(content_type.starts_with("application/json"));
        assert!(!content_type.contains("multipart"));
        let body: Value = serde_json::from_str(&request.body).expect("valid JSON body");
        assert_eq!(body["username"], "Cadence");
        let embed = &body["embeds"][0];
        assert_eq!(embed["color"], SUCCESS_COLOR);
        assert!(embed["title"].as_str().unwrap().contains("深圳与杭州每日油价查询"));
        assert_eq!(embed["description"], "共 2 行数据");
        assert_eq!(embed["footer"]["text"], "Cadence · 打开应用查看完整内容");
        assert_eq!(embed["fields"][0]["name"], "完成时间");
        assert_eq!(embed["fields"][0]["value"], expected_time);
        assert_eq!(embed["fields"][1]["value"], "定时");
        assert_eq!(embed["fields"][2]["value"], "12 秒");
        assert_eq!(embed["fields"][0]["inline"], true);
    }

    #[test]
    fn webhook_target_override_replaces_the_default_thread_id() {
        let server = MockServer::start(vec![(204, String::new())]);
        let url = format!("{}/api/webhooks/123/secret", server.url());
        let channel = webhook_channel(&url, "999");
        deliver_notification_with_api(
            &channel,
            "12345",
            &table_payload(),
            "http://127.0.0.1:1/api/v10",
        )
        .expect("webhook delivery succeeds");
        let request = server.next();
        assert_eq!(request.url, "/api/webhooks/123/secret?thread_id=12345");
    }

    #[test]
    fn bot_delivery_uses_authorization_header_and_target_override_channel() {
        let (_, expected_time) = fixed_timestamp();
        let server = MockServer::start(vec![(200, "{}".to_owned())]);
        let channel = bot_channel("bot-secret", "555");
        deliver_notification_with_api(
            &channel,
            "777",
            &report_payload(),
            &format!("{}/api/v10", server.url()),
        )
        .expect("bot delivery succeeds");

        let request = server.next();
        assert_eq!(request.method, "POST");
        assert_eq!(request.url, "/api/v10/channels/777/messages");
        assert_eq!(request.header("authorization"), Some("Bot bot-secret"));
        assert_eq!(request.header("user-agent"), Some(DISCORD_USER_AGENT));
        assert!(
            request
                .header("content-type")
                .unwrap_or("")
                .starts_with("application/json")
        );
        let body: Value = serde_json::from_str(&request.body).expect("valid JSON body");
        assert!(body.get("username").is_none());
        let embed = &body["embeds"][0];
        assert_eq!(embed["color"], SUCCESS_COLOR);
        let description = embed["description"].as_str().unwrap();
        assert_eq!(description, "隔夜大盘概览");
        assert!(!description.contains("• **"));
        assert!(!description.contains("S&P 500"));
        assert!(!description.contains("**Key metrics**"));
        assert_eq!(embed["fields"][0]["name"], "Finished at");
        assert_eq!(embed["fields"][0]["value"], expected_time);
        assert_eq!(embed["fields"][1]["value"], "Manual");
        assert_eq!(embed["fields"][2]["value"], "1m 5s");
    }

    #[test]
    fn bot_delivery_falls_back_to_default_channel_and_errors_when_missing() {
        let server = MockServer::start(vec![(200, "{}".to_owned())]);
        let channel = bot_channel("bot-secret", "555");
        deliver_notification_with_api(
            &channel,
            "",
            &report_payload(),
            &format!("{}/api/v10", server.url()),
        )
        .expect("bot delivery succeeds");
        assert_eq!(server.next().url, "/api/v10/channels/555/messages");

        let missing = bot_channel("bot-secret", "");
        let error = deliver_notification_with_api(
            &missing,
            "",
            &report_payload(),
            "http://127.0.0.1:1/api/v10",
        )
        .expect_err("missing channel id fails");
        assert!(error.contains("channel ID"), "unexpected error: {error}");
    }

    #[test]
    fn http_429_retries_once_after_retry_after() {
        let server = MockServer::start(vec![
            (429, json!({"retry_after": 0.01}).to_string()),
            (204, String::new()),
        ]);
        let url = format!("{}/api/webhooks/123/secret", server.url());
        let channel = webhook_channel(&url, "");
        deliver_notification_with_api(&channel, "", &failed_payload(), "http://127.0.0.1:1/api/v10")
            .expect("second attempt succeeds");

        let first = server.next();
        assert_eq!(first.method, "POST");
        let second = server.next();
        assert_eq!(second.method, "POST");
        assert_eq!(first.url, second.url);
    }

    #[test]
    fn test_notifications_are_bilingual_on_both_providers() {
        let server = MockServer::start(vec![(200, "{}".to_owned())]);
        let channel = bot_channel("bot-secret", "555");
        send_test_notification_with_api(
            &channel,
            "",
            "zh-CN",
            &format!("{}/api/v10", server.url()),
        )
        .expect("test notification succeeds");
        let request = server.next();
        assert_eq!(request.url, "/api/v10/channels/555/messages");
        let body: Value = serde_json::from_str(&request.body).unwrap();
        let embed = &body["embeds"][0];
        assert!(embed["title"].as_str().unwrap().contains("Test Notification"));
        let description = embed["description"].as_str().unwrap();
        assert!(description.contains("通知渠道已配置成功"));
        assert!(description.contains("Your notification channel is working"));
        assert_eq!(embed["color"], SUCCESS_COLOR);
        assert_eq!(embed["fields"][0]["value"], "测试");

        let telegram_server = MockServer::start(vec![(200, json!({"ok": true}).to_string())]);
        let telegram = telegram_channel("123:ABC", "@my_channel", "");
        send_test_notification_with_api(&telegram, "", "zh-CN", telegram_server.url())
            .expect("test notification succeeds");
        let request = telegram_server.next();
        assert_eq!(request.method, "POST");
        assert_eq!(request.url, "/bot123:ABC/sendMessage");
        let body: Value = serde_json::from_str(&request.body).unwrap();
        assert_eq!(body["chat_id"], "@my_channel");
        assert_eq!(body["parse_mode"], "HTML");
        assert_eq!(body["disable_web_page_preview"], true);
        let text = body["text"].as_str().unwrap();
        assert!(text.contains("Cadence 测试通知 / Test Notification"));
        assert!(text.contains("通知渠道已配置成功"));
        assert!(text.contains("Your notification channel is working"));
        assert!(text.contains("<b>"));
        assert!(body.get("message_thread_id").is_none());
    }

    #[test]
    fn telegram_send_message_posts_html_card_with_thread_id_and_chat_override() {
        let (_, expected_time) = fixed_timestamp();
        let server = MockServer::start(vec![(200, json!({"ok": true}).to_string())]);
        let channel = telegram_channel("123:ABC", "-100999", "7");
        deliver_notification_with_api(&channel, "@my_channel", &table_payload(), server.url())
            .expect("telegram delivery succeeds");

        let request = server.next();
        assert_eq!(request.method, "POST");
        assert_eq!(request.url, "/bot123:ABC/sendMessage");
        let content_type = request.header("content-type").unwrap_or("");
        assert!(content_type.starts_with("application/json"));
        assert!(!content_type.contains("multipart"));
        let body: Value = serde_json::from_str(&request.body).expect("valid JSON body");
        assert_eq!(body["chat_id"], "@my_channel");
        assert_eq!(body["parse_mode"], "HTML");
        assert_eq!(body["disable_web_page_preview"], true);
        assert_eq!(body["message_thread_id"], 7);
        let text = body["text"].as_str().unwrap();
        assert!(text.starts_with("<b>✅ 深圳与杭州每日油价查询 — 执行成功</b>"));
        assert!(text.contains(&format!("<i>{expected_time} · 定时 · 12 秒</i>")));
        assert!(text.contains("共 2 行数据"));
        assert!(!text.contains("<pre>"));
        assert!(!text.contains("标号 | 深圳 | 杭州"));
        assert!(!text.contains("两地油价整体平稳"));
        assert!(text.chars().count() < CARD_MAX_CHARS);
    }

    #[test]
    fn telegram_escapes_html_and_honors_target_override_without_thread() {
        let server = MockServer::start(vec![(200, json!({"ok": true}).to_string())]);
        let channel = telegram_channel("123:ABC", "-100999", "");
        let payload = RunNotificationPayload {
            task_title: "A < B & C > D".to_owned(),
            status: "failed".to_owned(),
            trigger_type: "manual".to_owned(),
            duration_ms: Some(2_000),
            finished_at: None,
            result_type: Some("markdown".to_owned()),
            result_payload: Some("x < y & z > 0".to_owned()),
            summary_line: None,
            schedule_human: None,
            locale: "en".to_owned(),
            task_id: String::new(),
            run_id: String::new(),
            device_id: None,
            report_url: None,
            device_name: None,
        };
        deliver_notification_with_api(&channel, "@my_channel", &payload, server.url())
            .expect("telegram delivery succeeds");
        let request = server.next();
        let body: Value = serde_json::from_str(&request.body).unwrap();
        assert_eq!(body["chat_id"], "@my_channel");
        assert!(body.get("message_thread_id").is_none());
        let text = body["text"].as_str().unwrap();
        assert!(text.contains("A &lt; B &amp; C &gt; D"));
        assert!(text.contains("x &lt; y &amp; z &gt; 0"));
        assert!(text.contains("Failed"));
        assert!(text.contains("Manual"));
        assert!(text.contains("2s"));
    }

    #[test]
    fn telegram_429_retries_once_using_parameters_retry_after() {
        assert_eq!(
            parse_telegram_retry_after(
                &json!({"ok": false, "parameters": {"retry_after": 0.25}}).to_string()
            ),
            0.25
        );
        assert_eq!(
            parse_telegram_retry_after(&json!({"ok": false, "retry_after": 0.5}).to_string()),
            0.5
        );
        let server = MockServer::start(vec![
            (
                429,
                json!({
                    "ok": false,
                    "description": "Too Many Requests: retry after 1",
                    "parameters": {"retry_after": 0.01}
                })
                .to_string(),
            ),
            (200, json!({"ok": true}).to_string()),
        ]);
        let channel = telegram_channel("123:ABC", "-100999", "");
        deliver_notification_with_api(&channel, "", &table_payload(), server.url())
            .expect("second attempt succeeds");
        let first = server.next();
        let second = server.next();
        assert_eq!(first.method, "POST");
        assert_eq!(second.method, "POST");
        assert_eq!(first.url, second.url);
        assert_eq!(first.url, "/bot123:ABC/sendMessage");
    }

    #[test]
    fn telegram_error_description_becomes_a_friendly_error() {
        let server = MockServer::start(vec![(
            400,
            json!({"ok": false, "description": "Bad Request: chat not found"}).to_string(),
        )]);
        let channel = telegram_channel("123:ABC", "-100999", "");
        let error = deliver_notification_with_api(&channel, "", &table_payload(), server.url())
            .expect_err("telegram rejects the request");
        assert!(error.contains("chat not found"), "unexpected error: {error}");
        assert!(error.contains("Telegram"), "unexpected error: {error}");
    }

    #[test]
    fn telegram_get_updates_detects_chats_from_every_update_kind_and_deduplicates() {
        let updates = json!({
            "ok": true,
            "result": [
                {"update_id": 1, "message": {"chat": {
                    "id": 111, "type": "private", "first_name": "Ada",
                    "last_name": "Lovelace", "username": "ada_l"
                }}},
                {"update_id": 2, "edited_message": {"chat": {
                    "id": -100222, "type": "supergroup", "title": "Team & Ops",
                    "username": "team_ops"
                }}},
                {"update_id": 3, "channel_post": {"chat": {
                    "id": -100333, "type": "channel", "title": "Alerts"
                }}},
                {"update_id": 4, "edited_channel_post": {"chat": {
                    "id": -100333, "type": "channel", "title": "Alerts Updated"
                }}},
                {"update_id": 5, "my_chat_member": {"chat": {
                    "id": 111, "type": "private", "first_name": "Ada",
                    "last_name": "Lovelace", "username": "ada_l"
                }}},
                {"update_id": 6, "message": {"chat": {
                    "id": -100444, "type": "group", "title": "Ops Group"
                }}},
                {"update_id": 7, "message": {"chat": {
                    "id": 222, "type": "private", "username": "solo_user"
                }}}
            ]
        })
        .to_string();
        let server = MockServer::start(vec![(200, updates)]);
        let chats = detect_telegram_chats("123:ABC", server.url(), "en")
            .expect("getUpdates detection succeeds");
        let request = server.next();
        assert_eq!(request.method, "GET");
        assert_eq!(request.url, "/bot123:ABC/getUpdates?limit=50");
        let ids: Vec<&str> = chats.iter().map(|chat| chat.chat_id.as_str()).collect();
        assert_eq!(ids, vec!["-100222", "-100333", "111", "-100444", "222"]);
        assert_eq!(chats[0].title, "Team & Ops");
        assert_eq!(chats[0].chat_type, "supergroup");
        assert_eq!(chats[0].username, "team_ops");
        assert_eq!(chats[1].title, "Alerts Updated");
        assert_eq!(chats[2].title, "Ada Lovelace");
        assert_eq!(chats[2].username, "ada_l");
        assert_eq!(chats[3].title, "Ops Group");
        assert_eq!(chats[4].title, "@solo_user");
        assert_eq!(chats[4].chat_type, "private");

        let missing = detect_telegram_chats("   ", server.url(), "en").expect_err("empty token");
        assert!(missing.contains("token"), "unexpected error: {missing}");
    }

    #[test]
    fn scheduled_trigger_shows_schedule_in_trigger_without_repeating_in_footer() {
        let (_, expected_time) = fixed_timestamp();

        let mut en = report_payload();
        en.trigger_type = "schedule".to_owned();
        en.schedule_human = Some("Daily at 09:00".to_owned());
        en.locale = "en".to_owned();
        let embed = build_run_embed(&en);
        assert_eq!(embed.fields[1].name, "Trigger");
        assert_eq!(embed.fields[1].value, "Scheduled · Daily at 09:00");
        assert_eq!(embed.footer, "Cadence · Open Cadence for full details");
        let telegram = build_telegram_run_message(&en);
        assert!(telegram.html.contains(&format!(
            "<i>{expected_time} · Scheduled · Daily at 09:00 · 1m 5s</i>"
        )));
        assert!(!telegram.html.contains("<i>Cadence ·"));

        let mut scheduled_alias = en.clone();
        scheduled_alias.trigger_type = "scheduled".to_owned();
        assert_eq!(
            build_run_embed(&scheduled_alias).fields[1].value,
            "Scheduled · Daily at 09:00"
        );

        let mut zh = report_payload();
        zh.trigger_type = "schedule".to_owned();
        zh.schedule_human = Some("每天 上午 09:00".to_owned());
        zh.locale = "zh-CN".to_owned();
        let embed = build_run_embed(&zh);
        assert_eq!(embed.fields[1].name, "触发方式");
        assert_eq!(embed.fields[1].value, "定时 · 每天 上午 09:00");
        assert_eq!(embed.footer, "Cadence · 打开应用查看完整内容");
        let telegram = build_telegram_run_message(&zh);
        assert!(telegram.html.contains(&format!(
            "<i>{expected_time} · 定时 · 每天 上午 09:00 · 1 分 5 秒</i>"
        )));
        assert!(!telegram.html.contains("<i>Cadence ·"));
    }

    #[test]
    fn manual_trigger_keeps_trigger_concise_and_shows_schedule_in_footer() {
        let (_, expected_time) = fixed_timestamp();

        let mut en = report_payload();
        en.trigger_type = "manual".to_owned();
        en.schedule_human = Some("Daily at 09:00".to_owned());
        en.locale = "en".to_owned();
        let embed = build_run_embed(&en);
        assert_eq!(embed.fields[1].value, "Manual");
        assert_eq!(
            embed.footer,
            "Cadence · Daily at 09:00 · Open Cadence for full details"
        );
        let telegram = build_telegram_run_message(&en);
        assert!(telegram.html.contains(&format!(
            "<i>{expected_time} · Manual · 1m 5s</i>"
        )));
        assert!(telegram.html.ends_with("<i>Cadence · Daily at 09:00</i>"));

        let mut zh = report_payload();
        zh.trigger_type = "manual".to_owned();
        zh.schedule_human = Some("每天 上午 09:00".to_owned());
        zh.locale = "zh-CN".to_owned();
        let embed = build_run_embed(&zh);
        assert_eq!(embed.fields[1].value, "手动");
        assert_eq!(embed.footer, "Cadence · 每天 上午 09:00 · 打开应用查看完整内容");
        let telegram = build_telegram_run_message(&zh);
        assert!(telegram.html.contains(&format!(
            "<i>{expected_time} · 手动 · 1 分 5 秒</i>"
        )));
        assert!(telegram.html.ends_with("<i>Cadence · 每天 上午 09:00</i>"));
    }

    #[test]
    fn webhook_trigger_shows_schedule_in_footer_not_trigger() {
        let mut en = failed_payload();
        en.schedule_human = Some("Weekdays at 09:30".to_owned());
        en.locale = "en".to_owned();
        let embed = build_run_embed(&en);
        assert_eq!(embed.fields[1].value, "Quick link");
        assert_eq!(
            embed.footer,
            "Cadence · Weekdays at 09:30 · Open Cadence for full details"
        );
        let telegram = build_telegram_run_message(&en);
        assert!(telegram.html.contains(" · Quick link · "));
        assert!(telegram.html.ends_with("<i>Cadence · Weekdays at 09:30</i>"));

        let mut zh = failed_payload();
        zh.schedule_human = Some("工作日 09:30".to_owned());
        zh.locale = "zh-CN".to_owned();
        let embed = build_run_embed(&zh);
        assert_eq!(embed.fields[1].value, "快捷链接");
        assert_eq!(embed.footer, "Cadence · 工作日 09:30 · 打开应用查看完整内容");
        let telegram = build_telegram_run_message(&zh);
        assert!(telegram.html.contains(" · 快捷链接 · "));
        assert!(telegram.html.ends_with("<i>Cadence · 工作日 09:30</i>"));
    }

    #[test]
    fn empty_schedule_keeps_existing_trigger_and_footer_text() {
        let mut payload = failed_payload();
        payload.schedule_human = Some("   ".to_owned());
        let embed = build_run_embed(&payload);
        assert_eq!(embed.fields[1].value, "Quick link");
        assert_eq!(embed.footer, "Cadence · Open Cadence for full details");
        let telegram = build_telegram_run_message(&payload);
        assert!(!telegram.html.contains("<i>Cadence ·"));
    }

    #[test]
    fn relay_rewrites_discord_webhook_path_query_and_adds_key_header() {
        let server = MockServer::start(vec![(204, String::new())]);
        let relay = RelayConfig {
            url: format!("{}/", server.url()),
            key: "relay-secret".to_owned(),
        };
        let channel = webhook_channel(
            "https://discord.com/api/webhooks/123/abc?thread_id=7",
            "",
        );
        deliver_notification_with_relay(&channel, "", &table_payload(), Some(&relay))
            .expect("relayed webhook delivery succeeds");

        let request = server.next();
        assert_eq!(request.method, "POST");
        assert_eq!(request.url, "/api/webhooks/123/abc?thread_id=7");
        assert_eq!(request.header("x-cadence-relay-key"), Some("relay-secret"));
        assert_eq!(request.header("user-agent"), Some(DISCORD_USER_AGENT));
        let body: Value = serde_json::from_str(&request.body).expect("valid JSON body");
        assert_eq!(body["username"], "Cadence");
    }

    #[test]
    fn relay_rewrites_discord_bot_path_and_keeps_authorization_and_key() {
        let server = MockServer::start(vec![(200, "{}".to_owned())]);
        let relay = RelayConfig {
            url: server.url().to_owned(),
            key: "relay-secret".to_owned(),
        };
        let channel = bot_channel("bot-secret", "123");
        deliver_notification_with_relay(&channel, "", &report_payload(), Some(&relay))
            .expect("relayed bot delivery succeeds");

        let request = server.next();
        assert_eq!(request.method, "POST");
        assert_eq!(request.url, "/api/v10/channels/123/messages");
        assert_eq!(request.header("authorization"), Some("Bot bot-secret"));
        assert_eq!(request.header("x-cadence-relay-key"), Some("relay-secret"));
    }

    #[test]
    fn relay_routes_telegram_send_message_with_key_header() {
        let server = MockServer::start(vec![(200, json!({"ok": true}).to_string())]);
        let relay = RelayConfig {
            url: server.url().to_owned(),
            key: "relay-secret".to_owned(),
        };
        let channel = telegram_channel("123:ABC", "-100999", "");
        deliver_notification_with_relay(&channel, "", &table_payload(), Some(&relay))
            .expect("relayed telegram delivery succeeds");

        let request = server.next();
        assert_eq!(request.method, "POST");
        assert_eq!(request.url, "/bot123:ABC/sendMessage");
        assert_eq!(request.header("x-cadence-relay-key"), Some("relay-secret"));
        let body: Value = serde_json::from_str(&request.body).expect("valid JSON body");
        assert_eq!(body["chat_id"], "-100999");
        assert_eq!(body["parse_mode"], "HTML");

        let test_server = MockServer::start(vec![(200, json!({"ok": true}).to_string())]);
        let test_relay = RelayConfig {
            url: test_server.url().to_owned(),
            key: "test-key".to_owned(),
        };
        send_test_notification_with_relay(&channel, "", "zh-CN", Some(&test_relay))
            .expect("relayed telegram test succeeds");
        let request = test_server.next();
        assert_eq!(request.url, "/bot123:ABC/sendMessage");
        assert_eq!(request.header("x-cadence-relay-key"), Some("test-key"));
    }

    #[test]
    fn relay_routes_telegram_get_updates_with_key_header() {
        let updates = json!({
            "ok": true,
            "result": [
                {"update_id": 1, "message": {"chat": {
                    "id": 111, "type": "private", "first_name": "Ada"
                }}}
            ]
        })
        .to_string();
        let server = MockServer::start(vec![(200, updates)]);
        let relay = RelayConfig {
            url: server.url().to_owned(),
            key: "relay-secret".to_owned(),
        };
        let chats = detect_telegram_chats_with_relay(
            "123:ABC",
            TELEGRAM_API_BASE,
            "en",
            Some(&relay),
        )
        .expect("relayed getUpdates succeeds");
        assert_eq!(chats.len(), 1);
        assert_eq!(chats[0].chat_id, "111");
        let request = server.next();
        assert_eq!(request.method, "GET");
        assert_eq!(request.url, "/bot123:ABC/getUpdates?limit=50");
        assert_eq!(request.header("x-cadence-relay-key"), Some("relay-secret"));
    }

    #[test]
    fn empty_or_absent_relay_keeps_original_url_and_no_relay_header() {
        let server = MockServer::start(vec![(204, String::new())]);
        let url = format!("{}/api/webhooks/123/secret", server.url());
        let channel = webhook_channel(&url, "999");
        deliver_notification_with_relay(&channel, "", &table_payload(), None)
            .expect("plain webhook delivery succeeds");
        let request = server.next();
        assert_eq!(request.url, "/api/webhooks/123/secret?thread_id=999");
        assert_eq!(request.header("x-cadence-relay-key"), None);

        let relay = RelayConfig {
            url: "   ".to_owned(),
            key: "ignored-key".to_owned(),
        };
        deliver_notification_with_relay(&channel, "", &table_payload(), Some(&relay))
            .expect("webhook delivery with blank relay succeeds");
        let request = server.next();
        assert_eq!(request.url, "/api/webhooks/123/secret?thread_id=999");
        assert_eq!(request.header("x-cadence-relay-key"), None);
    }
    #[test]
    fn discord_run_embed_includes_device_name_in_footer() {
        let mut zh = table_payload();
        zh.device_name = Some("  Home Mac mini  ".to_owned());
        assert_eq!(
            build_run_embed(&zh).footer,
            "Cadence · Home Mac mini · 打开应用查看完整内容"
        );

        let mut en = zh.clone();
        en.locale = "en".to_owned();
        assert_eq!(
            build_run_embed(&en).footer,
            "Cadence · Home Mac mini · Open Cadence for full details"
        );

        // A scheduled trigger already shows the schedule in the trigger field,
        // so the footer keeps only the device name.
        let mut scheduled = zh.clone();
        scheduled.schedule_human = Some("每天 上午 09:00".to_owned());
        assert_eq!(
            build_run_embed(&scheduled).footer,
            "Cadence · Home Mac mini · 打开应用查看完整内容"
        );

        // Manual / webhook triggers show the planned schedule in the footer.
        let mut manual = report_payload();
        manual.device_name = Some("Office MacBook".to_owned());
        manual.schedule_human = Some("Daily at 09:00".to_owned());
        assert_eq!(
            build_run_embed(&manual).footer,
            "Cadence · Office MacBook · Daily at 09:00 · Open Cadence for full details"
        );

        // A blank device name leaves the existing footer untouched.
        let mut blank = table_payload();
        blank.device_name = Some("   ".to_owned());
        assert_eq!(
            build_run_embed(&blank).footer,
            "Cadence · 打开应用查看完整内容"
        );
    }

    #[test]
    fn telegram_run_card_appends_escaped_device_name_and_stays_bounded() {
        let (_, expected_time) = fixed_timestamp();
        let mut payload = report_payload();
        payload.device_name = Some("Office <Mac> & Book".to_owned());
        let message = build_telegram_run_message(&payload);
        assert!(message.html.contains(&format!(
            "<i>{expected_time} · Manual · 1m 5s · Office &lt;Mac&gt; &amp; Book</i>"
        )));
        assert!(!message.html.contains("Office <Mac>"));
        assert!(message.html.chars().count() <= CARD_MAX_CHARS);

        let mut no_device_name = report_payload();
        no_device_name.device_name = Some("  ".to_owned());
        let plain = build_telegram_run_message(&no_device_name);
        assert!(plain.html.contains(&format!(
            "<i>{expected_time} · Manual · 1m 5s</i>"
        )));

        let mut long = payload.clone();
        long.result_payload = Some("长".repeat(5_000));
        long.summary_line = None;
        long.result_type = Some("markdown".to_owned());
        long.device_name = Some("环".repeat(64));
        let bounded = build_telegram_run_message(&long);
        assert!(bounded.html.chars().count() <= CARD_MAX_CHARS);
        assert!(bounded.html.contains(&"环".repeat(64)));
    }

    #[test]
    fn test_notifications_include_device_name_on_both_providers() {
        let plain = build_test_message("zh-CN");
        assert_eq!(plain.embed.footer, "Cadence");
        assert_eq!(plain.embed.fields.len(), 1);

        let discord = build_test_message_with_device_name("zh-CN", Some("  Home <Mac>  "));
        assert_eq!(discord.embed.footer, "Cadence · Home <Mac>");
        assert_eq!(discord.embed.fields.len(), 2);
        assert_eq!(discord.embed.fields[1].name, "设备");
        assert_eq!(discord.embed.fields[1].value, "Home <Mac>");
        assert!(discord.embed.fields[1].inline);

        let english = build_test_message_with_device_name("en", Some("Home <Mac>"));
        assert_eq!(english.embed.footer, "Cadence · Home <Mac>");
        assert_eq!(english.embed.fields[1].name, "Device");

        let telegram_plain = build_telegram_test_message("zh-CN");
        assert!(telegram_plain.html.ends_with("<i>触发: 测试</i>"));
        let telegram = build_telegram_test_message_with_device_name("zh-CN", Some(" Home <Mac> & Co "));
        assert!(telegram
            .html
            .ends_with("<i>触发: 测试 · Home &lt;Mac&gt; &amp; Co</i>"));
        assert!(!telegram.html.contains("Home <Mac>"));
        let telegram_en = build_telegram_test_message_with_device_name("en", Some("Home Mac"));
        assert!(telegram_en.html.ends_with("<i>Trigger: Test · Home Mac</i>"));
    }

    #[test]
    fn test_notification_delivery_passes_device_name_to_providers() {
        let discord_server = MockServer::start(vec![(200, "{}".to_owned())]);
        let discord = bot_channel("bot-secret", "555");
        send_test_notification_with_api_and_device_name(
            &discord,
            "",
            "en",
            &format!("{}/api/v10", discord_server.url()),
            Some("Office MacBook"),
        )
        .expect("device-named discord test succeeds");
        let body: Value = serde_json::from_str(&discord_server.next().body).unwrap();
        let embed = &body["embeds"][0];
        assert_eq!(embed["footer"]["text"], "Cadence · Office MacBook");
        assert_eq!(embed["fields"][1]["name"], "Device");
        assert_eq!(embed["fields"][1]["value"], "Office MacBook");

        let telegram_server = MockServer::start(vec![(200, json!({"ok": true}).to_string())]);
        let telegram = telegram_channel("123:ABC", "@my_channel", "");
        send_test_notification_with_api_and_device_name(
            &telegram,
            "",
            "en",
            telegram_server.url(),
            Some("Office & Co"),
        )
        .expect("device-named telegram test succeeds");
        let body: Value = serde_json::from_str(&telegram_server.next().body).unwrap();
        let text = body["text"].as_str().unwrap();
        assert!(text.ends_with("<i>Trigger: Test · Office &amp; Co</i>"));
    }

    #[test]
    fn upload_report_html_posts_json_with_relay_key_and_returns_url() {
        let server = MockServer::start(vec![(
            200,
            json!({"url": "https://cadence.krabs.wang/reports/abc/task/20260101-000000-deadbeef.html"})
                .to_string(),
        )]);
        let mut payload = report_payload();
        payload.task_id = "task-42".to_owned();
        payload.run_id = "run-7".to_owned();
        payload.device_id = Some("abc123def456".to_owned());
        payload.device_name = Some("Home Mac".to_owned());
        let url = upload_report_html(
            &format!("{}/", server.url()),
            Some("  relay-secret  "),
            &payload,
            "<!DOCTYPE html><p>report</p>",
        )
        .expect("upload succeeds");
        assert_eq!(
            url,
            "https://cadence.krabs.wang/reports/abc/task/20260101-000000-deadbeef.html"
        );

        let request = server.next();
        assert_eq!(request.method, "POST");
        assert_eq!(request.url, "/reports");
        assert_eq!(request.header("x-cadence-relay-key"), Some("relay-secret"));
        let content_type = request.header("content-type").unwrap_or("");
        assert!(content_type.starts_with("application/json"));
        let body: Value = serde_json::from_str(&request.body).expect("valid JSON body");
        assert_eq!(body["device_id"], "abc123def456");
        assert_eq!(body["device_name"], "Home Mac");
        assert_eq!(body["task_id"], "task-42");
        assert_eq!(body["run_id"], "run-7");
        assert_eq!(body["content_type"], "text/html; charset=utf-8");
        assert_eq!(body["content"], "<!DOCTYPE html><p>report</p>");
        assert!(body["timestamp"].is_number());
    }

    #[test]
    fn upload_report_html_omits_blank_key_and_rejects_bad_responses() {
        let server = MockServer::start(vec![(200, json!({"url": "http://example.com/x"}).to_string())]);
        let mut payload = report_payload();
        payload.task_id = "task-1".to_owned();
        payload.device_id = Some("dev".to_owned());
        let error = upload_report_html(&server.url(), Some("   "), &payload, "<p>x</p>")
            .expect_err("non-https response url is rejected");
        assert!(error.contains("invalid url"), "unexpected error: {error}");
        let request = server.next();
        assert_eq!(request.header("x-cadence-relay-key"), None);

        let status_server = MockServer::start(vec![(500, "{}".to_owned())]);
        assert!(upload_report_html(&status_server.url(), None, &payload, "<p>x</p>").is_err());
    }

    #[test]
    fn telegram_and_discord_cards_include_hosted_report_links() {
        let mut payload = report_payload();
        payload.report_url = Some("https://cadence.krabs.wang/reports/a/b/c.html?x=1&y=2".to_owned());
        let telegram = build_telegram_run_message(&payload);
        assert!(telegram.html.ends_with(
            "<a href=\"https://cadence.krabs.wang/reports/a/b/c.html?x=1&amp;y=2\">View full report</a>"
        ));
        assert!(telegram.html.chars().count() <= CARD_MAX_CHARS);

        let embed = build_run_embed(&payload);
        assert!(embed.description.ends_with(
            "[View full report](https://cadence.krabs.wang/reports/a/b/c.html?x=1&y=2)"
        ));

        payload.locale = "zh-CN".to_owned();
        payload.report_url = Some("https://cadence.krabs.wang/reports/a/b/\"onmouseover.html".to_owned());
        let telegram = build_telegram_run_message(&payload);
        assert!(telegram.html.contains(">查看完整报告</a>"));
        assert!(telegram.html.contains("&quot;onmouseover"));
        assert!(!telegram.html.contains("\"onmouseover"));
        assert!(build_run_embed(&payload)
            .description
            .contains("[查看完整报告]("));

        // A very long summary still leaves room for the report link.
        payload.locale = "en".to_owned();
        payload.result_type = Some("markdown".to_owned());
        payload.result_payload = Some("长".repeat(5_000));
        payload.summary_line = None;
        payload.device_name = Some("环".repeat(64));
        let bounded = build_telegram_run_message(&payload);
        assert!(bounded.html.chars().count() <= CARD_MAX_CHARS);
        assert!(bounded.html.ends_with("</a>"));
    }

}
