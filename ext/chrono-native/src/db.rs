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
pub const SCHEMA_VERSION: i64 = 3;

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

        self.get_settings()
    }

    // ---- tasks ------------------------------------------------------------

    /// Every task, newest first, with the status of its latest run.
    pub fn list_tasks(&self) -> Result<Vec<TaskItem>, DbError> {
        let mut stmt = self.conn.prepare(
            "SELECT t.id, t.title, t.user_input, t.task_prompt,
                    t.what_it_does, t.expected_result, t.cron_expr,
                    t.schedule_human_zh, t.schedule_human_en, t.output_mode,
                    t.icon_type, t.enabled, t.webhook_enabled, t.webhook_token,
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
            tasks.push(row?);
        }
        Ok(tasks)
    }

    /// One task, if it exists.
    pub fn get_task(&self, task_id: &str) -> Result<Option<TaskItem>, DbError> {
        let task = self
            .conn
            .query_row(
                "SELECT id, title, user_input, task_prompt,
                        what_it_does, expected_result, cron_expr,
                        schedule_human_zh, schedule_human_en, output_mode,
                        icon_type, enabled, webhook_enabled, webhook_token,
                        last_fired_minute, created_at, updated_at, steps_json
                   FROM tasks WHERE id = ?1",
                params![task_id],
                task_from_row,
            )
            .optional()?;
        Ok(task)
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
                icon_type, enabled, webhook_enabled, webhook_token,
                last_fired_minute, created_at, updated_at, steps_json
             ) VALUES (
                ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 1, 1, ?12, NULL, ?13, ?13, ?14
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
                    updated_at = ?12,
                    steps_json = ?13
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
        enabled: row.get(11)?,
        webhook_enabled: row.get(12)?,
        webhook_token: row.get(13)?,
        webhook_url: String::new(),
        last_fired_minute: row.get(14)?,
        last_status: None,
        last_run_at: None,
        next_runs: Vec::new(),
        steps: parse_steps_json(&row.get::<_, String>(17)?),
        created_at: row.get(15)?,
        updated_at: row.get(16)?,
    })
}

fn parse_steps_json(raw: &str) -> Vec<TaskStep> {
    if raw.trim().is_empty() {
        return Vec::new();
    }
    serde_json::from_str::<Vec<TaskStep>>(raw).unwrap_or_default()
}

fn task_with_last_run_from_row(row: &Row<'_>) -> rusqlite::Result<TaskItem> {
    let mut task = task_from_row(row)?;
    task.last_status = row.get(18)?;
    task.last_run_at = row.get(19)?;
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

        let patch = parse_settings_patch(
            r#"{"locale":"en","theme":"light","webhookPort":19821,"hideOnClose":false}"#,
        )
        .unwrap();
        let updated = db.update_settings(&patch).unwrap();
        assert_eq!(updated.locale, "en");
        assert_eq!(updated.theme, "light");
        assert_eq!(updated.webhook_port, 19821);
        assert!(!updated.hide_on_close);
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
}
