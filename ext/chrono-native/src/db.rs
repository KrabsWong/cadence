//! SQLite persistence for Cadence.
//!
//! Opening a [`Db`] creates the schema (or migrates an older one), enables
//! foreign keys, and turns any run left `running` by a previous process into
//! `interrupted` so the UI never shows a task stuck in progress.
//!
//! The database lives at `CHRONO_DB_PATH` when that environment variable is
//! set, and otherwise at `~/.local/share/chrono/chrono.db`. Parent
//! directories are created on demand.

use std::ffi::OsStr;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// The schema version written to `PRAGMA user_version`.
pub const SCHEMA_VERSION: i64 = 5;

/// The maximum number of sequential steps a task may decompose into.
pub const MAX_TASK_STEPS: usize = 4;

/// One sequential stage of a multi-step task.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TaskStep {
    /// A short, plain-language name for this stage.
    pub title: String,
    /// The self-contained instruction for this stage.
    pub instruction: String,
}

/// Trims and normalizes task steps: drops empty instructions, caps at
/// [`MAX_TASK_STEPS`], fills missing titles, and collapses a single remaining
/// step to an empty list so simple tasks always stay `steps: []`.
pub fn normalize_task_steps(steps: &[TaskStep]) -> Vec<TaskStep> {
    let mut normalized = Vec::new();
    for step in steps {
        let instruction = step.instruction.trim();
        if instruction.is_empty() {
            continue;
        }
        let title = step.title.trim();
        normalized.push(TaskStep {
            title: if title.is_empty() {
                format!("Step {}", normalized.len() + 1)
            } else {
                title.to_owned()
            },
            instruction: instruction.to_owned(),
        });
        if normalized.len() >= MAX_TASK_STEPS {
            break;
        }
    }
    if normalized.len() <= 1 {
        Vec::new()
    } else {
        normalized
    }
}

/// The notification channel kinds Cadence supports today.
pub const SUPPORTED_NOTIFICATION_KINDS: &[&str] =
    &["discord_webhook", "discord_bot", "telegram_bot"];

/// Whether `kind` names a notification provider Cadence can deliver through.
pub fn is_supported_notification_kind(kind: &str) -> bool {
    SUPPORTED_NOTIFICATION_KINDS.contains(&kind)
}

/// One task-to-channel binding: where a run's result is sent and when.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TaskNotificationBinding {
    /// The notification channel's id.
    pub channel_id: String,
    /// `always`, `success`, or `failed`.
    pub trigger_on: String,
    /// An optional per-task target override (a thread id for Discord
    /// webhooks, a channel id for Discord bots).
    pub target_override: String,
}

/// The config fields a channel create/update accepts. The same shape is
/// nested under `config` or written at the top level of the input object.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NotificationChannelConfigInput {
    /// Discord webhook URL (write-only; an empty value keeps the stored one).
    pub webhook_url: Option<String>,
    /// Optional default Discord thread id.
    pub thread_id: Option<String>,
    /// Discord bot token (write-only; an empty value keeps the stored one).
    pub bot_token: Option<String>,
    /// Optional default Discord channel id.
    pub default_channel_id: Option<String>,
    /// Optional default Telegram chat id (signed integer or `@username`).
    pub default_chat_id: Option<String>,
}

/// The create/update input for a notification channel.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NotificationChannelInput {
    /// A human-readable channel name.
    pub name: String,
    /// `discord_webhook`, `discord_bot`, or `telegram_bot`.
    pub kind: String,
    /// Whether deliveries are enabled; defaults to true on create.
    pub enabled: Option<bool>,
    /// The provider config, nested as the UI sends it.
    pub config: Option<NotificationChannelConfigInput>,
    /// The same config fields accepted flat for convenience.
    #[serde(flatten)]
    pub flat: NotificationChannelConfigInput,
}

impl NotificationChannelInput {
    /// The effective config, preferring the nested `config` object.
    pub fn effective_config(&self) -> NotificationChannelConfigInput {
        let nested = self.config.clone().unwrap_or_default();
        NotificationChannelConfigInput {
            webhook_url: nested.webhook_url.or_else(|| self.flat.webhook_url.clone()),
            thread_id: nested.thread_id.or_else(|| self.flat.thread_id.clone()),
            bot_token: nested.bot_token.or_else(|| self.flat.bot_token.clone()),
            default_channel_id: nested
                .default_channel_id
                .or_else(|| self.flat.default_channel_id.clone()),
            default_chat_id: nested
                .default_chat_id
                .or_else(|| self.flat.default_chat_id.clone()),
        }
    }
}

/// A notification channel as the UI reads it. Raw secrets are loaded for the
/// delivery engine but never serialized back to the UI; a masked preview and
/// a `hasSecret` flag take their place.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NotificationChannel {
    /// The channel's id.
    pub id: String,
    /// A human-readable name.
    pub name: String,
    /// `discord_webhook`, `discord_bot`, or `telegram_bot`.
    pub kind: String,
    /// Whether deliveries are enabled.
    pub enabled: bool,
    /// Optional default Discord thread id (webhook kind) or Telegram topic id.
    #[serde(default)]
    pub thread_id: String,
    /// Optional default Discord channel id (Discord bot kind).
    #[serde(default)]
    pub default_channel_id: String,
    /// Optional default Telegram chat id (Telegram bot kind).
    #[serde(default)]
    pub default_chat_id: String,
    /// The raw webhook URL, kept out of serialized UI payloads.
    #[serde(skip_serializing, default)]
    pub webhook_url: String,
    /// The raw bot token, kept out of serialized UI payloads.
    #[serde(skip_serializing, default)]
    pub bot_token: String,
    /// Whether a secret is stored for this channel.
    pub has_secret: bool,
    /// A safe masked hint showing only the end of the stored secret.
    pub secret_preview: String,
    /// When it was created, in epoch milliseconds.
    pub created_at: i64,
    /// When it was last changed, in epoch milliseconds.
    pub updated_at: i64,
}

/// The stored `config_json` shape, tolerant of missing fields.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct StoredChannelConfig {
    webhook_url: String,
    thread_id: String,
    bot_token: String,
    default_channel_id: String,
    default_chat_id: String,
}

/// One recorded step execution of a task run.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskRunStep {
    /// The step row's id.
    pub id: String,
    /// The run it belongs to.
    pub run_id: String,
    /// Zero-based position in the task's step list.
    pub step_index: i64,
    /// The step's short title.
    pub title: String,
    /// `running`, `success`, `failed`, or `interrupted`.
    pub status: String,
    /// When the step started, in epoch milliseconds.
    pub started_at: i64,
    /// When the step finished, in epoch milliseconds.
    pub finished_at: Option<i64>,
    /// How long it took, in milliseconds.
    pub duration_ms: Option<i64>,
    /// The step's output text or failure message.
    pub output_text: Option<String>,
}

/// The port the local webhook trigger service listens on by default.
pub const DEFAULT_WEBHOOK_PORT: u16 = 19820;

/// The local trigger URL of a task's webhook token.
pub fn webhook_url(port: u16, token: &str) -> String {
    format!("http://127.0.0.1:{port}/trigger/{token}")
}

/// Milliseconds since the Unix epoch.
pub fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

/// Where the database lives: `CHRONO_DB_PATH` when set and non-empty,
/// otherwise `~/.local/share/chrono/chrono.db`.
pub fn db_path() -> PathBuf {
    let home = std::env::var_os("HOME").map(PathBuf::from);
    db_path_from(
        std::env::var_os("CHRONO_DB_PATH").as_deref(),
        home.as_deref(),
    )
}

/// [`db_path`] with its inputs injected, so it can be tested without
/// touching the process environment.
pub fn db_path_from(env_path: Option<&OsStr>, home: Option<&Path>) -> PathBuf {
    if let Some(path) = env_path {
        if !path.is_empty() {
            return PathBuf::from(path);
        }
    }
    match home {
        Some(home) => home
            .join(".local")
            .join("share")
            .join("chrono")
            .join("chrono.db"),
        None => PathBuf::from("chrono.db"),
    }
}

/// What can go wrong in the persistence layer.
#[derive(Debug)]
pub enum DbError {
    /// SQLite reported an error.
    Sqlite(rusqlite::Error),
    /// A JSON value could not be decoded.
    Json(serde_json::Error),
    /// The database file or its directory could not be prepared.
    Io(std::io::Error),
    /// The caller passed a value Cadence does not accept.
    Invalid(String),
}

impl std::fmt::Display for DbError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            DbError::Sqlite(error) => write!(f, "database error: {error}"),
            DbError::Json(error) => write!(f, "invalid JSON: {error}"),
            DbError::Io(error) => write!(f, "file error: {error}"),
            DbError::Invalid(message) => f.write_str(message),
        }
    }
}

impl std::error::Error for DbError {}

impl From<rusqlite::Error> for DbError {
    fn from(error: rusqlite::Error) -> Self {
        DbError::Sqlite(error)
    }
}

impl From<serde_json::Error> for DbError {
    fn from(error: serde_json::Error) -> Self {
        DbError::Json(error)
    }
}

impl From<std::io::Error> for DbError {
    fn from(error: std::io::Error) -> Self {
        DbError::Io(error)
    }
}

/// The `settings` row keys, one per setting.
pub mod setting_key {
    pub const LOCALE: &str = "locale";
    pub const THEME: &str = "theme";
    pub const OPENCODE_MODEL: &str = "opencode_model";
    pub const BROWSER_BOOST_ENABLED: &str = "browser_boost_enabled";
    pub const HIDE_ON_CLOSE: &str = "hide_on_close";
    pub const WEBHOOK_GLOBAL_ENABLED: &str = "webhook_global_enabled";
    pub const WEBHOOK_PORT: &str = "webhook_port";
    pub const AUTO_DOWNLOAD_UPDATES: &str = "auto_download_updates";
    pub const INSTALL_UPDATES_ON_QUIT: &str = "install_updates_on_quit";
    pub const NOTIFICATION_RELAY_URL: &str = "notification_relay_url";
    pub const NOTIFICATION_RELAY_KEY: &str = "notification_relay_key";
    pub const REPORT_BASE_URL: &str = "report_base_url";
    pub const DEVICE_ID: &str = "device_id";
    pub const DEVICE_NAME: &str = "device_name";
}

const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS tasks (
    id                  TEXT PRIMARY KEY,
    title               TEXT NOT NULL,
    user_input          TEXT NOT NULL DEFAULT '',
    task_prompt         TEXT NOT NULL DEFAULT '',
    what_it_does        TEXT NOT NULL DEFAULT '',
    expected_result     TEXT NOT NULL DEFAULT '',
    cron_expr           TEXT NOT NULL,
    schedule_human_zh   TEXT NOT NULL DEFAULT '',
    schedule_human_en   TEXT NOT NULL DEFAULT '',
    output_mode         TEXT NOT NULL DEFAULT 'table',
    icon_type           TEXT NOT NULL DEFAULT 'amber',
    icon                TEXT,
    enabled             INTEGER NOT NULL DEFAULT 1,
    webhook_enabled     INTEGER NOT NULL DEFAULT 0,
    webhook_token       TEXT NOT NULL UNIQUE,
    last_fired_minute   TEXT,
    created_at          INTEGER NOT NULL,
    updated_at          INTEGER NOT NULL,
    steps_json          TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE IF NOT EXISTS task_runs (
    id              TEXT PRIMARY KEY,
    task_id         TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    trigger_type    TEXT NOT NULL,
    status          TEXT NOT NULL,
    started_at      INTEGER NOT NULL,
    finished_at     INTEGER,
    duration_ms     INTEGER,
    result_type     TEXT,
    result_payload  TEXT,
    summary_line    TEXT
);

CREATE INDEX IF NOT EXISTS idx_task_runs_task_time
    ON task_runs(task_id, started_at DESC);

CREATE TABLE IF NOT EXISTS task_run_steps (
    id              TEXT PRIMARY KEY,
    run_id          TEXT NOT NULL REFERENCES task_runs(id) ON DELETE CASCADE,
    step_index      INTEGER NOT NULL,
    title           TEXT NOT NULL,
    status          TEXT NOT NULL,
    started_at      INTEGER NOT NULL,
    finished_at     INTEGER,
    duration_ms     INTEGER,
    output_text     TEXT
);

CREATE INDEX IF NOT EXISTS idx_task_run_steps_run_idx
    ON task_run_steps(run_id, step_index ASC);

CREATE TABLE IF NOT EXISTS settings (
    key    TEXT PRIMARY KEY,
    value  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notification_channels (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    kind        TEXT NOT NULL,
    enabled     INTEGER NOT NULL DEFAULT 1,
    config_json TEXT NOT NULL DEFAULT '{}',
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS task_notifications (
    task_id         TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    channel_id      TEXT NOT NULL REFERENCES notification_channels(id) ON DELETE CASCADE,
    trigger_on      TEXT NOT NULL DEFAULT 'always',
    target_override TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (task_id, channel_id)
);
"#;

/// The settings Cadence persists.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    /// The UI language: `zh-CN` or `en`.
    pub locale: String,
    /// `system`, `light`, or `dark`.
    pub theme: String,
    /// The OpenCode model tasks run on.
    pub opencode_model: String,
    /// Whether Ego Lite instructions are added to runs when available.
    pub browser_boost_enabled: bool,
    /// Whether closing the window keeps Cadence in the menu bar.
    pub hide_on_close: bool,
    /// Whether the local trigger service accepts requests at all.
    pub webhook_global_enabled: bool,
    /// The port the local trigger service listens on.
    pub webhook_port: u16,
    /// Whether a found update downloads automatically in the background.
    pub auto_download_updates: bool,
    /// Whether a downloaded update installs when Cadence quits.
    pub install_updates_on_quit: bool,
    /// Optional base URL for the notification relay; empty disables relaying.
    pub notification_relay_url: String,
    /// Optional shared key sent to the notification relay.
    pub notification_relay_key: String,
    /// Optional base URL for hosted HTML reports; empty disables report hosting.
    pub report_base_url: String,
    /// Stable ASCII id identifying this device in hosted report paths.
    #[serde(skip_serializing)]
    pub device_id: String,
    /// Display name for this machine, included in notification cards.
    pub device_name: String,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            locale: "zh-CN".to_owned(),
            theme: "dark".to_owned(),
            opencode_model: "opencode-go/deepseek-v4.1-flash".to_owned(),
            browser_boost_enabled: true,
            hide_on_close: true,
            webhook_global_enabled: true,
            webhook_port: DEFAULT_WEBHOOK_PORT,
            auto_download_updates: true,
            install_updates_on_quit: true,
            notification_relay_url: String::new(),
            notification_relay_key: String::new(),
            report_base_url: String::new(),
            device_id: String::new(),
            device_name: crate::env::default_device_name(),
        }
    }
}

/// A partial [`Settings`]: only the fields present are written.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SettingsPatch {
    /// The UI language.
    pub locale: Option<String>,
    /// `system`, `light`, or `dark`.
    pub theme: Option<String>,
    /// The OpenCode model tasks run on.
    pub opencode_model: Option<String>,
    /// Whether Ego Lite instructions are added.
    pub browser_boost_enabled: Option<bool>,
    /// Whether closing the window keeps Cadence in the menu bar.
    pub hide_on_close: Option<bool>,
    /// Whether the local trigger service accepts requests.
    pub webhook_global_enabled: Option<bool>,
    /// The local trigger service port.
    pub webhook_port: Option<u16>,
    /// Whether a found update downloads automatically.
    pub auto_download_updates: Option<bool>,
    /// Whether a downloaded update installs when Cadence quits.
    pub install_updates_on_quit: Option<bool>,
    /// Optional base URL for the notification relay; empty disables relaying.
    pub notification_relay_url: Option<String>,
    /// Optional shared key sent to the notification relay.
    pub notification_relay_key: Option<String>,
    /// Optional base URL for hosted HTML reports.
    pub report_base_url: Option<String>,
    /// Display name for this machine, included in notification cards.
    pub device_name: Option<String>,
}

/// A task, as the UI lists it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskItem {
    /// The task's id.
    pub id: String,
    /// What the task is called.
    pub title: String,
    /// What the user asked for, in their own words.
    pub user_input: String,
    /// The instruction handed to OpenCode: the polished plan when the task
    /// has one, otherwise the user's own wording.
    pub task_prompt: String,
    /// The user's original document — what the task does, in their own words.
    /// It is never rewritten by the assistant. Older rows read back as an
    /// empty string.
    #[serde(default)]
    pub what_it_does: String,
    /// The polished, execution-ready plan the assistant derived from
    /// [`TaskItem::what_it_does`]. Older rows read back as an empty string.
    #[serde(default)]
    pub expected_result: String,
    /// The 5-field Crontab expression (never shown to the user).
    pub cron_expr: String,
    /// The schedule in Chinese, e.g. `每天 上午 10:00`.
    pub schedule_human_zh: String,
    /// The schedule in English, e.g. `Daily at 10:00`.
    pub schedule_human_en: String,
    /// `table`, `report`, or `summary`.
    pub output_mode: String,
    /// `amber`, `sage`, or `slate`.
    pub icon_type: String,
    /// Optional colorful task icon id selected by the user.
    #[serde(default)]
    pub icon: Option<String>,
    /// Whether the scheduler fires it.
    pub enabled: bool,
    /// Whether its webhook trigger is on.
    pub webhook_enabled: bool,
    /// The token its trigger URL carries.
    pub webhook_token: String,
    /// The full trigger URL, filled in once the port is known.
    pub webhook_url: String,
    /// The local minute (`YYYY-MM-DD HH:MM`) it last fired in.
    pub last_fired_minute: Option<String>,
    /// The status of its latest run, if it ever ran.
    pub last_status: Option<String>,
    /// When its latest run started, if it ever ran.
    pub last_run_at: Option<i64>,
    /// Upcoming scheduled trigger timestamps (epoch milliseconds).
    #[serde(default)]
    pub next_runs: Vec<i64>,
    /// Sequential execution steps; empty for simple single-step tasks.
    #[serde(default)]
    pub steps: Vec<TaskStep>,
    /// Notification channels bound to this task's completed runs.
    #[serde(default)]
    pub notifications: Vec<TaskNotificationBinding>,
    /// When it was created, in epoch milliseconds.
    pub created_at: i64,
    /// When it was last changed, in epoch milliseconds.
    pub updated_at: i64,
}

/// The draft of a new task, as `parse_intent`/`refine_intent` return it and
/// the confirmation card edits it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TaskDraft {
    /// What the task is called.
    pub title: String,
    /// The 5-field Crontab expression.
    #[serde(alias = "cron_expr")]
    pub cron_expr: String,
    /// The schedule in Chinese.
    #[serde(alias = "schedule_human_zh")]
    pub schedule_human_zh: String,
    /// The schedule in English.
    #[serde(alias = "schedule_human_en")]
    pub schedule_human_en: String,
    /// The instruction handed to OpenCode.
    #[serde(alias = "task_prompt")]
    pub task_prompt: String,
    /// `table`, `report`, or `summary`.
    #[serde(alias = "output_mode")]
    pub output_mode: String,
    /// `amber`, `sage`, or `slate`.
    #[serde(alias = "icon_type")]
    pub icon_type: String,
    /// Optional colorful task icon id selected by the user.
    #[serde(default)]
    pub icon: Option<String>,
    /// The user's original document, kept verbatim: their own words for what
    /// the task does. The assistant never rewrites it.
    #[serde(alias = "summary_human")]
    pub summary_human: String,
    /// The polished, execution-ready plan derived from
    /// [`TaskDraft::summary_human`]. It becomes the task's instruction.
    #[serde(default, alias = "expected_result")]
    pub expected_result: String,
    /// Sequential execution steps; empty for simple single-step tasks.
    #[serde(default)]
    pub steps: Vec<TaskStep>,
}

/// One execution of a task, as a history row shows it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskRunSummary {
    /// The run's id.
    pub id: String,
    /// The task it belongs to.
    pub task_id: String,
    /// `schedule`, `manual`, or `webhook`.
    pub trigger_type: String,
    /// `running`, `success`, `failed`, or `interrupted`.
    pub status: String,
    /// When it started, in epoch milliseconds.
    pub started_at: i64,
    /// When it finished, in epoch milliseconds.
    pub finished_at: Option<i64>,
    /// How long it took, in milliseconds.
    pub duration_ms: Option<i64>,
    /// `table`, `report`, `markdown`, or `error`.
    pub result_type: Option<String>,
    /// The one-line result shown in the history list.
    pub summary_line: Option<String>,
}

/// One execution with everything it produced.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskRunDetail {
    /// The run's id.
    pub id: String,
    /// The task it belongs to.
    pub task_id: String,
    /// The task's title, for the detail header.
    pub task_title: String,
    /// `schedule`, `manual`, or `webhook`.
    pub trigger_type: String,
    /// `running`, `success`, `failed`, or `interrupted`.
    pub status: String,
    /// When it started, in epoch milliseconds.
    pub started_at: i64,
    /// When it finished, in epoch milliseconds.
    pub finished_at: Option<i64>,
    /// How long it took, in milliseconds.
    pub duration_ms: Option<i64>,
    /// `table`, `report`, `markdown`, or `error`.
    pub result_type: Option<String>,
    /// The one-line result shown in the history list.
    pub summary_line: Option<String>,
    /// The full result: a JSON document (`table`/`report`) or plain text.
    pub result_payload: Option<String>,
    /// The step executions of a multi-step run, in order.
    #[serde(default)]
    pub steps: Vec<TaskRunStep>,
}

/// A page of a task's history.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskRunPage {
    /// How many runs match the filter, across all pages.
    pub total: i64,
    /// The runs on this page, newest first.
    pub runs: Vec<TaskRunSummary>,
}

/// A handle to the Cadence database.
pub struct Db {
    conn: Connection,
    path: PathBuf,
}

impl Db {
    /// Opens (creating if needed) the database at `path`, migrating it and
    /// recovering runs left `running` by a previous process.
    pub fn open(path: impl AsRef<Path>) -> Result<Self, DbError> {
        let path = path.as_ref().to_path_buf();
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent)?;
            }
        }
        let conn = Connection::open(&path)?;
        let db = Db::from_connection(conn, path)?;
        Ok(db)
    }

    /// Opens the database at [`db_path`].
    pub fn open_default() -> Result<Self, DbError> {
        Db::open(db_path())
    }

    fn from_connection(conn: Connection, path: PathBuf) -> Result<Self, DbError> {
        conn.busy_timeout(Duration::from_secs(5))?;
        conn.pragma_update(None, "foreign_keys", true)?;
        migrate(&conn)?;
        let db = Db { conn, path };
        db.recover_interrupted_runs()?;
        Ok(db)
    }

    /// Where this database lives.
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// The underlying connection.
    // The tests inspect the schema with it; runtime code goes through the
    // methods above.
    #[allow(dead_code)]
    pub fn connection(&self) -> &Connection {
        &self.conn
    }

    /// Marks runs a previous process left `running` as `interrupted`.
    /// Returns how many runs were recovered.
    pub fn recover_interrupted_runs(&self) -> Result<usize, DbError> {
        let now = now_ms();
        let changed = self.conn.execute(
            "UPDATE task_runs
                SET status = 'interrupted',
                    finished_at = COALESCE(finished_at, ?1),
                    duration_ms = COALESCE(duration_ms, ?1 - started_at),
                    summary_line = COALESCE(summary_line, '应用提前关闭，任务未完成')
              WHERE status = 'running'",
            params![now],
        )?;
        self.conn.execute(
            "UPDATE task_run_steps
                SET status = 'interrupted',
                    finished_at = COALESCE(finished_at, ?1),
                    duration_ms = COALESCE(duration_ms, ?1 - started_at)
              WHERE status = 'running'",
            params![now],
        )?;
        Ok(changed)
    }

    // ---- settings ---------------------------------------------------------

    /// Every setting, with defaults for keys never written.
    pub fn get_settings(&self) -> Result<Settings, DbError> {
        let mut settings = Settings::default();
        let mut stmt = self.conn.prepare("SELECT key, value FROM settings")?;
        let rows = stmt.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        for row in rows {
            let (key, value) = row?;
            apply_setting(&mut settings, &key, &value);
        }
        Ok(settings)
    }

    /// Writes the fields `patch` carries, leaving the rest untouched, and
    /// returns the settings as they now stand.
    pub fn update_settings(&self, patch: &SettingsPatch) -> Result<Settings, DbError> {
        if let Some(locale) = &patch.locale {
            if locale != "zh-CN" && locale != "en" {
                return Err(DbError::Invalid(format!("unsupported locale: {locale}")));
            }
        }
        if let Some(theme) = &patch.theme {
            if !matches!(theme.as_str(), "system" | "light" | "dark") {
                return Err(DbError::Invalid(format!("unsupported theme: {theme}")));
            }
        }
        if let Some(port) = patch.webhook_port {
            if port == 0 {
                return Err(DbError::Invalid("webhook port must not be 0".to_owned()));
            }
        }
        if let Some(url) = &patch.notification_relay_url {
            let url = url.trim();
            if !url.is_empty() && !is_valid_notification_relay_url(url) {
                return Err(DbError::Invalid(format!(
                    "notification relay URL must start with https://: {url}"
                )));
            }
        }
        if let Some(url) = &patch.report_base_url {
            let url = url.trim();
            if !url.is_empty() && !is_valid_report_base_url(url) {
                return Err(DbError::Invalid(format!(
                    "report base URL must start with https://: {url}"
                )));
            }
        }

        let write = |key: &str, value: String| -> Result<(), DbError> {
            self.conn.execute(
                "INSERT INTO settings (key, value) VALUES (?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![key, value],
            )?;
            Ok(())
        };

        if let Some(value) = &patch.locale {
            write(setting_key::LOCALE, value.clone())?;
        }
        if let Some(value) = &patch.theme {
            write(setting_key::THEME, value.clone())?;
        }
        if let Some(value) = &patch.opencode_model {
            write(setting_key::OPENCODE_MODEL, value.clone())?;
        }
        if let Some(value) = patch.browser_boost_enabled {
            write(setting_key::BROWSER_BOOST_ENABLED, value.to_string())?;
        }
        if let Some(value) = patch.hide_on_close {
            write(setting_key::HIDE_ON_CLOSE, value.to_string())?;
        }
        if let Some(value) = patch.webhook_global_enabled {
            write(setting_key::WEBHOOK_GLOBAL_ENABLED, value.to_string())?;
        }
        if let Some(value) = patch.webhook_port {
            write(setting_key::WEBHOOK_PORT, value.to_string())?;
        }
        if let Some(value) = patch.auto_download_updates {
            write(setting_key::AUTO_DOWNLOAD_UPDATES, value.to_string())?;
        }
        if let Some(value) = patch.install_updates_on_quit {
            write(setting_key::INSTALL_UPDATES_ON_QUIT, value.to_string())?;
        }
        if let Some(value) = &patch.notification_relay_url {
            write(setting_key::NOTIFICATION_RELAY_URL, value.trim().to_owned())?;
        }
        if let Some(value) = &patch.notification_relay_key {
            write(setting_key::NOTIFICATION_RELAY_KEY, value.trim().to_owned())?;
        }
        if let Some(value) = &patch.report_base_url {
            write(setting_key::REPORT_BASE_URL, value.trim().to_owned())?;
        }
        if let Some(value) = &patch.device_name {
            write(
                setting_key::DEVICE_NAME,
                crate::env::normalize_device_name(value),
            )?;
        }

        self.get_settings()
    }

    /// Returns this device's stable ASCII id, generating and storing one on
    /// first use. An existing non-empty id is never rewritten.
    pub fn ensure_device_id(&self) -> Result<String, DbError> {
        let existing: Option<String> = self
            .conn
            .query_row(
                "SELECT value FROM settings WHERE key = ?1",
                params![setting_key::DEVICE_ID],
                |row| row.get(0),
            )
            .optional()?;
        if let Some(value) = existing {
            let trimmed = value.trim();
            if !trimmed.is_empty() {
                return Ok(trimmed.to_owned());
            }
        }
        let generated = uuid::Uuid::new_v4().simple().to_string();
        let generated = generated.chars().take(12).collect::<String>();
        self.conn.execute(
            "INSERT INTO settings (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value
              WHERE trim(settings.value) = ''",
            params![setting_key::DEVICE_ID, generated],
        )?;
        let stored: String = self.conn.query_row(
            "SELECT value FROM settings WHERE key = ?1",
            params![setting_key::DEVICE_ID],
            |row| row.get(0),
        )?;
        Ok(stored.trim().to_owned())
    }

    // ---- tasks ------------------------------------------------------------

    /// Every task, newest first, with the status of its latest run.
    pub fn list_tasks(&self) -> Result<Vec<TaskItem>, DbError> {
        let mut stmt = self.conn.prepare(
            "SELECT t.id, t.title, t.user_input, t.task_prompt,
                    t.what_it_does, t.expected_result, t.cron_expr,
                    t.schedule_human_zh, t.schedule_human_en, t.output_mode,
                    t.icon_type, t.icon, t.enabled, t.webhook_enabled, t.webhook_token,
                    t.last_fired_minute, t.created_at, t.updated_at, t.steps_json,
                    (SELECT r.status FROM task_runs r
                      WHERE r.task_id = t.id
                      ORDER BY r.started_at DESC, r.rowid DESC LIMIT 1),
                    (SELECT r.started_at FROM task_runs r
                      WHERE r.task_id = t.id
                      ORDER BY r.started_at DESC, r.rowid DESC LIMIT 1)
               FROM tasks t
              ORDER BY t.created_at DESC, t.rowid DESC",
        )?;
        let rows = stmt.query_map([], task_with_last_run_from_row)?;
        let mut tasks = Vec::new();
        for row in rows {
            let mut task = row?;
            task.notifications = self.get_task_notifications(&task.id)?;
            tasks.push(task);
        }
        Ok(tasks)
    }

    /// One task, if it exists.
    pub fn get_task(&self, task_id: &str) -> Result<Option<TaskItem>, DbError> {
        let mut task = self
            .conn
            .query_row(
                "SELECT id, title, user_input, task_prompt,
                        what_it_does, expected_result, cron_expr,
                        schedule_human_zh, schedule_human_en, output_mode,
                        icon_type, icon, enabled, webhook_enabled, webhook_token,
                        last_fired_minute, created_at, updated_at, steps_json
                   FROM tasks WHERE id = ?1",
                params![task_id],
                task_from_row,
            )
            .optional()?;
        if let Some(task) = task.as_mut() {
            task.notifications = self.get_task_notifications(&task.id)?;
        }
        Ok(task)
    }

    // ---- notification channels -------------------------------------------

    /// Every notification channel, in creation order. Secrets are loaded for
    /// the delivery engine but omitted from the serialized reply.
    pub fn list_notification_channels(&self) -> Result<Vec<NotificationChannel>, DbError> {
        let mut stmt = self.conn.prepare(
            "SELECT id, name, kind, enabled, config_json, created_at, updated_at
               FROM notification_channels
              ORDER BY created_at ASC, rowid ASC",
        )?;
        let rows = stmt.query_map([], notification_channel_from_row)?;
        let mut channels = Vec::new();
        for row in rows {
            channels.push(row?);
        }
        Ok(channels)
    }

    /// One notification channel, if it exists.
    pub fn get_notification_channel(
        &self,
        channel_id: &str,
    ) -> Result<Option<NotificationChannel>, DbError> {
        let channel = self
            .conn
            .query_row(
                "SELECT id, name, kind, enabled, config_json, created_at, updated_at
                   FROM notification_channels WHERE id = ?1",
                params![channel_id],
                notification_channel_from_row,
            )
            .optional()?;
        Ok(channel)
    }

    /// Stores a new notification channel and returns it.
    pub fn create_notification_channel(
        &self,
        input: &NotificationChannelInput,
    ) -> Result<NotificationChannel, DbError> {
        let name = input.name.trim();
        let kind = input.kind.trim();
        let config = input.effective_config();
        let webhook_url = config.webhook_url.as_deref().unwrap_or("").trim();
        let thread_id = config.thread_id.as_deref().unwrap_or("").trim();
        let bot_token = config.bot_token.as_deref().unwrap_or("").trim();
        let default_channel_id = config
            .default_channel_id
            .as_deref()
            .unwrap_or("")
            .trim();
        let default_chat_id = config.default_chat_id.as_deref().unwrap_or("").trim();
        validate_channel_fields(
            name,
            kind,
            webhook_url,
            thread_id,
            bot_token,
            default_channel_id,
            default_chat_id,
        )?;

        let id = uuid::Uuid::new_v4().to_string();
        let now = now_ms();
        let enabled = input.enabled.unwrap_or(true);
        let config_json = stored_config_json(
            kind,
            webhook_url,
            thread_id,
            bot_token,
            default_channel_id,
            default_chat_id,
        )?;

        self.conn.execute(
            "INSERT INTO notification_channels (
                id, name, kind, enabled, config_json, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)",
            params![id, name, kind, enabled, config_json, now],
        )?;

        self.get_notification_channel(&id)?
            .ok_or_else(|| DbError::Invalid("the channel could not be read back".to_owned()))
    }

    /// Updates a channel in place. An empty or omitted secret keeps the
    /// stored one, so renaming or adjusting non-secret fields never requires
    /// re-entering the secret. Returns `None` when no such channel exists.
    pub fn update_notification_channel(
        &self,
        channel_id: &str,
        input: &NotificationChannelInput,
    ) -> Result<Option<NotificationChannel>, DbError> {
        let Some(existing) = self.get_notification_channel(channel_id)? else {
            return Ok(None);
        };

        let name = input.name.trim();
        let kind = input.kind.trim();
        if name.is_empty() {
            return Err(DbError::Invalid(
                "the notification channel needs a name".to_owned(),
            ));
        }
        if !is_supported_notification_kind(kind) {
            return Err(DbError::Invalid(format!(
                "unsupported notification channel kind: {kind}"
            )));
        }
        let config = input.effective_config();

        let provided_webhook = config.webhook_url.as_deref().unwrap_or("").trim();
        let webhook_url = if kind == "discord_webhook" {
            if !provided_webhook.is_empty() {
                provided_webhook.to_owned()
            } else if existing.kind == "discord_webhook" {
                existing.webhook_url.clone()
            } else {
                String::new()
            }
        } else {
            String::new()
        };

        let provided_token = config.bot_token.as_deref().unwrap_or("").trim();
        let bot_token = if kind == "discord_bot" || kind == "telegram_bot" {
            if !provided_token.is_empty() {
                provided_token.to_owned()
            } else if existing.kind == kind {
                existing.bot_token.clone()
            } else {
                String::new()
            }
        } else {
            String::new()
        };

        let thread_id = match config.thread_id.as_deref().map(str::trim) {
            Some(value) => value.to_owned(),
            None if existing.kind == kind
                && matches!(kind, "discord_webhook" | "telegram_bot") =>
            {
                existing.thread_id.clone()
            }
            None => String::new(),
        };
        let default_channel_id = if kind == "discord_bot" {
            match config.default_channel_id.as_deref().map(str::trim) {
                Some(value) => value.to_owned(),
                None if existing.kind == "discord_bot" => existing.default_channel_id.clone(),
                None => String::new(),
            }
        } else {
            String::new()
        };
        let default_chat_id = if kind == "telegram_bot" {
            match config.default_chat_id.as_deref().map(str::trim) {
                Some(value) => value.to_owned(),
                None if existing.kind == "telegram_bot" => existing.default_chat_id.clone(),
                None => String::new(),
            }
        } else {
            String::new()
        };

        validate_channel_fields(
            name,
            kind,
            &webhook_url,
            &thread_id,
            &bot_token,
            &default_channel_id,
            &default_chat_id,
        )?;

        let enabled = input.enabled.unwrap_or(existing.enabled);
        let config_json = stored_config_json(
            kind,
            &webhook_url,
            &thread_id,
            &bot_token,
            &default_channel_id,
            &default_chat_id,
        )?;
        self.conn.execute(
            "UPDATE notification_channels
                SET name = ?2, kind = ?3, enabled = ?4, config_json = ?5,
                    updated_at = ?6
              WHERE id = ?1",
            params![channel_id, name, kind, enabled, config_json, now_ms()],
        )?;
        self.get_notification_channel(channel_id)
    }

    /// Deletes a channel and every task binding to it. `false` when no such
    /// channel exists.
    pub fn delete_notification_channel(&self, channel_id: &str) -> Result<bool, DbError> {
        let changed = self.conn.execute(
            "DELETE FROM notification_channels WHERE id = ?1",
            params![channel_id],
        )?;
        Ok(changed > 0)
    }

    /// Replaces a task's notification bindings and returns them.
    pub fn set_task_notifications(
        &self,
        task_id: &str,
        bindings: &[TaskNotificationBinding],
    ) -> Result<Vec<TaskNotificationBinding>, DbError> {
        if self
            .conn
            .query_row(
                "SELECT 1 FROM tasks WHERE id = ?1",
                params![task_id],
                |row| row.get::<_, i64>(0),
            )
            .optional()?
            .is_none()
        {
            return Err(DbError::Invalid("no such task".to_owned()));
        }

        let mut normalized: Vec<TaskNotificationBinding> = Vec::new();
        for binding in bindings {
            let channel_id = binding.channel_id.trim();
            if channel_id.is_empty() {
                return Err(DbError::Invalid("channel id must not be empty".to_owned()));
            }
            let channel_kind = self
                .conn
                .query_row(
                    "SELECT kind FROM notification_channels WHERE id = ?1",
                    params![channel_id],
                    |row| row.get::<_, String>(0),
                )
                .optional()?;
            let Some(channel_kind) = channel_kind else {
                return Err(DbError::Invalid(format!(
                    "no such notification channel: {channel_id}"
                )));
            };
            let trigger_on = binding.trigger_on.trim();
            if !matches!(trigger_on, "always" | "success" | "failed") {
                return Err(DbError::Invalid(format!(
                    "unsupported notification trigger: {trigger_on}"
                )));
            }
            let target_override = binding.target_override.trim();
            if !target_override.is_empty() {
                match channel_kind.as_str() {
                    "telegram_bot" => {
                        if !is_valid_telegram_chat_id(target_override) {
                            return Err(DbError::Invalid(
                                "Telegram target override must be a numeric chat ID or an @username"
                                    .to_owned(),
                            ));
                        }
                    }
                    _ => {
                        if !is_ascii_digits(target_override) {
                            return Err(DbError::Invalid(
                                "target override must contain digits only".to_owned(),
                            ));
                        }
                    }
                }
            }
            let next = TaskNotificationBinding {
                channel_id: channel_id.to_owned(),
                trigger_on: trigger_on.to_owned(),
                target_override: target_override.to_owned(),
            };
            if let Some(existing) = normalized
                .iter_mut()
                .find(|item| item.channel_id == next.channel_id)
            {
                *existing = next;
            } else {
                normalized.push(next);
            }
        }

        self.conn.execute_batch("BEGIN;")?;
        let write = || -> Result<(), DbError> {
            self.conn.execute(
                "DELETE FROM task_notifications WHERE task_id = ?1",
                params![task_id],
            )?;
            for binding in &normalized {
                self.conn.execute(
                    "INSERT INTO task_notifications (
                        task_id, channel_id, trigger_on, target_override
                     ) VALUES (?1, ?2, ?3, ?4)",
                    params![
                        task_id,
                        binding.channel_id,
                        binding.trigger_on,
                        binding.target_override
                    ],
                )?;
            }
            Ok(())
        };
        match write() {
            Ok(()) => {
                self.conn.execute_batch("COMMIT;")?;
                Ok(normalized)
            }
            Err(error) => {
                let _ = self.conn.execute_batch("ROLLBACK;");
                Err(error)
            }
        }
    }

    /// A task's notification bindings, in the order they were saved.
    pub fn get_task_notifications(
        &self,
        task_id: &str,
    ) -> Result<Vec<TaskNotificationBinding>, DbError> {
        let mut stmt = self.conn.prepare(
            "SELECT channel_id, trigger_on, target_override
               FROM task_notifications
              WHERE task_id = ?1
              ORDER BY rowid ASC",
        )?;
        let rows = stmt.query_map(params![task_id], |row| {
            Ok(TaskNotificationBinding {
                channel_id: row.get(0)?,
                trigger_on: row.get(1)?,
                target_override: row.get(2)?,
            })
        })?;
        let mut bindings = Vec::new();
        for row in rows {
            bindings.push(row?);
        }
        Ok(bindings)
    }

    /// Stores a confirmed draft as a task and returns it.
    pub fn create_task(&self, draft: &TaskDraft, user_input: &str) -> Result<TaskItem, DbError> {
        let title = draft.title.trim();
        if title.is_empty() {
            return Err(DbError::Invalid("the task needs a name".to_owned()));
        }
        let cron_expr = draft.cron_expr.trim();
        if cron_expr.is_empty() {
            return Err(DbError::Invalid("the task needs a schedule".to_owned()));
        }

        let id = uuid::Uuid::new_v4().to_string();
        let token = new_webhook_token();
        let now = now_ms();
        let output_mode = default_if_empty(&draft.output_mode, "table");
        let icon_type = default_if_empty(&draft.icon_type, "amber");
        let icon = normalize_task_icon(&draft.icon);
        // The user's own document and the polished plan are stored apart, so
        // editing one never overwrites the other.
        let what_it_does = original_document(draft, user_input);
        let expected_result = draft.expected_result.trim().to_owned();
        let task_prompt = execution_instruction(draft, &what_it_does);
        let steps = normalize_task_steps(&draft.steps);
        let steps_json = serde_json::to_string(&steps)?;

        self.conn.execute(
            "INSERT INTO tasks (
                id, title, user_input, task_prompt, what_it_does, expected_result,
                cron_expr, schedule_human_zh, schedule_human_en, output_mode,
                icon_type, icon, enabled, webhook_enabled, webhook_token,
                last_fired_minute, created_at, updated_at, steps_json
             ) VALUES (
                ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 1, 1, ?13, NULL, ?14, ?14, ?15
             )",
            params![
                id,
                title,
                user_input.trim(),
                task_prompt,
                what_it_does,
                expected_result,
                cron_expr,
                draft.schedule_human_zh.trim(),
                draft.schedule_human_en.trim(),
                output_mode,
                icon_type,
                icon,
                token,
                now,
                steps_json,
            ],
        )?;

        self.get_task(&id)?
            .ok_or_else(|| DbError::Invalid("the task could not be read back".to_owned()))
    }

    /// Updates an existing task in place, keeping its id, enabled state,
    /// webhook link, and run history intact. Returns `None` if no such task exists.
    pub fn update_task(
        &self,
        task_id: &str,
        draft: &TaskDraft,
        user_input: &str,
    ) -> Result<Option<TaskItem>, DbError> {
        let title = draft.title.trim();
        if title.is_empty() {
            return Err(DbError::Invalid("task title must not be empty".to_owned()));
        }
        let cron_expr = draft.cron_expr.trim();
        if cron_expr.is_empty() {
            return Err(DbError::Invalid("cron_expr must not be empty".to_owned()));
        }
        let now = now_ms();
        let output_mode = default_if_empty(&draft.output_mode, "table");
        let icon_type = default_if_empty(&draft.icon_type, "amber");
        let icon = normalize_task_icon(&draft.icon);
        let what_it_does = original_document(draft, user_input);
        let expected_result = draft.expected_result.trim().to_owned();
        let task_prompt = execution_instruction(draft, &what_it_does);
        let steps = normalize_task_steps(&draft.steps);
        let steps_json = serde_json::to_string(&steps)?;

        let changed = self.conn.execute(
            "UPDATE tasks
                SET title = ?2,
                    user_input = ?3,
                    task_prompt = ?4,
                    what_it_does = ?5,
                    expected_result = ?6,
                    cron_expr = ?7,
                    schedule_human_zh = ?8,
                    schedule_human_en = ?9,
                    output_mode = ?10,
                    icon_type = ?11,
                    icon = ?12,
                    updated_at = ?13,
                    steps_json = ?14
              WHERE id = ?1",
            params![
                task_id,
                title,
                user_input.trim(),
                task_prompt,
                what_it_does,
                expected_result,
                cron_expr,
                draft.schedule_human_zh.trim(),
                draft.schedule_human_en.trim(),
                output_mode,
                icon_type,
                icon,
                now,
                steps_json,
            ],
        )?;
        if changed == 0 {
            return Ok(None);
        }
        self.get_task(task_id)
    }

    /// Turns a task's schedule on or off. `false` when no such task exists.
    pub fn toggle_task(&self, task_id: &str, enabled: bool) -> Result<bool, DbError> {
        let changed = self.conn.execute(
            "UPDATE tasks SET enabled = ?2, updated_at = ?3 WHERE id = ?1",
            params![task_id, enabled, now_ms()],
        )?;
        Ok(changed > 0)
    }

    /// Turns a task's webhook trigger on or off. `false` when no such task
    /// exists.
    pub fn toggle_task_webhook(&self, task_id: &str, enabled: bool) -> Result<bool, DbError> {
        let changed = self.conn.execute(
            "UPDATE tasks SET webhook_enabled = ?2, updated_at = ?3 WHERE id = ?1",
            params![task_id, enabled, now_ms()],
        )?;
        Ok(changed > 0)
    }

    /// Replaces a task's webhook token, revoking the old trigger URL.
    pub fn reset_task_webhook_token(&self, task_id: &str) -> Result<String, DbError> {
        let token = new_webhook_token();
        let changed = self.conn.execute(
            "UPDATE tasks SET webhook_token = ?2, updated_at = ?3 WHERE id = ?1",
            params![task_id, token, now_ms()],
        )?;
        if changed == 0 {
            return Err(DbError::Invalid("no such task".to_owned()));
        }
        Ok(token)
    }

    /// Records the minute a schedule fired in, so it does not fire twice in
    /// the same minute. `false` when no such task exists.
    pub fn set_last_fired_minute(&self, task_id: &str, minute: &str) -> Result<bool, DbError> {
        let changed = self.conn.execute(
            "UPDATE tasks SET last_fired_minute = ?2, updated_at = ?3 WHERE id = ?1",
            params![task_id, minute, now_ms()],
        )?;
        Ok(changed > 0)
    }

    /// Deletes a task and its history. `false` when no such task exists.
    pub fn delete_task(&self, task_id: &str) -> Result<bool, DbError> {
        let changed = self
            .conn
            .execute("DELETE FROM tasks WHERE id = ?1", params![task_id])?;
        Ok(changed > 0)
    }

    // ---- task runs --------------------------------------------------------

    /// Records that a task started running and returns the new run.
    pub fn begin_run(&self, task_id: &str, trigger_type: &str) -> Result<TaskRunSummary, DbError> {
        if !matches!(trigger_type, "schedule" | "manual" | "webhook") {
            return Err(DbError::Invalid(format!(
                "unsupported trigger type: {trigger_type}"
            )));
        }
        if self.get_task(task_id)?.is_none() {
            return Err(DbError::Invalid("no such task".to_owned()));
        }

        let id = uuid::Uuid::new_v4().to_string();
        let started_at = now_ms();
        self.conn.execute(
            "INSERT INTO task_runs (id, task_id, trigger_type, status, started_at)
             VALUES (?1, ?2, ?3, 'running', ?4)",
            params![id, task_id, trigger_type, started_at],
        )?;
        Ok(TaskRunSummary {
            id,
            task_id: task_id.to_owned(),
            trigger_type: trigger_type.to_owned(),
            status: "running".to_owned(),
            started_at,
            finished_at: None,
            duration_ms: None,
            result_type: None,
            summary_line: None,
        })
    }

    /// Records how a run ended.
    pub fn finish_run(
        &self,
        run_id: &str,
        status: &str,
        result_type: Option<&str>,
        result_payload: Option<&str>,
        summary_line: Option<&str>,
    ) -> Result<(), DbError> {
        if !matches!(status, "success" | "failed" | "interrupted") {
            return Err(DbError::Invalid(format!(
                "unsupported run status: {status}"
            )));
        }
        let started_at: i64 = self
            .conn
            .query_row(
                "SELECT started_at FROM task_runs WHERE id = ?1",
                params![run_id],
                |row| row.get(0),
            )
            .optional()?
            .ok_or_else(|| DbError::Invalid("no such run".to_owned()))?;
        let finished_at = now_ms();
        self.conn.execute(
            "UPDATE task_runs
                SET status = ?2, finished_at = ?3, duration_ms = ?3 - ?4,
                    result_type = ?5, result_payload = ?6, summary_line = ?7
              WHERE id = ?1",
            params![
                run_id,
                status,
                finished_at,
                started_at,
                result_type,
                result_payload,
                summary_line,
            ],
        )?;
        Ok(())
    }

    /// Records that one step of a run started and returns the new step row.
    pub fn begin_run_step(
        &self,
        run_id: &str,
        step_index: i64,
        title: &str,
    ) -> Result<TaskRunStep, DbError> {
        let exists: Option<i64> = self
            .conn
            .query_row(
                "SELECT 1 FROM task_runs WHERE id = ?1",
                params![run_id],
                |row| row.get(0),
            )
            .optional()?;
        if exists.is_none() {
            return Err(DbError::Invalid("no such run".to_owned()));
        }
        let id = uuid::Uuid::new_v4().to_string();
        let started_at = now_ms();
        let title = title.trim();
        self.conn.execute(
            "INSERT INTO task_run_steps (id, run_id, step_index, title, status, started_at)
             VALUES (?1, ?2, ?3, ?4, 'running', ?5)",
            params![id, run_id, step_index, title, started_at],
        )?;
        Ok(TaskRunStep {
            id,
            run_id: run_id.to_owned(),
            step_index,
            title: title.to_owned(),
            status: "running".to_owned(),
            started_at,
            finished_at: None,
            duration_ms: None,
            output_text: None,
        })
    }

    /// Records how a step ended, storing its output or error text.
    pub fn finish_run_step(
        &self,
        step_id: &str,
        status: &str,
        output_text: Option<&str>,
    ) -> Result<(), DbError> {
        if !matches!(status, "success" | "failed" | "interrupted") {
            return Err(DbError::Invalid(format!(
                "unsupported step status: {status}"
            )));
        }
        let started_at: i64 = self
            .conn
            .query_row(
                "SELECT started_at FROM task_run_steps WHERE id = ?1",
                params![step_id],
                |row| row.get(0),
            )
            .optional()?
            .ok_or_else(|| DbError::Invalid("no such run step".to_owned()))?;
        let finished_at = now_ms();
        self.conn.execute(
            "UPDATE task_run_steps
                SET status = ?2, finished_at = ?3, duration_ms = ?3 - ?4,
                    output_text = ?5
              WHERE id = ?1",
            params![step_id, status, finished_at, started_at, output_text],
        )?;
        Ok(())
    }

    /// A run's steps, ordered by `step_index`.
    pub fn list_run_steps(&self, run_id: &str) -> Result<Vec<TaskRunStep>, DbError> {
        let mut stmt = self.conn.prepare(
            "SELECT id, run_id, step_index, title, status, started_at,
                    finished_at, duration_ms, output_text
               FROM task_run_steps
              WHERE run_id = ?1
              ORDER BY step_index ASC, rowid ASC",
        )?;
        let rows = stmt.query_map(params![run_id], run_step_from_row)?;
        let mut steps = Vec::new();
        for row in rows {
            steps.push(row?);
        }
        Ok(steps)
    }

    /// A task's runs, newest first. `filter` is `all` or `failed` (which
    /// also counts `interrupted` runs); an empty `task_id` spans every task.
    pub fn list_task_runs(
        &self,
        task_id: &str,
        filter: &str,
        limit: u32,
        offset: u32,
    ) -> Result<TaskRunPage, DbError> {
        let status_clause = match filter {
            "" | "all" => "",
            "failed" => " AND status IN ('failed', 'interrupted')",
            other => {
                return Err(DbError::Invalid(format!("unsupported run filter: {other}")));
            }
        };
        let task_clause = if task_id.is_empty() {
            ""
        } else {
            " AND task_id = ?1"
        };
        let limit = limit.clamp(1, 500);
        let offset = offset as i64;

        let count_sql =
            format!("SELECT COUNT(*) FROM task_runs WHERE 1 = 1{status_clause}{task_clause}");
        let page_sql = format!(
            "SELECT id, task_id, trigger_type, status, started_at, finished_at,
                    duration_ms, result_type, summary_line
               FROM task_runs
              WHERE 1 = 1{status_clause}{task_clause}
              ORDER BY started_at DESC, rowid DESC
              LIMIT {} OFFSET {}",
            limit, offset
        );

        let total: i64 = if task_id.is_empty() {
            self.conn.query_row(&count_sql, [], |row| row.get(0))?
        } else {
            self.conn
                .query_row(&count_sql, params![task_id], |row| row.get(0))?
        };

        let mut stmt = self.conn.prepare(&page_sql)?;
        let mut runs = Vec::new();
        if task_id.is_empty() {
            let rows = stmt.query_map([], run_from_row)?;
            for row in rows {
                runs.push(row?);
            }
        } else {
            let rows = stmt.query_map(params![task_id], run_from_row)?;
            for row in rows {
                runs.push(row?);
            }
        }

        Ok(TaskRunPage { total, runs })
    }

    /// One run with its full result, if it exists.
    pub fn get_run_detail(&self, run_id: &str) -> Result<Option<TaskRunDetail>, DbError> {
        let mut detail = self
            .conn
            .query_row(
                "SELECT r.id, r.task_id, COALESCE(t.title, ''),
                        r.trigger_type, r.status, r.started_at, r.finished_at,
                        r.duration_ms, r.result_type, r.summary_line,
                        r.result_payload
                   FROM task_runs r
                   LEFT JOIN tasks t ON t.id = r.task_id
                  WHERE r.id = ?1",
                params![run_id],
                |row| {
                    Ok(TaskRunDetail {
                        id: row.get(0)?,
                        task_id: row.get(1)?,
                        task_title: row.get(2)?,
                        trigger_type: row.get(3)?,
                        status: row.get(4)?,
                        started_at: row.get(5)?,
                        finished_at: row.get(6)?,
                        duration_ms: row.get(7)?,
                        result_type: row.get(8)?,
                        summary_line: row.get(9)?,
                        result_payload: row.get(10)?,
                        steps: Vec::new(),
                    })
                },
            )
            .optional()?;
        if let Some(detail) = detail.as_mut() {
            detail.steps = self.list_run_steps(&detail.id)?;
        }
        Ok(detail)
    }
}

fn apply_setting(settings: &mut Settings, key: &str, value: &str) {
    match key {
        setting_key::LOCALE => {
            if !value.is_empty() {
                settings.locale = value.to_owned();
            }
        }
        setting_key::THEME => {
            if matches!(value, "system" | "light" | "dark") {
                settings.theme = value.to_owned();
            }
        }
        setting_key::OPENCODE_MODEL => {
            if !value.is_empty() {
                settings.opencode_model = value.to_owned();
            }
        }
        setting_key::BROWSER_BOOST_ENABLED => {
            settings.browser_boost_enabled = parse_bool(value, settings.browser_boost_enabled);
        }
        setting_key::HIDE_ON_CLOSE => {
            settings.hide_on_close = parse_bool(value, settings.hide_on_close);
        }
        setting_key::WEBHOOK_GLOBAL_ENABLED => {
            settings.webhook_global_enabled = parse_bool(value, settings.webhook_global_enabled);
        }
        setting_key::WEBHOOK_PORT => {
            if let Ok(port) = value.parse::<u16>() {
                if port != 0 {
                    settings.webhook_port = port;
                }
            }
        }
        setting_key::AUTO_DOWNLOAD_UPDATES => {
            settings.auto_download_updates =
                parse_bool(value, settings.auto_download_updates);
        }
        setting_key::INSTALL_UPDATES_ON_QUIT => {
            settings.install_updates_on_quit =
                parse_bool(value, settings.install_updates_on_quit);
        }
        setting_key::NOTIFICATION_RELAY_URL => {
            settings.notification_relay_url = value.trim().to_owned();
        }
        setting_key::NOTIFICATION_RELAY_KEY => {
            settings.notification_relay_key = value.trim().to_owned();
        }
        setting_key::REPORT_BASE_URL => {
            settings.report_base_url = value.trim().to_owned();
        }
        setting_key::DEVICE_ID => {
            let trimmed = value.trim();
            if !trimmed.is_empty() {
                settings.device_id = trimmed.to_owned();
            }
        }
        setting_key::DEVICE_NAME => {
            let normalized = crate::env::normalize_device_name(value);
            if !normalized.is_empty() {
                settings.device_name = normalized;
            }
        }
        _ => {}
    }
}

fn parse_bool(value: &str, fallback: bool) -> bool {
    match value {
        "true" | "1" => true,
        "false" | "0" => false,
        _ => fallback,
    }
}

fn default_if_empty(value: &str, fallback: &str) -> String {
    if value.trim().is_empty() {
        fallback.to_owned()
    } else {
        value.trim().to_owned()
    }
}

/// The user's own document: their original description of what the task does.
/// It is preferred over the stored input so an edited document survives, and
/// the title is the last resort for an older draft with neither.
fn original_document(draft: &TaskDraft, user_input: &str) -> String {
    let summary = draft.summary_human.trim();
    if !summary.is_empty() {
        return summary.to_owned();
    }
    let input = user_input.trim();
    if !input.is_empty() {
        return input.to_owned();
    }
    draft.title.trim().to_owned()
}

/// The instruction a run hands to OpenCode. The polished plan
/// (`expectedResult`) is the execution spec whenever it exists; otherwise the
/// draft's own instruction, and finally the user's document, keeps older
/// tasks runnable.
fn execution_instruction(draft: &TaskDraft, what_it_does: &str) -> String {
    let expected = draft.expected_result.trim();
    if !expected.is_empty() {
        return expected.to_owned();
    }
    let prompt = draft.task_prompt.trim();
    if !prompt.is_empty() {
        return prompt.to_owned();
    }
    what_it_does.to_owned()
}

fn new_webhook_token() -> String {
    uuid::Uuid::new_v4().simple().to_string()
}

fn is_ascii_digits(value: &str) -> bool {
    !value.is_empty() && value.bytes().all(|byte| byte.is_ascii_digit())
}

/// Whether `value` is a Telegram chat id Cadence accepts: a signed integer
/// (optional leading `-` followed by digits) or a public `@username` of 3–64
/// ASCII alphanumeric/underscore characters.
pub fn is_valid_telegram_chat_id(value: &str) -> bool {
    let value = value.trim();
    if value.is_empty() {
        return false;
    }
    if let Some(rest) = value.strip_prefix('-') {
        return !rest.is_empty() && rest.bytes().all(|byte| byte.is_ascii_digit());
    }
    if let Some(rest) = value.strip_prefix('@') {
        return (3..=64).contains(&rest.len())
            && rest
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_');
    }
    value.bytes().all(|byte| byte.is_ascii_digit())
}

/// Whether `url` is a Discord webhook URL Cadence accepts. Unit tests may
/// point at a loopback mock server over plain HTTP.
pub fn is_valid_discord_webhook_url(url: &str) -> bool {
    const DISCORD_PREFIXES: &[&str] = &[
        "https://discord.com/api/webhooks/",
        "https://discordapp.com/api/webhooks/",
        "https://ptb.discord.com/api/webhooks/",
        "https://canary.discord.com/api/webhooks/",
    ];
    if DISCORD_PREFIXES
        .iter()
        .any(|prefix| url.starts_with(prefix))
    {
        return true;
    }
    #[cfg(test)]
    {
        if url.starts_with("http://127.0.0.1") || url.starts_with("http://localhost") {
            return true;
        }
    }
    false
}

/// Whether `url` is a notification relay base URL Cadence accepts. Unit tests
/// may point at a loopback mock server over plain HTTP.
pub fn is_valid_notification_relay_url(url: &str) -> bool {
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

/// Whether `url` is a report hosting base URL Cadence accepts. Unit tests
/// may point at a loopback mock server over plain HTTP.
pub fn is_valid_report_base_url(url: &str) -> bool {
    is_valid_notification_relay_url(url)
}

fn validate_channel_fields(
    name: &str,
    kind: &str,
    webhook_url: &str,
    thread_id: &str,
    bot_token: &str,
    default_channel_id: &str,
    default_chat_id: &str,
) -> Result<(), DbError> {
    if name.trim().is_empty() {
        return Err(DbError::Invalid(
            "the notification channel needs a name".to_owned(),
        ));
    }
    if !is_supported_notification_kind(kind) {
        return Err(DbError::Invalid(format!(
            "unsupported notification channel kind: {kind}"
        )));
    }
    match kind {
        "discord_webhook" => {
            if webhook_url.trim().is_empty() {
                return Err(DbError::Invalid(
                    "the Discord webhook URL must not be empty".to_owned(),
                ));
            }
            if !is_valid_discord_webhook_url(webhook_url.trim()) {
                return Err(DbError::Invalid(
                    "the Discord webhook URL is not a recognised Discord webhook address".to_owned(),
                ));
            }
            if !thread_id.is_empty() && !is_ascii_digits(thread_id) {
                return Err(DbError::Invalid(
                    "threadId must contain digits only".to_owned(),
                ));
            }
        }
        "discord_bot" => {
            if bot_token.trim().is_empty() {
                return Err(DbError::Invalid(
                    "the Discord bot token must not be empty".to_owned(),
                ));
            }
            if !default_channel_id.is_empty() && !is_ascii_digits(default_channel_id) {
                return Err(DbError::Invalid(
                    "defaultChannelId must contain digits only".to_owned(),
                ));
            }
        }
        "telegram_bot" => {
            if bot_token.trim().is_empty() {
                return Err(DbError::Invalid(
                    "the Telegram bot token must not be empty".to_owned(),
                ));
            }
            if bot_token.chars().any(char::is_whitespace) {
                return Err(DbError::Invalid(
                    "the Telegram bot token must not contain whitespace".to_owned(),
                ));
            }
            if !default_chat_id.is_empty() && !is_valid_telegram_chat_id(default_chat_id) {
                return Err(DbError::Invalid(
                    "defaultChatId must be a numeric chat ID or an @username".to_owned(),
                ));
            }
            if !thread_id.is_empty() && !is_ascii_digits(thread_id) {
                return Err(DbError::Invalid(
                    "threadId must contain digits only".to_owned(),
                ));
            }
        }
        _ => unreachable!("the kind was validated above"),
    }
    Ok(())
}

fn stored_config_json(
    kind: &str,
    webhook_url: &str,
    thread_id: &str,
    bot_token: &str,
    default_channel_id: &str,
    default_chat_id: &str,
) -> Result<String, DbError> {
    let value = match kind {
        "discord_webhook" => serde_json::json!({
            "webhookUrl": webhook_url,
            "threadId": thread_id,
        }),
        "discord_bot" => serde_json::json!({
            "botToken": bot_token,
            "defaultChannelId": default_channel_id,
        }),
        "telegram_bot" => serde_json::json!({
            "botToken": bot_token,
            "defaultChatId": default_chat_id,
            "threadId": thread_id,
        }),
        other => {
            return Err(DbError::Invalid(format!(
                "unsupported notification channel kind: {other}"
            )));
        }
    };
    Ok(serde_json::to_string(&value)?)
}

fn parse_stored_config(raw: &str) -> StoredChannelConfig {
    serde_json::from_str(raw).unwrap_or_default()
}

/// Keeps only the last six characters of a secret, never splitting UTF-8.
fn mask_secret(secret: &str) -> String {
    if secret.is_empty() {
        return String::new();
    }
    let tail: String = secret
        .chars()
        .rev()
        .take(6)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();
    format!("…{tail}")
}

fn notification_channel_from_row(row: &Row<'_>) -> rusqlite::Result<NotificationChannel> {
    let id: String = row.get(0)?;
    let name: String = row.get(1)?;
    let kind: String = row.get(2)?;
    let enabled: bool = row.get::<_, i64>(3)? != 0;
    let config_json: String = row.get(4)?;
    let created_at: i64 = row.get(5)?;
    let updated_at: i64 = row.get(6)?;
    let config = parse_stored_config(&config_json);
    let secret = if kind == "discord_webhook" {
        config.webhook_url.as_str()
    } else {
        config.bot_token.as_str()
    };
    let has_secret = !secret.is_empty();
    let secret_preview = mask_secret(secret);
    Ok(NotificationChannel {
        id,
        name,
        kind,
        enabled,
        thread_id: config.thread_id,
        default_channel_id: config.default_channel_id,
        default_chat_id: config.default_chat_id,
        webhook_url: config.webhook_url,
        bot_token: config.bot_token,
        has_secret,
        secret_preview,
        created_at,
        updated_at,
    })
}

fn migrate(conn: &Connection) -> Result<(), DbError> {
    let current: i64 = conn.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    if current >= SCHEMA_VERSION {
        return Ok(());
    }

    // v1 is the first schema Cadence shipped. A database at 0 is brand new,
    // so [`SCHEMA`] already carries every column and writing it is the whole
    // migration.
    if current < 1 {
        conn.execute_batch(&format!(
            "BEGIN;\n{SCHEMA}\nPRAGMA user_version = 1;\nCOMMIT;"
        ))?;
    }

    // v2 adds the two-part, user-facing plan to every task. Existing rows
    // keep everything they had; the new columns read back as empty strings.
    if current < 2 {
        let has_what_it_does = table_has_column(conn, "tasks", "what_it_does")?;
        let has_expected_result = table_has_column(conn, "tasks", "expected_result")?;
        let mut batch = String::from("BEGIN;\n");
        if !has_what_it_does {
            batch.push_str(
                "ALTER TABLE tasks ADD COLUMN what_it_does TEXT NOT NULL DEFAULT '';\n",
            );
        }
        if !has_expected_result {
            batch.push_str(
                "ALTER TABLE tasks ADD COLUMN expected_result TEXT NOT NULL DEFAULT '';\n",
            );
        }
        batch.push_str("PRAGMA user_version = 2;\nCOMMIT;");
        conn.execute_batch(&batch)?;
    }

    // v3 adds multi-step decomposition: a JSON steps column on tasks and a
    // per-run step table. Existing rows read back as empty step lists.
    if current < 3 {
        let has_steps_json = table_has_column(conn, "tasks", "steps_json")?;
        let mut batch = String::from("BEGIN;\n");
        if !has_steps_json {
            batch.push_str(
                "ALTER TABLE tasks ADD COLUMN steps_json TEXT NOT NULL DEFAULT '[]';\n",
            );
        }
        batch.push_str(
            "CREATE TABLE IF NOT EXISTS task_run_steps (
                id              TEXT PRIMARY KEY,
                run_id          TEXT NOT NULL REFERENCES task_runs(id) ON DELETE CASCADE,
                step_index      INTEGER NOT NULL,
                title           TEXT NOT NULL,
                status          TEXT NOT NULL,
                started_at      INTEGER NOT NULL,
                finished_at     INTEGER,
                duration_ms     INTEGER,
                output_text     TEXT
            );
            CREATE INDEX IF NOT EXISTS idx_task_run_steps_run_idx
                ON task_run_steps(run_id, step_index ASC);
            PRAGMA user_version = 3;
            COMMIT;",
        );
        conn.execute_batch(&batch)?;
    }

    // v4 adds completion notification channels and per-task bindings.
    // Existing rows are untouched; the new tables start empty.
    if current < 4 {
        conn.execute_batch(
            "BEGIN;
             CREATE TABLE IF NOT EXISTS notification_channels (
                 id          TEXT PRIMARY KEY,
                 name        TEXT NOT NULL,
                 kind        TEXT NOT NULL,
                 enabled     INTEGER NOT NULL DEFAULT 1,
                 config_json TEXT NOT NULL DEFAULT '{}',
                 created_at  INTEGER NOT NULL,
                 updated_at  INTEGER NOT NULL
             );
             CREATE TABLE IF NOT EXISTS task_notifications (
                 task_id         TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
                 channel_id      TEXT NOT NULL REFERENCES notification_channels(id) ON DELETE CASCADE,
                 trigger_on      TEXT NOT NULL DEFAULT 'always',
                 target_override TEXT NOT NULL DEFAULT '',
                 PRIMARY KEY (task_id, channel_id)
             );
             PRAGMA user_version = 4;
             COMMIT;",
        )?;
    }

    // v5 adds the optional per-task colorful SVG icon id. Existing rows keep
    // NULL, meaning no icon is shown.
    if current < 5 {
        let has_icon = table_has_column(conn, "tasks", "icon")?;
        let mut batch = String::from("BEGIN;\n");
        if !has_icon {
            batch.push_str("ALTER TABLE tasks ADD COLUMN icon TEXT;\n");
        }
        batch.push_str("PRAGMA user_version = 5;\nCOMMIT;");
        conn.execute_batch(&batch)?;
    }

    Ok(())
}

/// Whether `table` already has `column`, so a migration step can run against a
/// database that is at the right version but was written by an interim build.
fn table_has_column(conn: &Connection, table: &str, column: &str) -> Result<bool, DbError> {
    let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let name: String = row.get(1)?;
        if name == column {
            return Ok(true);
        }
    }
    Ok(false)
}

fn task_from_row(row: &Row<'_>) -> rusqlite::Result<TaskItem> {
    Ok(TaskItem {
        id: row.get(0)?,
        title: row.get(1)?,
        user_input: row.get(2)?,
        task_prompt: row.get(3)?,
        what_it_does: row.get(4)?,
        expected_result: row.get(5)?,
        cron_expr: row.get(6)?,
        schedule_human_zh: row.get(7)?,
        schedule_human_en: row.get(8)?,
        output_mode: row.get(9)?,
        icon_type: row.get(10)?,
        icon: row.get(11)?,
        enabled: row.get(12)?,
        webhook_enabled: row.get(13)?,
        webhook_token: row.get(14)?,
        webhook_url: String::new(),
        last_fired_minute: row.get(15)?,
        last_status: None,
        last_run_at: None,
        next_runs: Vec::new(),
        steps: parse_steps_json(&row.get::<_, String>(18)?),
        notifications: Vec::new(),
        created_at: row.get(16)?,
        updated_at: row.get(17)?,
    })
}

/// Trims an icon id and turns a blank value into `None`, since an empty
/// string means the user chose no icon.
fn normalize_task_icon(icon: &Option<String>) -> Option<String> {
    icon.as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
}

fn parse_steps_json(raw: &str) -> Vec<TaskStep> {
    if raw.trim().is_empty() {
        return Vec::new();
    }
    serde_json::from_str::<Vec<TaskStep>>(raw).unwrap_or_default()
}

fn task_with_last_run_from_row(row: &Row<'_>) -> rusqlite::Result<TaskItem> {
    let mut task = task_from_row(row)?;
    task.last_status = row.get(19)?;
    task.last_run_at = row.get(20)?;
    Ok(task)
}

fn run_step_from_row(row: &Row<'_>) -> rusqlite::Result<TaskRunStep> {
    Ok(TaskRunStep {
        id: row.get(0)?,
        run_id: row.get(1)?,
        step_index: row.get(2)?,
        title: row.get(3)?,
        status: row.get(4)?,
        started_at: row.get(5)?,
        finished_at: row.get(6)?,
        duration_ms: row.get(7)?,
        output_text: row.get(8)?,
    })
}

fn run_from_row(row: &Row<'_>) -> rusqlite::Result<TaskRunSummary> {
    Ok(TaskRunSummary {
        id: row.get(0)?,
        task_id: row.get(1)?,
        trigger_type: row.get(2)?,
        status: row.get(3)?,
        started_at: row.get(4)?,
        finished_at: row.get(5)?,
        duration_ms: row.get(6)?,
        result_type: row.get(7)?,
        summary_line: row.get(8)?,
    })
}

/// Parses `update_settings`' JSON into a [`SettingsPatch`].
pub fn parse_settings_patch(json: &str) -> Result<SettingsPatch, DbError> {
    let value: Value = serde_json::from_str(json)?;
    if !value.is_object() {
        return Err(DbError::Invalid("settings must be an object".to_owned()));
    }
    Ok(serde_json::from_value(value)?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    static NEXT_TEMP: AtomicU32 = AtomicU32::new(0);

    /// A unique temporary directory, removed when dropped.
    struct TempDir {
        path: PathBuf,
    }

    impl TempDir {
        fn new(tag: &str) -> Self {
            let unique = format!(
                "chrono-native-{tag}-{}-{}",
                std::process::id(),
                NEXT_TEMP.fetch_add(1, Ordering::SeqCst)
            );
            let path = std::env::temp_dir().join(unique);
            fs::create_dir_all(&path).expect("create temp dir");
            TempDir { path }
        }

        fn db_path(&self) -> PathBuf {
            self.path.join("nested").join("chrono.db")
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.path);
        }
    }

    fn open_temp(tag: &str) -> (TempDir, Db) {
        let dir = TempDir::new(tag);
        let db = Db::open(dir.db_path()).expect("open temp database");
        (dir, db)
    }

    fn task_exists(db: &Db, table: &str) -> bool {
        db.connection()
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
                params![table],
                |row| row.get::<_, i64>(0),
            )
            .map(|count| count > 0)
            .unwrap_or(false)
    }

    fn sample_draft() -> TaskDraft {
        TaskDraft {
            title: "深圳与杭州每日油价查询".to_owned(),
            cron_expr: "0 10 * * *".to_owned(),
            schedule_human_zh: "每天 上午 10:00".to_owned(),
            schedule_human_en: "Daily at 10:00".to_owned(),
            task_prompt: "获取深圳、杭州两地当日最新油价".to_owned(),
            output_mode: "table".to_owned(),
            icon_type: "amber".to_owned(),
            icon: None,
            summary_human: "获取两地油价并按标号整理".to_owned(),
            expected_result: "一张按城市与油品标号逐行对比的价格表，并附一句整体走势说明".to_owned(),
            steps: Vec::new(),
        }
    }

    #[test]
    fn db_path_uses_env_override_and_home_fallback() {
        let overridden = db_path_from(
            Some(OsStr::new("/tmp/chrono-test.db")),
            Some(Path::new("/home/ada")),
        );
        assert_eq!(overridden, PathBuf::from("/tmp/chrono-test.db"));

        let defaulted = db_path_from(Some(OsStr::new("")), Some(Path::new("/home/ada")));
        assert_eq!(
            defaulted,
            PathBuf::from("/home/ada/.local/share/chrono/chrono.db")
        );

        let no_home = db_path_from(None, None);
        assert_eq!(no_home, PathBuf::from("chrono.db"));
    }

    #[test]
    fn open_creates_schema_index_and_parent_dirs() {
        let dir = TempDir::new("schema");
        let path = dir.db_path();
        assert!(!path.parent().unwrap().exists());

        let db = Db::open(&path).expect("open");
        assert!(path.exists());
        assert!(task_exists(&db, "tasks"));
        assert!(task_exists(&db, "task_runs"));
        assert!(task_exists(&db, "task_run_steps"));
        assert!(task_exists(&db, "settings"));

        let index: i64 = db
            .connection()
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = 'idx_task_runs_task_time'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(index, 1);
        let step_index: i64 = db
            .connection()
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = 'idx_task_run_steps_run_idx'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(step_index, 1);

        let version: i64 = db
            .connection()
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap();
        assert_eq!(version, SCHEMA_VERSION);

        // Opening again must be a no-op migration.
        drop(db);
        let reopened = Db::open(&path).expect("reopen");
        assert!(task_exists(&reopened, "tasks"));
    }

    #[test]
    fn settings_start_at_defaults_and_patch_persists() {
        let (_dir, db) = open_temp("settings");
        let defaults = db.get_settings().unwrap();
        assert_eq!(defaults, Settings::default());
        assert_eq!(defaults.locale, "zh-CN");
        assert_eq!(defaults.webhook_port, DEFAULT_WEBHOOK_PORT);
        assert!(defaults.auto_download_updates);
        assert!(defaults.install_updates_on_quit);

        let patch = parse_settings_patch(
            r#"{"locale":"en","theme":"light","webhookPort":19821,"hideOnClose":false,"autoDownloadUpdates":false,"installUpdatesOnQuit":false}"#,
        )
        .unwrap();
        let updated = db.update_settings(&patch).unwrap();
        assert_eq!(updated.locale, "en");
        assert_eq!(updated.theme, "light");
        assert_eq!(updated.webhook_port, 19821);
        assert!(!updated.hide_on_close);
        assert!(!updated.auto_download_updates);
        assert!(!updated.install_updates_on_quit);
        // Untouched fields keep their values.
        assert_eq!(updated.opencode_model, Settings::default().opencode_model);
        assert!(updated.browser_boost_enabled);

        // A second patch only changes what it carries, and survives a reopen.
        let patch = parse_settings_patch(r#"{"opencodeModel":"opencode-go/glm-9"}"#).unwrap();
        db.update_settings(&patch).unwrap();
        let path = db.path().to_path_buf();
        drop(db);
        let reopened = Db::open(&path).unwrap();
        let settings = reopened.get_settings().unwrap();
        assert_eq!(settings.locale, "en");
        assert_eq!(settings.opencode_model, "opencode-go/glm-9");
        assert_eq!(settings.webhook_port, 19821);
        assert!(!settings.auto_download_updates);
        assert!(!settings.install_updates_on_quit);
    }

    #[test]
    fn update_preference_settings_can_be_toggled_back_on() {
        let (_dir, db) = open_temp("settings-updates");
        let off = parse_settings_patch(
            r#"{"autoDownloadUpdates":false,"installUpdatesOnQuit":false}"#,
        )
        .unwrap();
        let settings = db.update_settings(&off).unwrap();
        assert!(!settings.auto_download_updates);
        assert!(!settings.install_updates_on_quit);

        let on = parse_settings_patch(
            r#"{"autoDownloadUpdates":true,"installUpdatesOnQuit":true}"#,
        )
        .unwrap();
        let settings = db.update_settings(&on).unwrap();
        assert!(settings.auto_download_updates);
        assert!(settings.install_updates_on_quit);
        assert_eq!(settings.locale, "zh-CN");
    }

    #[test]
    fn settings_reject_invalid_values() {
        let (_dir, db) = open_temp("settings-invalid");
        let patch = parse_settings_patch(r#"{"locale":"fr"}"#).unwrap();
        assert!(db.update_settings(&patch).is_err());
        let patch = parse_settings_patch(r#"{"theme":"neon"}"#).unwrap();
        assert!(db.update_settings(&patch).is_err());
        let patch = parse_settings_patch(r#"{"webhookPort":0}"#).unwrap();
        assert!(db.update_settings(&patch).is_err());
        assert!(parse_settings_patch("[]").is_err());
        assert!(parse_settings_patch("not json").is_err());
    }

    #[test]
    fn notification_relay_settings_roundtrip_trimmed_and_clear() {
        let (_dir, db) = open_temp("settings-relay");
        let defaults = db.get_settings().unwrap();
        assert_eq!(defaults.notification_relay_url, "");
        assert_eq!(defaults.notification_relay_key, "");

        let patch = parse_settings_patch(
            r#"{"notificationRelayUrl":"  https://relay.example.com/base  ","notificationRelayKey":"  secret-key  "}"#,
        )
        .unwrap();
        let updated = db.update_settings(&patch).unwrap();
        assert_eq!(updated.notification_relay_url, "https://relay.example.com/base");
        assert_eq!(updated.notification_relay_key, "secret-key");

        let path = db.path().to_path_buf();
        drop(db);
        let reopened = Db::open(&path).unwrap();
        let settings = reopened.get_settings().unwrap();
        assert_eq!(settings.notification_relay_url, "https://relay.example.com/base");
        assert_eq!(settings.notification_relay_key, "secret-key");

        // A key-only patch leaves the URL alone.
        let key_only = parse_settings_patch(r#"{"notificationRelayKey":"  next-key "}"#).unwrap();
        let settings = reopened.update_settings(&key_only).unwrap();
        assert_eq!(settings.notification_relay_url, "https://relay.example.com/base");
        assert_eq!(settings.notification_relay_key, "next-key");

        // Empty strings clear both settings.
        let cleared = parse_settings_patch(
            r#"{"notificationRelayUrl":"","notificationRelayKey":""}"#,
        )
        .unwrap();
        let settings = reopened.update_settings(&cleared).unwrap();
        assert_eq!(settings.notification_relay_url, "");
        assert_eq!(settings.notification_relay_key, "");
    }

    #[test]
    fn notification_relay_settings_reject_non_https_urls() {
        let (_dir, db) = open_temp("settings-relay-invalid");
        for url in [
            "http://relay.example.com",
            "https://",
            "relay.example.com",
            "ftp://relay.example.com",
            "https://relay.example.com/path with space",
        ] {
            let patch = SettingsPatch {
                notification_relay_url: Some(url.to_owned()),
                ..SettingsPatch::default()
            };
            assert!(
                db.update_settings(&patch).is_err(),
                "expected invalid relay URL to be rejected: {url}"
            );
        }
        // A loopback HTTP relay is accepted in unit tests, and trimmed.
        let loopback = parse_settings_patch(r#"{"notificationRelayUrl":" http://127.0.0.1:18080 "}"#)
            .unwrap();
        let settings = db.update_settings(&loopback).unwrap();
        assert_eq!(settings.notification_relay_url, "http://127.0.0.1:18080");
        // Invalid values leave the stored setting untouched.
        let bad = parse_settings_patch(r#"{"notificationRelayUrl":"http://example.com"}"#).unwrap();
        assert!(db.update_settings(&bad).is_err());
        assert_eq!(
            db.get_settings().unwrap().notification_relay_url,
            "http://127.0.0.1:18080"
        );
    }

    #[test]
    fn report_base_url_roundtrips_trimmed_and_validates() {
        let (_dir, db) = open_temp("settings-report");
        assert_eq!(db.get_settings().unwrap().report_base_url, "");

        let patch = parse_settings_patch(
            r#"{"reportBaseUrl":"  https://cadence.krabs.wang  "}"#,
        )
        .unwrap();
        let updated = db.update_settings(&patch).unwrap();
        assert_eq!(updated.report_base_url, "https://cadence.krabs.wang");
        let path = db.path().to_path_buf();
        drop(db);
        let reopened = Db::open(&path).unwrap();
        assert_eq!(
            reopened.get_settings().unwrap().report_base_url,
            "https://cadence.krabs.wang"
        );

        for url in ["http://cadence.krabs.wang", "https://", "cadence.krabs.wang"] {
            let patch = SettingsPatch {
                report_base_url: Some(url.to_owned()),
                ..SettingsPatch::default()
            };
            assert!(reopened.update_settings(&patch).is_err(), "expected rejection: {url}");
        }
        let loopback =
            parse_settings_patch(r#"{"reportBaseUrl":" http://127.0.0.1:18080 "}"#).unwrap();
        let settings = reopened.update_settings(&loopback).unwrap();
        assert_eq!(settings.report_base_url, "http://127.0.0.1:18080");
        let cleared = parse_settings_patch(r#"{"reportBaseUrl":"   "}"#).unwrap();
        assert_eq!(reopened.update_settings(&cleared).unwrap().report_base_url, "");
    }

    #[test]
    fn ensure_device_id_generates_once_and_stays_immutable() {
        let (_dir, db) = open_temp("settings-device-id");
        let generated = db.ensure_device_id().unwrap();
        assert_eq!(generated.len(), 12);
        assert!(generated
            .chars()
            .all(|ch| ch.is_ascii_digit() || ('a'..='f').contains(&ch)));
        assert_eq!(db.ensure_device_id().unwrap(), generated);
        assert_eq!(db.get_settings().unwrap().device_id, generated);

        let path = db.path().to_path_buf();
        drop(db);
        let reopened = Db::open(&path).unwrap();
        assert_eq!(reopened.ensure_device_id().unwrap(), generated);

        // An existing stored id is never rewritten.
        reopened
            .connection()
            .execute(
                "UPDATE settings SET value = ?1 WHERE key = ?2",
                params!["fixed-device-id", setting_key::DEVICE_ID],
            )
            .unwrap();
        assert_eq!(reopened.ensure_device_id().unwrap(), "fixed-device-id");
    }

    #[test]
    fn device_name_defaults_updates_persists_and_clears_to_machine_name() {
        let (_dir, db) = open_temp("settings-device-name");
        let default_device_name = crate::env::default_device_name();
        let defaults = db.get_settings().unwrap();
        assert_eq!(defaults.device_name, default_device_name);

        let patch = parse_settings_patch(
            r#"{"deviceName":"  深圳\tMac  mini  "}"#,
        )
        .unwrap();
        let updated = db.update_settings(&patch).unwrap();
        assert_eq!(updated.device_name, "深圳 Mac mini");

        let path = db.path().to_path_buf();
        drop(db);
        let reopened = Db::open(&path).unwrap();
        assert_eq!(reopened.get_settings().unwrap().device_name, "深圳 Mac mini");

        let cleared = parse_settings_patch(r#"{"deviceName":"   "}"#).unwrap();
        let settings = reopened.update_settings(&cleared).unwrap();
        assert_eq!(settings.device_name, default_device_name);
        assert_eq!(reopened.get_settings().unwrap().device_name, default_device_name);
    }

    #[test]
    fn device_name_is_normalized_and_truncated_when_saved() {
        let (_dir, db) = open_temp("settings-device-name-long");
        let long_name = format!("  {}  ", "机".repeat(100));
        let patch = SettingsPatch {
            device_name: Some(long_name),
            ..SettingsPatch::default()
        };
        let settings = db.update_settings(&patch).unwrap();
        assert_eq!(settings.device_name.chars().count(), 64);
        assert!(settings.device_name.chars().all(|ch| ch == '机'));
        assert_eq!(
            settings.device_name,
            crate::env::normalize_device_name(&"机".repeat(100))
        );
    }

    #[test]
    fn task_icon_persists_and_clears_when_blank() {
        let (_dir, db) = open_temp("task-icon");

        let mut draft = sample_draft();
        let plain = db.create_task(&draft, "查油价").unwrap();
        assert_eq!(plain.icon, None);

        draft.icon = Some("rocket".to_owned());
        let created = db.create_task(&draft, "查油价").unwrap();
        assert_eq!(created.icon.as_deref(), Some("rocket"));
        assert_eq!(
            db.get_task(&created.id).unwrap().unwrap().icon.as_deref(),
            Some("rocket")
        );
        assert_eq!(
            db.list_tasks()
                .unwrap()
                .into_iter()
                .find(|task| task.id == created.id)
                .unwrap()
                .icon
                .as_deref(),
            Some("rocket")
        );

        draft.icon = Some("  calendar  ".to_owned());
        let updated = db.update_task(&created.id, &draft, "查油价").unwrap().unwrap();
        assert_eq!(updated.icon.as_deref(), Some("calendar"));

        draft.icon = Some("   ".to_owned());
        let cleared_blank = db.update_task(&created.id, &draft, "查油价").unwrap().unwrap();
        assert_eq!(cleared_blank.icon, None);

        draft.icon = Some("star".to_owned());
        db.update_task(&created.id, &draft, "查油价").unwrap();
        draft.icon = None;
        let cleared_none = db.update_task(&created.id, &draft, "查油价").unwrap().unwrap();
        assert_eq!(cleared_none.icon, None);
    }

    #[test]
    fn tasks_are_created_listed_toggled_and_deleted() {
        let (_dir, db) = open_temp("tasks");
        let draft = sample_draft();
        let task = db.create_task(&draft, "每天10点查油价").unwrap();

        assert!(!task.id.is_empty());
        assert_eq!(task.title, draft.title);
        assert_eq!(task.cron_expr, "0 10 * * *");
        assert_eq!(task.output_mode, "table");
        assert_eq!(task.icon_type, "amber");
        assert_eq!(task.what_it_does, draft.summary_human);
        assert_eq!(task.expected_result, draft.expected_result);
        assert!(task.enabled);
        assert!(task.webhook_enabled);
        assert_eq!(task.webhook_token.len(), 32);
        assert_eq!(db.get_task(&task.id).unwrap().as_ref(), Some(&task));

        let listed = db.list_tasks().unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, task.id);
        assert_eq!(listed[0].last_status, None);

        assert!(db.toggle_task(&task.id, false).unwrap());
        assert!(!db.get_task(&task.id).unwrap().unwrap().enabled);
        assert!(db.toggle_task_webhook(&task.id, false).unwrap());
        assert!(!db.get_task(&task.id).unwrap().unwrap().webhook_enabled);
        assert!(!db.toggle_task("missing", true).unwrap());

        let new_token = db.reset_task_webhook_token(&task.id).unwrap();
        assert_ne!(new_token, task.webhook_token);
        assert_eq!(
            db.get_task(&task.id).unwrap().unwrap().webhook_token,
            new_token
        );
        assert!(db.reset_task_webhook_token("missing").is_err());

        assert!(
            db.set_last_fired_minute(&task.id, "2026-12-13T10:00")
                .unwrap()
        );
        assert_eq!(
            db.get_task(&task.id)
                .unwrap()
                .unwrap()
                .last_fired_minute
                .as_deref(),
            Some("2026-12-13T10:00")
        );

        assert!(db.delete_task(&task.id).unwrap());
        assert!(db.list_tasks().unwrap().is_empty());
        assert!(db.get_task(&task.id).unwrap().is_none());
        assert!(!db.delete_task(&task.id).unwrap());
    }

    #[test]
    fn create_task_fills_defaults_and_rejects_empty_fields() {
        let (_dir, db) = open_temp("task-defaults");
        let mut draft = sample_draft();
        draft.output_mode.clear();
        draft.icon_type.clear();
        draft.task_prompt.clear();
        draft.title = "  油价  ".to_owned();
        let task = db.create_task(&draft, "查油价").unwrap();
        assert_eq!(task.title, "油价");
        assert_eq!(task.output_mode, "table");
        assert_eq!(task.icon_type, "amber");
        // With a polished plan in hand, the plan is the execution spec.
        assert_eq!(task.task_prompt, draft.expected_result);
        assert_eq!(task.what_it_does, draft.summary_human);
        assert_eq!(task.expected_result, draft.expected_result);

        draft.title.clear();
        assert!(db.create_task(&draft, "查油价").is_err());
        draft.title = "油价".to_owned();
        draft.cron_expr.clear();
        assert!(db.create_task(&draft, "查油价").is_err());
    }

    #[test]
    fn the_document_and_the_plan_are_stored_apart() {
        let (_dir, db) = open_temp("task-two-documents");
        let mut draft = sample_draft();
        // The user's document and the assistant's plan say different things:
        // neither may leak into the other's column.
        draft.summary_human = "每天十点看看深圳和杭州的油价，做个表给我".to_owned();
        draft.expected_result =
            "① 一张按城市与 92/95/98 标号逐行对比的价格表 ② 结尾附一句整体涨跌说明".to_owned();
        draft.task_prompt = "内部指令，不应成为执行规范".to_owned();

        let task = db.create_task(&draft, "原始需求：每天十点查油价").unwrap();
        assert_eq!(task.what_it_does, draft.summary_human);
        assert_eq!(task.expected_result, draft.expected_result);
        assert_eq!(task.task_prompt, draft.expected_result);

        // Editing the document keeps the plan until the user refreshes it.
        let mut edited = draft.clone();
        edited.summary_human = "每天十点只看深圳的 95 号汽油价格".to_owned();
        let updated = db
            .update_task(&task.id, &edited, &edited.summary_human)
            .unwrap()
            .expect("the task exists");
        assert_eq!(updated.what_it_does, edited.summary_human);
        assert_eq!(updated.expected_result, draft.expected_result);
        assert_eq!(updated.task_prompt, draft.expected_result);

        // With no plan yet, the existing instruction (or the document) runs.
        let mut plain = sample_draft();
        plain.expected_result.clear();
        plain.task_prompt = "查询两地油价".to_owned();
        let plain_task = db.create_task(&plain, "查油价").unwrap();
        assert_eq!(plain_task.what_it_does, plain.summary_human);
        assert_eq!(plain_task.expected_result, "");
        assert_eq!(plain_task.task_prompt, "查询两地油价");

        plain.task_prompt.clear();
        let document_only = db.create_task(&plain, "查油价").unwrap();
        assert_eq!(document_only.task_prompt, plain.summary_human);
    }

    #[test]
    fn a_draft_without_a_document_keeps_the_users_input() {
        let (_dir, db) = open_temp("task-input-fallback");
        let mut draft = sample_draft();
        draft.summary_human.clear();
        let task = db.create_task(&draft, "每天十点查油价").unwrap();
        assert_eq!(task.what_it_does, "每天十点查油价");
    }

    #[test]
    fn update_task_rewrites_the_two_part_plan() {
        let (_dir, db) = open_temp("task-update-plan");
        let task = db.create_task(&sample_draft(), "查油价").unwrap();

        let mut draft = sample_draft();
        draft.summary_human = "采集深圳、杭州、北京三地当日油价，按 92/95/98 标号逐行整理".to_owned();
        draft.expected_result =
            "① 三地分列的油价对比表 ② 一句涨跌说明 ③ 数据来源与更新时间".to_owned();
        let updated = db
            .update_task(&task.id, &draft, "查油价")
            .unwrap()
            .expect("the task exists");

        assert_eq!(updated.id, task.id);
        assert_eq!(updated.what_it_does, draft.summary_human);
        assert_eq!(updated.expected_result, draft.expected_result);
        // The refreshed plan is the instruction the next run follows.
        assert_eq!(updated.task_prompt, draft.expected_result);
        assert_eq!(
            db.get_task(&task.id).unwrap().unwrap().expected_result,
            draft.expected_result
        );
    }

    #[test]
    fn opening_a_v1_database_adds_the_two_plan_columns_without_losing_rows() {
        let dir = TempDir::new("migrate-v1");
        let path = dir.db_path();
        fs::create_dir_all(path.parent().unwrap()).unwrap();

        // The schema exactly as version 1 shipped it: no `what_it_does` and
        // no `expected_result`.
        let v1_schema = r#"
CREATE TABLE tasks (
    id                  TEXT PRIMARY KEY,
    title               TEXT NOT NULL,
    user_input          TEXT NOT NULL DEFAULT '',
    task_prompt         TEXT NOT NULL DEFAULT '',
    cron_expr           TEXT NOT NULL,
    schedule_human_zh   TEXT NOT NULL DEFAULT '',
    schedule_human_en   TEXT NOT NULL DEFAULT '',
    output_mode         TEXT NOT NULL DEFAULT 'table',
    icon_type           TEXT NOT NULL DEFAULT 'amber',
    enabled             INTEGER NOT NULL DEFAULT 1,
    webhook_enabled     INTEGER NOT NULL DEFAULT 0,
    webhook_token       TEXT NOT NULL UNIQUE,
    last_fired_minute   TEXT,
    created_at          INTEGER NOT NULL,
    updated_at          INTEGER NOT NULL
);
CREATE TABLE task_runs (
    id              TEXT PRIMARY KEY,
    task_id         TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    trigger_type    TEXT NOT NULL,
    status          TEXT NOT NULL,
    started_at      INTEGER NOT NULL,
    finished_at     INTEGER,
    duration_ms     INTEGER,
    result_type     TEXT,
    result_payload  TEXT,
    summary_line    TEXT
);
CREATE TABLE settings (
    key    TEXT PRIMARY KEY,
    value  TEXT NOT NULL
);
PRAGMA user_version = 1;
"#;
        {
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch(v1_schema).unwrap();
            conn.execute(
                "INSERT INTO tasks (
                    id, title, user_input, task_prompt, cron_expr,
                    schedule_human_zh, schedule_human_en, output_mode, icon_type,
                    enabled, webhook_enabled, webhook_token, created_at, updated_at
                 ) VALUES (
                    'old-task', '每日油价', '每天十点查油价', '查油价', '0 10 * * *',
                    '每天 上午 10:00', 'Daily at 10:00', 'table', 'amber',
                    1, 0, 'old-token', 1, 1
                 )",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO task_runs (
                    id, task_id, trigger_type, status, started_at, result_type,
                    result_payload, summary_line
                 ) VALUES (
                    'old-run', 'old-task', 'schedule', 'success', 5, 'table',
                    '{}', '共 1 行数据'
                 )",
                [],
            )
            .unwrap();
        }

        let db = Db::open(&path).expect("the v1 database opens");
        let version: i64 = db
            .connection()
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap();
        assert_eq!(version, SCHEMA_VERSION);

        // The pre-existing task survived untouched, and the new columns read
        // back as empty strings rather than NULLs.
        let task = db.get_task("old-task").unwrap().expect("the old task");
        assert_eq!(task.title, "每日油价");
        assert_eq!(task.user_input, "每天十点查油价");
        assert_eq!(task.task_prompt, "查油价");
        assert_eq!(task.cron_expr, "0 10 * * *");
        assert_eq!(task.what_it_does, "");
        assert_eq!(task.expected_result, "");
        assert!(
            db.get_run_detail("old-run")
                .unwrap()
                .expect("the old run")
                .result_payload
                .is_some()
        );

        // Its history still lists, and a new task can carry the plan.
        assert_eq!(db.list_tasks().unwrap().len(), 1);
        let created = db.create_task(&sample_draft(), "查油价").unwrap();
        assert_eq!(created.what_it_does, sample_draft().summary_human);
        assert_eq!(created.expected_result, sample_draft().expected_result);

        // Reopening the migrated database is a no-op.
        let path = db.path().to_path_buf();
        drop(db);
        let reopened = Db::open(&path).unwrap();
        let version: i64 = reopened
            .connection()
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap();
        assert_eq!(version, SCHEMA_VERSION);
        assert_eq!(
            reopened.get_task("old-task").unwrap().unwrap().what_it_does,
            ""
        );
    }

    #[test]
    fn runs_are_paged_filtered_and_detailed() {
        let (_dir, db) = open_temp("runs");
        let task = db.create_task(&sample_draft(), "查油价").unwrap();
        let other = db
            .create_task(
                &TaskDraft {
                    title: "美股早报".to_owned(),
                    cron_expr: "30 9 * * 1-5".to_owned(),
                    ..sample_draft()
                },
                "每天九点半美股早报",
            )
            .unwrap();
        let other_run = db.begin_run(&other.id, "webhook").unwrap();

        assert!(db.begin_run("missing-task", "manual").is_err());
        assert!(db.begin_run(&task.id, "guess").is_err());

        let first = db.begin_run(&task.id, "schedule").unwrap();
        assert_eq!(first.status, "running");
        assert_eq!(first.task_id, task.id);
        assert_eq!(first.finished_at, None);

        let second = db.begin_run(&task.id, "manual").unwrap();
        db.finish_run(
            &second.id,
            "failed",
            Some("error"),
            Some("boom"),
            Some("网络连接失败"),
        )
        .unwrap();
        db.finish_run(
            &first.id,
            "success",
            Some("table"),
            Some("{}"),
            Some("8 条价格"),
        )
        .unwrap();
        assert!(
            db.finish_run(&second.id, "unknown", None, None, None)
                .is_err()
        );
        assert!(
            db.finish_run("missing-run", "success", None, None, None)
                .is_err()
        );

        let page = db.list_task_runs(&task.id, "all", 10, 0).unwrap();
        assert_eq!(page.total, 2);
        assert_eq!(page.runs.len(), 2);
        // Newest first.
        assert_eq!(page.runs[0].id, second.id);
        assert_eq!(page.runs[0].status, "failed");
        assert_eq!(page.runs[1].id, first.id);
        assert!(page.runs[1].duration_ms.is_some());

        let failed = db.list_task_runs(&task.id, "failed", 10, 0).unwrap();
        assert_eq!(failed.total, 1);
        assert_eq!(failed.runs[0].id, second.id);

        let page_two = db.list_task_runs(&task.id, "all", 1, 1).unwrap();
        assert_eq!(page_two.total, 2);
        assert_eq!(page_two.runs.len(), 1);
        assert_eq!(page_two.runs[0].id, first.id);

        assert!(db.list_task_runs(&task.id, "weird", 10, 0).is_err());

        // The list surfaces the latest run's status.
        let listed = db.list_tasks().unwrap();
        let listed_task = listed.iter().find(|item| item.id == task.id).unwrap();
        assert_eq!(listed_task.last_status.as_deref(), Some("failed"));
        assert!(listed_task.last_run_at.is_some());

        let detail = db.get_run_detail(&second.id).unwrap().unwrap();
        assert_eq!(detail.task_title, task.title);
        assert_eq!(detail.result_type.as_deref(), Some("error"));
        assert_eq!(detail.result_payload.as_deref(), Some("boom"));
        assert_eq!(detail.summary_line.as_deref(), Some("网络连接失败"));
        assert!(db.get_run_detail("missing-run").unwrap().is_none());

        // Deleting a task cascades to its runs, and leaves other tasks' runs
        // alone.
        assert!(db.delete_task(&task.id).unwrap());
        let all = db.list_task_runs("", "all", 50, 0).unwrap();
        assert_eq!(all.total, 1);
        assert_eq!(all.runs[0].id, other_run.id);
        assert_eq!(db.list_task_runs(&other.id, "all", 50, 0).unwrap().total, 1);
    }

    #[test]
    fn opening_reports_leftover_running_runs_as_interrupted() {
        let dir = TempDir::new("recover");
        let path = dir.db_path();
        let run_id = {
            let db = Db::open(&path).unwrap();
            let task = db.create_task(&sample_draft(), "查油价").unwrap();
            let run = db.begin_run(&task.id, "schedule").unwrap();
            assert_eq!(
                db.list_task_runs(&task.id, "all", 10, 0).unwrap().runs[0].status,
                "running"
            );
            run.id
        };

        // Reopening is what the next app launch does.
        let reopened = Db::open(&path).unwrap();
        let detail = reopened.get_run_detail(&run_id).unwrap().unwrap();
        assert_eq!(detail.status, "interrupted");
        assert!(detail.finished_at.is_some());
        assert!(detail.duration_ms.is_some());
        assert_eq!(
            detail.summary_line.as_deref(),
            Some("应用提前关闭，任务未完成")
        );

        // Recovering again changes nothing.
        assert_eq!(reopened.recover_interrupted_runs().unwrap(), 0);
    }

    #[test]
    fn normalize_task_steps_drops_empty_caps_and_collapses_single_step() {
        // Trims title and instruction, drops empty instructions, fills titles.
        let normalized = normalize_task_steps(&[
            TaskStep {
                title: "  Gather  ".to_owned(),
                instruction: "  Collect sources  ".to_owned(),
            },
            TaskStep {
                title: "Dropped".to_owned(),
                instruction: "   ".to_owned(),
            },
            TaskStep {
                title: "".to_owned(),
                instruction: "Write final report".to_owned(),
            },
        ]);
        assert_eq!(
            normalized,
            vec![
                TaskStep {
                    title: "Gather".to_owned(),
                    instruction: "Collect sources".to_owned(),
                },
                TaskStep {
                    title: "Step 2".to_owned(),
                    instruction: "Write final report".to_owned(),
                },
            ]
        );

        // More than four steps are capped at four, and missing titles use the
        // effective position after dropped entries.
        let many: Vec<TaskStep> = (0..6)
            .map(|index| TaskStep {
                title: String::new(),
                instruction: format!("instruction {index}"),
            })
            .collect();
        let capped = normalize_task_steps(&many);
        assert_eq!(capped.len(), MAX_TASK_STEPS);
        assert_eq!(capped[0].title, "Step 1");
        assert_eq!(capped[3].title, "Step 4");
        assert_eq!(capped[3].instruction, "instruction 3");

        // A single remaining step collapses to an empty list; so do none.
        assert!(normalize_task_steps(&[]).is_empty());
        assert!(
            normalize_task_steps(&[TaskStep {
                title: "Only".to_owned(),
                instruction: "Do one thing".to_owned(),
            }])
            .is_empty()
        );
    }

    #[test]
    fn task_steps_persist_through_create_update_and_survive_bad_json() {
        let (_dir, db) = open_temp("task-steps");
        let mut draft = sample_draft();
        draft.steps = vec![
            TaskStep {
                title: "Discover".to_owned(),
                instruction: "Collect trending repos".to_owned(),
            },
            TaskStep {
                title: "".to_owned(),
                instruction: "  Deep-dive the shortlist  ".to_owned(),
            },
        ];
        let task = db.create_task(&draft, "查油价").unwrap();
        assert_eq!(task.steps.len(), 2);
        assert_eq!(task.steps[0].title, "Discover");
        assert_eq!(task.steps[1].title, "Step 2");
        assert_eq!(task.steps[1].instruction, "Deep-dive the shortlist");
        assert_eq!(
            db.get_task(&task.id).unwrap().unwrap().steps,
            task.steps
        );
        assert_eq!(db.list_tasks().unwrap()[0].steps, task.steps);

        // Updating replaces the stored steps; a single step collapses to [].
        let mut single = draft.clone();
        single.steps = vec![TaskStep {
            title: "Only".to_owned(),
            instruction: "Do it".to_owned(),
        }];
        let updated = db
            .update_task(&task.id, &single, "查油价")
            .unwrap()
            .unwrap();
        assert!(updated.steps.is_empty());
        assert!(db.get_task(&task.id).unwrap().unwrap().steps.is_empty());

        // Invalid or empty stored JSON tolerates falling back to an empty list.
        db.connection()
            .execute(
                "UPDATE tasks SET steps_json = 'not json' WHERE id = ?1",
                params![task.id],
            )
            .unwrap();
        assert!(db.get_task(&task.id).unwrap().unwrap().steps.is_empty());
        assert!(db.list_tasks().unwrap()[0].steps.is_empty());
        db.connection()
            .execute(
                "UPDATE tasks SET steps_json = '' WHERE id = ?1",
                params![task.id],
            )
            .unwrap();
        assert!(db.get_task(&task.id).unwrap().unwrap().steps.is_empty());
    }

    #[test]
    fn run_steps_are_ordered_recorded_and_recovered_as_interrupted() {
        let dir = TempDir::new("run-steps");
        let db_path = dir.db_path();
        let (run_id, step_three_id) = {
            let db = Db::open(&db_path).unwrap();
            let task = db.create_task(&sample_draft(), "查油价").unwrap();
            let run = db.begin_run(&task.id, "schedule").unwrap();

            // Insert out of order to prove the ordering by step_index.
            let second = db.begin_run_step(&run.id, 1, "Second").unwrap();
            let first = db.begin_run_step(&run.id, 0, "First").unwrap();
            db.finish_run_step(&first.id, "success", Some("## First output"))
                .unwrap();
            assert!(db.finish_run_step(&second.id, "bogus", None).is_err());
            assert!(
                db.finish_run_step("missing-step", "success", None)
                    .is_err()
            );
            db.finish_run_step(&second.id, "success", Some("Second output"))
                .unwrap();

            // A third step is left running so reopening can recover it.
            let third = db.begin_run_step(&run.id, 2, "Third").unwrap();

            let listed = db.list_run_steps(&run.id).unwrap();
            assert_eq!(listed.len(), 3);
            assert_eq!(listed[0].step_index, 0);
            assert_eq!(listed[0].title, "First");
            assert_eq!(listed[0].status, "success");
            assert_eq!(listed[0].output_text.as_deref(), Some("## First output"));
            assert!(listed[0].finished_at.is_some());
            assert!(listed[0].duration_ms.is_some());
            assert_eq!(listed[1].step_index, 1);
            assert_eq!(listed[2].step_index, 2);
            assert_eq!(listed[2].status, "running");

            let detail = db.get_run_detail(&run.id).unwrap().unwrap();
            assert_eq!(detail.steps, listed);

            // Unknown run ids are rejected.
            assert!(db.begin_run_step("missing-run", 0, "x").is_err());

            (run.id, third.id)
        };

        // Reopening recovers both the run and its still-running step.
        let reopened = Db::open(&db_path).unwrap();
        let detail = reopened.get_run_detail(&run_id).unwrap().unwrap();
        assert_eq!(detail.status, "interrupted");
        assert_eq!(detail.steps.len(), 3);
        let recovered = &detail.steps[2];
        assert_eq!(recovered.id, step_three_id);
        assert_eq!(recovered.status, "interrupted");
        assert!(recovered.finished_at.is_some());
        assert!(recovered.duration_ms.is_some());
        assert_eq!(detail.steps[0].status, "success");

        assert_eq!(reopened.recover_interrupted_runs().unwrap(), 0);
        assert_eq!(
            reopened.get_run_detail(&run_id).unwrap().unwrap().steps[0].status,
            "success"
        );
    }

    #[test]
    fn opening_a_v2_database_migrates_to_v3_with_empty_steps() {
        let dir = TempDir::new("migrate-v2");
        let path = dir.db_path();
        fs::create_dir_all(path.parent().unwrap()).unwrap();

        // The schema exactly as version 2 shipped it: the plan columns exist,
        // but `steps_json` and `task_run_steps` do not.
        let v2_schema = r#"
CREATE TABLE tasks (
    id                  TEXT PRIMARY KEY,
    title               TEXT NOT NULL,
    user_input          TEXT NOT NULL DEFAULT '',
    task_prompt         TEXT NOT NULL DEFAULT '',
    what_it_does        TEXT NOT NULL DEFAULT '',
    expected_result     TEXT NOT NULL DEFAULT '',
    cron_expr           TEXT NOT NULL,
    schedule_human_zh   TEXT NOT NULL DEFAULT '',
    schedule_human_en   TEXT NOT NULL DEFAULT '',
    output_mode         TEXT NOT NULL DEFAULT 'table',
    icon_type           TEXT NOT NULL DEFAULT 'amber',
    enabled             INTEGER NOT NULL DEFAULT 1,
    webhook_enabled     INTEGER NOT NULL DEFAULT 0,
    webhook_token       TEXT NOT NULL UNIQUE,
    last_fired_minute   TEXT,
    created_at          INTEGER NOT NULL,
    updated_at          INTEGER NOT NULL
);
CREATE TABLE task_runs (
    id              TEXT PRIMARY KEY,
    task_id         TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    trigger_type    TEXT NOT NULL,
    status          TEXT NOT NULL,
    started_at      INTEGER NOT NULL,
    finished_at     INTEGER,
    duration_ms     INTEGER,
    result_type     TEXT,
    result_payload  TEXT,
    summary_line    TEXT
);
CREATE TABLE settings (
    key    TEXT PRIMARY KEY,
    value  TEXT NOT NULL
);
PRAGMA user_version = 2;
"#;
        {
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch(v2_schema).unwrap();
            conn.execute(
                "INSERT INTO tasks (
                    id, title, user_input, task_prompt, what_it_does, expected_result,
                    cron_expr, schedule_human_zh, schedule_human_en, output_mode, icon_type,
                    enabled, webhook_enabled, webhook_token, created_at, updated_at
                 ) VALUES (
                    'v2-task', '每日油价', '每天十点查油价', '查油价', '在做什么', '预期方案',
                    '0 10 * * *', '每天 上午 10:00', 'Daily at 10:00', 'table', 'amber',
                    1, 0, 'v2-token', 1, 1
                 )",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO task_runs (
                    id, task_id, trigger_type, status, started_at, result_type,
                    result_payload, summary_line
                 ) VALUES (
                    'v2-run', 'v2-task', 'schedule', 'success', 5, 'table',
                    '{}', '共 1 行数据'
                 )",
                [],
            )
            .unwrap();
        }

        let db = Db::open(&path).expect("the v2 database opens");
        let version: i64 = db
            .connection()
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap();
        assert_eq!(version, SCHEMA_VERSION);
        assert!(task_exists(&db, "task_run_steps"));
        assert!(table_has_column(db.connection(), "tasks", "steps_json").unwrap());

        // The old task keeps its plan and reads back with empty steps.
        let task = db.get_task("v2-task").unwrap().expect("the old task");
        assert_eq!(task.what_it_does, "在做什么");
        assert_eq!(task.expected_result, "预期方案");
        assert!(task.steps.is_empty());
        assert_eq!(db.list_tasks().unwrap()[0].steps, Vec::new());

        // Old runs list and detail cleanly with no steps.
        let detail = db.get_run_detail("v2-run").unwrap().unwrap();
        assert_eq!(detail.task_title, "每日油价");
        assert!(detail.steps.is_empty());

        // New multi-step tasks and steps work on the migrated database.
        let mut draft = sample_draft();
        draft.steps = vec![
            TaskStep {
                title: "One".to_owned(),
                instruction: "Do one".to_owned(),
            },
            TaskStep {
                title: "Two".to_owned(),
                instruction: "Do two".to_owned(),
            },
        ];
        let created = db.create_task(&draft, "查油价").unwrap();
        assert_eq!(created.steps.len(), 2);
        let run = db.begin_run(&created.id, "manual").unwrap();
        let step = db.begin_run_step(&run.id, 0, "One").unwrap();
        db.finish_run_step(&step.id, "success", Some("ok")).unwrap();
        assert_eq!(db.list_run_steps(&run.id).unwrap().len(), 1);

        // Reopening the migrated database is a no-op.
        let path = db.path().to_path_buf();
        drop(db);
        let reopened = Db::open(&path).unwrap();
        let version: i64 = reopened
            .connection()
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap();
        assert_eq!(version, SCHEMA_VERSION);
        assert_eq!(reopened.list_run_steps(&run.id).unwrap().len(), 1);
    }

    #[test]
    fn webhook_url_is_built_from_port_and_token() {
        assert_eq!(
            webhook_url(19820, "abc123"),
            "http://127.0.0.1:19820/trigger/abc123"
        );
    }

    fn webhook_input(url: &str) -> NotificationChannelInput {
        NotificationChannelInput {
            name: "Team alerts".to_owned(),
            kind: "discord_webhook".to_owned(),
            enabled: Some(true),
            config: Some(NotificationChannelConfigInput {
                webhook_url: Some(url.to_owned()),
                thread_id: Some("".to_owned()),
                ..NotificationChannelConfigInput::default()
            }),
            flat: NotificationChannelConfigInput::default(),
        }
    }

    fn bot_input(token: &str) -> NotificationChannelInput {
        NotificationChannelInput {
            name: "Bot DM".to_owned(),
            kind: "discord_bot".to_owned(),
            enabled: Some(true),
            config: Some(NotificationChannelConfigInput {
                bot_token: Some(token.to_owned()),
                default_channel_id: Some("123456".to_owned()),
                ..NotificationChannelConfigInput::default()
            }),
            flat: NotificationChannelConfigInput::default(),
        }
    }

    #[test]
    fn notification_channels_crud_validation_and_secret_masking() {
        let (_dir, db) = open_temp("channels");
        let webhook_url = "http://127.0.0.1:9000/api/webhooks/123/secret-tail";
        let channel = db
            .create_notification_channel(&webhook_input(webhook_url))
            .unwrap();
        assert_eq!(channel.name, "Team alerts");
        assert_eq!(channel.kind, "discord_webhook");
        assert!(channel.enabled);
        assert!(channel.has_secret);
        assert_eq!(channel.secret_preview, "…t-tail");
        assert_eq!(channel.webhook_url, webhook_url);

        // The serialized channel never leaks the raw webhook URL.
        let json = serde_json::to_string(&channel).unwrap();
        assert!(json.contains("\"hasSecret\":true"));
        assert!(json.contains("\"secretPreview\":\"…t-tail\""));
        assert!(!json.contains("secret-tail"));
        assert!(!json.contains("webhookUrl"));
        assert!(!json.contains("webhook_url"));

        let listed = db.list_notification_channels().unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, channel.id);
        assert_eq!(
            db.get_notification_channel(&channel.id).unwrap().unwrap().id,
            channel.id
        );
        assert!(db.get_notification_channel("missing").unwrap().is_none());

        // Empty secret on update preserves the stored one while name/thread change.
        let update = NotificationChannelInput {
            name: "Renamed".to_owned(),
            kind: "discord_webhook".to_owned(),
            enabled: Some(false),
            config: Some(NotificationChannelConfigInput {
                webhook_url: Some("".to_owned()),
                thread_id: Some("777".to_owned()),
                ..NotificationChannelConfigInput::default()
            }),
            flat: NotificationChannelConfigInput::default(),
        };
        let updated = db
            .update_notification_channel(&channel.id, &update)
            .unwrap()
            .unwrap();
        assert_eq!(updated.name, "Renamed");
        assert!(!updated.enabled);
        assert_eq!(updated.thread_id, "777");
        assert_eq!(updated.webhook_url, webhook_url);
        assert_eq!(updated.secret_preview, "…t-tail");

        // Omitting non-secret config fields preserves them too.
        let rename_only = NotificationChannelInput {
            name: "Renamed again".to_owned(),
            kind: "discord_webhook".to_owned(),
            ..NotificationChannelInput::default()
        };
        let renamed = db
            .update_notification_channel(&channel.id, &rename_only)
            .unwrap()
            .unwrap();
        assert!(!renamed.enabled);
        assert_eq!(renamed.thread_id, "777");
        assert_eq!(renamed.webhook_url, webhook_url);

        // Bot channel stores its token, masks it, and preserves it on rename.
        let bot = db.create_notification_channel(&bot_input("supersecrettoken")).unwrap();
        assert_eq!(bot.secret_preview, "…ttoken");
        assert_eq!(bot.default_channel_id, "123456");
        assert!(serde_json::to_string(&bot).unwrap().contains("\"kind\":\"discord_bot\""));
        let bot_update = NotificationChannelInput {
            name: "Bot renamed".to_owned(),
            kind: "discord_bot".to_owned(),
            config: Some(NotificationChannelConfigInput {
                bot_token: Some("".to_owned()),
                default_channel_id: Some("999".to_owned()),
                ..NotificationChannelConfigInput::default()
            }),
            ..NotificationChannelInput::default()
        };
        let bot_updated = db
            .update_notification_channel(&bot.id, &bot_update)
            .unwrap()
            .unwrap();
        assert_eq!(bot_updated.bot_token, "supersecrettoken");
        assert_eq!(bot_updated.default_channel_id, "999");
        assert_eq!(bot_updated.secret_preview, "…ttoken");

        // Invalid inputs are refused.
        let mut bad = webhook_input("https://example.com/api/webhooks/1/x");
        bad.name = "   ".to_owned();
        assert!(db.create_notification_channel(&bad).is_err());
        assert!(db.create_notification_channel(&webhook_input("https://example.com/not-discord")).is_err());
        assert!(db.create_notification_channel(&webhook_input("")).is_err());
        let mut bad_thread = webhook_input(webhook_url);
        bad_thread.config.as_mut().unwrap().thread_id = Some("12a".to_owned());
        assert!(db.create_notification_channel(&bad_thread).is_err());
        let mut bad_kind = webhook_input(webhook_url);
        bad_kind.kind = "telegram_bot".to_owned();
        assert!(db.create_notification_channel(&bad_kind).is_err());
        assert!(db.create_notification_channel(&bot_input("")).is_err());
        let mut bad_channel_id = bot_input("token");
        bad_channel_id.config.as_mut().unwrap().default_channel_id = Some("chan".to_owned());
        assert!(db.create_notification_channel(&bad_channel_id).is_err());
        // Switching kind without supplying a new secret fails validation.
        let switch_kind = NotificationChannelInput {
            name: "Switch".to_owned(),
            kind: "discord_bot".to_owned(),
            ..NotificationChannelInput::default()
        };
        assert!(db.update_notification_channel(&channel.id, &switch_kind).is_err());
        assert!(db.update_notification_channel("missing", &rename_only).unwrap().is_none());

        assert!(db.delete_notification_channel(&channel.id).unwrap());
        assert!(!db.delete_notification_channel(&channel.id).unwrap());
        assert_eq!(db.list_notification_channels().unwrap().len(), 1);

        // Real Discord webhook URLs are accepted.
        for url in [
            "https://discord.com/api/webhooks/1/a",
            "https://discordapp.com/api/webhooks/1/a",
            "https://ptb.discord.com/api/webhooks/1/a",
            "https://canary.discord.com/api/webhooks/1/a",
        ] {
            db.create_notification_channel(&webhook_input(url)).unwrap();
        }
    }

    #[test]
    fn notification_channel_input_accepts_nested_and_flat_json() {
        let nested: NotificationChannelInput = serde_json::from_str(
            r#"{"name":"Alerts","kind":"discord_webhook","enabled":false,
                "config":{"webhookUrl":"https://discord.com/api/webhooks/1/a","threadId":"42"}}"#,
        )
        .unwrap();
        assert_eq!(nested.name, "Alerts");
        assert!(!nested.enabled.unwrap());
        let config = nested.effective_config();
        assert_eq!(
            config.webhook_url.as_deref(),
            Some("https://discord.com/api/webhooks/1/a")
        );
        assert_eq!(config.thread_id.as_deref(), Some("42"));

        let flat: NotificationChannelInput = serde_json::from_str(
            r#"{"name":"Bot","kind":"discord_bot",
                "botToken":"secret","defaultChannelId":"123"}"#,
        )
        .unwrap();
        let config = flat.effective_config();
        assert_eq!(config.bot_token.as_deref(), Some("secret"));
        assert_eq!(config.default_channel_id.as_deref(), Some("123"));
        assert_eq!(flat.enabled, None);
    }

    #[test]
    fn task_notifications_bind_validate_and_cascade() {
        let (_dir, db) = open_temp("task-notifications");
        let task = db.create_task(&sample_draft(), "查油价").unwrap();
        let other = db
            .create_task(
                &TaskDraft {
                    title: "另一个任务".to_owned(),
                    ..sample_draft()
                },
                "查油价",
            )
            .unwrap();
        let webhook = db
            .create_notification_channel(&webhook_input(
                "http://127.0.0.1:9000/api/webhooks/1/secret",
            ))
            .unwrap();
        let bot = db.create_notification_channel(&bot_input("bot-token")).unwrap();

        assert!(task.notifications.is_empty());
        let bindings = vec![
            TaskNotificationBinding {
                channel_id: webhook.id.clone(),
                trigger_on: "always".to_owned(),
                target_override: "".to_owned(),
            },
            TaskNotificationBinding {
                channel_id: bot.id.clone(),
                trigger_on: "failed".to_owned(),
                target_override: "777".to_owned(),
            },
        ];
        let saved = db.set_task_notifications(&task.id, &bindings).unwrap();
        assert_eq!(saved, bindings);
        assert_eq!(db.get_task_notifications(&task.id).unwrap(), bindings);
        assert_eq!(db.get_task(&task.id).unwrap().unwrap().notifications, bindings);
        assert_eq!(db.list_tasks().unwrap().iter().find(|t| t.id == task.id).unwrap().notifications, bindings);
        assert!(db.get_task(&other.id).unwrap().unwrap().notifications.is_empty());

        // Validation rejects unknown channels, bad triggers, bad overrides, missing tasks.
        assert!(db.set_task_notifications("missing-task", &[]).is_err());
        assert!(
            db.set_task_notifications(
                &task.id,
                &[TaskNotificationBinding {
                    channel_id: "missing-channel".to_owned(),
                    trigger_on: "always".to_owned(),
                    target_override: "".to_owned(),
                }]
            )
            .is_err()
        );
        for trigger in ["", "sometimes"] {
            assert!(
                db.set_task_notifications(
                    &task.id,
                    &[TaskNotificationBinding {
                        channel_id: bot.id.clone(),
                        trigger_on: trigger.to_owned(),
                        target_override: "".to_owned(),
                    }]
                )
                .is_err()
            );
        }
        assert!(
            db.set_task_notifications(
                &task.id,
                &[TaskNotificationBinding {
                    channel_id: bot.id.clone(),
                    trigger_on: "success".to_owned(),
                    target_override: "chan-a".to_owned(),
                }]
            )
            .is_err()
        );

        // Duplicate channel ids collapse to the last one.
        let deduped = db
            .set_task_notifications(
                &task.id,
                &[
                    TaskNotificationBinding {
                        channel_id: bot.id.clone(),
                        trigger_on: "always".to_owned(),
                        target_override: "".to_owned(),
                    },
                    TaskNotificationBinding {
                        channel_id: bot.id.clone(),
                        trigger_on: "success".to_owned(),
                        target_override: "888".to_owned(),
                    },
                ],
            )
            .unwrap();
        assert_eq!(deduped.len(), 1);
        assert_eq!(deduped[0].trigger_on, "success");
        assert_eq!(deduped[0].target_override, "888");

        // Deleting a channel cascades to its bindings.
        db.set_task_notifications(&task.id, &bindings).unwrap();
        assert!(db.delete_notification_channel(&bot.id).unwrap());
        let remaining = db.get_task_notifications(&task.id).unwrap();
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].channel_id, webhook.id);

        // Deleting the task cascades to the remaining binding.
        assert!(db.delete_task(&task.id).unwrap());
        assert!(db.get_task_notifications(&task.id).unwrap().is_empty());
        let count: i64 = db
            .connection()
            .query_row("SELECT COUNT(*) FROM task_notifications", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 0);
    }

    #[test]
    fn opening_a_v3_database_adds_notification_tables_without_losing_tasks() {
        let dir = TempDir::new("migrate-v3");
        let path = dir.db_path();
        let task_id = {
            let db = Db::open(&path).unwrap();
            let task = db.create_task(&sample_draft(), "查油价").unwrap();
            // Roll the schema back to v3 by dropping the v4 tables.
            db.connection()
                .execute_batch(
                    "DROP TABLE task_notifications;
                     DROP TABLE notification_channels;
                     PRAGMA user_version = 3;",
                )
                .unwrap();
            task.id
        };

        let db = Db::open(&path).unwrap();
        let version: i64 = db
            .connection()
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap();
        assert_eq!(version, SCHEMA_VERSION);
        assert!(task_exists(&db, "notification_channels"));
        assert!(task_exists(&db, "task_notifications"));
        let task = db.get_task(&task_id).unwrap().expect("old task kept");
        assert!(task.notifications.is_empty());
        assert!(db.list_notification_channels().unwrap().is_empty());
        db.create_notification_channel(&webhook_input(
            "http://127.0.0.1:9000/api/webhooks/1/secret",
        ))
        .unwrap();
    }

    fn telegram_input(token: &str, chat_id: &str) -> NotificationChannelInput {
        NotificationChannelInput {
            name: "Telegram Alerts".to_owned(),
            kind: "telegram_bot".to_owned(),
            enabled: Some(true),
            config: Some(NotificationChannelConfigInput {
                bot_token: Some(token.to_owned()),
                default_chat_id: Some(chat_id.to_owned()),
                thread_id: Some("".to_owned()),
                ..NotificationChannelConfigInput::default()
            }),
            flat: NotificationChannelConfigInput::default(),
        }
    }

    #[test]
    fn telegram_bot_channels_crud_validation_and_secret_masking() {
        let (_dir, db) = open_temp("telegram-channels");
        let token = "123456:ABC-DEF_ghijklmnop";
        let channel = db
            .create_notification_channel(&telegram_input(token, "-1001234567890"))
            .unwrap();
        assert_eq!(channel.kind, "telegram_bot");
        assert_eq!(channel.default_chat_id, "-1001234567890");
        assert_eq!(channel.default_channel_id, "");
        assert!(channel.has_secret);
        assert_eq!(channel.secret_preview, "…klmnop");
        assert!(channel.enabled);
        let json = serde_json::to_string(&channel).unwrap();
        assert!(json.contains("\"kind\":\"telegram_bot\""));
        assert!(json.contains("\"defaultChatId\":\"-1001234567890\""));
        assert!(!json.contains("ABC-DEF_ghijklmnop"));
        assert!(!json.contains("\"botToken\""));

        // Empty secret on update preserves the stored token while chat/topic change.
        let update = NotificationChannelInput {
            name: "Telegram Renamed".to_owned(),
            kind: "telegram_bot".to_owned(),
            enabled: Some(false),
            config: Some(NotificationChannelConfigInput {
                bot_token: Some("".to_owned()),
                default_chat_id: Some("@my_channel".to_owned()),
                thread_id: Some("42".to_owned()),
                ..NotificationChannelConfigInput::default()
            }),
            flat: NotificationChannelConfigInput::default(),
        };
        let updated = db
            .update_notification_channel(&channel.id, &update)
            .unwrap()
            .unwrap();
        assert_eq!(updated.name, "Telegram Renamed");
        assert!(!updated.enabled);
        assert_eq!(updated.default_chat_id, "@my_channel");
        assert_eq!(updated.thread_id, "42");
        assert_eq!(updated.bot_token, token);
        assert_eq!(updated.secret_preview, "…klmnop");

        // Omitting config fields preserves the non-secret fields too.
        let rename_only = NotificationChannelInput {
            name: "Telegram again".to_owned(),
            kind: "telegram_bot".to_owned(),
            ..NotificationChannelInput::default()
        };
        let renamed = db
            .update_notification_channel(&channel.id, &rename_only)
            .unwrap()
            .unwrap();
        assert_eq!(renamed.default_chat_id, "@my_channel");
        assert_eq!(renamed.thread_id, "42");
        assert_eq!(renamed.bot_token, token);

        // Numeric, negative, and @username chat IDs are all accepted.
        for chat_id in ["123456", "-1001234567890", "@abc", "@my_channel_1"] {
            let created = db
                .create_notification_channel(&telegram_input(token, chat_id))
                .unwrap();
            assert_eq!(created.default_chat_id, chat_id);
        }
        // An empty default chat ID is optional.
        db.create_notification_channel(&telegram_input(token, "")).unwrap();

        // Invalid tokens, chat IDs, and topic IDs are refused.
        for bad_token in ["", "   ", "bad token", "token\nline"] {
            assert!(
                db.create_notification_channel(&telegram_input(bad_token, "123456"))
                    .is_err(),
                "token should be rejected: {bad_token:?}"
            );
        }
        for bad_chat in ["chan-a", "+123", "@ab", "@abc-def", "@abc def", "--1", "-"] {
            assert!(
                db.create_notification_channel(&telegram_input(token, bad_chat))
                    .is_err(),
                "chat id should be rejected: {bad_chat}"
            );
        }
        let mut bad_topic = telegram_input(token, "123456");
        bad_topic.config.as_mut().unwrap().thread_id = Some("12a".to_owned());
        assert!(db.create_notification_channel(&bad_topic).is_err());

        // Flat JSON with the Telegram camelCase fields also parses.
        let flat: NotificationChannelInput = serde_json::from_str(
            r#"{"name":"TG","kind":"telegram_bot","botToken":"token","defaultChatId":"@channel","threadId":"7"}"#,
        )
        .unwrap();
        let config = flat.effective_config();
        assert_eq!(config.bot_token.as_deref(), Some("token"));
        assert_eq!(config.default_chat_id.as_deref(), Some("@channel"));
        assert_eq!(config.thread_id.as_deref(), Some("7"));

        assert!(db.delete_notification_channel(&channel.id).unwrap());
        assert!(!db.delete_notification_channel(&channel.id).unwrap());
    }

    #[test]
    fn telegram_task_bindings_validate_overrides_by_channel_kind() {
        let (_dir, db) = open_temp("telegram-bindings");
        let task = db.create_task(&sample_draft(), "查油价").unwrap();
        let telegram = db
            .create_notification_channel(&telegram_input("123456:token", "123456"))
            .unwrap();
        let discord = db.create_notification_channel(&bot_input("bot-token")).unwrap();

        for target in ["-1001234567890", "123456", "@my_channel"] {
            let bindings = db
                .set_task_notifications(
                    &task.id,
                    &[TaskNotificationBinding {
                        channel_id: telegram.id.clone(),
                        trigger_on: "always".to_owned(),
                        target_override: target.to_owned(),
                    }],
                )
                .unwrap();
            assert_eq!(bindings[0].target_override, target);
        }
        for bad in ["chan-a", "@ab", "12abc", "+123"] {
            assert!(
                db.set_task_notifications(
                    &task.id,
                    &[TaskNotificationBinding {
                        channel_id: telegram.id.clone(),
                        trigger_on: "always".to_owned(),
                        target_override: bad.to_owned(),
                    }]
                )
                .is_err(),
                "telegram override should be rejected: {bad}"
            );
        }
        // Discord channels still require digits only, even for @usernames.
        for bad in ["@channel", "-123", "chan-a"] {
            assert!(
                db.set_task_notifications(
                    &task.id,
                    &[TaskNotificationBinding {
                        channel_id: discord.id.clone(),
                        trigger_on: "always".to_owned(),
                        target_override: bad.to_owned(),
                    }]
                )
                .is_err(),
                "discord override should be rejected: {bad}"
            );
        }
    }
}
