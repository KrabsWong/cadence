//! The in-process Crontab scheduler.
//!
//! A background thread wakes every [`DEFAULT_TICK`] and asks which enabled
//! tasks are due in the current local minute. A task fires at most once per
//! minute: the minute it fired in is written to `tasks.last_fired_minute`
//! before the run is dispatched, so overlapping ticks cannot double-fire it.
//! Because only the current minute is ever considered, a task that was
//! missed while Cadence was closed is not caught up on later — the scheduler
//! resumes with the next matching minute.
//!
//! The 5-field expression is parsed the way the rest of Cadence does it: the
//! `cron` crate puts seconds first, so a `0` is prefixed before parsing, and
//! matching happens in [`chrono::Local`] time.

use std::path::PathBuf;
use std::str::FromStr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use chrono::{DateTime, Local, Timelike};
use cron::Schedule;

use crate::db::{self, Db, TaskItem};
use crate::opencode::ExecutionManager;

/// How often the scheduler looks for due tasks.
pub const DEFAULT_TICK: Duration = Duration::from_secs(15);

/// The longest stretch the loop sleeps before checking whether to stop.
const STOP_SLICE: Duration = Duration::from_millis(150);

/// The smallest tick the loop accepts, so a test or a bad setting cannot spin.
const MIN_TICK: Duration = Duration::from_millis(50);

/// The local minute key (`YYYY-MM-DD HH:MM`) `last_fired_minute` stores.
pub fn minute_key(now: DateTime<Local>) -> String {
    now.format("%Y-%m-%d %H:%M").to_string()
}

/// Whether `cron_expr` matches the local minute `now` falls in.
///
/// The expression is 5 fields (`minute hour day-of-month month day-of-week`);
/// an unreadable one never matches, so one bad task cannot stop the tick.
pub fn cron_matches(cron_expr: &str, now: DateTime<Local>) -> bool {
    let expr = cron_expr.trim();
    if expr.is_empty() {
        return false;
    }
    let Ok(schedule) = Schedule::from_str(&format!("0 {expr}")) else {
        return false;
    };
    let Some(minute) = now
        .with_second(0)
        .and_then(|moment| moment.with_nanosecond(0))
    else {
        return false;
    };
    schedule.includes(minute)
}

/// Returns up to `count` upcoming local trigger times (epoch milliseconds)
/// strictly after `now` for a 5-field Crontab expression.
pub fn next_trigger_times_after(cron_expr: &str, now: DateTime<Local>, count: usize) -> Vec<i64> {
    let expr = cron_expr.trim();
    if expr.is_empty() || count == 0 {
        return Vec::new();
    }
    let Ok(schedule) = Schedule::from_str(&format!("0 {expr}")) else {
        return Vec::new();
    };
    schedule
        .after(&now)
        .take(count)
        .map(|moment| moment.timestamp_millis())
        .collect()
}

/// Returns up to `count` upcoming local trigger times from the current clock.
pub fn next_trigger_times(cron_expr: &str, count: usize) -> Vec<i64> {
    next_trigger_times_after(cron_expr, Local::now(), count)
}

/// Whether `task` should fire in the minute `now` falls in.
pub fn task_due(task: &TaskItem, now: DateTime<Local>) -> bool {
    if !task.enabled {
        return false;
    }
    let minute = minute_key(now);
    if task.last_fired_minute.as_deref() == Some(minute.as_str()) {
        return false;
    }
    cron_matches(&task.cron_expr, now)
}

/// Every enabled task due in the minute `now` falls in.
pub fn due_tasks(db: &Db, now: DateTime<Local>) -> Result<Vec<TaskItem>, db::DbError> {
    let tasks = db.list_tasks()?;
    Ok(tasks
        .into_iter()
        .filter(|task| task_due(task, now))
        .collect())
}

/// One scheduler tick: records the minute, then dispatches, for each due task.
///
/// The minute is recorded before `dispatch` runs, so a dispatch that panics
/// or fails cannot make the same task fire twice in one minute. Returns the
/// ids that fired, in the order they fired.
pub fn tick_once(
    db: &Db,
    now: DateTime<Local>,
    dispatch: &mut dyn FnMut(&TaskItem),
) -> Result<Vec<String>, db::DbError> {
    let minute = minute_key(now);
    let mut fired = Vec::new();
    for task in due_tasks(db, now)? {
        db.set_last_fired_minute(&task.id, &minute)?;
        dispatch(&task);
        fired.push(task.id);
    }
    Ok(fired)
}

/// A running scheduler thread.
pub struct SchedulerHandle {
    stop: Arc<AtomicBool>,
    join: Option<JoinHandle<()>>,
}

impl SchedulerHandle {
    /// Whether the background thread is still alive.
    pub fn is_running(&self) -> bool {
        self.join
            .as_ref()
            .map(|join| !join.is_finished())
            .unwrap_or(false)
    }

    /// Asks the thread to finish and waits for it.
    pub fn stop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(join) = self.join.take() {
            let _ = join.join();
        }
    }
}

impl Drop for SchedulerHandle {
    fn drop(&mut self) {
        self.stop();
    }
}

/// Starts the scheduler thread for `manager`, using its database and `tick`.
pub fn start(manager: ExecutionManager, db_path: PathBuf, tick: Duration) -> SchedulerHandle {
    let stop = Arc::new(AtomicBool::new(false));
    let flag = Arc::clone(&stop);
    let tick = tick.max(MIN_TICK);
    let join = thread::spawn(move || run(manager, db_path, tick, flag));
    SchedulerHandle {
        stop,
        join: Some(join),
    }
}

fn run(manager: ExecutionManager, db_path: PathBuf, tick: Duration, stop: Arc<AtomicBool>) {
    let Ok(db) = Db::open(&db_path) else {
        return;
    };
    while !stop.load(Ordering::SeqCst) {
        let now = Local::now();
        let _ = tick_once(&db, now, &mut |task| {
            let _ = manager.start(&task.id, "schedule");
        });

        let mut waited = Duration::ZERO;
        while waited < tick {
            if stop.load(Ordering::SeqCst) {
                return;
            }
            let slice = (tick - waited).min(STOP_SLICE);
            thread::sleep(slice);
            waited += slice;
        }
    }
}

static SCHEDULER: Mutex<Option<SchedulerHandle>> = Mutex::new(None);

/// Starts the process-wide scheduler once. Later calls are no-ops.
pub fn ensure_started(manager: ExecutionManager) -> Result<(), String> {
    let mut slot = SCHEDULER.lock().map_err(|_| "调度器暂不可用".to_owned())?;
    if let Some(handle) = slot.as_ref() {
        if handle.is_running() {
            return Ok(());
        }
    }
    let db_path = manager.db_path().to_path_buf();
    *slot = Some(start(manager, db_path, DEFAULT_TICK));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::TaskDraft;
    use chrono::TimeZone;
    use std::fs;
    use std::path::Path;
    use std::sync::atomic::{AtomicU32, Ordering as AtomicOrdering};

    static NEXT_TEMP: AtomicU32 = AtomicU32::new(0);

    /// A unique temporary directory, removed when dropped.
    struct TempDir {
        path: PathBuf,
    }

    impl TempDir {
        fn new(tag: &str) -> Self {
            let unique = format!(
                "chrono-scheduler-{tag}-{}-{}",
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

        fn path(&self) -> &Path {
            &self.path
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.path);
        }
    }

    fn local_at(year: i32, month: u32, day: u32, hour: u32, minute: u32) -> DateTime<Local> {
        Local
            .with_ymd_and_hms(year, month, day, hour, minute, 0)
            .single()
            .expect("an unambiguous local time")
    }

    fn draft(cron_expr: &str) -> TaskDraft {
        TaskDraft {
            title: "深圳与杭州每日油价查询".to_owned(),
            cron_expr: cron_expr.to_owned(),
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

    fn open_temp(tag: &str) -> (TempDir, Db) {
        let dir = TempDir::new(tag);
        let db = Db::open(dir.db_path()).expect("open temp database");
        (dir, db)
    }

    #[test]
    fn cron_matches_in_local_time() {
        // 2026-12-13 is a Sunday; 2026-12-14 is a Monday.
        let sunday_nine = local_at(2026, 12, 13, 9, 30);
        let monday_nine = local_at(2026, 12, 14, 9, 30);
        let monday_ten = local_at(2026, 12, 14, 10, 0);

        assert!(cron_matches("0 10 * * *", monday_ten));
        assert!(!cron_matches("0 10 * * *", local_at(2026, 12, 14, 10, 1)));
        assert!(!cron_matches("0 10 * * *", local_at(2026, 12, 14, 9, 59)));

        assert!(cron_matches("30 9 * * mon-fri", monday_nine));
        assert!(!cron_matches("30 9 * * mon-fri", sunday_nine));

        // Every minute expressions are due every minute.
        assert!(cron_matches("* * * * *", local_at(2026, 12, 14, 0, 0)));
        assert!(cron_matches(
            "*/15 8-18 * * *",
            local_at(2026, 12, 14, 8, 45)
        ));
        assert!(!cron_matches(
            "*/15 8-18 * * *",
            local_at(2026, 12, 14, 8, 46)
        ));

        // A seconds field, an alias, or nonsense never matches; the tick
        // keeps going for the other tasks.
        assert!(!cron_matches("", monday_ten));
        assert!(!cron_matches("0 0 10 * * *", monday_ten));
        assert!(!cron_matches("@daily", monday_ten));
        assert!(!cron_matches("every day at 10", monday_ten));
    }

    #[test]
    fn the_same_minute_never_fires_twice() {
        let (_dir, db) = open_temp("dedup");
        let task = db.create_task(&draft("* * * * *"), "每分钟查油价").unwrap();
        let now = local_at(2026, 12, 13, 10, 0);

        let mut fired = Vec::new();
        let first = tick_once(&db, now, &mut |task| fired.push(task.id.clone())).unwrap();
        assert_eq!(first, vec![task.id.clone()]);
        assert_eq!(fired, vec![task.id.clone()]);
        assert_eq!(
            db.get_task(&task.id)
                .unwrap()
                .unwrap()
                .last_fired_minute
                .as_deref(),
            Some("2026-12-13 10:00")
        );

        // Another tick in the same minute sees the task as already fired.
        let mut again = Vec::new();
        let second = tick_once(&db, now, &mut |task| again.push(task.id.clone())).unwrap();
        assert!(second.is_empty());
        assert!(again.is_empty());

        // The next minute fires it again.
        let next = local_at(2026, 12, 13, 10, 1);
        let third = tick_once(&db, next, &mut |task| fired.push(task.id.clone())).unwrap();
        assert_eq!(third, vec![task.id.clone()]);
        assert_eq!(fired.len(), 2);
    }

    #[test]
    fn a_missed_minute_is_not_caught_up_later() {
        let (_dir, db) = open_temp("no-backfill");
        let task = db
            .create_task(&draft("0 10 * * *"), "每天十点查油价")
            .unwrap();

        // Cadence starts at 10:05: the 10:00 run is gone, not queued.
        let late = local_at(2026, 12, 13, 10, 5);
        assert!(due_tasks(&db, late).unwrap().is_empty());
        assert_eq!(
            db.get_task(&task.id).unwrap().unwrap().last_fired_minute,
            None
        );

        // At 10:00 the next day it fires normally.
        let next_day = local_at(2026, 12, 14, 10, 0);
        assert_eq!(due_tasks(&db, next_day).unwrap().len(), 1);
    }

    #[test]
    fn disabled_tasks_and_tasks_outside_their_minute_do_not_fire() {
        let (_dir, db) = open_temp("filters");
        let disabled = db.create_task(&draft("* * * * *"), "每分钟查油价").unwrap();
        db.toggle_task(&disabled.id, false).unwrap();
        let ten_only = db.create_task(&draft("0 10 * * *"), "十点查油价").unwrap();

        let now = local_at(2026, 12, 13, 10, 0);
        let due = due_tasks(&db, now).unwrap();
        assert_eq!(due.len(), 1);
        assert_eq!(due[0].id, ten_only.id);

        let elsewhere = local_at(2026, 12, 13, 11, 0);
        assert!(due_tasks(&db, elsewhere).unwrap().is_empty());
    }

    #[test]
    fn minute_key_stays_in_local_time() {
        let now = local_at(2026, 12, 13, 10, 0);
        assert_eq!(minute_key(now), "2026-12-13 10:00");
        assert_eq!(minute_key(local_at(2026, 1, 2, 3, 4)), "2026-01-02 03:04");
    }

    #[test]
    fn a_scheduler_thread_dispatches_due_tasks_and_stops() {
        let dir = TempDir::new("thread");
        let db = Db::open(dir.db_path()).unwrap();
        // Match only the minute the test starts in, so a minute rollover
        // during the test cannot add a second run.
        let now = Local::now();
        let cron_expr = format!("{} {} * * *", now.minute(), now.hour());
        db.create_task(&draft(&cron_expr), "每分钟查油价").unwrap();
        let manager = ExecutionManager::new(crate::opencode::ManagerConfig {
            db_path: dir.db_path(),
            opencode: Some(dir.path().join("missing-opencode")),
            model: Some("mock/model".to_owned()),
            browser_boost: Some(false),
            ego_lite_installed: Some(false),
            timeout: Duration::from_millis(200),
            max_concurrency: 2,
        });

        let mut handle = start(manager.clone(), dir.db_path(), Duration::from_millis(60));
        assert!(handle.is_running());

        // The first tick dispatches right away; the run then fails because
        // the mock executable is missing, which still proves the dispatch.
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        loop {
            let runs = db.list_task_runs("", "all", 10, 0).unwrap();
            if runs.total >= 1 {
                break;
            }
            assert!(
                std::time::Instant::now() < deadline,
                "the scheduler did not dispatch a run"
            );
            thread::sleep(Duration::from_millis(20));
        }
        assert!(manager.wait_for_idle(Duration::from_secs(5)));

        handle.stop();
        assert!(!handle.is_running());

        // One due minute fired once even though the thread ticked repeatedly.
        let runs = db.list_task_runs("", "all", 10, 0).unwrap();
        assert_eq!(runs.total, 1);
    }
}
