//! Finding the tools Cadence drives: the `opencode` CLI and the Ego Lite
//! browser, plus the model list `opencode models` reports.
//!
//! `opencode` is looked for in `CHRONO_OPENCODE_BIN` (empty means "not
//! installed", which the startup test uses), then on `PATH`, then at the
//! usual install locations. The model list is cached in memory until a
//! refresh is asked for.

use std::ffi::OsStr;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Mutex, OnceLock};

use serde::Serialize;

/// Where `opencode` is looked for when it is not on `PATH`.
pub const FALLBACK_OPENCODE_PATHS: &[&str] =
    &["/opt/homebrew/bin/opencode", "/usr/local/bin/opencode"];

/// Where the Ego Lite app bundle is looked for on macOS.
pub const EGO_LITE_APP: &str = "/Applications/Ego Lite.app";


/// The longest device name Cadence stores and displays.
pub const DEVICE_NAME_MAX_CHARS: usize = 64;

/// Normalizes a user-entered or detected device name: trims whitespace,
/// drops control characters, collapses whitespace, and caps the result to
/// [`DEVICE_NAME_MAX_CHARS`] characters on a UTF-8-safe boundary.
pub fn normalize_device_name(raw: &str) -> String {
    let mut out = String::new();
    let mut count = 0usize;
    let mut pending_space = false;
    for ch in raw.chars() {
        if ch.is_control() {
            if ch.is_whitespace() && !out.is_empty() {
                pending_space = true;
            }
            continue;
        }
        if ch.is_whitespace() {
            if !out.is_empty() {
                pending_space = true;
            }
            continue;
        }
        if pending_space {
            if count >= DEVICE_NAME_MAX_CHARS {
                break;
            }
            out.push(' ');
            count += 1;
            pending_space = false;
        }
        if count >= DEVICE_NAME_MAX_CHARS {
            break;
        }
        out.push(ch);
        count += 1;
    }
    out
}

fn command_stdout(program: &str, args: &[&str]) -> Option<String> {
    let output = Command::new(program).args(args).output().ok()?;
    if !output.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&output.stdout).into_owned())
}

fn detect_device_name() -> String {
    #[cfg(target_os = "macos")]
    if let Some(name) = command_stdout("scutil", &["--get", "ComputerName"]) {
        let normalized = normalize_device_name(&name);
        if !normalized.is_empty() {
            return normalized;
        }
    }

    if let Some(name) = command_stdout("hostname", &["-s"]) {
        let normalized = normalize_device_name(&name);
        if !normalized.is_empty() {
            return normalized;
        }
    }

    if let Some(name) = command_stdout("hostname", &[]) {
        let stripped = name.trim().trim_end_matches(".local");
        let normalized = normalize_device_name(stripped);
        if !normalized.is_empty() {
            return normalized;
        }
    }

    if let Ok(name) = std::env::var("HOSTNAME") {
        let normalized = normalize_device_name(&name);
        if !normalized.is_empty() {
            return normalized;
        }
    }

    String::new()
}

/// The machine's default device name, detected once per process.
pub fn default_device_name() -> String {
    static DEVICE_NAME: OnceLock<String> = OnceLock::new();
    DEVICE_NAME
        .get_or_init(detect_device_name)
        .clone()
}

/// What [`check_environment`] found.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvironmentInfo {
    /// Whether `opencode` can be run.
    pub opencode_installed: bool,
    /// The `opencode` executable's path, when found.
    pub opencode_path: Option<String>,
    /// Whether the Ego Lite browser is installed.
    pub ego_lite_installed: bool,
    /// The Ego Lite app bundle or executable's path, when found.
    pub ego_lite_path: Option<String>,
}

/// The inputs [`check_environment_from`] probes with, so tests can point it
/// at temporary directories instead of this machine.
#[derive(Debug, Clone, Default)]
pub struct Probe {
    /// `CHRONO_OPENCODE_BIN`: `Some("")` forces "not installed".
    pub opencode_bin: Option<String>,
    /// The `PATH` to search.
    pub path_var: Option<String>,
    /// The locations tried after `PATH`, in order.
    pub fallback_paths: Vec<PathBuf>,
    /// The Ego Lite app bundle to look for.
    pub ego_app_path: Option<PathBuf>,
}

impl Probe {
    /// A probe of this process's environment.
    pub fn from_env() -> Self {
        let home = std::env::var_os("HOME").map(PathBuf::from);
        let mut fallback_paths: Vec<PathBuf> =
            FALLBACK_OPENCODE_PATHS.iter().map(PathBuf::from).collect();
        if let Some(home) = &home {
            fallback_paths.push(home.join(".local/bin/opencode"));
            fallback_paths.push(home.join(".opencode/bin/opencode"));
        }
        Probe {
            opencode_bin: std::env::var("CHRONO_OPENCODE_BIN").ok(),
            path_var: std::env::var("PATH").ok(),
            fallback_paths,
            ego_app_path: Some(PathBuf::from(EGO_LITE_APP)),
        }
    }
}

/// Probes this process's environment for `opencode` and Ego Lite.
pub fn check_environment() -> EnvironmentInfo {
    check_environment_from(&Probe::from_env())
}

/// [`check_environment`] with its inputs injected.
pub fn check_environment_from(probe: &Probe) -> EnvironmentInfo {
    let opencode = find_opencode(probe);
    let ego_lite = find_ego_lite(probe);
    EnvironmentInfo {
        opencode_installed: opencode.is_some(),
        opencode_path: opencode.map(|path| path.to_string_lossy().into_owned()),
        ego_lite_installed: ego_lite.is_some(),
        ego_lite_path: ego_lite.map(|path| path.to_string_lossy().into_owned()),
    }
}

/// The `opencode` executable to run, if one is installed.
pub fn opencode_path() -> Option<PathBuf> {
    find_opencode(&Probe::from_env())
}

fn find_opencode(probe: &Probe) -> Option<PathBuf> {
    if let Some(bin) = probe.opencode_bin.as_deref() {
        // An empty override means "pretend it is not installed", the way
        // the startup blocking page is tested.
        if bin.trim().is_empty() {
            return None;
        }
        let path = PathBuf::from(bin);
        return is_executable(&path).then_some(path);
    }
    if let Some(path_var) = probe.path_var.as_deref() {
        if let Some(path) = find_in_path(path_var, "opencode") {
            return Some(path);
        }
    }
    probe
        .fallback_paths
        .iter()
        .find(|path| is_executable(path))
        .cloned()
}

fn find_ego_lite(probe: &Probe) -> Option<PathBuf> {
    if let Some(app) = probe.ego_app_path.as_deref() {
        if app.exists() {
            return Some(app.to_path_buf());
        }
    }
    probe
        .path_var
        .as_deref()
        .and_then(|path_var| find_in_path(path_var, "ego-lite"))
}

fn find_in_path(path_var: &str, name: &str) -> Option<PathBuf> {
    for dir in std::env::split_paths(OsStr::new(path_var)) {
        if dir.as_os_str().is_empty() {
            continue;
        }
        let candidate = dir.join(name);
        if is_executable(&candidate) {
            return Some(candidate);
        }
    }
    None
}

fn is_executable(path: &Path) -> bool {
    let Ok(metadata) = fs::metadata(path) else {
        return false;
    };
    if !metadata.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        metadata.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

/// An in-memory cache of the model list `opencode models` reports.
#[derive(Debug, Default)]
pub struct ModelCache {
    models: Mutex<Option<Vec<String>>>,
}

impl ModelCache {
    /// An empty cache.
    pub const fn new() -> Self {
        ModelCache {
            models: Mutex::new(None),
        }
    }

    /// The cached models, if `opencode models` already ran.
    pub fn get(&self) -> Option<Vec<String>> {
        self.models.lock().ok().and_then(|models| models.clone())
    }

    /// Replaces the cached models.
    pub fn set(&self, models: Vec<String>) {
        if let Ok(mut cached) = self.models.lock() {
            *cached = Some(models);
        }
    }

    /// Forgets the cached models.
    // A forced refresh builds on this; the tests exercise it today.
    #[allow(dead_code)]
    pub fn clear(&self) {
        if let Ok(mut cached) = self.models.lock() {
            *cached = None;
        }
    }

    /// Whether the cache holds a model list.
    // A forced refresh builds on this; the tests exercise it today.
    #[allow(dead_code)]
    pub fn is_cached(&self) -> bool {
        self.get().is_some()
    }
}

static MODEL_CACHE: ModelCache = ModelCache::new();

/// The models `opencode models` lists, cached until `force_refresh`.
pub fn list_models(force_refresh: bool) -> Result<Vec<String>, String> {
    list_models_cached(&MODEL_CACHE, force_refresh, None)
}

/// [`list_models`] against a given cache and executable, for tests.
pub fn list_models_cached(
    cache: &ModelCache,
    force_refresh: bool,
    opencode: Option<&Path>,
) -> Result<Vec<String>, String> {
    if !force_refresh {
        if let Some(models) = cache.get() {
            return Ok(models);
        }
    }

    let path = match opencode {
        Some(path) => path.to_path_buf(),
        None => opencode_path().ok_or_else(|| "OpenCode 尚未安装，无法读取模型列表".to_owned())?,
    };

    let models = run_models(&path)?;
    cache.set(models.clone());
    Ok(models)
}

fn run_models(opencode: &Path) -> Result<Vec<String>, String> {
    let output = Command::new(opencode)
        .arg("models")
        .output()
        .map_err(|error| format!("OpenCode 启动失败：{error}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_owned();
        let stdout = String::from_utf8_lossy(&output.stdout).trim().to_owned();
        return Err(if !stderr.is_empty() {
            format!("OpenCode 读取模型失败：{stderr}")
        } else if !stdout.is_empty() {
            format!("OpenCode 读取模型失败：{stdout}")
        } else {
            format!("OpenCode 读取模型失败（退出码 {}）", output.status)
        });
    }

    Ok(parse_models(&String::from_utf8_lossy(&output.stdout)))
}

/// Turns `opencode models` output into the model ids it lists, in order and
/// without duplicates. Bullets and trailing notes are dropped.
pub fn parse_models(output: &str) -> Vec<String> {
    let mut models: Vec<String> = Vec::new();
    for line in output.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let trimmed = trimmed
            .strip_prefix("- ")
            .or_else(|| trimmed.strip_prefix("* "))
            .or_else(|| trimmed.strip_prefix("• "))
            .unwrap_or(trimmed)
            .trim();
        if trimmed.is_empty() {
            continue;
        }
        // A model id never contains whitespace; anything after the first
        // word is a human note.
        let id = trimmed.split_whitespace().next().unwrap_or(trimmed);
        if !models.iter().any(|existing| existing == id) {
            models.push(id.to_owned());
        }
    }
    models
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    static NEXT_TEMP: AtomicU32 = AtomicU32::new(0);

    struct TempDir {
        path: PathBuf,
    }

    impl TempDir {
        fn new(tag: &str) -> Self {
            let unique = format!(
                "chrono-env-{tag}-{}-{}",
                std::process::id(),
                NEXT_TEMP.fetch_add(1, Ordering::SeqCst)
            );
            let path = std::env::temp_dir().join(unique);
            fs::create_dir_all(&path).expect("create temp dir");
            TempDir { path }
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

    #[cfg(unix)]
    fn write_script(dir: &Path, name: &str, body: &str) -> PathBuf {
        use std::os::unix::fs::PermissionsExt;
        let path = dir.join(name);
        fs::write(&path, format!("#!/bin/sh\n{body}\n")).expect("write script");
        fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).expect("chmod script");
        path
    }

    #[test]
    fn parse_models_handles_bullets_notes_and_duplicates() {
        let output = "\
opencode-go/deepseek-v4.1-flash
opencode-go/deepseek-v4.1-flash
  - opencode-go/glm-9   (fast)
* anthropic/claude-sonnet
# a comment
• local/ollama

";
        assert_eq!(
            parse_models(output),
            vec![
                "opencode-go/deepseek-v4.1-flash",
                "opencode-go/glm-9",
                "anthropic/claude-sonnet",
                "local/ollama",
            ]
        );
        assert!(parse_models("").is_empty());
        assert!(parse_models("  \n\t\n").is_empty());
    }

    #[test]
    #[cfg(unix)]
    fn empty_chrono_opencode_bin_means_not_installed() {
        let dir = TempDir::new("empty-bin");
        #[cfg(unix)]
        let real_opencode = write_script(dir.path(), "opencode", "exit 0");

        let probe = Probe {
            opencode_bin: Some(String::new()),
            path_var: Some(dir.path().to_string_lossy().into_owned()),
            fallback_paths: vec![real_opencode],
            ego_app_path: None,
        };
        let info = check_environment_from(&probe);
        assert!(!info.opencode_installed);
        assert_eq!(info.opencode_path, None);
    }

    #[test]
    #[cfg(unix)]
    fn opencode_bin_override_is_used_when_it_exists() {
        let dir = TempDir::new("bin-override");
        #[cfg(unix)]
        {
            let script = write_script(dir.path(), "opencode", "exit 0");
            let probe = Probe {
                opencode_bin: Some(script.to_string_lossy().into_owned()),
                path_var: None,
                fallback_paths: Vec::new(),
                ego_app_path: None,
            };
            let info = check_environment_from(&probe);
            assert!(info.opencode_installed);
            assert_eq!(
                info.opencode_path.as_deref(),
                Some(script.to_string_lossy().as_ref())
            );

            // A missing bin is "not installed", not a panic.
            let probe = Probe {
                opencode_bin: Some(dir.path().join("missing").to_string_lossy().into_owned()),
                ..probe
            };
            assert!(!check_environment_from(&probe).opencode_installed);
        }
    }

    #[test]
    #[cfg(unix)]
    fn path_is_searched_before_fallbacks() {
        #[cfg(unix)]
        {
            let on_path = TempDir::new("path-first");
            let script = write_script(on_path.path(), "opencode", "exit 0");

            let probe = Probe {
                path_var: Some(on_path.path().to_string_lossy().into_owned()),
                fallback_paths: Vec::new(),
                ..Probe::default()
            };
            assert_eq!(find_opencode(&probe), Some(script));

            let fallback = TempDir::new("fallback-first");
            let fallback_script = write_script(fallback.path(), "opencode", "exit 0");
            let probe = Probe {
                path_var: Some(
                    TempDir::new("empty-path")
                        .path()
                        .to_string_lossy()
                        .into_owned(),
                ),
                fallback_paths: vec![fallback.path().join("nope"), fallback_script.clone()],
                ..Probe::default()
            };
            assert_eq!(find_opencode(&probe), Some(fallback_script));
        }
    }

    #[test]
    #[cfg(unix)]
    fn ego_lite_is_found_from_app_bundle_or_path() {
        let dir = TempDir::new("ego");
        let app = dir.path().join("Ego Lite.app");
        fs::create_dir_all(&app).unwrap();

        let probe = Probe {
            ego_app_path: Some(app.clone()),
            path_var: None,
            ..Probe::default()
        };
        let info = check_environment_from(&probe);
        assert!(info.ego_lite_installed);
        assert_eq!(
            info.ego_lite_path.as_deref(),
            Some(app.to_string_lossy().as_ref())
        );

        #[cfg(unix)]
        {
            let bin_dir = TempDir::new("ego-bin");
            let ego = write_script(bin_dir.path(), "ego-lite", "exit 0");
            let probe = Probe {
                ego_app_path: Some(dir.path().join("No Ego.app")),
                path_var: Some(bin_dir.path().to_string_lossy().into_owned()),
                ..Probe::default()
            };
            let info = check_environment_from(&probe);
            assert!(info.ego_lite_installed);
            assert_eq!(
                info.ego_lite_path.as_deref(),
                Some(ego.to_string_lossy().as_ref())
            );
        }

        let probe = Probe {
            ego_app_path: Some(dir.path().join("No Ego.app")),
            path_var: Some(dir.path().join("empty").to_string_lossy().into_owned()),
            ..Probe::default()
        };
        let info = check_environment_from(&probe);
        assert!(!info.ego_lite_installed);
        assert_eq!(info.ego_lite_path, None);
    }

    #[test]
    #[cfg(unix)]
    fn check_environment_serializes_as_the_contract_expects() {
        #[cfg(unix)]
        {
            let dir = TempDir::new("serialize");
            let opencode = write_script(dir.path(), "opencode", "exit 0");
            let ego = write_script(dir.path(), "ego-lite", "exit 0");
            let probe = Probe {
                opencode_bin: None,
                path_var: Some(dir.path().to_string_lossy().into_owned()),
                fallback_paths: Vec::new(),
                ego_app_path: Some(dir.path().join("No Ego.app")),
            };
            let info = check_environment_from(&probe);
            let json = serde_json::to_value(&info).unwrap();
            assert_eq!(json["opencodeInstalled"], true);
            assert_eq!(json["opencodePath"], opencode.to_string_lossy().as_ref());
            assert_eq!(json["egoLiteInstalled"], true);
            assert_eq!(json["egoLitePath"], ego.to_string_lossy().as_ref());

            let missing = Probe {
                opencode_bin: Some(String::new()),
                path_var: None,
                fallback_paths: Vec::new(),
                ego_app_path: Some(dir.path().join("No Ego.app")),
            };
            let json = serde_json::to_value(check_environment_from(&missing)).unwrap();
            assert_eq!(json["opencodeInstalled"], false);
            assert_eq!(json["egoLiteInstalled"], false);
            assert!(json["opencodePath"].is_null());
        }
    }

    #[test]
    #[cfg(unix)]
    fn list_models_caches_until_forced() {
        #[cfg(unix)]
        {
            let dir = TempDir::new("models");
            let first = write_script(
                dir.path(),
                "opencode-a",
                "printf 'opencode-go/deepseek-v4.1-flash\\nlocal/a\\n'",
            );
            let second = write_script(dir.path(), "opencode-b", "printf 'opencode-go/glm-9\\n'");

            let cache = ModelCache::new();
            assert!(!cache.is_cached());

            let models = list_models_cached(&cache, false, Some(&first)).unwrap();
            assert_eq!(models, vec!["opencode-go/deepseek-v4.1-flash", "local/a"]);
            assert!(cache.is_cached());

            // Not forced: the cached list, even from another executable.
            let models = list_models_cached(&cache, false, Some(&second)).unwrap();
            assert_eq!(models, vec!["opencode-go/deepseek-v4.1-flash", "local/a"]);
            assert_eq!(cache.get().unwrap(), models);

            // Forced: runs again.
            let models = list_models_cached(&cache, true, Some(&second)).unwrap();
            assert_eq!(models, vec!["opencode-go/glm-9"]);

            cache.clear();
            assert!(!cache.is_cached());
        }
    }

    #[test]
    #[cfg(unix)]
    fn list_models_reports_a_failed_command() {
        #[cfg(unix)]
        {
            let dir = TempDir::new("models-fail");
            let failing = write_script(dir.path(), "opencode", "echo 'not configured' >&2\nexit 3");
            let cache = ModelCache::new();
            let error = list_models_cached(&cache, false, Some(&failing)).unwrap_err();
            assert!(
                error.contains("not configured"),
                "unexpected error: {error}"
            );
            // A failure does not poison the cache.
            assert!(!cache.is_cached());

            let missing = dir.path().join("does-not-exist");
            assert!(list_models_cached(&cache, false, Some(&missing)).is_err());
        }
    }
    #[test]
    fn normalize_device_name_trims_collapses_whitespace_and_drops_controls() {
        assert_eq!(normalize_device_name(""), "");
        assert_eq!(normalize_device_name("   \t\n  "), "");
        assert_eq!(
            normalize_device_name("  Home\t  Mac\n mini  "),
            "Home Mac mini"
        );
        assert_eq!(
            normalize_device_name("A\u{0000}B\u{0007}C\u{001f}D"),
            "ABCD"
        );
        assert_eq!(
            normalize_device_name("Home\u{000b}Mac"),
            "Home Mac"
        );
    }

    #[test]
    fn normalize_device_name_caps_utf8_safely_at_64_chars() {
        let long = "长".repeat(100);
        let normalized = normalize_device_name(&long);
        assert_eq!(normalized.chars().count(), DEVICE_NAME_MAX_CHARS);
        assert!(normalized.chars().all(|ch| ch == '长'));

        let mixed = format!("{}é{}", "a".repeat(60), "b".repeat(20));
        let normalized = normalize_device_name(&mixed);
        assert_eq!(normalized.chars().count(), DEVICE_NAME_MAX_CHARS);
        assert_eq!(normalized, format!("{}é{}", "a".repeat(60), "bbb"));
        assert!(normalized.is_char_boundary(normalized.len()));
    }

    #[test]
    fn default_device_name_is_bounded_and_normalized() {
        let device_name = default_device_name();
        assert_eq!(device_name, normalize_device_name(&device_name));
        assert!(device_name.chars().count() <= DEVICE_NAME_MAX_CHARS);
        assert_eq!(default_device_name(), device_name);
    }

}
