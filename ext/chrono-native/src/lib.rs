//! The app's Rust, an nshm of its own (`nsh.json` `"dependencies"`): what
//! `App.tsx` imports from `chrono-native`. Their TypeScript declarations are
//! generated from these types into `.nsh/types/chrono-native.d.ts`.
//!
//! [`ChronoCore`] is the app's core: it owns the SQLite database (`db.rs`),
//! finds the tools Cadence drives (`env.rs`), answers the TSX layer with JSON
//! strings, and — once `init_runtime` runs — keeps the in-process scheduler
//! (`scheduler.rs`) and the loopback trigger service (`webhook.rs`) alive.
//! Task executions run on the engine in `opencode.rs`. The starter `Badge`,
//! `Format` and `Counter` exports stay while the app is being built out.

mod db;
mod env;
mod notify;
mod opencode;
mod report_html;
mod scheduler;
mod webhook;

use std::path::PathBuf;
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use uuid::Uuid;

use nsh_base::theme;
use nsh_core::prelude::*;
use serde_json::json;

/// The process-wide database handle, opened on first use.
static DB: Mutex<Option<db::Db>> = Mutex::new(None);

/// What the first [`ChronoCore::init_runtime`] call started, so later calls
/// are cheap and idempotent.
struct RuntimeState {
    db_path: PathBuf,
    webhook_port: u16,
    error_message: Option<String>,
}

/// The runtime started by `init_runtime`, if it has run yet.
static RUNTIME: Mutex<Option<RuntimeState>> = Mutex::new(None);

/// What the nshm exports to TSX, imported from `chrono-native`.
#[native_module("chrono-native")]
fn native(registry: &mut Registry) {
    registry
        .register::<Badge>()
        .module::<Format>()
        .class::<Counter>()
        .module::<ChronoCore>();
}

fn with_db<T>(run: impl FnOnce(&db::Db) -> Result<T, db::DbError>) -> Result<T, String> {
    let mut slot = DB
        .lock()
        .map_err(|_| "数据库连接不可用，请重启应用".to_owned())?;
    if slot.is_none() {
        *slot = Some(db::Db::open_default().map_err(|error| error.to_string())?);
    }
    let db = slot.as_ref().expect("the database was just opened");
    run(db).map_err(|error| error.to_string())
}

/// The configured notification relay, or `None` when no relay URL is saved.
pub(crate) fn notification_relay() -> Option<notify::RelayConfig> {
    let settings = with_db(|db| db.get_settings()).ok()?;
    let url = settings.notification_relay_url.trim().to_owned();
    if url.is_empty() {
        return None;
    }
    Some(notify::RelayConfig {
        url,
        key: settings.notification_relay_key.trim().to_owned(),
    })
}

/// The configured report hosting base URL, or `None` when hosting is disabled.
pub(crate) fn report_base_url() -> Option<String> {
    let settings = with_db(|db| db.get_settings()).ok()?;
    let url = settings.report_base_url.trim().to_owned();
    if url.is_empty() { None } else { Some(url) }
}

/// The shared relay key used by both the notification relay and report upload.
pub(crate) fn notification_relay_key() -> Option<String> {
    let settings = with_db(|db| db.get_settings()).ok()?;
    let key = settings.notification_relay_key.trim().to_owned();
    if key.is_empty() { None } else { Some(key) }
}

/// This device's stable report-path id, generating one on first use.
pub(crate) fn ensure_device_id() -> Option<String> {
    with_db(|db| db.ensure_device_id())
        .ok()
        .map(|id| id.trim().to_owned())
        .filter(|id| !id.is_empty())
}

/// The device name notifications carry: the saved setting, falling back
/// to this machine's name when it is empty. `None` when neither is available.
pub(crate) fn device_name() -> Option<String> {
    let configured = with_db(|db| db.get_settings())
        .map(|settings| settings.device_name)
        .unwrap_or_default();
    let device_name = if configured.trim().is_empty() {
        env::default_device_name()
    } else {
        configured
    };
    let trimmed = device_name.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_owned())
    }
}

fn fill_webhook_urls(tasks: &mut [db::TaskItem], port: u16) {
    for task in tasks {
        task.webhook_url = db::webhook_url(port, &task.webhook_token);
    }
}

/// A settings response: the settings themselves, or the defaults carrying
/// the error, so the UI always has something usable to render.
fn settings_response(result: Result<db::Settings, String>) -> String {
    match result {
        Ok(settings) => serde_json::to_string(&settings).unwrap_or_else(|_| "{}".to_owned()),
        Err(message) => {
            let mut value =
                serde_json::to_value(db::Settings::default()).unwrap_or_else(|_| json!({}));
            if let Some(map) = value.as_object_mut() {
                map.insert("errorMessage".to_owned(), json!(message));
            }
            value.to_string()
        }
    }
}

fn error_message(locale: &str, zh: &str, en: &str) -> String {
    if locale.to_ascii_lowercase().starts_with("en") {
        en.to_owned()
    } else {
        zh.to_owned()
    }
}

/// Whether the background scheduler and trigger service should stay off.
///
/// Headless tests set `CHRONO_NO_BG=1` so `init_runtime` opens the database
/// without spawning threads or binding a port.
pub(crate) fn background_services_disabled() -> bool {
    match std::env::var("CHRONO_NO_BG") {
        Ok(value) => matches!(
            value.trim().to_ascii_lowercase().as_str(),
            "1" | "true" | "yes" | "on"
        ),
        Err(_) => false,
    }
}

/// The locale to answer in: the caller's when it said one, otherwise the
/// configured UI locale, otherwise Chinese.
fn effective_locale(locale: &str) -> String {
    let trimmed = locale.trim();
    if !trimmed.is_empty() {
        return trimmed.to_owned();
    }
    with_db(|db| db.get_settings())
        .map(|settings| settings.locale)
        .unwrap_or_else(|_| "zh-CN".to_owned())
}

/// The model intent parsing runs on: the one Settings holds, or the first
/// model `opencode models` lists when none is configured.
fn intent_model() -> Result<String, String> {
    let configured = with_db(|db| db.get_settings())
        .map(|settings| settings.opencode_model)
        .unwrap_or_default();
    let configured = configured.trim();
    if !configured.is_empty() {
        return Ok(configured.to_owned());
    }
    env::list_models(false)?
        .into_iter()
        .next()
        .ok_or_else(|| "OpenCode 没有报告任何可用模型".to_owned())
}

/// The client intent parsing runs through, or the friendly error to show.
fn intent_client() -> Result<opencode::IntentClient, opencode::IntentError> {
    let path = env::opencode_path().ok_or_else(|| {
        opencode::IntentError::Unavailable("the opencode executable was not found".to_owned())
    })?;
    let model = intent_model().map_err(opencode::IntentError::Unavailable)?;
    Ok(opencode::IntentClient::new(path, model))
}

/// `{ ok, draft, errorMessage }`, as the TSX layer reads it.
fn intent_response(
    result: Result<opencode::IntentDraft, opencode::IntentError>,
    locale: &str,
) -> String {
    match result {
        Ok(draft) => json!({
            "ok": true,
            "draft": draft,
            "errorMessage": null,
        })
        .to_string(),
        Err(error) => json!({
            "ok": false,
            "draft": null,
            "errorMessage": error.friendly_message(locale),
        })
        .to_string(),
    }
}

/// Cadence's core: persistence, environment checks, and task management.
#[module]
pub struct ChronoCore;

#[module]
impl ChronoCore {
    /// Opens the database, recovers runs a previous launch left running, and
    /// starts the scheduler and the local trigger service. Calling it again
    /// returns the same runtime unchanged.
    pub fn init_runtime() -> String {
        let mut slot = match RUNTIME.lock() {
            Ok(slot) => slot,
            Err(_) => {
                return json!({
                    "ok": false,
                    "webhookPort": db::DEFAULT_WEBHOOK_PORT,
                    "dbPath": "",
                    "errorMessage": "运行时状态不可用，请重启应用",
                })
                .to_string();
            }
        };

        if let Some(state) = slot.as_ref() {
            let mut response = json!({
                "ok": true,
                "webhookPort": state.webhook_port,
                "dbPath": state.db_path.to_string_lossy(),
            });
            if let Some(message) = &state.error_message {
                response["errorMessage"] = json!(message);
            }
            return response.to_string();
        }

        let opened = with_db(|db| {
            db.recover_interrupted_runs()?;
            let settings = db.get_settings()?;
            Ok((db.path().to_path_buf(), settings.webhook_port))
        });

        let (db_path, preferred_port) = match opened {
            Ok(opened) => opened,
            Err(message) => {
                return json!({
                    "ok": false,
                    "webhookPort": db::DEFAULT_WEBHOOK_PORT,
                    "dbPath": "",
                    "errorMessage": message,
                })
                .to_string();
            }
        };

        let manager = opencode::global_manager();
        // Open every background database connection before anything can
        // start a run: opening a database recovers runs a previous process
        // left behind, and that must never see this process's own work.
        let _ = manager.ensure_db_open();
        let background_disabled = background_services_disabled();
        let (webhook_port, webhook_error) = if background_disabled {
            (preferred_port, None)
        } else {
            match webhook::ensure_started(&manager, preferred_port) {
                Ok(port) => (port, None),
                Err(message) => (preferred_port, Some(message)),
            }
        };
        if !background_disabled {
            let _ = scheduler::ensure_started(manager.clone());
        }

        let state = RuntimeState {
            db_path,
            webhook_port,
            error_message: webhook_error,
        };
        let mut response = json!({
            "ok": true,
            "webhookPort": state.webhook_port,
            "dbPath": state.db_path.to_string_lossy(),
        });
        if let Some(message) = &state.error_message {
            response["errorMessage"] = json!(message);
        }
        *slot = Some(state);
        response.to_string()
    }

    /// Whether the `opencode` CLI and the Ego Lite browser are installed.
    pub fn check_environment() -> String {
        serde_json::to_string(&env::check_environment()).unwrap_or_else(|_| {
            json!({
                "opencodeInstalled": false,
                "opencodePath": null,
                "egoLiteInstalled": false,
                "egoLitePath": null,
            })
            .to_string()
        })
    }

    /// The models `opencode models` lists, from the cache unless
    /// `force_refresh` asks OpenCode again.
    pub fn list_models(force_refresh: bool) -> String {
        match env::list_models(force_refresh) {
            Ok(models) => json!({ "ok": true, "models": models }).to_string(),
            Err(message) => json!({
                "ok": false,
                "models": [],
                "errorMessage": message,
            })
            .to_string(),
        }
    }

    /// Every setting, with defaults for the ones never changed.
    pub fn get_settings() -> String {
        settings_response(with_db(|db| db.get_settings()))
    }

    /// Writes the settings `patch_json` carries and returns all of them.
    pub fn update_settings(patch_json: String) -> String {
        match db::parse_settings_patch(&patch_json) {
            Ok(patch) => settings_response(with_db(|db| db.update_settings(&patch))),
            Err(error) => settings_response(Err(error.to_string())),
        }
    }

    /// Every task, newest first, with the status of its latest run.
    pub fn list_tasks() -> String {
        match with_db(|db| {
            let mut tasks = db.list_tasks()?;
            let port = db.get_settings()?.webhook_port;
            fill_webhook_urls(&mut tasks, port);
            for task in &mut tasks {
                task.next_runs = scheduler::next_trigger_times(&task.cron_expr, 3);
            }
            Ok(tasks)
        }) {
            Ok(tasks) => json!({ "ok": true, "tasks": tasks }).to_string(),
            Err(message) => json!({
                "ok": false,
                "tasks": [],
                "errorMessage": message,
            })
            .to_string(),
        }
    }

    /// Stores a confirmed draft (`draft_json`) as a task.
    pub fn create_task(draft_json: String, user_input: String) -> String {
        let draft: db::TaskDraft = match serde_json::from_str(&draft_json) {
            Ok(draft) => draft,
            Err(error) => {
                return json!({
                    "ok": false,
                    "task": null,
                    "errorMessage": format!("任务信息不完整：{error}"),
                })
                .to_string();
            }
        };
        match with_db(|db| {
            let mut task = db.create_task(&draft, &user_input)?;
            let port = db.get_settings()?.webhook_port;
            task.webhook_url = db::webhook_url(port, &task.webhook_token);
            task.next_runs = scheduler::next_trigger_times(&task.cron_expr, 3);
            Ok(task)
        }) {
            Ok(task) => json!({ "ok": true, "task": task }).to_string(),
            Err(message) => json!({
                "ok": false,
                "task": null,
                "errorMessage": message,
            })
            .to_string(),
        }
    }

    /// Updates an existing task in place, preserving its history and webhook link.
    pub fn update_task(task_id: String, draft_json: String, user_input: String) -> String {
        let draft: db::TaskDraft = match serde_json::from_str(&draft_json) {
            Ok(draft) => draft,
            Err(error) => {
                return json!({
                    "ok": false,
                    "task": null,
                    "errorMessage": format!("任务信息不完整：{error}"),
                })
                .to_string();
            }
        };
        match with_db(|db| {
            let Some(mut task) = db.update_task(&task_id, &draft, &user_input)? else {
                return Ok(None);
            };
            let port = db.get_settings()?.webhook_port;
            task.webhook_url = db::webhook_url(port, &task.webhook_token);
            task.next_runs = scheduler::next_trigger_times(&task.cron_expr, 3);
            Ok(Some(task))
        }) {
            Ok(Some(task)) => json!({ "ok": true, "task": task }).to_string(),
            Ok(None) => json!({
                "ok": false,
                "task": null,
                "errorMessage": "任务不存在或已被删除",
            })
            .to_string(),
            Err(message) => json!({
                "ok": false,
                "task": null,
                "errorMessage": message,
            })
            .to_string(),
        }
    }

    /// Turns a task's schedule on or off.
    pub fn toggle_task(task_id: String, enabled: bool) -> String {
        match with_db(|db| db.toggle_task(&task_id, enabled)) {
            Ok(true) => json!({ "ok": true }).to_string(),
            Ok(false) => json!({
                "ok": false,
                "errorMessage": "任务不存在或已被删除",
            })
            .to_string(),
            Err(message) => json!({ "ok": false, "errorMessage": message }).to_string(),
        }
    }

    /// Turns a task's webhook trigger on or off.
    pub fn toggle_task_webhook(task_id: String, enabled: bool) -> String {
        match with_db(|db| db.toggle_task_webhook(&task_id, enabled)) {
            Ok(true) => json!({ "ok": true }).to_string(),
            Ok(false) => json!({
                "ok": false,
                "errorMessage": "任务不存在或已被删除",
            })
            .to_string(),
            Err(message) => json!({ "ok": false, "errorMessage": message }).to_string(),
        }
    }

    /// Replaces a task's webhook token and returns its new trigger URL.
    pub fn reset_task_webhook_token(task_id: String) -> String {
        match with_db(|db| {
            let token = db.reset_task_webhook_token(&task_id)?;
            let port = db.get_settings()?.webhook_port;
            Ok(db::webhook_url(port, &token))
        }) {
            Ok(webhook_url) => json!({ "ok": true, "webhookUrl": webhook_url }).to_string(),
            Err(message) => json!({
                "ok": false,
                "webhookUrl": null,
                "errorMessage": message,
            })
            .to_string(),
        }
    }

    /// Deletes a task and its history.
    pub fn delete_task(task_id: String) -> String {
        match with_db(|db| db.delete_task(&task_id)) {
            Ok(true) => json!({ "ok": true }).to_string(),
            Ok(false) => json!({
                "ok": false,
                "errorMessage": "任务不存在或已被删除",
            })
            .to_string(),
            Err(message) => json!({ "ok": false, "errorMessage": message }).to_string(),
        }
    }

    /// A task's history, newest first. `filter` is `all` or `failed`; an
    /// empty `task_id` spans every task.
    pub fn list_task_runs(task_id: String, filter: String, limit: u32, offset: u32) -> String {
        match with_db(|db| db.list_task_runs(&task_id, &filter, limit, offset)) {
            Ok(page) => json!({
                "ok": true,
                "total": page.total,
                "runs": page.runs,
            })
            .to_string(),
            Err(message) => json!({
                "ok": false,
                "total": 0,
                "runs": [],
                "errorMessage": message,
            })
            .to_string(),
        }
    }

    /// One run's full result.
    pub fn get_run_detail(run_id: String) -> String {
        match with_db(|db| db.get_run_detail(&run_id)) {
            Ok(Some(run)) => json!({ "ok": true, "run": run }).to_string(),
            Ok(None) => json!({
                "ok": false,
                "run": null,
                "errorMessage": "执行记录不存在",
            })
            .to_string(),
            Err(message) => json!({
                "ok": false,
                "run": null,
                "errorMessage": message,
            })
            .to_string(),
        }
    }

    /// Every notification channel, with secrets masked.
    pub fn list_notification_channels() -> String {
        match with_db(|db| db.list_notification_channels()) {
            Ok(channels) => json!({ "ok": true, "channels": channels }).to_string(),
            Err(message) => json!({
                "ok": false,
                "channels": [],
                "errorMessage": message,
            })
            .to_string(),
        }
    }

    /// The stored secret of one notification channel, for editing its form.
    /// List calls stay redacted; only the edit dialog asks for this targeted
    /// value so it can prefill the masked input.
    pub fn get_notification_channel_secret(channel_id: String) -> String {
        match with_db(|db| db.get_notification_channel(&channel_id)) {
            Ok(Some(channel)) => json!({
                "ok": true,
                "webhookUrl": channel.webhook_url,
                "botToken": channel.bot_token,
            })
            .to_string(),
            Ok(None) => json!({
                "ok": false,
                "errorMessage": "通知渠道不存在或已被删除",
            })
            .to_string(),
            Err(message) => json!({
                "ok": false,
                "errorMessage": message,
            })
            .to_string(),
        }
    }

    /// Stores a new notification channel from `input_json`.
    pub fn create_notification_channel(input_json: String) -> String {
        let input: db::NotificationChannelInput = match serde_json::from_str(&input_json) {
            Ok(input) => input,
            Err(error) => {
                return json!({
                    "ok": false,
                    "channel": null,
                    "errorMessage": format!("通知渠道信息不完整：{error}"),
                })
                .to_string();
            }
        };
        match with_db(|db| db.create_notification_channel(&input)) {
            Ok(channel) => json!({ "ok": true, "channel": channel }).to_string(),
            Err(message) => json!({
                "ok": false,
                "channel": null,
                "errorMessage": message,
            })
            .to_string(),
        }
    }

    /// Updates an existing notification channel in place.
    pub fn update_notification_channel(channel_id: String, input_json: String) -> String {
        let input: db::NotificationChannelInput = match serde_json::from_str(&input_json) {
            Ok(input) => input,
            Err(error) => {
                return json!({
                    "ok": false,
                    "channel": null,
                    "errorMessage": format!("通知渠道信息不完整：{error}"),
                })
                .to_string();
            }
        };
        match with_db(|db| db.update_notification_channel(&channel_id, &input)) {
            Ok(Some(channel)) => json!({ "ok": true, "channel": channel }).to_string(),
            Ok(None) => json!({
                "ok": false,
                "channel": null,
                "errorMessage": "通知渠道不存在或已被删除",
            })
            .to_string(),
            Err(message) => json!({
                "ok": false,
                "channel": null,
                "errorMessage": message,
            })
            .to_string(),
        }
    }

    /// Deletes a notification channel and its task bindings.
    pub fn delete_notification_channel(channel_id: String) -> String {
        match with_db(|db| db.delete_notification_channel(&channel_id)) {
            Ok(true) => json!({ "ok": true }).to_string(),
            Ok(false) => json!({
                "ok": false,
                "errorMessage": "通知渠道不存在或已被删除",
            })
            .to_string(),
            Err(message) => json!({ "ok": false, "errorMessage": message }).to_string(),
        }
    }

    /// Replaces a task's notification bindings from `bindings_json` (an array).
    pub fn set_task_notifications(task_id: String, bindings_json: String) -> String {
        let bindings: Vec<db::TaskNotificationBinding> = match serde_json::from_str(&bindings_json)
        {
            Ok(bindings) => bindings,
            Err(error) => {
                return json!({
                    "ok": false,
                    "bindings": [],
                    "errorMessage": format!("通知设置不完整：{error}"),
                })
                .to_string();
            }
        };
        match with_db(|db| db.set_task_notifications(&task_id, &bindings)) {
            Ok(bindings) => json!({ "ok": true, "bindings": bindings }).to_string(),
            Err(message) => json!({
                "ok": false,
                "bindings": [],
                "errorMessage": message,
            })
            .to_string(),
        }
    }

    /// Sends a bilingual test message through one channel on a background
    /// thread. Poll with `poll_notification_test(job_id)`.
    pub fn start_test_notification_channel(
        channel_id: String,
        target_override: String,
        locale: String,
    ) -> String {
        let job_id = Uuid::new_v4().to_string();
        if let Ok(mut map) = notification_jobs().lock() {
            map.insert(job_id.clone(), None);
        }
        let id_for_thread = job_id.clone();
        std::thread::spawn(move || {
            let locale = effective_locale(&locale);
            let device_name = device_name();
            let result = match with_db(|db| db.get_notification_channel(&channel_id)) {
                Ok(Some(channel)) => {
                    let relay = notification_relay();
                    match notify::send_test_notification_with_relay_and_device_name(
                        &channel,
                        &target_override,
                        &locale,
                        relay.as_ref(),
                        device_name.as_deref(),
                    ) {
                        Ok(()) => json!({ "ok": true }).to_string(),
                        Err(message) => {
                            json!({ "ok": false, "errorMessage": message }).to_string()
                        }
                    }
                }
                Ok(None) => json!({
                    "ok": false,
                    "errorMessage": error_message(
                        &locale,
                        "通知渠道不存在或已被删除",
                        "This notification channel no longer exists.",
                    ),
                })
                .to_string(),
                Err(message) => json!({ "ok": false, "errorMessage": message }).to_string(),
            };
            if let Ok(mut map) = notification_jobs().lock() {
                map.insert(id_for_thread, Some(result));
            }
        });
        json!({ "ok": true, "jobId": job_id }).to_string()
    }

    /// Checks a background test job started by `start_test_notification_channel`.
    pub fn poll_notification_test(job_id: String) -> String {
        let Ok(mut map) = notification_jobs().lock() else {
            return json!({ "status": "missing" }).to_string();
        };
        match map.get(&job_id) {
            None => json!({ "status": "missing" }).to_string(),
            Some(None) => json!({ "status": "running" }).to_string(),
            Some(Some(_)) => {
                let raw = map.remove(&job_id).flatten().unwrap_or_default();
                let parsed: serde_json::Value = serde_json::from_str(&raw)
                    .unwrap_or_else(|_| json!({ "ok": false, "errorMessage": null }));
                json!({ "status": "done", "result": parsed }).to_string()
            }
        }
    }

    /// Auto-detects Telegram chats that have interacted with a bot on a
    /// background thread. When `bot_token` is blank and `channel_id` names an
    /// existing channel, the stored token is reused so editing a channel never
    /// asks the user to paste it again. Poll with `poll_telegram_chat_detect`.
    pub fn start_detect_telegram_chats(
        bot_token: String,
        channel_id: String,
        locale: String,
    ) -> String {
        let job_id = Uuid::new_v4().to_string();
        if let Ok(mut map) = telegram_detect_jobs().lock() {
            map.insert(job_id.clone(), None);
        }
        let id_for_thread = job_id.clone();
        std::thread::spawn(move || {
            let locale = effective_locale(&locale);
            let mut token = bot_token.trim().to_owned();
            if token.is_empty() && !channel_id.trim().is_empty() {
                match with_db(|db| db.get_notification_channel(channel_id.trim())) {
                    Ok(Some(channel)) => token = channel.bot_token.trim().to_owned(),
                    Ok(None) => {
                        let result = json!({
                            "ok": false,
                            "candidates": [],
                            "errorMessage": error_message(
                                &locale,
                                "通知渠道不存在或已被删除",
                                "This notification channel no longer exists.",
                            ),
                        })
                        .to_string();
                        if let Ok(mut map) = telegram_detect_jobs().lock() {
                            map.insert(id_for_thread, Some(result));
                        }
                        return;
                    }
                    Err(message) => {
                        let result = json!({
                            "ok": false,
                            "candidates": [],
                            "errorMessage": message,
                        })
                        .to_string();
                        if let Ok(mut map) = telegram_detect_jobs().lock() {
                            map.insert(id_for_thread, Some(result));
                        }
                        return;
                    }
                }
            }
            let result = if token.is_empty() {
                json!({
                    "ok": false,
                    "candidates": [],
                    "errorMessage": error_message(
                        &locale,
                        "请先填写 Telegram Bot Token。",
                        "Enter a Telegram bot token first.",
                    ),
                })
                .to_string()
            } else {
                let relay = notification_relay();
                match notify::detect_telegram_chats_with_relay(
                    &token,
                    notify::TELEGRAM_API_BASE,
                    &locale,
                    relay.as_ref(),
                ) {
                    Ok(candidates) => json!({ "ok": true, "candidates": candidates }).to_string(),
                    Err(message) => json!({
                        "ok": false,
                        "candidates": [],
                        "errorMessage": message,
                    })
                    .to_string(),
                }
            };
            if let Ok(mut map) = telegram_detect_jobs().lock() {
                map.insert(id_for_thread, Some(result));
            }
        });
        json!({ "ok": true, "jobId": job_id }).to_string()
    }

    /// Checks a background Telegram chat-detection job started by
    /// `start_detect_telegram_chats`.
    pub fn poll_telegram_chat_detect(job_id: String) -> String {
        let Ok(mut map) = telegram_detect_jobs().lock() else {
            return json!({ "status": "missing" }).to_string();
        };
        match map.get(&job_id) {
            None => json!({ "status": "missing" }).to_string(),
            Some(None) => json!({ "status": "running" }).to_string(),
            Some(Some(_)) => {
                let raw = map.remove(&job_id).flatten().unwrap_or_default();
                let parsed: serde_json::Value = serde_json::from_str(&raw).unwrap_or_else(|_| {
                    json!({ "ok": false, "candidates": [], "errorMessage": null })
                });
                json!({ "status": "done", "result": parsed }).to_string()
            }
        }
    }

    /// Turns the user's sentence into a task draft by asking OpenCode. A bad
    /// answer is retried once inside `opencode`; what comes back either way
    /// is plain-language.
    pub fn parse_intent(user_input: String, locale: String) -> String {
        let locale = effective_locale(&locale);
        if user_input.trim().is_empty() {
            return json!({
                "ok": false,
                "draft": null,
                "errorMessage": error_message(
                    &locale,
                    "先说说想在什么时间、做什么事情吧。",
                    "Tell me what you'd like scheduled and when.",
                ),
            })
            .to_string();
        }
        match intent_client() {
            Ok(client) => intent_response(client.parse_intent(&user_input, &locale), &locale),
            Err(error) => intent_response(Err(error), &locale),
        }
    }

    /// Applies the user's feedback to a draft by asking OpenCode again. When
    /// the answer cannot be used, the draft comes back unchanged beside a
    /// plain-language explanation, so the confirmation card stays usable.
    pub fn refine_intent(draft_json: String, feedback: String, locale: String) -> String {
        let locale = effective_locale(&locale);
        let previous: opencode::IntentDraft = match serde_json::from_str(&draft_json) {
            Ok(previous) => previous,
            Err(_) => {
                return json!({
                    "ok": false,
                    "draft": null,
                    "errorMessage": error_message(
                        &locale,
                        "任务信息不完整，请重新描述一次。",
                        "Something about this task is incomplete. Could you describe it again?",
                    ),
                })
                .to_string();
            }
        };
        if feedback.trim().is_empty() {
            return json!({
                "ok": true,
                "draft": previous,
                "errorMessage": null,
            })
            .to_string();
        }
        let result =
            intent_client().and_then(|client| client.refine_intent(&previous, &feedback, &locale));
        match result {
            Ok(draft) => json!({
                "ok": true,
                "draft": draft,
                "errorMessage": null,
            })
            .to_string(),
            Err(error) => json!({
                "ok": false,
                "draft": previous,
                "errorMessage": error.friendly_message(&locale),
            })
            .to_string(),
        }
    }

    /// Starts `parse_intent` on a background thread so the UI thread never
    /// blocks while OpenCode thinks. Poll with `poll_intent_job(job_id)`.
    pub fn start_parse_intent(user_input: String, locale: String) -> String {
        let job_id = Uuid::new_v4().to_string();
        if let Ok(mut map) = intent_jobs().lock() {
            map.insert(job_id.clone(), None);
        }
        let id_for_thread = job_id.clone();
        std::thread::spawn(move || {
            let result = Self::parse_intent(user_input, locale);
            if let Ok(mut map) = intent_jobs().lock() {
                map.insert(id_for_thread, Some(result));
            }
        });
        json!({ "ok": true, "jobId": job_id }).to_string()
    }

    /// Starts `refine_intent` on a background thread so the UI thread never
    /// blocks while OpenCode thinks. Poll with `poll_intent_job(job_id)`.
    pub fn start_refine_intent(draft_json: String, feedback: String, locale: String) -> String {
        let job_id = Uuid::new_v4().to_string();
        if let Ok(mut map) = intent_jobs().lock() {
            map.insert(job_id.clone(), None);
        }
        let id_for_thread = job_id.clone();
        std::thread::spawn(move || {
            let result = Self::refine_intent(draft_json, feedback, locale);
            if let Ok(mut map) = intent_jobs().lock() {
                map.insert(id_for_thread, Some(result));
            }
        });
        json!({ "ok": true, "jobId": job_id }).to_string()
    }

    /// Checks a background intent job started by `start_parse_intent` or
    /// `start_refine_intent`.
    pub fn poll_intent_job(job_id: String) -> String {
        let Ok(mut map) = intent_jobs().lock() else {
            return json!({ "status": "missing" }).to_string();
        };
        match map.get(&job_id) {
            None => json!({ "status": "missing" }).to_string(),
            Some(None) => json!({ "status": "running" }).to_string(),
            Some(Some(_)) => {
                let raw = map.remove(&job_id).flatten().unwrap_or_default();
                let parsed: serde_json::Value =
                    serde_json::from_str(&raw).unwrap_or_else(|_| json!({ "ok": false, "draft": null, "errorMessage": null }));
                json!({ "status": "done", "result": parsed }).to_string()
            }
        }
    }

    /// Runs a task right away. Returns the run it queued; when the task is
    /// already running, `alreadyRunning` is true and `runId` is that run.
    pub fn run_task_now(task_id: String) -> String {
        let manager = opencode::global_manager();
        match manager.start(&task_id, "manual") {
            Ok(outcome) => json!({
                "ok": true,
                "runId": outcome.run_id,
                "alreadyRunning": outcome.already_running,
            })
            .to_string(),
            Err(opencode::StartError::NotFound) => json!({
                "ok": false,
                "runId": null,
                "alreadyRunning": false,
                "errorMessage": "任务不存在或已被删除",
            })
            .to_string(),
            Err(opencode::StartError::Unavailable(_)) => {
                let locale = effective_locale("");
                json!({
                    "ok": false,
                    "runId": null,
                    "alreadyRunning": false,
                    "errorMessage": error_message(
                        &locale,
                        "任务暂时无法启动，请稍后再试。",
                        "This task couldn't start right now. Please try again in a moment.",
                    ),
                })
                .to_string()
            }
        }
    }

    /// Incremental state changes from the scheduler and the executor: which
    /// tasks changed since the last call, and which are running now.
    pub fn poll_events() -> String {
        let manager = opencode::global_manager();
        json!({
            "changedTaskIds": manager.take_changed_task_ids(),
            "runningTaskIds": manager.running_task_ids(),
        })
        .to_string()
    }
}

fn intent_jobs() -> &'static Mutex<HashMap<String, Option<String>>> {
    static JOBS: OnceLock<Mutex<HashMap<String, Option<String>>>> = OnceLock::new();
    JOBS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn notification_jobs() -> &'static Mutex<HashMap<String, Option<String>>> {
    static JOBS: OnceLock<Mutex<HashMap<String, Option<String>>>> = OnceLock::new();
    JOBS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn telegram_detect_jobs() -> &'static Mutex<HashMap<String, Option<String>>> {
    static JOBS: OnceLock<Mutex<HashMap<String, Option<String>>>> = OnceLock::new();
    JOBS.get_or_init(|| Mutex::new(HashMap::new()))
}

// A component: `<Badge label="…" onPress={…} />`. The function's doc comment
// is the component's in TS, the fields' its props'.
/// The props of [`Badge`].
#[derive(Debug, Clone, PartialEq, Props)]
pub struct BadgeProps {
    /// The text.
    pub label: Prop<SharedString>,
}

/// The events of a [`Badge`].
#[derive(Debug, Clone, PartialEq, Event)]
pub enum BadgeEvent {
    /// The badge was pressed.
    Press,
}

/// A pill with a label; pressing it reports `onPress`.
#[component]
pub fn Badge(props: BadgeProps, cx: Scope<BadgeEvent>) -> impl IntoElement {
    view()
        .px_4()
        .py_2()
        .rounded_full()
        .bg(move || theme().primary)
        .active(|s| s.bg(move || theme().primary.opacity(0.9)))
        .on_press(move || cx.emit(BadgeEvent::Press))
        .child(text(props.label).text_color(move || theme().primary_foreground))
}

/// Text helpers.
#[module]
pub struct Format;

// A module: `Format.times(3)`. The struct's doc comment is the module's in
// TS (`#[module]` on it and on this block).
#[module]
impl Format {
    /// "once", "twice", "3 times".
    pub fn times(count: u32) -> String {
        match count {
            1 => "once".to_owned(),
            2 => "twice".to_owned(),
            n => format!("{n} times"),
        }
    }
}

/// A count kept in Rust.
#[class]
pub struct Counter {
    count: u32,
}

// A class: `new Counter()`, `counter.increment()`, `counter.count`.
#[class]
impl Counter {
    /// A counter at 0.
    pub fn new() -> Self {
        Counter { count: 0 }
    }

    /// Adds one; the new count.
    pub fn increment(&mut self) -> u32 {
        self.count += 1;
        self.count
    }

    /// The count.
    #[getter]
    pub fn count(&self) -> u32 {
        self.count
    }
}
