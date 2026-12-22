//! The local HTTP trigger service.
//!
//! Cadence lets an external link start a task by visiting
//! `http://127.0.0.1:<port>/trigger/<token>`. The service only ever binds
//! loopback ([`tiny_http::Server::http`] on `127.0.0.1:<port>`): nothing on
//! the local network can reach it. The default port is
//! [`db::DEFAULT_WEBHOOK_PORT`]; when another process already holds it, the
//! next free port up to 20 higher is used, and the port that actually works
//! is written back to Settings so the links the UI shows stay correct.
//!
//! A request is accepted only when the global switch, the task's own switch,
//! and the token all agree. A valid trigger queues a background run through
//! the [`TriggerSink`] and answers `{ "ok": true, "runId": … }` immediately;
//! the run itself happens on an execution thread.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use serde_json::json;
use tiny_http::{Header, Request, Response, Server, StatusCode};

use crate::db::{self, Db};
use crate::opencode::{ExecutionManager, StartError, StartOutcome};

/// How many ports above the configured one are tried when it is busy.
pub const PORT_SCAN_LIMIT: u16 = 20;

/// How long the server waits for a request before checking the stop flag.
const RECV_TIMEOUT: Duration = Duration::from_millis(150);

/// What the trigger service asks of the execution engine.
///
/// The real implementation is [`ExecutionManager`]; the tests use a recorder
/// so they can verify routing without running anything.
pub trait TriggerSink: Send + Sync {
    /// Queues `task_id`; the outcome carries the run the caller can report.
    fn trigger(&self, task_id: &str, trigger_type: &str) -> Result<StartOutcome, String>;
}

impl TriggerSink for ExecutionManager {
    fn trigger(&self, task_id: &str, trigger_type: &str) -> Result<StartOutcome, String> {
        self.start(task_id, trigger_type)
            .map_err(|error| match error {
                StartError::NotFound => "no such task".to_owned(),
                StartError::Unavailable(reason) => reason,
            })
    }
}

/// The running local trigger service.
pub struct WebhookServer {
    port: u16,
    stop: Arc<AtomicBool>,
    join: Option<JoinHandle<()>>,
}

impl WebhookServer {
    /// The loopback port the service actually listens on.
    pub fn port(&self) -> u16 {
        self.port
    }

    /// Whether the serving thread is still alive.
    pub fn is_running(&self) -> bool {
        self.join
            .as_ref()
            .map(|join| !join.is_finished())
            .unwrap_or(false)
    }

    /// Asks the server to finish and waits for it.
    pub fn stop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(join) = self.join.take() {
            let _ = join.join();
        }
    }
}

impl Drop for WebhookServer {
    fn drop(&mut self) {
        self.stop();
    }
}

/// Starts the trigger service, preferring `preferred_port` (`0` picks an
/// ephemeral port, which the tests use) and falling back up to
/// [`PORT_SCAN_LIMIT`] ports higher when it is taken.
pub fn start(
    sink: Arc<dyn TriggerSink>,
    db_path: PathBuf,
    preferred_port: u16,
) -> Result<WebhookServer, String> {
    let (server, port) = bind(preferred_port)?;
    let db = Db::open(&db_path).map_err(|error| error.to_string())?;
    persist_port(&db, port);

    let stop = Arc::new(AtomicBool::new(false));
    let flag = Arc::clone(&stop);
    let join = thread::spawn(move || serve(server, db, sink, flag));

    Ok(WebhookServer {
        port,
        stop,
        join: Some(join),
    })
}

/// Binds loopback only. A port of `0` means "any free port".
fn bind(preferred_port: u16) -> Result<(Server, u16), String> {
    let attempts = if preferred_port == 0 {
        1
    } else {
        usize::from(PORT_SCAN_LIMIT) + 1
    };
    let mut last_error = "没有可用的本地端口".to_owned();

    for offset in 0..attempts {
        let Some(port) = preferred_port.checked_add(offset as u16) else {
            break;
        };
        let addr = format!("127.0.0.1:{port}");
        match Server::http(&addr) {
            Ok(server) => {
                let actual = server
                    .server_addr()
                    .to_ip()
                    .map(|addr| addr.port())
                    .unwrap_or(port);
                return Ok((server, actual));
            }
            Err(error) => last_error = format!("无法在 {addr} 上启动本地触发服务：{error}"),
        }
    }

    Err(last_error)
}

fn persist_port(db: &Db, port: u16) {
    let current = db
        .get_settings()
        .map(|settings| settings.webhook_port)
        .unwrap_or_default();
    if current == port {
        return;
    }
    let patch = db::SettingsPatch {
        webhook_port: Some(port),
        ..db::SettingsPatch::default()
    };
    let _ = db.update_settings(&patch);
}

fn serve(server: Server, db: Db, sink: Arc<dyn TriggerSink>, stop: Arc<AtomicBool>) {
    while !stop.load(Ordering::SeqCst) {
        match server.recv_timeout(RECV_TIMEOUT) {
            Ok(Some(request)) => handle(request, &db, sink.as_ref()),
            Ok(None) => continue,
            // The socket went away; there is nothing left to serve.
            Err(_) => break,
        }
    }
}

fn handle(request: Request, db: &Db, sink: &dyn TriggerSink) {
    let method = request.method().as_str().to_ascii_uppercase();
    let url = request.url().to_owned();
    let (status, body) = route(db, sink, &method, &url);
    let response = Response::from_string(body)
        .with_status_code(StatusCode(status))
        .with_header(json_header());
    let _ = request.respond(response);
}

fn json_header() -> Header {
    Header::from_bytes(
        &b"Content-Type"[..],
        &b"application/json; charset=utf-8"[..],
    )
    .expect("the JSON content type header is valid")
}

/// Decides the answer to one request. Public so the routing rules can be
/// exercised without a socket, though the tests also drive the real server.
pub fn route(db: &Db, sink: &dyn TriggerSink, method: &str, url: &str) -> (u16, String) {
    if method != "GET" && method != "POST" {
        return (405, error_body("只支持 GET 和 POST 请求"));
    }

    let path = url.split('?').next().unwrap_or("");
    let token = match path.strip_prefix("/trigger/") {
        Some(token) if !token.is_empty() && !token.contains('/') => token,
        _ => return (404, error_body("没有找到这个快捷链接")),
    };

    let settings = match db.get_settings() {
        Ok(settings) => settings,
        Err(_) => return (500, error_body("暂时无法读取设置，请稍后再试")),
    };
    if !settings.webhook_global_enabled {
        return (403, error_body("外部快捷触发当前已关闭"));
    }

    let tasks = match db.list_tasks() {
        Ok(tasks) => tasks,
        Err(_) => return (500, error_body("暂时无法读取任务，请稍后再试")),
    };
    let Some(task) = tasks.iter().find(|task| task.webhook_token == token) else {
        return (404, error_body("没有找到这个快捷链接"));
    };
    if !task.webhook_enabled {
        return (403, error_body("这个任务的快捷触发已关闭"));
    }

    match sink.trigger(&task.id, "webhook") {
        Ok(outcome) => (
            200,
            json!({
                "ok": true,
                "runId": outcome.run_id,
                "alreadyRunning": outcome.already_running,
            })
            .to_string(),
        ),
        Err(_) => (500, error_body("任务暂时无法启动，请稍后再试")),
    }
}

fn error_body(message: &str) -> String {
    json!({ "ok": false, "error": message }).to_string()
}

static WEBHOOK: Mutex<Option<WebhookServer>> = Mutex::new(None);

/// Starts the process-wide trigger service once and returns its port.
pub fn ensure_started(manager: &ExecutionManager, preferred_port: u16) -> Result<u16, String> {
    let mut slot = WEBHOOK
        .lock()
        .map_err(|_| "本地触发服务暂不可用".to_owned())?;
    if let Some(server) = slot.as_ref() {
        if server.is_running() {
            return Ok(server.port());
        }
    }

    let sink: Arc<dyn TriggerSink> = Arc::new(manager.clone());
    let server = start(sink, manager.db_path().to_path_buf(), preferred_port)?;
    let port = server.port();
    *slot = Some(server);
    Ok(port)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::TaskDraft;
    use std::fs;
    use std::io::{Read, Write};
    use std::net::{TcpListener, TcpStream};
    use std::sync::atomic::{AtomicU32, Ordering as AtomicOrdering};

    static NEXT_TEMP: AtomicU32 = AtomicU32::new(0);

    /// A unique temporary directory, removed when dropped.
    struct TempDir {
        path: PathBuf,
    }

    impl TempDir {
        fn new(tag: &str) -> Self {
            let unique = format!(
                "chrono-webhook-{tag}-{}-{}",
                std::process::id(),
                NEXT_TEMP.fetch_add(1, AtomicOrdering::SeqCst)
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

    fn draft() -> TaskDraft {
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
            expected_result: "一张按城市与油品标号对比的价格表".to_owned(),
            steps: Vec::new(),
        }
    }

    /// A sink that records triggers and answers without running anything.
    struct RecordingSink {
        calls: Mutex<Vec<(String, String)>>,
    }

    impl RecordingSink {
        fn new() -> Self {
            RecordingSink {
                calls: Mutex::new(Vec::new()),
            }
        }

        fn calls(&self) -> Vec<(String, String)> {
            self.calls
                .lock()
                .expect("the call log is not poisoned")
                .clone()
        }
    }

    impl TriggerSink for RecordingSink {
        fn trigger(&self, task_id: &str, trigger_type: &str) -> Result<StartOutcome, String> {
            self.calls
                .lock()
                .expect("the call log is not poisoned")
                .push((task_id.to_owned(), trigger_type.to_owned()));
            Ok(StartOutcome {
                run_id: "run-test-1".to_owned(),
                already_running: false,
            })
        }
    }

    /// One HTTP/1.1 exchange over loopback, read to EOF.
    fn request(port: u16, method: &str, path: &str) -> (u16, String) {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).expect("connect");
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .expect("set a read timeout");
        write!(
            stream,
            "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n"
        )
        .expect("write the request");
        let mut response = String::new();
        stream
            .read_to_string(&mut response)
            .expect("read the response");

        let status = response
            .lines()
            .next()
            .and_then(|line| line.split_whitespace().nth(1))
            .and_then(|code| code.parse().ok())
            .expect("a status line");
        let body = response
            .split("\r\n\r\n")
            .nth(1)
            .unwrap_or_default()
            .to_owned();
        (status, body)
    }

    #[test]
    fn a_valid_token_runs_the_task_and_the_other_requests_are_refused() {
        let dir = TempDir::new("trigger");
        let db = Db::open(dir.db_path()).unwrap();
        let task = db.create_task(&draft(), "查油价").unwrap();
        let sink = Arc::new(RecordingSink::new());
        let mut server = start(sink.clone(), dir.db_path(), 0).expect("start");
        let port = server.port();
        assert!(server.is_running());

        // The right token queues a run and answers immediately.
        let (status, body) = request(port, "GET", &format!("/trigger/{}", task.webhook_token));
        assert_eq!(status, 200);
        assert!(body.contains("\"ok\":true"), "unexpected body: {body}");
        assert!(body.contains("run-test-1"), "unexpected body: {body}");
        assert_eq!(sink.calls(), vec![(task.id.clone(), "webhook".to_owned())]);

        // POST is the other accepted method.
        let (status, _) = request(port, "POST", &format!("/trigger/{}", task.webhook_token));
        assert_eq!(status, 200);

        // An unknown token, an unknown path, and extra segments are 404.
        let (status, _) = request(port, "GET", "/trigger/not-a-real-token");
        assert_eq!(status, 404);
        let (status, _) = request(port, "GET", "/somewhere-else");
        assert_eq!(status, 404);
        let (status, _) = request(
            port,
            "GET",
            &format!("/trigger/{}/extra", task.webhook_token),
        );
        assert_eq!(status, 404);

        // With the task's own switch off, the token is refused.
        db.toggle_task_webhook(&task.id, false).unwrap();
        let (status, body) = request(port, "GET", &format!("/trigger/{}", task.webhook_token));
        assert_eq!(status, 403);
        assert!(body.contains("\"ok\":false"), "unexpected body: {body}");

        // ... and with the global switch off, everything is refused.
        db.toggle_task_webhook(&task.id, true).unwrap();
        let patch = db::parse_settings_patch(r#"{"webhookGlobalEnabled":false}"#).unwrap();
        db.update_settings(&patch).unwrap();
        let (status, _) = request(port, "GET", &format!("/trigger/{}", task.webhook_token));
        assert_eq!(status, 403);

        // Only GET and POST are served.
        let (status, _) = request(port, "PUT", &format!("/trigger/{}", task.webhook_token));
        assert_eq!(status, 405);

        // A refused request reaches the engine only for the accepted calls.
        assert_eq!(sink.calls().len(), 2);

        server.stop();
        assert!(!server.is_running());
    }

    #[cfg(unix)]
    #[test]
    fn a_trigger_runs_a_real_task_in_the_background() {
        use std::os::unix::fs::PermissionsExt;

        let dir = TempDir::new("trigger-real");
        let db = Db::open(dir.db_path()).unwrap();
        let task = db.create_task(&draft(), "查油价").unwrap();

        let script = dir.path.join("opencode");
        fs::write(
            &script,
            "#!/bin/sh\ncat <<'CHRONO_JSON'\n<<<CHRONO_RESULT_START>>>\n{\"columns\":[\"城市\"],\"rows\":[[\"深圳\"]]}\n<<<CHRONO_RESULT_END>>>\nCHRONO_JSON\n",
        )
        .unwrap();
        fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();

        let manager = crate::opencode::ExecutionManager::new(crate::opencode::ManagerConfig {
            db_path: dir.db_path(),
            opencode: Some(script),
            model: Some("mock/model".to_owned()),
            browser_boost: Some(false),
            ego_lite_installed: Some(false),
            timeout: Duration::from_secs(5),
            max_concurrency: 2,
        });
        let mut server = start(Arc::new(manager.clone()), dir.db_path(), 0).expect("start");

        let (status, body) = request(
            server.port(),
            "GET",
            &format!("/trigger/{}", task.webhook_token),
        );
        assert_eq!(status, 200);
        assert!(body.contains("\"ok\":true"), "unexpected body: {body}");

        // The HTTP answer comes first; the run settles behind it.
        assert!(manager.wait_for_idle(Duration::from_secs(5)));
        let runs = db.list_task_runs(&task.id, "all", 10, 0).unwrap();
        assert_eq!(runs.total, 1);
        assert_eq!(runs.runs[0].trigger_type, "webhook");
        assert_eq!(runs.runs[0].status, "success");
        assert_eq!(runs.runs[0].result_type.as_deref(), Some("table"));

        server.stop();
    }

    #[test]
    fn a_busy_port_moves_up_and_is_persisted() {
        let dir = TempDir::new("busy");
        let db = Db::open(dir.db_path()).unwrap();

        // Hold a loopback port so the preferred one is busy.
        let busy = TcpListener::bind(("127.0.0.1", 0)).expect("hold a port");
        let busy_port = busy.local_addr().unwrap().port();

        let sink = Arc::new(RecordingSink::new());
        let mut server = start(sink, dir.db_path(), busy_port).expect("start");
        assert_ne!(server.port(), busy_port);
        assert!(server.port() > busy_port);

        // The UI's links must point at the port that actually works.
        assert_eq!(db.get_settings().unwrap().webhook_port, server.port());

        server.stop();
        drop(busy);
    }

    #[test]
    fn the_server_only_listens_on_loopback() {
        let dir = TempDir::new("loopback");
        let db = Db::open(dir.db_path()).unwrap();
        let task = db.create_task(&draft(), "查油价").unwrap();
        let sink = Arc::new(RecordingSink::new());
        let mut server = start(sink, dir.db_path(), 0).expect("start");
        let port = server.port();

        // The loopback address answers...
        let (status, _) = request(port, "GET", &format!("/trigger/{}", task.webhook_token));
        assert_eq!(status, 200);

        // ... and binding another server to the same port on loopback fails,
        // which proves the port is held on loopback rather than nowhere.
        assert!(Server::http(format!("127.0.0.1:{port}")).is_err());

        server.stop();
    }
}
