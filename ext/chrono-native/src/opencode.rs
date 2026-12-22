//! Headless work through the `opencode` CLI: intent parsing and refinement,
//! then the task execution engine that runs scheduled tasks.
//!
//! Cadence never shows the user a cron expression, a prompt, or a JSON
//! document. Intent parsing turns a sentence into an [`IntentDraft`] that
//! carries two documents side by side: `summaryHuman`, the user's original
//! request restated (the “what it does” they may edit later), and
//! `expectedResult`, the polished, execution-ready plan the scheduled run
//! follows. The model's answer stays inside a sentinel-delimited block, and
//! the parser tolerates the ways models wander off format: a sentinel block,
//! then a fenced code block, then the outermost JSON object in the answer. A
//! failed parse or an unusable schedule is retried once with corrective
//! feedback; after that the caller gets an [`IntentError`] whose
//! [`IntentError::friendly_message`] is ready to show as it is.
//!
//! Task execution builds an output-shaped prompt from a task's instruction,
//! runs it, and reads the answer through three tolerant layers: a structured
//! table document, a structured report document, then clean Markdown. Raw
//! stack traces and JSON documents never reach the user: whatever cannot be
//! read as a table or a report is rendered as readable Markdown, and a run
//! that produces nothing usable fails with a plain-language explanation.
//!
//! [`ExecutionManager`] is the process-wide engine: the same task never runs
//! twice at once, at most [`MAX_CONCURRENT_EXECUTIONS`] tasks run together,
//! and the rest wait in a first-in-first-out queue on background threads.
//!
//! The command shape is always `<opencode> run --model <model> <prompt>`,
//! run with a timeout (300 seconds for intent work, 1800 for task executions).
//! Nothing here opens the database directly; the execution engine is handed
//! the database path so background workers can record their runs.

use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::str::FromStr;
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::db;
use crate::env;

/// The marker the model is told to open its JSON answer with.
pub const RESULT_START: &str = "<<<CHRONO_RESULT_START>>>";

/// The marker the model is told to close its JSON answer with.
pub const RESULT_END: &str = "<<<CHRONO_RESULT_END>>>";

/// How long one `opencode run` may take before it is killed.
pub const DEFAULT_TIMEOUT: Duration = Duration::from_secs(300);

/// How long one task execution may take before it is stopped.
pub const DEFAULT_EXECUTION_TIMEOUT: Duration = Duration::from_secs(1800);

/// How many task executions run at the same time.
pub const MAX_CONCURRENT_EXECUTIONS: usize = 2;

/// How often a running child is checked for having finished.
const POLL_INTERVAL: Duration = Duration::from_millis(20);

/// How often a waiting test or poll checks the execution queue.
const IDLE_POLL_INTERVAL: Duration = Duration::from_millis(10);

/// The task draft the intent prompts ask for, matching `docs/contracts.md`.
///
/// Field names cross the TSX boundary in camelCase; snake_case spellings are
/// accepted too so an older draft still round-trips.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct IntentDraft {
    /// What the task is called.
    pub title: String,
    /// The 5-field Crontab expression (never shown to the user).
    #[serde(alias = "cron_expr")]
    pub cron_expr: String,
    /// The schedule in Chinese, e.g. `每天 上午 10:00`.
    #[serde(alias = "schedule_human_zh")]
    pub schedule_human_zh: String,
    /// The schedule in English, e.g. `Daily at 10:00`.
    #[serde(alias = "schedule_human_en")]
    pub schedule_human_en: String,
    /// The instruction handed to OpenCode when the task fires.
    #[serde(alias = "task_prompt")]
    pub task_prompt: String,
    /// A faithful restatement of the user's own request — the “what it does”
    /// document they check and may edit later; never the assistant's summary
    /// of it. Two to six sentences, or structured paragraphs for a detailed
    /// specification.
    #[serde(alias = "summary_human")]
    pub summary_human: String,
    /// The polished, execution-ready plan derived from `summary_human`: the
    /// deliverable's exact shape, its core parts, columns or sections, data
    /// sources, measurement basis and disclaimers. This is the spec the
    /// scheduled run follows.
    #[serde(alias = "expected_result")]
    pub expected_result: String,
    /// `table`, `report`, or `summary`.
    #[serde(alias = "output_mode")]
    pub output_mode: String,
    /// `amber`, `sage`, or `slate`.
    #[serde(alias = "icon_type")]
    pub icon_type: String,
    /// Optional sequential steps; empty for simple single-stage tasks.
    #[serde(default)]
    pub steps: Vec<db::TaskStep>,
}

impl IntentDraft {
    /// Trims every field and replaces a missing or unknown `outputMode` /
    /// `iconType` with the value the UI knows how to render.
    fn normalize(&mut self) {
        self.title = self.title.trim().to_owned();
        self.cron_expr = self.cron_expr.trim().to_owned();
        self.schedule_human_zh = self.schedule_human_zh.trim().to_owned();
        self.schedule_human_en = self.schedule_human_en.trim().to_owned();
        self.task_prompt = self.task_prompt.trim().to_owned();
        self.summary_human = self.summary_human.trim().to_owned();
        self.expected_result = self.expected_result.trim().to_owned();
        self.output_mode =
            normalize_choice(&self.output_mode, &["table", "report", "summary"], "table");
        self.icon_type = normalize_choice(&self.icon_type, &["amber", "sage", "slate"], "amber");
        self.steps = db::normalize_task_steps(&self.steps);
    }
}

fn normalize_choice(value: &str, known: &[&str], fallback: &str) -> String {
    let value = value.trim().to_ascii_lowercase();
    if known.contains(&value.as_str()) {
        value
    } else {
        fallback.to_owned()
    }
}

/// Why intent parsing or refinement did not produce a draft.
///
/// The payload is for logs and the model's corrective retry; what the user
/// reads comes from [`IntentError::friendly_message`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum IntentError {
    /// The `opencode` executable could not be started or failed.
    Unavailable(String),
    /// The configured model is no longer available.
    ModelUnavailable(String),
    /// The command did not finish in time and was killed.
    TimedOut(u64),
    /// Even after the corrective retry the answer was unusable.
    Unusable(String),
}

impl IntentError {
    /// A plain-language message for the UI, with no developer vocabulary and
    /// no raw model output.
    pub fn friendly_message(&self, locale: &str) -> String {
        let english = is_english(locale);
        match self {
            IntentError::Unavailable(_) if english => {
                "The smart assistant isn't available right now. Please make sure OpenCode is \
                 installed and set up in Settings, then try again."
                    .to_owned()
            }
            IntentError::Unavailable(_) => {
                "智能助手暂时用不了，请确认 OpenCode 已经安装并在设置里配置好，然后再试一次。"
                    .to_owned()
            }
            IntentError::ModelUnavailable(model) => {
                model_unavailable_message(model, english)
            }
            IntentError::TimedOut(_) if english => {
                "That took a little too long. Please try again in a moment.".to_owned()
            }
            IntentError::TimedOut(_) => {
                "这次思考的时间有点长，暂时没能完成，请稍后再试一次。".to_owned()
            }
            IntentError::Unusable(_) if english => {
                "I couldn't quite work out what to schedule. Could you say a little more about \
                 the time and what to do? For example, \"every weekday at 9:30\"."
                    .to_owned()
            }
            IntentError::Unusable(_) => {
                "没太听明白您的时间安排，可以再具体说说吗？比如「每个工作日早上九点半」这样的说法。"
                    .to_owned()
            }
        }
    }
}

impl std::fmt::Display for IntentError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            IntentError::Unavailable(reason) => write!(f, "opencode unavailable: {reason}"),
            IntentError::ModelUnavailable(model) => {
                write!(f, "configured model unavailable: {model}")
            }
            IntentError::TimedOut(seconds) => write!(f, "opencode timed out after {seconds}s"),
            IntentError::Unusable(reason) => write!(f, "unusable intent answer: {reason}"),
        }
    }
}

impl std::error::Error for IntentError {}

fn is_english(locale: &str) -> bool {
    locale.trim().to_ascii_lowercase().starts_with("en")
}

/// The user-facing message for an unavailable configured model, naming it
/// when it is known.
fn model_unavailable_message(model: &str, english: bool) -> String {
    let model = model.trim();
    if english {
        if model.is_empty() {
            "The configured model is no longer available. Open Settings to refresh and choose \
             another model."
                .to_owned()
        } else {
            format!(
                "The configured model \"{model}\" is no longer available. Open Settings to \
                 refresh and choose another model."
            )
        }
    } else if model.is_empty() {
        "当前设置的模型已不可用，请到「设置 → 模型」刷新并重新选择。".to_owned()
    } else {
        format!("当前设置的模型「{model}」已不可用，请到「设置 → 模型」刷新并重新选择。")
    }
}

/// The system instruction for turning a sentence into a draft.
///
/// The locale only chooses the prompt's language; the answer always carries
/// both `scheduleHumanZh` and `scheduleHumanEn` so switching the UI language
/// needs no new call.
pub fn parse_prompt(user_input: &str, locale: &str) -> String {
    let input = user_input.trim();
    if is_english(locale) {
        format!(
            "You are the task assistant inside Cadence, a personal scheduler. The user \
             describes, in everyday words, something they want done automatically at a \
             certain time. Turn it into one task draft and answer with JSON only: no \
             explanation, no headings, and no code fences around the answer.\n\
             \n\
             Fields:\n\
             - title: a short, specific task name, e.g. \"Shenzhen and Hangzhou daily fuel prices\"\n\
             - cronExpr: a standard 5-field Crontab in the order minute hour day-of-month month day-of-week, \
             exactly 5 fields (e.g. `0 10 * * *`). No seconds field, no `@daily` shortcuts. For fixed weekdays, \
             use English day names in the fifth field, e.g. `mon-fri` for weekdays.\n\
             - scheduleHumanZh: the time in plain Simplified Chinese, e.g. \"每天 上午 10:00\" or \"工作日 09:30\"\n\
             - scheduleHumanEn: the same time in plain English, e.g. \"Daily at 10:00\"\n\
             - taskPrompt: polish and expand the user's casual sentence into a crisp, self-contained, \
             execution-ready instruction for the AI agent that runs on schedule (in the user's language). \
             Explicitly clarify the target scope, steps, and a FIXED output structure so every run stays consistent: \
             for `table`, lock exact 2–4 short column names, state what homogeneous items belong in rows, and state \
             that forecasts/summaries/remarks go in `note` (never as extra rows or wide text columns); \
             for `report`, lock exact section headings and up to 3 key metric names.\n\
             - summaryHuman: a faithful restatement of the user's own request — the “what it does” document they \
             check and may edit later. Keep the user's wording, scope, objects and constraints; smooth the language \
             only, never replace their request with your own summary. No developer words such as cron, JSON, prompt, \
             API, field or markdown. Match the length and granularity to the user's input: 2–4 crisp sentences for a \
             short request, or structured numbered/bulleted paragraphs for a multi-section professional specification. \
             Never flatten a detailed spec into a vague summary.\n\
             - expectedResult: the polished, execution-ready plan for this routine — the single spec the scheduled \
             run will follow, written for the user to check, in their language. It must be precise, complete and \
             directly actionable: state the deliverable's exact form (table / brief / checklist / report) and, when \
             the user gave one, the exact title format; then every required section or part, numbered ①②③, with the \
             exact table column names or section headings, judgment labels and risk tiers, data sources and \
             measurement basis, time windows, missing-data handling, citation rules and disclaimers. Carry every \
             stock ticker, ETF symbol, index, metric, threshold and date window verbatim. Never compress with \
             \"etc.\", \"key items\" or \"and so on\". No developer words either.\n\
             - outputMode: exactly one of table (data compared row by row), report (a longer analysis) or summary (a short answer)\n\
             - iconType: exactly one of amber, sage or slate\n\
             - steps: an optional ordered list of 2-4 sequential stages, each {{\"title\": \"...\", \"instruction\": \"...\"}}. \
             Default to [] for simple single-stage tasks (price checks, simple lookups, git sync, short summaries). \
             ONLY split into 2-4 sequential steps when the task genuinely benefits from multi-stage context isolation \
             (for example: discovery/overview -> deep-dive on discovered items -> final synthesis, heavy multi-source \
             gathering -> structured analysis, or when the user explicitly describes sequential phases). \
             When steps are used, keep titles short and plain-language (no developer jargon), make each instruction \
             self-contained for its stage, and preserve every concrete entity, path, symbol, number and constraint.\n\
             \n\
             Hard rules (never break them):\n\
             1. Only add, never drop — polish for precision, NEVER summarize away detail. Polishing means clarifying structure, unifying \
             terminology, removing ambiguity, and filling gaps for short requests — NOT shortening a detailed spec. \
             Preserve every concrete entity verbatim across taskPrompt, summaryHuman, and expectedResult: every \
             stock ticker, ETF symbol, index name, numeric parameter & time window (e.g. 2Y/10Y/30Y, 5/20/60-day, \
             20/50/100/200-day), named indicator (RSI, MACD, VIX, SKEW, FedWatch, etc.), data source list, \
             numbered section structure, judgment labels, risk levels, local file paths/commands, and disclaimers. \
             NEVER replace concrete lists with vague phrases like \"key tickers\", \"major ETFs\", or \"etc.\".\n\
             2. summaryHuman and expectedResult are exactly the two parts the user reads to check the plan: plain, \
             accurate, complete language only. summaryHuman is the user's original document restated, expectedResult \
             is the execution spec handed to the agent. Never mention JSON, field names, prompts, APIs, cron or \
             markdown syntax there.\n\
             3. expectedResult must stand on its own: an executor that sees only this plan can reproduce exactly the \
             result the user asked for, with no missing scope, column, section or disclaimer.\n\
             4. Follow the user's explicit output language requirement (e.g. if the user asks for Chinese output, \
             write title, summaryHuman, and expectedResult consistently in Chinese). When the user's input \
             contains conflicting output language or format instructions — for example, an earlier sentence \
             mentions Chinese-language output or a Chinese title like 《美股收盘日报》, and a later/trailing \
             sentence says \"Report in English\" or \"用英文输出\" — the later, overriding explicit requirement \
             MUST take precedence over earlier conflicting language/title constraints. Update title, taskPrompt, \
             summaryHuman, and expectedResult consistently in the overriding language, including the deliverable \
             title format, section headings, column names, labels, and disclaimers. This override-precedence \
             rule takes priority over rule 1 (\"Only add, never drop\"): never let it preserve an obsolete \
             conflicting language constraint or title.\n\
             \n\
             Answer exactly in this shape:\n\
             {RESULT_START}\n\
             {{ \"title\": \"...\", \"cronExpr\": \"0 10 * * *\", \"scheduleHumanZh\": \"...\", \
             \"scheduleHumanEn\": \"...\", \"taskPrompt\": \"...\", \"summaryHuman\": \"...\", \
             \"expectedResult\": \"...\", \"outputMode\": \"table\", \"iconType\": \"amber\", \
             \"steps\": [{{\"title\": \"...\", \"instruction\": \"...\"}}] }}\n\
             {RESULT_END}\n\
             \n\
             The user's description:\n\
             {input}"
        )
    } else {
        format!(
            "你是「如期 Cadence」的任务理解助手。Cadence 是一个个人定时任务管理器，用户会用日常语言描述想在某个时间自动完成的事情。\
             请把它整理成一个任务草稿，并且只输出 JSON：不要写解释、标题，也不要在 JSON 外面加代码块。\n\
             \n\
             字段说明：\n\
             - title：简短具体的任务名称，例如「深圳与杭州每日油价查询」\n\
             - cronExpr：标准 5 位 Crontab，顺序是「分 时 日 月 周」，必须正好 5 个字段（例如 `0 10 * * *`），不要加秒字段，不要用 `@daily` 这类简写；涉及固定星期几时，周字段请使用 mon、tue、wed、thu、fri、sat、sun 这样的英文缩写（例如工作日写 `mon-fri`）\n\
             - scheduleHumanZh：用简体中文写清时间，面向普通用户，例如「每天 上午 10:00」「工作日 09:30」\n\
             - scheduleHumanEn：同一时间的英文说法，例如「Daily at 10:00」\n\
             - taskPrompt：对用户的口语化需求进行润色和补全，写成一段清晰、具体、可直接交给执行 Agent 的完整指令（使用用户语言）。\
             明确查询对象、数据口径、执行步骤，并**锁定固定输出结构**以保证每次执行结果稳定：\
             若 outputMode 为 table，必须在 taskPrompt 中明确写死 2～4 个简短固定列名、说明每行只放同类主数据，并明确把调价预告/总结/备注放进 note 而不是塞成表格行或长文本列；\
             若 outputMode 为 report，必须在 taskPrompt 中明确写死固定的小节标题清单与核心指标名称。\n\
             - summaryHuman：用户原始需求的忠实复述，也就是任务「在做什么」的文档，面向用户核对，之后也可能由用户直接修改。\
             保留用户原话里的范围、对象、限制与语气，只做通顺化，绝不用你自己的概括替换用户的需求。不要出现 cron、JSON、prompt、接口、字段、markdown 这类研发黑话。\
             篇幅与用户输入的信息密度成正比：短句需求精炼润色为 2～4 句；多章节、多标的的专业长需求必须用清晰的分段/编号完整展开，绝不要硬压成笼统概括。\n\
             - expectedResult：任务的「预期执行方案」——这是真正驱动定时执行的高精度规范，面向用户核对，使用用户语言，必须完整、精确、可直接照做。\
             写清最终交付形式（表格 / 简报 / 清单 / 报告）、标题格式（若用户有要求）、每一项必含章节或核心部分（用 ①②③ 编号）、\
             表格固定列名或报告固定小节标题、判断标签与风险分级、数据源与统计口径、时间窗口、缺失数据处理、来源引用与免责声明；\
             用户提到的具体股票代码/ETF/指数、指标名、数值参数与时间窗口、章节结构、数据源名单、本地路径与命令必须逐项写全，严禁用「等」「若干」模糊带过。同样不要出现研发黑话。\n\
             - outputMode：只能是 table（适合逐行对比的数据）、report（适合长文分析）或 summary（适合简短结论）之一\n\
             - iconType：只能是 amber、sage 或 slate 之一\n\
             - steps：可选的有序步骤列表，最多 2～4 步，每步格式为 {{\"title\": \"...\", \"instruction\": \"...\"}}。\
             简单单阶段任务（查价格、简单查询、git 同步、简短总结等）默认给 []。\
             只有任务确实需要多阶段上下文隔离时才拆成 2～4 个顺序步骤（例如：发现/概览 -> 对入围条目深入分析 -> 最终汇总；\
             多来源大量收集 -> 结构化分析；或用户明确描述了先后阶段）。\
             使用 steps 时，title 要简短直白（不要研发黑话），每一步的 instruction 都要能独立执行，并完整保留所有具体实体、路径、代码、数字与限制。\n\
             \n\
             四条硬规则（绝不可违背）：\n\
             1. 只增不减、绝不吞细节：润色是为了更精准，绝不是做缩写或摘要。用户给的是短句时，主动补全合理范围与交付结构；\
             用户给的是详细长需求时，必须 100% 完整保留并清晰梳理，绝不压缩成笼统的一句话。对用户提到的所有高精度实体——包括具体股票代码/ETF/指数、数值参数与时间窗口（如 2Y/10Y/30Y、5/20/60 日、20/50/100/200 日）、专业指标名、数据源名单、章节编号与结构、判断标签与风险等级、本地路径或命令参数、免责与缺失数据口径——必须在 taskPrompt、summaryHuman 与 expectedResult 中逐项精准保留，严禁用「等代表标的 / 等核心指标 / 若干板块」做模糊概括。\n\
             2. summaryHuman 与 expectedResult 就是用户核对方案时读到的两段话，只能用朴素、精准、完整的话来写：\
             summaryHuman 是用户原始需求的忠实复述，expectedResult 是随后真正交给执行 Agent 的执行规范。\
             这两段里绝不能出现 JSON、字段名、prompt、接口、cron、markdown 语法等研发黑话。\n\
             3. expectedResult 必须自足：执行 Agent 只看这一份方案，也能完整复现用户要的结果，不缺少任何范围、列名、章节或免责声明。\n\
             4. 严格保持语言一致：若用户明确指定输出语言（例如要求中文输出），则 title、summaryHuman 与 expectedResult 统一使用该语言，避免标题与正文语种割裂。若用户输入包含相互冲突的输出语言或格式要求——例如前面句子要求中文输出或使用《美股收盘日报》这类中文标题，而后面/末尾的句子要求 \"Report in English\" 或「用英文输出」——以后出现且明确覆盖的显式要求为准，必须优先于前面冲突的语言或标题约束。请把 title、taskPrompt、summaryHuman 与 expectedResult 统一改写成覆盖后的语言，包括交付标题格式、小节标题、列名、标签和免责声明都要一致。该覆盖优先规则高于第 1 条「只增不减」：绝不能让「只增不减」保留已经过时冲突的语言约束或标题。\n\
             \n\
             请严格按下面的格式输出：\n\
             {RESULT_START}\n\
             {{ \"title\": \"...\", \"cronExpr\": \"0 10 * * *\", \"scheduleHumanZh\": \"...\", \
             \"scheduleHumanEn\": \"...\", \"taskPrompt\": \"...\", \"summaryHuman\": \"...\", \
             \"expectedResult\": \"...\", \"outputMode\": \"table\", \"iconType\": \"amber\", \
             \"steps\": [{{\"title\": \"...\", \"instruction\": \"...\"}}] }}\n\
             {RESULT_END}\n\
             \n\
             用户的描述：\n\
             {input}"
        )
    }
}

/// The system instruction for applying feedback to an existing draft.
pub fn refine_prompt(previous: &IntentDraft, feedback: &str, locale: &str) -> String {
    let previous = serde_json::to_string_pretty(previous).unwrap_or_else(|_| "{}".to_owned());
    let feedback = feedback.trim();
    if is_english(locale) {
        format!(
            "You are the task assistant inside Cadence, a personal scheduler. Below is a task \
             draft the user is still confirming, and the change they asked for. Produce the \
             complete updated draft. Answer with JSON only: no explanation, no headings, and \
             no code fences around the answer.\n\
             \n\
             Rules:\n\
             - Keep every part the user did not ask to change exactly as it is.\n\
             - Apply the feedback only where it matters (time, scope, what to look up, presentation).\n\
             - When the feedback adds or changes content, update taskPrompt, summaryHuman and expectedResult to match.\n\
             - Only add, never drop — polish for precision, NEVER summarize away detail: preserve every stock ticker, ETF, index, numeric \
             window, indicator, data source, numbered section, judgment label, risk tier, disclaimer and command path \
             the draft already carries instead of replacing them with vague generalizations.\n\
             - Language/format override precedence: when the user's input or feedback contains conflicting output language or format instructions — e.g. an earlier sentence mentions Chinese-language output or a Chinese title like 《美股收盘日报》 and a later/trailing sentence says \"Report in English\" or \"用英文输出\" — the later/overriding explicit requirement MUST take precedence over earlier conflicting language/title constraints. Update title, taskPrompt, summaryHuman, and expectedResult consistently in the overriding language, including the deliverable title format, section headings, column names, labels, and disclaimers. Do not let the \"Only add, never drop\" rule preserve an obsolete conflicting language constraint or title.\n\
             - summaryHuman stays the faithful restatement of the user's original request, the “what it does” \
             document they check and may edit later: keep their scope, objects and constraints, matching the draft's \
             full granularity with clear paragraphs or numbered items rather than squeezing into a few vague lines. \
             Never replace their request with your own summary.\n\
             - expectedResult stays the polished, execution-ready plan the scheduled run follows: the deliverable's \
             form, its core parts (number them ①②③ when there are several), exact column names or section headings, \
             judgment labels, risk tiers, data sources, time windows, missing-data handling and disclaimers, in full \
             detail. It must stand on its own as the execution spec.\n\
             - Never mention JSON, field names, prompts, APIs, cron or markdown syntax inside summaryHuman or \
             expectedResult.\n\
             - Keep cronExpr the same unless the user changed the timing.\n\
             - scheduleHumanZh, scheduleHumanEn, outputMode and iconType must always be present and consistent \
             with the rest of the draft.\n\
             - steps: keep the draft's steps unless the feedback changes the task's complexity or phases. Default to [] \
             for simple single-stage tasks (price checks, simple lookups, git sync, short summaries). ONLY split into \
             2-4 sequential steps when the task genuinely benefits from multi-stage context isolation (discovery/overview \
             -> deep-dive on discovered items -> final synthesis, heavy multi-source gathering -> structured analysis, \
             or when the user explicitly describes sequential phases). Keep titles short and plain-language (no developer \
             jargon), and make each instruction self-contained while preserving every concrete entity, path, symbol, \
             number and constraint.\n\
             \n\
             Answer exactly in this shape:\n\
             {RESULT_START}\n\
             {{ \"title\": \"...\", \"cronExpr\": \"...\", \"scheduleHumanZh\": \"...\", \
             \"scheduleHumanEn\": \"...\", \"taskPrompt\": \"...\", \"summaryHuman\": \"...\", \
             \"expectedResult\": \"...\", \"outputMode\": \"table\", \"iconType\": \"amber\", \
             \"steps\": [{{\"title\": \"...\", \"instruction\": \"...\"}}] }}\n\
             {RESULT_END}\n\
             \n\
             The current draft:\n\
             {previous}\n\
             \n\
             The user's requested change:\n\
             {feedback}"
        )
    } else {
        format!(
            "你是「如期 Cadence」的任务理解助手。下面是一份用户还在确认中的任务草稿，以及用户希望调整的地方。\
             请给出更新后的完整草稿，并且只输出 JSON：不要写解释、标题，也不要在 JSON 外面加代码块。\n\
             \n\
             规则：\n\
             - 用户没有要求改变的部分，保持原样。\n\
             - 只按补充意见调整相关字段（时间、范围、要查询的内容、呈现方式等）。\n\
             - 补充意见丰富了执行内容时，同步更新 taskPrompt、summaryHuman 与 expectedResult。\n\
             - 只增不减，润色是为了更精准，绝不做缩写：草稿里已有的具体股票代码/ETF/指数、时间窗口、指标名、数据源、章节结构、判断标签、风险分级、免责声明和命令路径必须逐项精准保留，严禁用「等核心标的/等指标」模糊概括。\n\
             - 语言/格式覆盖优先：当用户输入或补充意见包含相互冲突的输出语言或格式要求时——例如前面句子要求中文输出或使用《美股收盘日报》这类中文标题，而后面/末尾的句子要求 \"Report in English\" 或「用英文输出」——以后出现且明确覆盖的显式要求为准，必须优先于前面冲突的语言或标题约束。请把 title、taskPrompt、summaryHuman 与 expectedResult 统一改写成覆盖后的语言，包括交付标题格式、小节标题、列名、标签和免责声明都要一致。绝不能让「只增不减」保留已经过时冲突的语言约束或标题。\n\
             - summaryHuman 仍然是用户原始需求的忠实复述，也就是给用户核对、之后可能直接修改的「在做什么」文档：\
             保留用户的范围、对象与限制，篇幅与草稿的信息密度匹配，可用清晰分段/编号完整展开，绝不硬压成几句笼统的话，也绝不用你的概括替换用户的需求。\n\
             - expectedResult 仍然是真正驱动定时执行的高精度方案：写清交付形式、包含哪几个核心部分（有多项时用 ①②③ 编号）、\
             固定列名或小节标题、判断标签与风险分级、数据源与口径、时间窗口、缺失数据处理与免责声明，必须完整、可直接照做，\
             并且能独立成立——执行 Agent 只看这一份方案就能复现用户要的结果。\n\
             - summaryHuman 与 expectedResult 里绝不能出现 JSON、字段名、prompt、接口、cron、markdown 语法等研发黑话。\n\
             - 用户没有提到时间时，保持原来的 cronExpr 不变。\n\
             - scheduleHumanZh、scheduleHumanEn、outputMode、iconType 每次都要给出，并与草稿其他部分保持一致。\n\
             - steps：除非补充意见改变了任务的复杂度或阶段划分，否则保持草稿原有的 steps。简单单阶段任务（查价格、简单查询、git 同步、简短总结等）默认给 []。\
             只有任务确实需要多阶段上下文隔离时才拆成 2～4 个顺序步骤（发现/概览 -> 对入围条目深入分析 -> 最终汇总；多来源大量收集 -> 结构化分析；或用户明确描述了先后阶段）。\
             title 要简短直白（不要研发黑话），每一步的 instruction 都要能独立执行，并完整保留所有具体实体、路径、代码、数字与限制。\n\
             \n\
             请严格按下面的格式输出：\n\
             {RESULT_START}\n\
             {{ \"title\": \"...\", \"cronExpr\": \"...\", \"scheduleHumanZh\": \"...\", \
             \"scheduleHumanEn\": \"...\", \"taskPrompt\": \"...\", \"summaryHuman\": \"...\", \
             \"expectedResult\": \"...\", \"outputMode\": \"table\", \"iconType\": \"amber\", \
             \"steps\": [{{\"title\": \"...\", \"instruction\": \"...\"}}] }}\n\
             {RESULT_END}\n\
             \n\
             当前草稿：\n\
             {previous}\n\
             \n\
             用户的补充意见：\n\
             {feedback}"
        )
    }
}

/// The note appended to the prompt for the single corrective retry.
fn correction_note(reason: &str, locale: &str) -> String {
    if is_english(locale) {
        format!(
            "Your previous answer could not be used: {reason}. Answer again with only one JSON \
             object between {RESULT_START} and {RESULT_END}; cronExpr must be exactly 5 standard \
             Crontab fields, and every field above must be present."
        )
    } else {
        format!(
            "上一次的回答无法使用：{reason}。请重新回答，只给出一个位于 {RESULT_START} 与 \
             {RESULT_END} 之间的 JSON 对象；cronExpr 必须正好是 5 个字段的标准 Crontab，且上面的每个字段都要给出。"
        )
    }
}

/// Extracts the model's JSON answer, most likely shape first.
///
/// 1. the text between [`RESULT_START`] and [`RESULT_END`];
/// 2. the content of a fenced code block, `json`-tagged blocks first;
/// 3. the outermost `{ … }` object anywhere in the answer.
pub fn extract_result_json(output: &str) -> Result<Value, String> {
    if let Some(block) = sentinel_block(output) {
        if let Some(value) = parse_object(block) {
            return Ok(value);
        }
        if let Some(object) = outermost_object(block) {
            if let Some(value) = parse_object(object) {
                return Ok(value);
            }
        }
    }

    for block in fenced_blocks(output) {
        if let Some(value) = parse_object(&block) {
            return Ok(value);
        }
        if let Some(object) = outermost_object(&block) {
            if let Some(value) = parse_object(object) {
                return Ok(value);
            }
        }
    }

    if let Some(object) = outermost_object(output) {
        if let Some(value) = parse_object(object) {
            return Ok(value);
        }
    }

    Err("no JSON object was found in the answer".to_owned())
}

fn parse_object(text: &str) -> Option<Value> {
    let value: Value = serde_json::from_str(text.trim()).ok()?;
    value.is_object().then_some(value)
}

/// The text between the two sentinels, when both are present in order.
fn sentinel_block(output: &str) -> Option<&str> {
    let start = output.find(RESULT_START)? + RESULT_START.len();
    let rest = &output[start..];
    let end = rest.find(RESULT_END)?;
    let block = rest[..end].trim();
    (!block.is_empty()).then_some(block)
}

/// The fenced code blocks in the answer, `json`-tagged ones first.
fn fenced_blocks(output: &str) -> Vec<String> {
    let mut tagged = Vec::new();
    let mut untagged = Vec::new();
    let mut current: Option<(bool, String)> = None;

    for line in output.lines() {
        if let Some(info) = line.trim_start().strip_prefix("```") {
            match current.take() {
                Some((is_json, body)) => {
                    let body = body.trim().to_owned();
                    if !body.is_empty() {
                        if is_json {
                            tagged.push(body);
                        } else {
                            untagged.push(body);
                        }
                    }
                }
                None => {
                    let info = info.trim().to_ascii_lowercase();
                    current = Some((info.contains("json"), String::new()));
                }
            }
            continue;
        }
        if let Some((_, body)) = current.as_mut() {
            body.push_str(line);
            body.push('\n');
        }
    }

    // An unterminated last block still counts: models forget the closing
    // fence more often than they forget the JSON.
    if let Some((is_json, body)) = current {
        let body = body.trim().to_owned();
        if !body.is_empty() {
            if is_json {
                tagged.push(body);
            } else {
                untagged.push(body);
            }
        }
    }

    tagged.extend(untagged);
    tagged
}

/// The first balanced `{ … }` object in `text`, ignoring braces inside
/// strings. Trailing prose does not get in the way.
fn outermost_object(text: &str) -> Option<&str> {
    let mut depth = 0usize;
    let mut start: Option<usize> = None;
    let mut in_string = false;
    let mut escaped = false;

    for (index, ch) in text.char_indices() {
        if in_string {
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_string = false;
            }
            continue;
        }
        match ch {
            '"' => in_string = true,
            '{' => {
                if depth == 0 {
                    start = Some(index);
                }
                depth += 1;
            }
            '}' => {
                if depth > 0 {
                    depth -= 1;
                    if depth == 0 {
                        if let Some(begin) = start {
                            return Some(&text[begin..index + 1]);
                        }
                    }
                }
            }
            _ => {}
        }
    }

    None
}

/// Checks a standard 5-field Crontab (`minute hour day-of-month month
/// day-of-week`) and returns it with its whitespace collapsed.
///
/// The `cron` crate puts seconds first, so the 5 fields are prefixed with `0`
/// before parsing. Field count is checked first: a 6-field string is a mistake
/// here, not a seconds-precision schedule.
pub fn validate_cron_expr(expr: &str) -> Result<String, String> {
    let fields: Vec<&str> = expr.split_whitespace().collect();
    if fields.len() != 5 {
        return Err(format!(
            "expected exactly 5 Crontab fields (minute hour day-of-month month day-of-week), got {}",
            fields.len()
        ));
    }
    let normalized = fields.join(" ");
    cron::Schedule::from_str(&format!("0 {normalized}"))
        .map_err(|error| format!("unrecognised Crontab expression: {error}"))?;
    Ok(normalized)
}

/// Runs the intent prompts against one OpenCode executable and model.
#[derive(Debug, Clone)]
pub struct IntentClient {
    opencode: PathBuf,
    model: String,
    timeout: Duration,
}

impl IntentClient {
    /// A client that runs `model` from the `opencode` executable at `opencode`.
    pub fn new(opencode: impl Into<PathBuf>, model: impl Into<String>) -> Self {
        IntentClient {
            opencode: opencode.into(),
            model: model.into(),
            timeout: DEFAULT_TIMEOUT,
        }
    }

    /// The same client with a different per-call timeout.
    // A shorter timeout is how the tests exercise the kill path; production
    // keeps [`DEFAULT_TIMEOUT`].
    #[allow(dead_code)]
    pub fn with_timeout(mut self, timeout: Duration) -> Self {
        self.timeout = timeout;
        self
    }

    /// The model these prompts run on.
    #[allow(dead_code)]
    pub fn model(&self) -> &str {
        &self.model
    }

    /// Turns the user's sentence into a draft, retrying once on a bad answer.
    pub fn parse_intent(&self, user_input: &str, locale: &str) -> Result<IntentDraft, IntentError> {
        let prompt = parse_prompt(user_input, locale);
        self.run_with_retry(&prompt, locale)
    }

    /// Applies the user's feedback to an existing draft, retrying once on a
    /// bad answer.
    pub fn refine_intent(
        &self,
        previous: &IntentDraft,
        feedback: &str,
        locale: &str,
    ) -> Result<IntentDraft, IntentError> {
        let prompt = refine_prompt(previous, feedback, locale);
        self.run_with_retry(&prompt, locale)
    }

    fn run_with_retry(&self, prompt: &str, locale: &str) -> Result<IntentDraft, IntentError> {
        match self.attempt(prompt) {
            Ok(draft) => Ok(draft),
            Err(AttemptError::Unusable(reason)) => {
                let retry_prompt = format!("{}\n\n{}", prompt, correction_note(&reason, locale));
                self.attempt(&retry_prompt).map_err(IntentError::from)
            }
            Err(error) => Err(error.into()),
        }
    }

    /// One run: call OpenCode, extract the JSON, then check what it says.
    fn attempt(&self, prompt: &str) -> Result<IntentDraft, AttemptError> {
        let output = self.run(prompt)?;
        let value = extract_result_json(&output).map_err(AttemptError::Unusable)?;
        let mut draft: IntentDraft = serde_json::from_value(value)
            .map_err(|error| AttemptError::Unusable(format!("fields are wrong: {error}")))?;
        draft.normalize();

        if draft.title.is_empty() {
            return Err(AttemptError::Unusable("the draft has no title".to_owned()));
        }
        if draft.schedule_human_zh.is_empty() && draft.schedule_human_en.is_empty() {
            return Err(AttemptError::Unusable(
                "the draft has no plain-language schedule".to_owned(),
            ));
        }
        if draft.task_prompt.is_empty() && draft.summary_human.is_empty() {
            return Err(AttemptError::Unusable(
                "the draft says nothing about what the task should do".to_owned(),
            ));
        }

        draft.cron_expr = validate_cron_expr(&draft.cron_expr).map_err(AttemptError::Unusable)?;

        if draft.summary_human.is_empty() {
            draft.summary_human = draft.title.clone();
        }
        if draft.task_prompt.is_empty() {
            draft.task_prompt = draft.summary_human.clone();
        }
        Ok(draft)
    }

    /// Runs `<opencode> run --model <model> <prompt>` and returns its stdout.
    fn run(&self, prompt: &str) -> Result<String, AttemptError> {
        run_opencode(&self.opencode, &self.model, prompt, self.timeout).map_err(|failure| {
            match failure {
                RunFailure::Unavailable(reason) => AttemptError::Unavailable(reason),
                RunFailure::ModelUnavailable(model) => AttemptError::ModelUnavailable(model),
                RunFailure::TimedOut(seconds) => AttemptError::TimedOut(seconds),
            }
        })
    }
}

/// Why launching `opencode` produced no answer.
enum RunFailure {
    /// The executable could not be started or exited unsuccessfully.
    Unavailable(String),
    /// The configured model is no longer available.
    ModelUnavailable(String),
    /// The command did not finish in time and was killed.
    TimedOut(u64),
}

/// Runs `<opencode> run --model <model> <prompt>` with a timeout and returns
/// stdout. Both pipes are drained while the child runs, so a chatty model
/// cannot fill a pipe buffer and deadlock the wait.
fn run_opencode(
    opencode: &Path,
    model: &str,
    prompt: &str,
    timeout: Duration,
) -> Result<String, RunFailure> {
    run_opencode_in_dir(opencode, model, prompt, timeout, None)
}

/// Like [`run_opencode`], optionally running the child in `cwd`.
fn run_opencode_in_dir(
    opencode: &Path,
    model: &str,
    prompt: &str,
    timeout: Duration,
    cwd: Option<&Path>,
) -> Result<String, RunFailure> {
    let mut command = Command::new(opencode);
    command
        .arg("run")
        .arg("--model")
        .arg(model)
        .arg(prompt)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(dir) = cwd {
        command.current_dir(dir);
    }
    let mut child = command
        .spawn()
        .map_err(|error| RunFailure::Unavailable(format!("could not start opencode: {error}")))?;

    let stdout = child.stdout.take().map(spawn_reader);
    let stderr = child.stderr.take().map(spawn_reader);

    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    // The readers end when the pipes close; do not wait on
                    // them here, so a stray grandchild cannot stall us.
                    return Err(RunFailure::TimedOut(timeout.as_secs().max(1)));
                }
                thread::sleep(POLL_INTERVAL);
            }
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(RunFailure::Unavailable(format!(
                    "could not wait for opencode: {error}"
                )));
            }
        }
    };

    let stdout = join_reader(stdout).unwrap_or_default();
    let stderr = join_reader(stderr).unwrap_or_default();

    if !status.success() {
        if is_model_unavailable_error(&stderr) || is_model_unavailable_error(&stdout) {
            return Err(RunFailure::ModelUnavailable(model.to_owned()));
        }
        let detail = first_line(&stderr)
            .or_else(|| first_line(&stdout))
            .unwrap_or_else(|| format!("exit status {status}"));
        return Err(RunFailure::Unavailable(format!(
            "opencode run failed: {detail}"
        )));
    }

    Ok(stdout)
}

fn spawn_reader(mut pipe: impl Read + Send + 'static) -> thread::JoinHandle<String> {
    thread::spawn(move || {
        let mut bytes = Vec::new();
        let _ = pipe.read_to_end(&mut bytes);
        String::from_utf8_lossy(&bytes).into_owned()
    })
}

fn join_reader(handle: Option<thread::JoinHandle<String>>) -> Option<String> {
    handle.and_then(|handle| handle.join().ok())
}

fn first_line(text: &str) -> Option<String> {
    let line = text.lines().map(str::trim).find(|line| !line.is_empty())?;
    Some(line.to_owned())
}

/// Whether opencode's output reports that the configured model no longer
/// exists.
fn is_model_unavailable_error(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    [
        "model unavailable",
        "model not found",
        "unknown model",
        "invalid model",
    ]
    .iter()
    .any(|pattern| lower.contains(pattern))
}

/// One attempt's failure, before it becomes an [`IntentError`].
enum AttemptError {
    Unavailable(String),
    ModelUnavailable(String),
    TimedOut(u64),
    Unusable(String),
}

impl From<AttemptError> for IntentError {
    fn from(error: AttemptError) -> Self {
        match error {
            AttemptError::Unavailable(reason) => IntentError::Unavailable(reason),
            AttemptError::ModelUnavailable(model) => IntentError::ModelUnavailable(model),
            AttemptError::TimedOut(seconds) => IntentError::TimedOut(seconds),
            AttemptError::Unusable(reason) => IntentError::Unusable(reason),
        }
    }
}

// ---- task execution -------------------------------------------------------

/// A table-shaped result: the header and rows the UI renders natively.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TableResult {
    /// The header row.
    pub columns: Vec<String>,
    /// One cell per column, per row.
    pub rows: Vec<Vec<String>>,
    /// An optional one-sentence summary shown under the table.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

/// One headline number of a report.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Kpi {
    /// What the number measures.
    pub label: String,
    /// The number itself, already formatted for reading.
    pub value: String,
    /// How it moved, when the answer says so. The requested report shape
    /// calls it `trend`; an older `delta` spelling is accepted too.
    #[serde(alias = "delta", skip_serializing_if = "Option::is_none")]
    pub trend: Option<String>,
}

/// One section of a report.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ReportSection {
    /// The section title.
    pub heading: String,
    /// The section body; a short paragraph, possibly with light Markdown.
    pub body: String,
}

/// A report-shaped result: headline numbers plus titled sections.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ReportResult {
    /// The most important numbers, when the answer carries any.
    pub kpis: Vec<Kpi>,
    /// The report's sections, in reading order.
    pub sections: Vec<ReportSection>,
    /// An optional one-sentence summary shown under the title.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

/// One execution's result, ready to be written to `task_runs`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedExecution {
    /// `table`, `report`, or `markdown`.
    pub result_type: String,
    /// A JSON document for `table`/`report`, or the Markdown text.
    pub payload: String,
    /// The one-line description the history list shows.
    pub summary_line: String,
}

/// What one task execution needs to know.
#[derive(Debug, Clone, Copy)]
pub struct ExecutionTask<'a> {
    /// The task's instruction: its polished plan (`expectedResult`), which is
    /// what `task_prompt` stores. The user's original document is never sent
    /// in its place.
    pub task_prompt: &'a str,
    /// `table`, `report`, or `summary`.
    pub output_mode: &'a str,
    /// The UI language, which also picks the prompt's language.
    pub locale: &'a str,
    /// The Ego Lite note to append, when the browser is usable.
    pub browser_note: Option<&'a str>,
}

impl<'a> ExecutionTask<'a> {
    /// A task with no browser note.
    pub fn new(task_prompt: &'a str, output_mode: &'a str, locale: &'a str) -> Self {
        ExecutionTask {
            task_prompt,
            output_mode,
            locale,
            browser_note: None,
        }
    }

    /// The same task, told that the local Ego Lite browser may be used.
    pub fn with_browser_note(mut self, note: Option<&'a str>) -> Self {
        self.browser_note = note;
        self
    }
}

/// Why a task execution produced no usable result.
///
/// The payload is for logs; what the user reads comes from
/// [`ExecutionError::friendly_message`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ExecutionError {
    /// OpenCode could not be started, or it exited unsuccessfully.
    Unavailable(String),
    /// The configured model is no longer available.
    ModelUnavailable(String),
    /// The run did not finish in time and was stopped.
    TimedOut(u64),
    /// The answer carried nothing readable.
    Unusable(String),
    /// One step of a multi-step run failed; carries the already-friendly
    /// inner message so the outer message can name the step.
    StepFailed {
        /// One-based step number.
        step_number: usize,
        /// The step's title.
        title: String,
        /// The plain-language reason the step failed.
        message: String,
    },
}

impl ExecutionError {
    /// A plain-language message for the UI, with no developer vocabulary and
    /// no raw model output.
    pub fn friendly_message(&self, locale: &str) -> String {
        let english = is_english(locale);
        match self {
            ExecutionError::Unavailable(_) if english => {
                "The task assistant couldn't be reached just now. Please try again in a moment."
                    .to_owned()
            }
            ExecutionError::Unavailable(_) => "这次没能连上执行助手，稍后再试一次就好。".to_owned(),
            ExecutionError::ModelUnavailable(model) => {
                model_unavailable_message(model, english)
            }
            ExecutionError::TimedOut(_) if english => {
                "This task took too long, so it was stopped. Please try again later.".to_owned()
            }
            ExecutionError::TimedOut(_) => {
                "这次用时太久，先停了下来，稍后再试一次就好。".to_owned()
            }
            ExecutionError::Unusable(_) if english => {
                "This run didn't produce a readable result. Please try again later.".to_owned()
            }
            ExecutionError::Unusable(_) => "这次没有拿到可用的结果，稍后再试一次就好。".to_owned(),
            ExecutionError::StepFailed {
                step_number,
                title,
                message,
            } if english => format!("Step {step_number} (\"{title}\") couldn't finish: {message}"),
            ExecutionError::StepFailed {
                step_number,
                title,
                message,
            } => format!("第 {step_number} 步「{title}」未能完成：{message}"),
        }
    }
}

impl std::fmt::Display for ExecutionError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ExecutionError::Unavailable(reason) => write!(f, "execution unavailable: {reason}"),
            ExecutionError::ModelUnavailable(model) => {
                write!(f, "configured model unavailable: {model}")
            }
            ExecutionError::TimedOut(seconds) => {
                write!(f, "execution timed out after {seconds}s")
            }
            ExecutionError::Unusable(reason) => write!(f, "unusable execution answer: {reason}"),
            ExecutionError::StepFailed {
                step_number,
                title,
                message,
            } => write!(f, "step {step_number} ({title}) failed: {message}"),
        }
    }
}

impl std::error::Error for ExecutionError {}

/// The note appended to a run when Ego Lite is installed and the setting is
/// on: it tells OpenCode the local browser may be used for deeper gathering.
pub fn browser_note(locale: &str) -> String {
    if is_english(locale) {
        "A local Ego Lite browser is installed on this computer. If the task needs live web \
         data, you may open the relevant pages with it to gather deeper information, then fold \
         what you find into the result."
            .to_owned()
    } else {
        "补充说明：这台电脑上可以使用本地 Ego Lite 浏览器。如果任务需要最新的网页数据，\
         可以用它打开相关网页收集更深入的信息，再把结论整理到结果里。"
            .to_owned()
    }
}

/// Builds the instruction one task execution receives, shaped by
/// `output_mode` and carrying the optional Ego Lite note.
pub fn execution_prompt(
    task_prompt: &str,
    output_mode: &str,
    locale: &str,
    browser_note: Option<&str>,
) -> String {
    let mode = output_mode.trim().to_ascii_lowercase();
    let mut prompt = match mode.as_str() {
        "report" => report_prompt(task_prompt, locale),
        "summary" => summary_prompt(task_prompt, locale),
        _ => table_prompt(task_prompt, locale),
    };
    if let Some(note) = browser_note {
        let note = note.trim();
        if !note.is_empty() {
            prompt.push_str("\n\n");
            prompt.push_str(note);
        }
    }
    prompt
}

fn table_prompt(task_prompt: &str, locale: &str) -> String {
    let task = task_prompt.trim();
    if is_english(locale) {
        format!(
            "You are running a scheduled task inside Cadence, a personal task assistant. Do the \
             task below, then present what you found as table data.\n\
             \n\
             The task:\n\
             {task}\n\
             \n\
             Answer with one JSON object only, between these two markers:\n\
             {RESULT_START}\n\
             {{\"columns\":[\"first column\",\"second column\"],\"rows\":[[\"first cell\",\"second cell\"]],\"note\":\"one sentence\"}}\n\
             {RESULT_END}\n\
             \n\
             Rules:\n\
             - columns is the header row: prefer 2 to 4 short, crisp names (strictly follow any column names specified in the task).\n\
             - every row must be a homogeneous data item matching columns 1-to-1; keep cells short with no long paragraphs, line breaks, JSON or code.\n\
             - NEVER put forecasts, next-window dates, explanations, or general remarks into rows — put them in `note` instead.\n\
             - note is optional and holds the concise summary, forecast, or explanation.\n\
             - write nothing outside the markers. When no data could be found, leave rows empty and explain why in note."
        )
    } else {
        format!(
            "你是「如期 Cadence」的任务执行助手。请先完成任务，再把结果整理成表格数据。\n\
             \n\
             任务：\n\
             {task}\n\
             \n\
             请只输出一个 JSON 对象，放在下面两个标记之间：\n\
             {RESULT_START}\n\
             {{\"columns\":[\"第一列\",\"第二列\"],\"rows\":[[\"第一行第一列\",\"第一行第二列\"]],\"note\":\"一句话总结\"}}\n\
             {RESULT_END}\n\
             \n\
             要求：\n\
             - columns 是表头，优先控制在 2 到 4 个简短名称（如果任务中已指定列名，必须严格沿用，不得随意增删改名）；\n\
             - rows 的每一行必须是同类主数据且与 columns 一一对应，单元格只写简短内容，不要写长段备注、换行、JSON 或代码；\n\
             - 严禁把调价预告、下次时间窗口、整体总结或说明塞进表格行里，这类信息一律放到 note 中；\n\
             - note 用于放简明的总结、预告或补充说明；\n\
             - 标记之外不要写任何内容；如果没有查到数据，rows 留空，并在 note 里说明原因。"
        )
    }
}

fn report_prompt(task_prompt: &str, locale: &str) -> String {
    let task = task_prompt.trim();
    if is_english(locale) {
        format!(
            "You are running a scheduled task inside Cadence, a personal task assistant. Do the \
             task below, then present what you found as a clear, structured report.\n\
             \n\
             The task:\n\
             {task}\n\
             \n\
             Prefer one JSON object only, between these two markers:\n\
             {RESULT_START}\n\
             {{\"kpis\":[{{\"label\":\"key figure\",\"value\":\"123\",\"trend\":\"+2%\"}}],\"sections\":[{{\"heading\":\"short title\",\"body\":\"a readable paragraph\"}}],\"note\":\"one sentence\"}}\n\
             {RESULT_END}\n\
             \n\
             Rules:\n\
             - sections has at least one entry; heading is a short title and body is flowing prose.\n\
             - kpis is optional and holds the zero to four most important numbers.\n\
             - note is optional and sums the report up in one sentence.\n\
             - when JSON is impossible, answer with clean, readable Markdown instead; never answer with an error dump or raw data."
        )
    } else {
        format!(
            "你是「如期 Cadence」的任务执行助手。请先完成任务，再把结果整理成结构清晰的分析报告。\n\
             \n\
             任务：\n\
             {task}\n\
             \n\
             请优先只输出一个 JSON 对象，放在下面两个标记之间：\n\
             {RESULT_START}\n\
             {{\"kpis\":[{{\"label\":\"关键指标\",\"value\":\"123\",\"trend\":\"+2%\"}}],\"sections\":[{{\"heading\":\"小标题\",\"body\":\"通顺的正文\"}}],\"note\":\"一句话总结\"}}\n\
             {RESULT_END}\n\
             \n\
             要求：\n\
             - sections 至少一节，heading 用简短标题，body 用通顺的段落，可以包含少量 Markdown；\n\
             - kpis 可选，用来放 0 到 4 个最重要的数字；\n\
             - note 可选，用一句话总结整份报告；\n\
             - 如果确实无法输出 JSON，就直接写清晰易读的 Markdown 正文，不要输出报错信息或原始数据。"
        )
    }
}

fn summary_prompt(task_prompt: &str, locale: &str) -> String {
    let task = task_prompt.trim();
    if is_english(locale) {
        format!(
            "You are running a scheduled task inside Cadence, a personal task assistant. Do the \
             task below, then answer with a short, structured Markdown summary.\n\
             \n\
             The task:\n\
             {task}\n\
             \n\
             Rules:\n\
             - lead with the core conclusion in one or two sentences;\n\
             - when there are several figures, use a small table or a short bullet list;\n\
             - never include error dumps, raw JSON, or technical filler;\n\
             - write the result itself, without an opening greeting."
        )
    } else {
        format!(
            "你是「如期 Cadence」的任务执行助手。请先完成任务，再用简洁的结构化 Markdown 给出结论。\n\
             \n\
             任务：\n\
             {task}\n\
             \n\
             要求：\n\
             - 先用一到两句话给出核心结论；\n\
             - 有多个数据时，用小表格或要点列表呈现；\n\
             - 不要出现报错信息、JSON 原始文本或技术性废话；\n\
             - 直接写结果正文，不要写开场白。"
        )
    }
}

/// How many characters of a previous step's output are inlined into the next
/// step's prompt before pointing the model at the full file in `run_dir`.
const STEP_CONTEXT_INLINE_LIMIT: usize = 12_000;

/// Truncates on a character boundary, reporting whether anything was cut.
fn truncate_for_context(text: &str, limit: usize) -> (String, bool) {
    let mut chars = text.chars();
    let head: String = chars.by_ref().take(limit).collect();
    (head, chars.next().is_some())
}

/// Renders previous step outputs with their workspace file paths, truncating
/// long outputs safely and pointing to the full file.
fn previous_steps_context(
    previous_steps: &[db::TaskRunStep],
    run_dir: &Path,
    locale: &str,
) -> String {
    if previous_steps.is_empty() {
        return if is_english(locale) {
            "(no previous steps yet)".to_owned()
        } else {
            "（暂无前序步骤）".to_owned()
        };
    }
    let english = is_english(locale);
    let mut blocks = Vec::new();
    for step in previous_steps {
        let number = step.step_index + 1;
        let path = run_dir.join(format!("step-{number}.md"));
        let path_text = path.display().to_string();
        let title = step.title.trim();
        let mut block = if english {
            format!("### Step {number}: {title}\nFile: {path_text}")
        } else {
            format!("### 第 {number} 步：{title}\n文件：{path_text}")
        };
        if let Some(output) = step
            .output_text
            .as_deref()
            .map(str::trim)
            .filter(|text| !text.is_empty())
        {
            let (inline, truncated) = truncate_for_context(output, STEP_CONTEXT_INLINE_LIMIT);
            block.push_str("\n\n");
            block.push_str(&inline);
            if truncated {
                block.push_str("\n\n");
                if english {
                    block.push_str(&format!(
                        "(Output truncated to {STEP_CONTEXT_INLINE_LIMIT} characters. Read the full file at {path_text} for the rest.)"
                    ));
                } else {
                    block.push_str(&format!(
                        "（以上内容较长，已截断为前 {STEP_CONTEXT_INLINE_LIMIT} 个字符；完整内容请读取 {path_text}。）"
                    ));
                }
            }
        }
        blocks.push(block);
    }
    blocks.join("\n\n")
}

/// Builds the prompt for an intermediate step of a multi-step run. The step
/// runs in a fresh session and outputs Markdown (no JSON sentinels) for the
/// next stage, with its work saved in the shared `run_dir`.
pub fn intermediate_step_prompt(
    task_prompt: &str,
    steps: &[db::TaskStep],
    step_index: usize,
    run_dir: &Path,
    previous_steps: &[db::TaskRunStep],
    locale: &str,
    browser_note: Option<&str>,
) -> String {
    let step = steps.get(step_index).cloned().unwrap_or_default();
    let title = step.title.trim();
    let instruction = step.instruction.trim();
    let goal = task_prompt.trim();
    let total_steps = steps.len().max(step_index + 1);
    let number = step_index + 1;
    let run_dir_text = run_dir.display().to_string();
    let context = previous_steps_context(previous_steps, run_dir, locale);

    let mut prompt = if is_english(locale) {
        format!(
            "You are running step {number} of {total_steps} in a multi-step scheduled task inside \
             Cadence, a personal task assistant. Each step runs in a fresh session with its own \
             context; only the information below and the shared workspace directory are available.\n\
             \n\
             Overall task goal:\n\
             {goal}\n\
             \n\
             Current step: {number} of {total_steps}\n\
             Step title: {title}\n\
             Step instruction:\n\
             {instruction}\n\
             \n\
             Shared workspace directory:\n\
             {run_dir_text}\n\
             Earlier steps' Markdown outputs are saved there as step-1.md, step-2.md, and so on, and \
             any files you create there are available to later steps. Always refer to files by their \
             exact paths.\n\
             \n\
             Previous steps' outputs:\n\
             {context}\n\
             \n\
             Rules for this step:\n\
             - Complete only the current step; do not try to produce the final deliverable yet.\n\
             - Output high-density, well-structured Markdown directly in your reply. Do NOT use JSON \
             or sentinel markers and do NOT wrap the answer in JSON.\n\
             - Preserve exact file paths, symbols, tickers, names, numbers, thresholds, dates, and \
             any shortlist or ranking the next stage needs. Do not summarize away concrete details.\n\
             - Read the full files in the shared workspace whenever an inline excerpt is truncated \
             or more context is needed."
        )
    } else {
        format!(
            "你是「如期 Cadence」的任务执行助手，正在执行一个多步骤定时任务的第 {number} 步（共 {total_steps} 步）。\
             每一步都在全新的独立上下文中运行，只能看到下面的信息以及共享工作目录。\n\
             \n\
             整体任务目标：\n\
             {goal}\n\
             \n\
             当前步骤：第 {number} 步 / 共 {total_steps} 步\n\
             步骤标题：{title}\n\
             步骤指令：\n\
             {instruction}\n\
             \n\
             共享工作目录：\n\
             {run_dir_text}\n\
             前序步骤的 Markdown 结果会保存在该目录下的 step-1.md、step-2.md 等文件中，\
             你在该目录创建的文件也会留给后续步骤使用。引用文件时请写出准确路径。\n\
             \n\
             前序步骤输出：\n\
             {context}\n\
             \n\
             本步骤要求：\n\
             - 只完成当前步骤，不要提前生成最终交付结果。\n\
             - 直接在回复中输出高信息密度、结构清晰的 Markdown。不要输出 JSON 或哨兵标记，也不要把答案包在 JSON 里。\n\
             - 完整保留准确的路径、代码标识、名称、数字、阈值、日期，以及下一阶段需要的任何入围名单或排名；绝不要用概括吞掉具体细节。\n\
             - 如果上面的内联摘录被截断或需要更多上下文，请读取共享工作目录中的完整文件。"
        )
    };

    if let Some(note) = browser_note {
        let note = note.trim();
        if !note.is_empty() {
            prompt.push_str("\n\n");
            prompt.push_str(note);
        }
    }
    prompt
}

/// Builds the task instruction for the final step of a multi-step run. It is
/// handed to [`ExecutionClient::execute_in_dir`], which wraps it in the
/// output-mode prompt so the final answer follows `table`/`report`/`summary`
/// and the tolerant parser.
pub fn final_step_instruction(
    task_prompt: &str,
    step: &db::TaskStep,
    total_steps: usize,
    run_dir: &Path,
    previous_steps: &[db::TaskRunStep],
    schema_anchor: Option<&str>,
    locale: &str,
) -> String {
    let title = step.title.trim();
    let instruction = step.instruction.trim();
    let goal = task_prompt.trim();
    let total_steps = total_steps.max(1);
    let run_dir_text = run_dir.display().to_string();
    let context = previous_steps_context(previous_steps, run_dir, locale);

    let mut instruction_text = if is_english(locale) {
        format!(
            "You are running the final step ({total_steps} of {total_steps}) of a multi-step \
             scheduled task inside Cadence, a personal task assistant.\n\
             \n\
             Overall task goal:\n\
             {goal}\n\
             \n\
             Final step title: {title}\n\
             Final step instruction:\n\
             {instruction}\n\
             \n\
             Shared workspace directory:\n\
             {run_dir_text}\n\
             Earlier steps' Markdown outputs are saved there as step-1.md, step-2.md, and so on.\n\
             \n\
             Previous steps' outputs:\n\
             {context}\n\
             \n\
             Use the previous steps' outputs and files in the shared workspace to produce the final \
             result for the overall goal. Preserve exact paths, symbols, tickers, names, numbers, \
             thresholds, dates and caveats from earlier steps; do not omit required details."
        )
    } else {
        format!(
            "你是「如期 Cadence」的任务执行助手，正在执行一个多步骤定时任务的最后一步（第 {total_steps} 步 / 共 {total_steps} 步）。\n\
             \n\
             整体任务目标：\n\
             {goal}\n\
             \n\
             最后一步标题：{title}\n\
             最后一步指令：\n\
             {instruction}\n\
             \n\
             共享工作目录：\n\
             {run_dir_text}\n\
             前序步骤的 Markdown 结果保存在该目录下的 step-1.md、step-2.md 等文件中。\n\
             \n\
             前序步骤输出：\n\
             {context}\n\
             \n\
             请结合前序步骤输出与共享工作目录中的文件，围绕整体任务目标产出最终结果。\
             完整保留前序步骤中的准确路径、代码标识、名称、数字、阈值、日期与限制说明，不要遗漏必需信息。"
        )
    };

    if let Some(anchor) = schema_anchor {
        let anchor = anchor.trim();
        if !anchor.is_empty() {
            instruction_text.push_str("\n\n");
            instruction_text.push_str(anchor);
        }
    }
    instruction_text
}

/// Reads a task execution's answer through the three tolerant layers:
/// table JSON, report JSON, then clean Markdown.
///
/// Whatever the shape, the returned payload is either a JSON document the UI
/// understands or readable Markdown — never a raw stack trace or an unknown
/// JSON blob.
pub fn parse_execution_output(
    output: &str,
    _output_mode: &str,
    locale: &str,
) -> Result<ParsedExecution, String> {
    if let Ok(value) = extract_result_json(output) {
        if let Some(table) = table_from_value(&value) {
            let summary = table
                .note
                .clone()
                .unwrap_or_else(|| table_summary(table.rows.len(), locale));
            let payload = serde_json::to_string(&table).map_err(|error| error.to_string())?;
            return Ok(ParsedExecution {
                result_type: "table".to_owned(),
                payload,
                summary_line: one_line(&summary),
            });
        }

        if let Some(report) = report_from_value(&value) {
            let summary = report
                .note
                .clone()
                .or_else(|| {
                    report
                        .sections
                        .first()
                        .map(|section| section.heading.clone())
                        .filter(|heading| !heading.is_empty())
                })
                .unwrap_or_else(|| report_summary(locale));
            let payload = serde_json::to_string(&report).map_err(|error| error.to_string())?;
            return Ok(ParsedExecution {
                result_type: "report".to_owned(),
                payload,
                summary_line: one_line(&summary),
            });
        }

        // A JSON object that is neither a table nor a report: render it as
        // readable Markdown so the user never sees raw JSON.
        let markdown = json_to_markdown(&value);
        if !markdown.is_empty() {
            return Ok(markdown_execution(markdown, locale));
        }
    }

    let markdown = clean_markdown(output);
    if markdown.is_empty() {
        return Err("the answer carried no readable result".to_owned());
    }
    Ok(markdown_execution(markdown, locale))
}

fn markdown_execution(markdown: String, locale: &str) -> ParsedExecution {
    let summary = first_line_summary(&markdown).unwrap_or_else(|| {
        if is_english(locale) {
            "Result ready".to_owned()
        } else {
            "结果已经整理好了".to_owned()
        }
    });
    ParsedExecution {
        result_type: "markdown".to_owned(),
        payload: markdown,
        summary_line: summary,
    }
}

fn table_summary(rows: usize, locale: &str) -> String {
    if is_english(locale) {
        format!("{rows} rows")
    } else {
        format!("共 {rows} 行数据")
    }
}

fn report_summary(locale: &str) -> String {
    if is_english(locale) {
        "Report ready".to_owned()
    } else {
        "分析报告已经整理好了".to_owned()
    }
}

fn cell_text(value: &Value) -> String {
    match value {
        Value::Null => String::new(),
        Value::String(text) => text.trim().to_owned(),
        Value::Number(number) => number.to_string(),
        Value::Bool(flag) => flag.to_string(),
        Value::Array(items) => items
            .iter()
            .map(cell_text)
            .filter(|cell| !cell.is_empty())
            .collect::<Vec<_>>()
            .join(", "),
        Value::Object(_) => {
            for key in ["text", "value", "label", "title"] {
                if let Some(found) = value.get(key).and_then(Value::as_str) {
                    return found.trim().to_owned();
                }
            }
            let compact = serde_json::to_string(value).unwrap_or_default();
            truncate_chars(&compact, 60)
        }
    }
}

fn table_from_value(value: &Value) -> Option<TableResult> {
    let object = value.as_object()?;
    let columns: Vec<String> = object
        .get("columns")?
        .as_array()?
        .iter()
        .map(cell_text)
        .collect();
    if columns.iter().all(|column| column.is_empty()) {
        return None;
    }

    let mut rows = Vec::new();
    for row in object.get("rows")?.as_array()? {
        let mut cells: Vec<String> = match row {
            Value::Array(items) => items.iter().map(cell_text).collect(),
            Value::Object(_) => columns
                .iter()
                .map(|column| row.get(column).map(cell_text).unwrap_or_default())
                .collect(),
            _ => continue,
        };
        cells.truncate(columns.len());
        while cells.len() < columns.len() {
            cells.push(String::new());
        }
        rows.push(cells);
    }

    Some(TableResult {
        columns,
        rows,
        note: note_from_value(object),
    })
}

fn report_from_value(value: &Value) -> Option<ReportResult> {
    let object = value.as_object()?;
    let sections_value = object.get("sections")?;
    // One section written as an object is still a section.
    let sections_value: Vec<&Value> = match sections_value {
        Value::Array(items) => items.iter().collect(),
        Value::Object(_) => vec![sections_value],
        _ => return None,
    };

    let mut sections = Vec::new();
    for section in sections_value {
        let Some(item) = section.as_object() else {
            continue;
        };
        let heading = item
            .get("heading")
            .or_else(|| item.get("title"))
            .map(cell_text)
            .unwrap_or_default();
        let body = item
            .get("body")
            .or_else(|| item.get("content"))
            .or_else(|| item.get("text"))
            .map(cell_text)
            .unwrap_or_default();
        if heading.is_empty() && body.is_empty() {
            continue;
        }
        sections.push(ReportSection { heading, body });
    }
    if sections.is_empty() {
        return None;
    }

    let kpis: Vec<Kpi> = object
        .get("kpis")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    let item = item.as_object()?;
                    let label = item.get("label").map(cell_text).unwrap_or_default();
                    if label.is_empty() {
                        return None;
                    }
                    Some(Kpi {
                        label,
                        value: item.get("value").map(cell_text).unwrap_or_default(),
                        trend: item
                            .get("trend")
                            .or_else(|| item.get("delta"))
                            .map(cell_text)
                            .filter(|trend| !trend.is_empty()),
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    Some(ReportResult {
        kpis,
        sections,
        note: note_from_value(object),
    })
}

fn note_from_value(object: &serde_json::Map<String, Value>) -> Option<String> {
    ["note", "summary"]
        .iter()
        .find_map(|key| object.get(*key).and_then(Value::as_str))
        .map(str::trim)
        .filter(|note| !note.is_empty())
        .map(one_line)
}

/// Strips the sentinels, unwraps a fence that wraps the whole answer, and
/// drops lines that belong to a stack trace.
pub fn clean_markdown(output: &str) -> String {
    let stripped = output.replace(RESULT_START, "").replace(RESULT_END, "");
    let trimmed = stripped.trim();
    let mut text = unwrap_outer_fence(trimmed).unwrap_or_else(|| trimmed.to_owned());
    if let Some(inner) = unwrap_outer_fence(&text) {
        text = inner;
    }
    drop_trace_lines(&text).trim().to_owned()
}

/// Removes a traceback block — the header, its indented frame and source
/// lines — and any lone frame line. The plain-language message that closes a
/// Python traceback is kept: it is the part worth reading.
fn drop_trace_lines(text: &str) -> String {
    let mut kept = Vec::new();
    let mut in_traceback = false;

    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("Traceback (most recent call last)") {
            in_traceback = true;
            continue;
        }
        if in_traceback {
            if line.starts_with(' ') || line.starts_with('\t') {
                continue;
            }
            in_traceback = false;
        }
        if looks_like_trace(line) {
            continue;
        }
        kept.push(line);
    }

    kept.join("\n")
}

fn unwrap_outer_fence(text: &str) -> Option<String> {
    let lines: Vec<&str> = text.lines().collect();
    if lines.len() < 2 {
        return None;
    }
    if !lines[0].trim_start().starts_with("```") {
        return None;
    }
    if lines[lines.len() - 1].trim() != "```" {
        return None;
    }
    let body = lines[1..lines.len() - 1].join("\n");
    let body = body.trim().to_owned();
    (!body.is_empty()).then_some(body)
}

fn looks_like_trace(line: &str) -> bool {
    let text = line.trim();
    if text.is_empty() {
        return false;
    }
    text.starts_with("Traceback (most recent call last)")
        || text.starts_with("panicked at")
        || (text.starts_with("thread '") && text.contains("panicked"))
        || text.contains("RUST_BACKTRACE")
        || (text.starts_with("File \"") && text.contains("line "))
        || (text.starts_with("at ") && text.matches(':').count() >= 2)
        || is_numbered_frame(text)
}

/// Rust's panic backtraces number their frames: `0: std::panicking::…`.
fn is_numbered_frame(text: &str) -> bool {
    let (number, rest) = match text.split_once(':') {
        Some(parts) => parts,
        None => return false,
    };
    !number.is_empty() && number.chars().all(|ch| ch.is_ascii_digit()) && rest.starts_with(' ')
}

/// Renders an unrecognised JSON document as readable Markdown bullets.
fn json_to_markdown(value: &Value) -> String {
    fn scalar(value: &Value) -> String {
        match value {
            Value::Null => "—".to_owned(),
            Value::String(text) => text.trim().to_owned(),
            other => cell_text(other),
        }
    }

    fn walk(value: &Value, depth: usize, lines: &mut Vec<String>) {
        let indent = "  ".repeat(depth);
        match value {
            Value::Object(map) => {
                for (key, item) in map {
                    match item {
                        Value::Object(inner) if !inner.is_empty() => {
                            lines.push(format!("{indent}- **{key}**"));
                            walk(item, depth + 1, lines);
                        }
                        Value::Array(items) if !items.is_empty() => {
                            lines.push(format!("{indent}- **{key}**"));
                            for entry in items {
                                match entry {
                                    Value::Object(_) | Value::Array(_) => {
                                        walk(entry, depth + 1, lines);
                                    }
                                    other => {
                                        lines.push(format!("{indent}  - {}", cell_text(other)));
                                    }
                                }
                            }
                        }
                        _ => lines.push(format!("{indent}- **{key}**: {}", scalar(item))),
                    }
                }
            }
            Value::Array(items) => {
                for entry in items {
                    walk(entry, depth, lines);
                }
            }
            other => lines.push(format!("{indent}{}", cell_text(other))),
        }
    }

    let mut lines = Vec::new();
    walk(value, 0, &mut lines);
    lines.join("\n").trim().to_owned()
}

fn first_line_summary(markdown: &str) -> Option<String> {
    for line in markdown.lines() {
        let text = strip_line_markup(line);
        if text.is_empty() || text.starts_with("```") || text.starts_with('|') {
            continue;
        }
        if text
            .chars()
            .all(|ch| matches!(ch, '-' | '*' | '=' | '|' | ' '))
        {
            continue;
        }
        return Some(one_line(&truncate_chars(&text, 80)));
    }
    None
}

fn strip_line_markup(line: &str) -> String {
    let mut text = line
        .trim()
        .trim_start_matches(|ch: char| matches!(ch, '#' | '>' | '+' | ' '));
    for marker in ["- ", "* "] {
        if let Some(rest) = text.strip_prefix(marker) {
            text = rest.trim();
            break;
        }
    }

    let digits: String = text.chars().take_while(|ch| ch.is_ascii_digit()).collect();
    if !digits.is_empty() {
        let rest = &text[digits.len()..];
        if let Some(rest) = rest.strip_prefix('.').or_else(|| rest.strip_prefix(')')) {
            text = rest.trim();
        }
    }

    text.replace(&['*', '_', '`'][..], "").trim().to_owned()
}

fn truncate_chars(text: &str, max: usize) -> String {
    let mut chars = text.chars();
    let head: String = chars.by_ref().take(max).collect();
    if chars.next().is_some() {
        format!("{head}…")
    } else {
        head
    }
}

fn one_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Runs task instructions against one OpenCode executable and model.
#[derive(Debug, Clone)]
pub struct ExecutionClient {
    opencode: PathBuf,
    model: String,
    timeout: Duration,
}

impl ExecutionClient {
    /// A client that runs `model` from the `opencode` executable at `opencode`.
    pub fn new(opencode: impl Into<PathBuf>, model: impl Into<String>) -> Self {
        ExecutionClient {
            opencode: opencode.into(),
            model: model.into(),
            timeout: DEFAULT_EXECUTION_TIMEOUT,
        }
    }

    /// The same client with a different per-run timeout.
    pub fn with_timeout(mut self, timeout: Duration) -> Self {
        self.timeout = timeout;
        self
    }

    /// The model these runs use.
    // The execution manager resolves the model once; the tests read it back.
    #[allow(dead_code)]
    pub fn model(&self) -> &str {
        &self.model
    }

    /// Runs one task and reads its answer.
    pub fn execute(&self, task: &ExecutionTask<'_>) -> Result<ParsedExecution, ExecutionError> {
        self.execute_in_dir(task, None)
    }

    /// Runs one task in `cwd` (when given) and reads its answer.
    pub fn execute_in_dir(
        &self,
        task: &ExecutionTask<'_>,
        cwd: Option<&Path>,
    ) -> Result<ParsedExecution, ExecutionError> {
        let prompt = execution_prompt(
            task.task_prompt,
            task.output_mode,
            task.locale,
            task.browser_note,
        );
        match cwd {
            Some(dir) => self.execute_prompt_in_dir(&prompt, task.output_mode, task.locale, Some(dir)),
            None => self.execute_prompt(&prompt, task.output_mode, task.locale),
        }
    }

    /// Runs an already-built prompt and reads its answer.
    pub fn execute_prompt(
        &self,
        prompt: &str,
        output_mode: &str,
        locale: &str,
    ) -> Result<ParsedExecution, ExecutionError> {
        self.execute_prompt_in_dir(prompt, output_mode, locale, None)
    }

    fn execute_prompt_in_dir(
        &self,
        prompt: &str,
        output_mode: &str,
        locale: &str,
        cwd: Option<&Path>,
    ) -> Result<ParsedExecution, ExecutionError> {
        let output = run_opencode_in_dir(&self.opencode, &self.model, prompt, self.timeout, cwd)
            .map_err(run_failure_to_execution_error)?;
        parse_execution_output(&output, output_mode, locale).map_err(ExecutionError::Unusable)
    }

    /// Runs an already-built prompt in `cwd` and returns cleaned Markdown,
    /// failing with [`ExecutionError::Unusable`] when nothing readable came
    /// back.
    pub fn execute_raw_in_dir(
        &self,
        prompt: &str,
        cwd: Option<&Path>,
    ) -> Result<String, ExecutionError> {
        let output = run_opencode_in_dir(&self.opencode, &self.model, prompt, self.timeout, cwd)
            .map_err(run_failure_to_execution_error)?;
        let cleaned = clean_markdown(&output);
        if cleaned.is_empty() {
            return Err(ExecutionError::Unusable(
                "the answer carried no readable result".to_owned(),
            ));
        }
        Ok(cleaned)
    }
}

fn run_failure_to_execution_error(failure: RunFailure) -> ExecutionError {
    match failure {
        RunFailure::Unavailable(reason) => ExecutionError::Unavailable(reason),
        RunFailure::ModelUnavailable(model) => ExecutionError::ModelUnavailable(model),
        RunFailure::TimedOut(seconds) => ExecutionError::TimedOut(seconds),
    }
}

/// Where the execution engine keeps its work and what it needs to run a task.
#[derive(Debug, Clone)]
pub struct ManagerConfig {
    /// The SQLite database the workers record their runs in.
    pub db_path: PathBuf,
    /// The `opencode` executable, or `None` to find it on this machine.
    pub opencode: Option<PathBuf>,
    /// The model to run, or `None` to use the configured one.
    pub model: Option<String>,
    /// Overrides the browser-boost setting; `None` reads it from Settings.
    pub browser_boost: Option<bool>,
    /// Overrides the Ego Lite probe; `None` checks this machine.
    pub ego_lite_installed: Option<bool>,
    /// How long one task may take before it is stopped.
    pub timeout: Duration,
    /// How many tasks may run at the same time.
    pub max_concurrency: usize,
}

impl Default for ManagerConfig {
    fn default() -> Self {
        ManagerConfig {
            db_path: db::db_path(),
            opencode: None,
            model: None,
            browser_boost: None,
            ego_lite_installed: None,
            timeout: DEFAULT_EXECUTION_TIMEOUT,
            max_concurrency: MAX_CONCURRENT_EXECUTIONS,
        }
    }
}

/// What starting a task produced.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StartOutcome {
    /// The run row the execution writes to.
    pub run_id: String,
    /// Whether this task was already queued or running.
    pub already_running: bool,
}

/// Why a task could not be started.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StartError {
    /// No task has that id.
    NotFound,
    /// The database or the engine was unavailable.
    Unavailable(String),
}

/// One task waiting for (or holding) an execution slot.
#[derive(Debug, Clone)]
struct ExecutionJob {
    task_id: String,
    run_id: String,
    task_prompt: String,
    steps: Vec<db::TaskStep>,
    schema_anchor: Option<String>,
    output_mode: String,
    locale: String,
    model: Option<String>,
    browser_note: Option<String>,
    timeout: Duration,
}

/// Removes a multi-step run's temporary workspace when the run finishes.
struct RunDirGuard {
    path: PathBuf,
}

impl Drop for RunDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

/// The queue, the tasks holding a slot, and how many workers are active.
#[derive(Debug, Default)]
struct ManagerState {
    queue: VecDeque<ExecutionJob>,
    running: BTreeMap<String, String>,
    active: usize,
}

struct ManagerInner {
    config: ManagerConfig,
    db: Mutex<Option<db::Db>>,
    state: Mutex<ManagerState>,
    changed: Mutex<BTreeSet<String>>,
}

/// The task execution engine: per-task mutual exclusion, a FIFO queue, and
/// at most [`MAX_CONCURRENT_EXECUTIONS`] tasks running at once.
///
/// Cloning a manager is cheap and refers to the same engine.
#[derive(Clone)]
pub struct ExecutionManager {
    inner: Arc<ManagerInner>,
}

impl ExecutionManager {
    /// An engine that records runs in `config.db_path`.
    pub fn new(config: ManagerConfig) -> Self {
        ExecutionManager {
            inner: Arc::new(ManagerInner {
                config,
                db: Mutex::new(None),
                state: Mutex::new(ManagerState::default()),
                changed: Mutex::new(BTreeSet::new()),
            }),
        }
    }

    /// The database this engine records runs in.
    pub fn db_path(&self) -> &Path {
        &self.inner.config.db_path
    }

    /// Opens the database connection now. Startup calls this before the
    /// background services begin, so none of them opens (and recovers) a
    /// database while a run of this process is in flight.
    pub fn ensure_db_open(&self) -> Result<(), String> {
        self.with_db(|_| Ok(()))
    }

    /// How many tasks may run at once; never zero.
    pub fn max_concurrency(&self) -> usize {
        self.inner.config.max_concurrency.max(1)
    }

    /// Queues a run of `task_id`. When the task is already queued or running,
    /// the current run comes back with `already_running` set, so triggers
    /// never overlap.
    pub fn start(&self, task_id: &str, trigger_type: &str) -> Result<StartOutcome, StartError> {
        let poison = || StartError::Unavailable("execution engine unavailable".to_owned());
        let mut state = self.inner.state.lock().map_err(|_| poison())?;

        if let Some(run_id) = state.running.get(task_id) {
            return Ok(StartOutcome {
                run_id: run_id.clone(),
                already_running: true,
            });
        }

        let prepared = self
            .with_db(|db| {
                let Some(task) = db.get_task(task_id)? else {
                    return Ok(None);
                };
                let settings = db.get_settings()?;
                let schema_anchor = previous_schema_anchor(db, task_id, &task.output_mode, &settings.locale);
                let run = db.begin_run(task_id, trigger_type)?;
                Ok(Some((task, settings, run, schema_anchor)))
            })
            .map_err(StartError::Unavailable)?;
        let Some((task, settings, run, schema_anchor)) = prepared else {
            return Err(StartError::NotFound);
        };

        let locale = settings.locale.clone();
        let browser_note = if self.browser_ready(&settings) {
            Some(browser_note(&locale))
        } else {
            None
        };
        let model = self
            .inner
            .config
            .model
            .clone()
            .filter(|model| !model.trim().is_empty())
            .or_else(|| {
                let configured = settings.opencode_model.trim();
                (!configured.is_empty()).then(|| configured.to_owned())
            });

        let job = ExecutionJob {
            task_id: task_id.to_owned(),
            run_id: run.id.clone(),
            task_prompt: task.task_prompt.clone(),
            steps: db::normalize_task_steps(&task.steps),
            schema_anchor,
            output_mode: task.output_mode.clone(),
            locale,
            model,
            browser_note,
            timeout: self.inner.config.timeout,
        };

        state.running.insert(task_id.to_owned(), run.id.clone());
        state.queue.push_back(job);
        drop(state);

        self.note_changed(task_id);
        self.pump();

        Ok(StartOutcome {
            run_id: run.id,
            already_running: false,
        })
    }

    fn browser_ready(&self, settings: &db::Settings) -> bool {
        let enabled = self
            .inner
            .config
            .browser_boost
            .unwrap_or(settings.browser_boost_enabled);
        if !enabled {
            return false;
        }
        self.inner
            .config
            .ego_lite_installed
            .unwrap_or_else(|| env::check_environment().ego_lite_installed)
    }

    // ---- background workers ----------------------------------------------

    /// Starts queued jobs while there is a free slot.
    fn pump(&self) {
        loop {
            let job = {
                let Ok(mut state) = self.inner.state.lock() else {
                    return;
                };
                if state.active >= self.max_concurrency() || state.queue.is_empty() {
                    return;
                }
                let Some(job) = state.queue.pop_front() else {
                    return;
                };
                state.active += 1;
                job
            };

            let manager = self.clone();
            thread::spawn(move || manager.run_job(job));
        }
    }

    fn run_job(&self, job: ExecutionJob) {
        let (status, result_type, payload, summary) = match self.execute_job(&job) {
            Ok(parsed) => (
                "success".to_owned(),
                parsed.result_type,
                parsed.payload,
                parsed.summary_line,
            ),
            Err(error) => {
                // The plain-language message is what the user sees; the raw
                // reason stays out of the record.
                let message = error.friendly_message(&job.locale);
                (
                    "failed".to_owned(),
                    "error".to_owned(),
                    message.clone(),
                    message,
                )
            }
        };

        let _ = self.with_db(|db| {
            db.finish_run(
                &job.run_id,
                &status,
                Some(&result_type),
                Some(&payload),
                Some(&summary),
            )
        });

        // Deliver completion notifications on a detached thread so a slow or
        // unreachable provider never delays the run finishing. Headless UI
        // runs set CHRONO_NO_BG, which keeps tests off the network.
        if !crate::background_services_disabled() {
            let manager = self.clone();
            let task_id = job.task_id.clone();
            let run_id = job.run_id.clone();
            let status_for_notify = status.clone();
            let result_type_for_notify = result_type.clone();
            let payload_for_notify = payload.clone();
            let summary_for_notify = summary.clone();
            let locale = job.locale.clone();
            thread::spawn(move || {
                manager.notify_task_run(
                    task_id,
                    run_id,
                    status_for_notify,
                    result_type_for_notify,
                    payload_for_notify,
                    summary_for_notify,
                    locale,
                );
            });
        }

        self.note_changed(&job.task_id);
        if let Ok(mut state) = self.inner.state.lock() {
            state.active = state.active.saturating_sub(1);
            state.running.remove(&job.task_id);
        }
        self.pump();
    }

    /// Looks up enabled bindings for a finished run and delivers them one by
    /// one. Runs on a detached thread; a provider failure never affects the
    /// run record.
    fn notify_task_run(
        &self,
        task_id: String,
        run_id: String,
        status: String,
        result_type: String,
        payload: String,
        summary_line: String,
        locale: String,
    ) {
        let collected = self.with_db(|db| {
            let bindings = db.get_task_notifications(&task_id)?;
            if bindings.is_empty() {
                return Ok(None);
            }
            let Some(task) = db.get_task(&task_id)? else {
                return Ok(None);
            };
            let detail = db.get_run_detail(&run_id)?;
            let trigger_type = detail
                .as_ref()
                .map(|run| run.trigger_type.clone())
                .unwrap_or_default();
            let duration_ms = detail.as_ref().and_then(|run| run.duration_ms);
            let finished_at = detail
                .as_ref()
                .and_then(|run| run.finished_at)
                .or_else(|| detail.as_ref().map(|run| run.started_at));
            let channels = db.list_notification_channels()?;
            let mut targets = Vec::new();
            for binding in bindings {
                if !crate::notify::trigger_matches(&binding.trigger_on, &status) {
                    continue;
                }
                let Some(channel) = channels
                    .iter()
                    .find(|channel| channel.id == binding.channel_id && channel.enabled)
                else {
                    continue;
                };
                targets.push((channel.clone(), binding.target_override.clone()));
            }
            let english = locale.trim().to_ascii_lowercase().starts_with("en");
            let zh = task.schedule_human_zh.trim();
            let en = task.schedule_human_en.trim();
            let (preferred, fallback) = if english { (en, zh) } else { (zh, en) };
            let schedule = if !preferred.is_empty() {
                preferred
            } else {
                fallback
            };
            let schedule_human = if schedule.is_empty() {
                None
            } else {
                Some(schedule.to_owned())
            };
            Ok(Some((
                task.title,
                trigger_type,
                duration_ms,
                finished_at,
                schedule_human,
                targets,
            )))
        });

        let Ok(Some((task_title, trigger_type, duration_ms, finished_at, schedule_human, targets))) =
            collected
        else {
            return;
        };
        let mut payload = crate::notify::RunNotificationPayload {
            task_id,
            run_id,
            task_title,
            status,
            trigger_type,
            duration_ms,
            finished_at,
            result_type: Some(result_type),
            result_payload: Some(payload),
            summary_line: Some(summary_line),
            schedule_human,
            locale,
            device_name: crate::device_name(),
            device_id: crate::ensure_device_id(),
            report_url: None,
        };
        if !targets.is_empty() {
            let has_result = payload
                .result_payload
                .as_deref()
                .map(str::trim)
                .is_some_and(|result| !result.is_empty());
            if has_result {
                if let Some(report_base_url) = crate::report_base_url() {
                    let html = crate::report_html::render_report_html(&payload);
                    let relay_key = crate::notification_relay_key();
                    if let Ok(url) = crate::notify::upload_report_html(
                        &report_base_url,
                        relay_key.as_deref(),
                        &payload,
                        &html,
                    ) {
                        payload.report_url = Some(url);
                    }
                }
            }
        }
        let relay = crate::notification_relay();
        for (channel, target_override) in targets {
            let _ = crate::notify::deliver_notification_with_relay(
                &channel,
                &target_override,
                &payload,
                relay.as_ref(),
            );
        }
    }

    fn execute_job(&self, job: &ExecutionJob) -> Result<ParsedExecution, ExecutionError> {
        let opencode = self
            .inner
            .config
            .opencode
            .clone()
            .or_else(env::opencode_path)
            .ok_or_else(|| {
                ExecutionError::Unavailable("the opencode executable was not found".to_owned())
            })?;

        let model = match job
            .model
            .as_deref()
            .map(str::trim)
            .filter(|model| !model.is_empty())
        {
            Some(model) => model.to_owned(),
            None => env::list_models(false)
                .map_err(ExecutionError::Unavailable)?
                .into_iter()
                .next()
                .ok_or_else(|| ExecutionError::Unavailable("no model is configured".to_owned()))?,
        };

        let client = ExecutionClient::new(opencode, model).with_timeout(job.timeout);

        // Simple single-step tasks keep the original path exactly: no
        // temporary workspace and no step rows.
        if job.steps.len() <= 1 {
            let effective_prompt = match job.schema_anchor.as_deref() {
                Some(anchor) => format!("{}\n\n{}", job.task_prompt.trim(), anchor),
                None => job.task_prompt.clone(),
            };
            return client.execute(
                &ExecutionTask::new(&effective_prompt, &job.output_mode, &job.locale)
                    .with_browser_note(job.browser_note.as_deref()),
            );
        }

        let run_dir = std::env::temp_dir().join(format!("cadence-run-{}", job.run_id));
        fs::create_dir_all(&run_dir).map_err(|error| {
            ExecutionError::Unavailable(format!("could not create run workspace: {error}"))
        })?;
        let _guard = RunDirGuard {
            path: run_dir.clone(),
        };

        let total_steps = job.steps.len();
        let mut previous_steps: Vec<db::TaskRunStep> = Vec::new();
        for (idx, step) in job.steps.iter().enumerate() {
            let step_row = match self.with_db(|db| {
                db.begin_run_step(&job.run_id, idx as i64, &step.title)
            }) {
                Ok(row) => row,
                Err(error) => return Err(ExecutionError::Unavailable(error)),
            };
            self.note_changed(&job.task_id);

            let outcome: Result<Option<ParsedExecution>, ExecutionError> =
                if idx + 1 < total_steps {
                    let prompt = intermediate_step_prompt(
                        &job.task_prompt,
                        &job.steps,
                        idx,
                        &run_dir,
                        &previous_steps,
                        &job.locale,
                        job.browser_note.as_deref(),
                    );
                    match client.execute_raw_in_dir(&prompt, Some(&run_dir)) {
                        Ok(cleaned) => {
                            let path = run_dir.join(format!("step-{}.md", idx + 1));
                            match fs::write(&path, &cleaned) {
                                Ok(()) => match self.with_db(|db| {
                                    db.finish_run_step(&step_row.id, "success", Some(&cleaned))
                                }) {
                                    Ok(()) => {
                                        let mut finished = step_row.clone();
                                        finished.status = "success".to_owned();
                                        finished.output_text = Some(cleaned);
                                        previous_steps.push(finished);
                                        self.note_changed(&job.task_id);
                                        Ok(None)
                                    }
                                    Err(error) => Err(ExecutionError::Unavailable(error)),
                                },
                                Err(error) => Err(ExecutionError::Unavailable(format!(
                                    "could not save step output: {error}"
                                ))),
                            }
                        }
                        Err(error) => Err(error),
                    }
                } else {
                    let instruction = final_step_instruction(
                        &job.task_prompt,
                        step,
                        total_steps,
                        &run_dir,
                        &previous_steps,
                        job.schema_anchor.as_deref(),
                        &job.locale,
                    );
                    let task =
                        ExecutionTask::new(&instruction, &job.output_mode, &job.locale)
                            .with_browser_note(job.browser_note.as_deref());
                    match client.execute_in_dir(&task, Some(&run_dir)) {
                        Ok(parsed) => match self.with_db(|db| {
                            db.finish_run_step(
                                &step_row.id,
                                "success",
                                Some(&parsed.summary_line),
                            )
                        }) {
                            Ok(()) => {
                                self.note_changed(&job.task_id);
                                Ok(Some(parsed))
                            }
                            Err(error) => Err(ExecutionError::Unavailable(error)),
                        },
                        Err(error) => Err(error),
                    }
                };

            match outcome {
                Ok(Some(parsed)) => return Ok(parsed),
                Ok(None) => continue,
                Err(error) => {
                    let message = error.friendly_message(&job.locale);
                    let _ = self.with_db(|db| {
                        db.finish_run_step(&step_row.id, "failed", Some(&message))
                    });
                    self.note_changed(&job.task_id);
                    return Err(ExecutionError::StepFailed {
                        step_number: idx + 1,
                        title: step.title.clone(),
                        message,
                    });
                }
            }
        }

        Err(ExecutionError::Unusable(
            "the multi-step run produced no result".to_owned(),
        ))
    }

    // ---- state for `poll_events` -----------------------------------------

    /// The tasks that changed since the last call, each listed once.
    pub fn take_changed_task_ids(&self) -> Vec<String> {
        match self.inner.changed.lock() {
            Ok(mut changed) => std::mem::take(&mut *changed).into_iter().collect(),
            Err(_) => Vec::new(),
        }
    }

    /// The tasks queued or running right now.
    pub fn running_task_ids(&self) -> Vec<String> {
        match self.inner.state.lock() {
            Ok(state) => state.running.keys().cloned().collect(),
            Err(_) => Vec::new(),
        }
    }

    /// Whether a task is queued or running.
    // Exposed so calls can query one task; the tests exercise it today.
    #[allow(dead_code)]
    pub fn is_running(&self, task_id: &str) -> bool {
        match self.inner.state.lock() {
            Ok(state) => state.running.contains_key(task_id),
            Err(_) => false,
        }
    }

    /// How many tasks hold an execution slot.
    // The tests inspect it to prove the concurrency cap.
    #[allow(dead_code)]
    pub fn active_executions(&self) -> usize {
        match self.inner.state.lock() {
            Ok(state) => state.active,
            Err(_) => 0,
        }
    }

    /// How many tasks wait for an execution slot.
    // The tests inspect it to prove the queue is FIFO.
    #[allow(dead_code)]
    pub fn queued_executions(&self) -> usize {
        match self.inner.state.lock() {
            Ok(state) => state.queue.len(),
            Err(_) => 0,
        }
    }

    /// Waits until nothing is queued or running. `false` on timeout.
    // The tests use it to read the database after a run settles.
    #[allow(dead_code)]
    pub fn wait_for_idle(&self, timeout: Duration) -> bool {
        let deadline = Instant::now() + timeout;
        loop {
            let idle = match self.inner.state.lock() {
                Ok(state) => {
                    state.active == 0 && state.running.is_empty() && state.queue.is_empty()
                }
                Err(_) => false,
            };
            if idle {
                return true;
            }
            if Instant::now() >= deadline {
                return false;
            }
            thread::sleep(IDLE_POLL_INTERVAL);
        }
    }

    fn note_changed(&self, task_id: &str) {
        if let Ok(mut changed) = self.inner.changed.lock() {
            changed.insert(task_id.to_owned());
        }
    }

    fn with_db<T>(&self, run: impl FnOnce(&db::Db) -> Result<T, db::DbError>) -> Result<T, String> {
        let mut slot = self
            .inner
            .db
            .lock()
            .map_err(|_| "数据库连接不可用，请重启应用".to_owned())?;
        if slot.is_none() {
            *slot =
                Some(db::Db::open(&self.inner.config.db_path).map_err(|error| error.to_string())?);
        }
        let db = slot.as_ref().expect("the database was just opened");
        run(db).map_err(|error| error.to_string())
    }
}

static MANAGER: OnceLock<ExecutionManager> = OnceLock::new();

/// Extracts the column headers or section headings from the task's most recent
/// successful run so subsequent runs keep an identical, comparable structure.
fn previous_schema_anchor(
    db: &db::Db,
    task_id: &str,
    output_mode: &str,
    locale: &str,
) -> Option<String> {
    let page = db.list_task_runs(task_id, "all", 10, 0).ok()?;
    let latest_ok = page.runs.into_iter().find(|r| r.status == "success")?;
    let detail = db.get_run_detail(&latest_ok.id).ok()??;
    let payload = detail.result_payload?;
    let value: serde_json::Value = serde_json::from_str(&payload).ok()?;

    let mode = output_mode.trim().to_ascii_lowercase();
    if mode == "table" || detail.result_type.as_deref() == Some("table") {
        let cols: Vec<String> = value
            .get("columns")?
            .as_array()?
            .iter()
            .filter_map(|v| v.as_str().map(|s| s.trim().to_owned()))
            .filter(|s| !s.is_empty())
            .collect();
        if cols.is_empty() {
            return None;
        }
        let joined = cols.join(" | ");
        return Some(if is_english(locale) {
            format!(
                "Structure lock: the previous successful run used these exact table columns: [{joined}]. \
                 Keep the exact same column names, count, and order so historical runs stay comparable; \
                 put any summary or forecast in `note`, never as extra rows."
            )
        } else {
            format!(
                "【结构一致性锁定】该任务上一次成功输出的表头为：[{joined}]。\
                 请严格保持完全相同的表头名称、列数与顺序，便于历史记录直接对比；\
                 任何总结、预告或补充说明请统一放入 note，不要新增列或把非主数据塞进表格行。"
            )
        });
    }

    if mode == "report" || detail.result_type.as_deref() == Some("report") {
        let headings: Vec<String> = value
            .get("sections")?
            .as_array()?
            .iter()
            .filter_map(|s| {
                s.get("heading")
                    .and_then(|h| h.as_str())
                    .map(|h| h.trim().to_owned())
            })
            .filter(|s| !s.is_empty())
            .collect();
        if headings.is_empty() {
            return None;
        }
        let joined = headings.join(" / ");
        return Some(if is_english(locale) {
            format!(
                "Structure lock: keep the same section headings as the previous run ({joined}) so daily reports stay consistent."
            )
        } else {
            format!(
                "【结构一致性锁定】请尽量沿用上一次报告的小节标题结构（{joined}），保持每日报告格式稳定。"
            )
        });
    }

    None
}

/// The process-wide execution engine, created on first use.
pub fn global_manager() -> ExecutionManager {
    MANAGER
        .get_or_init(|| ExecutionManager::new(ManagerConfig::default()))
        .clone()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::Path;
    use std::sync::atomic::{AtomicU32, Ordering};

    static NEXT_TEMP: AtomicU32 = AtomicU32::new(0);

    /// A unique temporary directory, removed when dropped.
    struct TempDir {
        path: PathBuf,
    }

    impl TempDir {
        fn new(tag: &str) -> Self {
            let unique = format!(
                "chrono-opencode-{tag}-{}-{}",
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

    fn sample_draft() -> IntentDraft {
        IntentDraft {
            title: "深圳与杭州每日油价查询".to_owned(),
            cron_expr: "0 10 * * *".to_owned(),
            schedule_human_zh: "每天 上午 10:00".to_owned(),
            schedule_human_en: "Daily at 10:00".to_owned(),
            task_prompt: "获取深圳、杭州两地当日最新油价".to_owned(),
            summary_human: "获取两地油价并按标号整理".to_owned(),
            expected_result: "一张按城市与油品标号逐行对比的价格表，并附一句整体走势说明".to_owned(),
            output_mode: "table".to_owned(),
            icon_type: "amber".to_owned(),
            steps: Vec::new(),
        }
    }

    /// The JSON the mock executable answers with, wrapped in sentinels.
    const MOCK_RESULT: &str = r#"<<<CHRONO_RESULT_START>>>
{
  "title": "深圳与杭州每日油价查询",
  "cronExpr": "0 10 * * *",
  "scheduleHumanZh": "每天 上午 10:00",
  "scheduleHumanEn": "Daily at 10:00",
  "taskPrompt": "获取深圳、杭州两地当日最新油价",
  "summaryHuman": "获取两地油价并按标号整理",
  "expectedResult": "一张按城市与油品标号逐行对比的价格表，并附一句整体走势说明",
  "outputMode": "table",
  "iconType": "amber"
}
<<<CHRONO_RESULT_END>>>"#;

    #[test]
    fn prompts_carry_the_sentinels_the_fields_and_the_input() {
        let zh = parse_prompt("每天早上十点查油价", "zh-CN");
        assert!(zh.contains(RESULT_START));
        assert!(zh.contains(RESULT_END));
        assert!(zh.contains("每天早上十点查油价"));
        assert!(zh.contains("cronExpr"));
        assert!(zh.contains("scheduleHumanZh"));
        assert!(zh.contains("expectedResult"));
        assert!(zh.contains("summaryHuman"));
        assert!(zh.contains("outputMode"));
        // The two hard rules that keep the user's details intact.
        assert!(zh.contains("只增不减、绝不吞细节"));
        assert!(zh.contains("预期执行方案"));
        assert!(zh.contains("研发黑话"));
        // The document and the polished plan are asked for as separate things.
        assert!(zh.contains("原始需求的忠实复述"));
        assert!(zh.contains("执行 Agent 只看这一份方案"));

        let en = parse_prompt("every day at ten, fuel prices", "en-US");
        assert!(en.contains(RESULT_START));
        assert!(en.contains("every day at ten, fuel prices"));
        assert!(en.contains("cronExpr"));
        assert!(en.contains("expectedResult"));
        assert!(en.contains("Only add, never drop"));
        assert!(en.contains("execution-ready plan"));
        assert!(en.contains("faithful restatement of the user's own request"));
        assert!(en.contains("stand on its own"));

        let draft = sample_draft();
        let refined_zh = refine_prompt(&draft, "改成每个工作日九点半", "zh-CN");
        assert!(refined_zh.contains(RESULT_START));
        assert!(refined_zh.contains(&draft.title));
        assert!(refined_zh.contains("0 10 * * *"));
        assert!(refined_zh.contains("改成每个工作日九点半"));
        assert!(refined_zh.contains("expectedResult"));
        assert!(refined_zh.contains("只增不减"));

        let refined_en = refine_prompt(&draft, "make it weekdays at 9:30", "en");
        assert!(refined_en.contains("make it weekdays at 9:30"));
        assert!(refined_en.contains(&draft.cron_expr));
        assert!(refined_en.contains("expectedResult"));
        assert!(refined_en.contains("Only add, never drop"));
    }

    #[test]
    fn prompts_describe_optional_steps_rules() {
        let zh = parse_prompt("每天早上十点查油价", "zh-CN");
        assert!(zh.contains("steps"));
        assert!(zh.contains("\"steps\""));
        assert!(zh.contains("默认给 []"));
        assert!(zh.contains("2～4"));
        assert!(zh.contains("多阶段上下文隔离"));
        assert!(zh.contains("不要研发黑话"));
        assert!(zh.contains("只增不减、绝不吞细节"));

        let en = parse_prompt("every day at ten, fuel prices", "en-US");
        assert!(en.contains("steps"));
        assert!(en.contains("\"steps\""));
        assert!(en.contains("Default to []"));
        assert!(en.contains("2-4"));
        assert!(en.contains("multi-stage context isolation"));
        assert!(en.contains("plain-language"));
        assert!(en.contains("Only add, never drop"));

        let draft = sample_draft();
        let refined_zh = refine_prompt(&draft, "拆成多个阶段", "zh-CN");
        assert!(refined_zh.contains("steps"));
        assert!(refined_zh.contains("默认给 []"));
        assert!(refined_zh.contains("2～4"));
        assert!(refined_zh.contains("多阶段上下文隔离"));
        assert!(refined_zh.contains("只增不减"));

        let refined_en = refine_prompt(&draft, "split into phases", "en");
        assert!(refined_en.contains("steps"));
        assert!(refined_en.contains("Default to []"));
        assert!(refined_en.contains("2-4"));
        assert!(refined_en.contains("multi-stage context isolation"));
        assert!(refined_en.contains("Only add, never drop"));
    }

    #[test]
    fn later_explicit_language_override_takes_precedence() {
        let en = parse_prompt(
            "Write a Chinese report titled 《美股收盘日报》. Report in English.",
            "en-US",
        );
        assert!(en.contains("later, overriding explicit requirement MUST take precedence"));
        assert!(en.contains("Report in English"));
        assert!(en.contains("deliverable title format, section headings, column names, labels, and disclaimers"));
        assert!(en.contains("never let it preserve an obsolete conflicting language constraint or title"));

        let zh = parse_prompt(
            "写一份中文报告，标题为《美股收盘日报》。用英文输出。",
            "zh-CN",
        );
        assert!(zh.contains("以后出现且明确覆盖的显式要求为准"));
        assert!(zh.contains("用英文输出"));
        assert!(zh.contains("交付标题格式、小节标题、列名、标签和免责声明"));
        assert!(zh.contains("绝不能让「只增不减」保留已经过时冲突的语言约束或标题"));

        let draft = sample_draft();
        let refined_en = refine_prompt(&draft, "Report in English", "en");
        assert!(refined_en.contains("later/overriding explicit requirement MUST take precedence"));
        assert!(refined_en.contains("Do not let the \"Only add, never drop\" rule preserve an obsolete conflicting language constraint or title"));

        let refined_zh = refine_prompt(&draft, "用英文输出", "zh-CN");
        assert!(refined_zh.contains("以后出现且明确覆盖的显式要求为准"));
        assert!(refined_zh.contains("绝不能让「只增不减」保留已经过时冲突的语言约束或标题"));
    }

    #[test]
    fn a_long_detailed_request_reaches_the_agent_verbatim() {
        // Every specific the user gave — metrics, targets, window, sources,
        // caveats, paths — is carried into the prompt untouched.
        let input = "每个交易日 15:05（北京时间）执行：\
                     ① 采集 NVDA、AMD、TSM 收盘价与成交额；\
                     ② 时间窗口为当日 09:30–16:00，缺失则跳过并注明；\
                     ③ 数据源：NASDAQ 官网与 Ego Lite 浏览器；\
                     ④ 口径以美元计价、未经复权；\
                     ⑤ 结尾附免责声明；\
                     ⑥ 命令路径 /usr/local/bin/opencode。";
        let prompt = parse_prompt(input, "zh-CN");
        assert!(prompt.contains(input));
        assert!(prompt.contains("100% 完整保留"));
        assert!(prompt.contains("绝不压缩成笼统的一句话"));
    }

    #[test]
    fn sentinel_block_wins_over_everything_else() {
        let output = format!(
            "Sure, here is the draft.\n\n{RESULT_START}\n{{\"title\":\"晨间简报\",\"cronExpr\":\"0 8 * * *\"}}\n{RESULT_END}\n\nLet me know if you need changes. {{\"title\":\"not this one\"}}"
        );
        let value = extract_result_json(&output).unwrap();
        assert_eq!(value["title"], "晨间简报");
        assert_eq!(value["cronExpr"], "0 8 * * *");
    }

    #[test]
    fn sentinel_block_tolerates_prose_inside_the_markers() {
        let output = format!(
            "{RESULT_START}\nHere you go:\n{{\"title\":\"油价\",\"cronExpr\":\"0 10 * * *\"}}\nHope that helps.\n{RESULT_END}"
        );
        let value = extract_result_json(&output).unwrap();
        assert_eq!(value["title"], "油价");
    }

    #[test]
    fn fenced_json_block_is_the_second_layer() {
        let output = "Here is the draft:\n\n```json\n{\"title\":\"美股早报\",\"cronExpr\":\"30 9 * * mon-fri\"}\n```\n\nDone.";
        let value = extract_result_json(output).unwrap();
        assert_eq!(value["title"], "美股早报");
        assert_eq!(value["cronExpr"], "30 9 * * mon-fri");

        // An untagged fence is still a fence.
        let output = "```\n{\"title\":\"目录整理\",\"cronExpr\":\"0 18 * * *\"}\n```";
        assert_eq!(extract_result_json(output).unwrap()["title"], "目录整理");

        // A fence left open by the model still yields its JSON.
        let output = "```json\n{\"title\":\"周报\",\"cronExpr\":\"0 17 * * fri\"}";
        assert_eq!(extract_result_json(output).unwrap()["title"], "周报");
    }

    #[test]
    fn outermost_object_is_the_last_resort() {
        let output = "抱歉，格式如下：{\"title\":\"晨跑提醒\",\"note\":\"a { brace } in a string\",\"cronExpr\":\"0 7 * * *\"} 谢谢";
        let value = extract_result_json(output).unwrap();
        assert_eq!(value["title"], "晨跑提醒");
        assert_eq!(value["cronExpr"], "0 7 * * *");

        // Arrays and bare scalars are not drafts.
        assert!(extract_result_json("[1, 2, 3]").is_err());
        assert!(extract_result_json("没有结果").is_err());
        assert!(extract_result_json("{\"title\": \"unterminated\"").is_err());
    }

    #[test]
    fn cron_validation_accepts_standard_five_field_expressions() {
        assert_eq!(validate_cron_expr("0 10 * * *").unwrap(), "0 10 * * *");
        assert_eq!(validate_cron_expr("30 9 * * 1-5").unwrap(), "30 9 * * 1-5");
        assert_eq!(
            validate_cron_expr("  0   10  *  *  *  ").unwrap(),
            "0 10 * * *"
        );
        assert_eq!(
            validate_cron_expr("*/15 8-18 * * mon-fri").unwrap(),
            "*/15 8-18 * * mon-fri"
        );
        assert_eq!(validate_cron_expr("0 0 1 1 *").unwrap(), "0 0 1 1 *");
    }

    #[test]
    fn cron_validation_rejects_what_is_not_a_five_field_crontab() {
        // Wrong field counts: seconds, aliases, and truncation.
        assert!(validate_cron_expr("").is_err());
        assert!(validate_cron_expr("0 0 10 * * *").is_err());
        assert!(validate_cron_expr("0 10 * *").is_err());
        assert!(validate_cron_expr("@daily").is_err());
        assert!(validate_cron_expr("0 10 * * *  2026").is_err());

        // Five fields that are out of range or unreadable.
        assert!(validate_cron_expr("61 10 * * *").is_err());
        assert!(validate_cron_expr("0 25 * * *").is_err());
        assert!(validate_cron_expr("0 10 32 * *").is_err());
        assert!(validate_cron_expr("0 10 * 13 *").is_err());
        assert!(validate_cron_expr("0 10 * * funday").is_err());
        assert!(validate_cron_expr("every day at 10").is_err());
    }

    #[cfg(unix)]
    #[test]
    fn parse_intent_runs_opencode_and_reads_the_sentinel_block() {
        let dir = TempDir::new("parse");
        let args_file = dir.path().join("args.txt");
        let body = format!(
            "printf '%s\\n' \"$@\" > '{}'\ncat <<'CHRONO_JSON'\n{}\nCHRONO_JSON",
            args_file.display(),
            MOCK_RESULT
        );
        let script = write_script(dir.path(), "opencode", &body);

        let client = IntentClient::new(script, "mock/fast-model");
        let draft = client
            .parse_intent("每天早上十点查深圳和杭州油价做成表格", "zh-CN")
            .expect("parse intent");

        assert_eq!(draft, sample_draft());

        // The command shape is `run --model <model> <prompt>`.
        let args = fs::read_to_string(&args_file).unwrap();
        let mut lines = args.lines();
        assert_eq!(lines.next(), Some("run"));
        assert_eq!(lines.next(), Some("--model"));
        assert_eq!(lines.next(), Some("mock/fast-model"));
        let prompt = lines.collect::<Vec<_>>().join("\n");
        assert!(prompt.contains(RESULT_START));
        assert!(prompt.contains("每天早上十点查深圳和杭州油价做成表格"));
        assert_eq!(client.model(), "mock/fast-model");
    }

    #[cfg(unix)]
    #[test]
    fn parse_intent_matches_the_english_prompt_to_the_locale() {
        let dir = TempDir::new("parse-en");
        let body = format!("cat <<'CHRONO_JSON'\n{MOCK_RESULT}\nCHRONO_JSON");
        let script = write_script(dir.path(), "opencode", &body);

        let client = IntentClient::new(script, "mock/fast-model");
        let draft = client
            .parse_intent("fuel prices every morning at ten", "en-US")
            .expect("parse intent");
        assert_eq!(draft.output_mode, "table");
        assert_eq!(draft.cron_expr, "0 10 * * *");
    }

    #[cfg(unix)]
    #[test]
    fn refine_intent_feeds_the_previous_draft_and_feedback_back() {
        let dir = TempDir::new("refine");
        let args_file = dir.path().join("args.txt");
        let refined = r#"<<<CHRONO_RESULT_START>>>
{
  "title": "深圳、杭州与北京工作日油价查询",
  "cronExpr": "30 9 * * mon-fri",
  "scheduleHumanZh": "工作日 09:30",
  "scheduleHumanEn": "Weekdays at 09:30",
  "taskPrompt": "获取深圳、杭州、北京三地当日最新油价，按标号逐行整理",
  "summaryHuman": "获取三地油价并按标号整理",
  "expectedResult": "① 三地分列的油价表 ② 一句涨跌说明 ③ 数据源与更新时间",
  "outputMode": "table",
  "iconType": "sage"
}
<<<CHRONO_RESULT_END>>>"#;
        let body = format!(
            "printf '%s\\n' \"$@\" > '{}'\ncat <<'CHRONO_JSON'\n{}\nCHRONO_JSON",
            args_file.display(),
            refined
        );
        let script = write_script(dir.path(), "opencode", &body);

        let client = IntentClient::new(script, "mock/fast-model");
        let draft = client
            .refine_intent(
                &sample_draft(),
                "改成每个工作日早上九点半，再加一个北京",
                "zh-CN",
            )
            .expect("refine intent");

        assert_eq!(draft.cron_expr, "30 9 * * mon-fri");
        assert_eq!(draft.schedule_human_zh, "工作日 09:30");
        assert_eq!(draft.schedule_human_en, "Weekdays at 09:30");
        assert!(draft.task_prompt.contains("北京"));
        assert!(draft.expected_result.contains("三地分列"));
        assert_eq!(draft.icon_type, "sage");

        let prompt = fs::read_to_string(&args_file).unwrap();
        assert!(prompt.contains("0 10 * * *"));
        assert!(prompt.contains("改成每个工作日早上九点半，再加一个北京"));
    }

    #[cfg(unix)]
    #[test]
    fn a_bad_first_answer_is_retried_once_with_corrective_feedback() {
        let dir = TempDir::new("retry-ok");
        let count_file = dir.path().join("count.txt");
        let body = format!(
            "count=0\n\
             if [ -f '{count}' ]; then count=$(cat '{count}'); fi\n\
             count=$((count + 1))\n\
             printf '%s' \"$count\" > '{count}'\n\
             if [ \"$count\" -eq 1 ]; then\n\
               printf '抱歉，我暂时无法理解这个请求。\\n'\n\
             else\n\
               cat <<'CHRONO_JSON'\n{RESULT}\nCHRONO_JSON\n\
             fi",
            count = count_file.display(),
            RESULT = MOCK_RESULT
        );
        let script = write_script(dir.path(), "opencode", &body);

        let client = IntentClient::new(script, "mock/fast-model");
        let draft = client
            .parse_intent("每天早上十点查油价", "zh-CN")
            .expect("retry should recover");
        assert_eq!(draft.title, "深圳与杭州每日油价查询");
        assert_eq!(fs::read_to_string(&count_file).unwrap(), "2");
    }

    #[cfg(unix)]
    #[test]
    fn a_second_bad_answer_becomes_a_friendly_localized_error() {
        let dir = TempDir::new("retry-fail");
        let count_file = dir.path().join("count.txt");
        let body = format!(
            "count=0\n\
             if [ -f '{count}' ]; then count=$(cat '{count}'); fi\n\
             count=$((count + 1))\n\
             printf '%s' \"$count\" > '{count}'\n\
             printf '我想了想，还是不知道怎么安排。\\n'",
            count = count_file.display()
        );
        let script = write_script(dir.path(), "opencode", &body);

        let client = IntentClient::new(script, "mock/fast-model");
        let error = client
            .parse_intent("随便安排一下", "zh-CN")
            .expect_err("no usable answer");
        assert!(matches!(error, IntentError::Unusable(_)));
        assert_eq!(fs::read_to_string(&count_file).unwrap(), "2");

        let zh = error.friendly_message("zh-CN");
        assert!(zh.contains("没太听明白"), "unexpected message: {zh}");
        assert!(!zh.contains("JSON"), "developer vocabulary leaked: {zh}");
        assert!(!zh.to_ascii_lowercase().contains("cron"));

        let en = error.friendly_message("en-US");
        assert!(en.contains("couldn't quite"), "unexpected message: {en}");
        assert!(!en.contains("JSON"), "developer vocabulary leaked: {en}");

        // The retry prompt carries the corrective note.
        assert!(
            correction_note("no JSON object was found in the answer", "zh-CN")
                .contains(RESULT_START)
        );
    }

    #[cfg(unix)]
    #[test]
    fn an_answer_with_a_bad_cron_is_retried() {
        let dir = TempDir::new("retry-cron");
        let count_file = dir.path().join("count.txt");
        let body = format!(
            "count=0\n\
             if [ -f '{count}' ]; then count=$(cat '{count}'); fi\n\
             count=$((count + 1))\n\
             printf '%s' \"$count\" > '{count}'\n\
             if [ \"$count\" -eq 1 ]; then\n\
               printf '{start}\\n{{\"title\":\"油价\",\"cronExpr\":\"0 10 * * * *\",\"scheduleHumanZh\":\"每天十点\",\"scheduleHumanEn\":\"Daily at 10:00\",\"taskPrompt\":\"查油价\",\"summaryHuman\":\"查油价\",\"outputMode\":\"table\",\"iconType\":\"amber\"}}\\n{end}\\n'\n\
             else\n\
               printf '{start}\\n{{\"title\":\"油价\",\"cronExpr\":\"0 10 * * *\",\"scheduleHumanZh\":\"每天十点\",\"scheduleHumanEn\":\"Daily at 10:00\",\"taskPrompt\":\"查油价\",\"summaryHuman\":\"查油价\",\"outputMode\":\"table\",\"iconType\":\"amber\"}}\\n{end}\\n'\n\
             fi",
            count = count_file.display(),
            start = RESULT_START,
            end = RESULT_END
        );
        let script = write_script(dir.path(), "opencode", &body);

        let client = IntentClient::new(script, "mock/fast-model");
        let draft = client
            .parse_intent("每天十点查油价", "zh-CN")
            .expect("retry should recover");
        assert_eq!(draft.cron_expr, "0 10 * * *");
        assert_eq!(fs::read_to_string(&count_file).unwrap(), "2");
    }

    #[cfg(unix)]
    #[test]
    fn missing_output_mode_and_icon_fall_back_to_defaults() {
        let dir = TempDir::new("defaults");
        let body = format!(
            "cat <<'CHRONO_JSON'\n{RESULT_START}\n{{\"title\":\"油价\",\"cronExpr\":\"0 10 * * *\",\"scheduleHumanZh\":\"每天十点\",\"taskPrompt\":\"查油价\"}}\n{RESULT_END}\nCHRONO_JSON"
        );
        let script = write_script(dir.path(), "opencode", &body);

        let client = IntentClient::new(script, "mock/fast-model");
        let draft = client.parse_intent("每天十点查油价", "zh-CN").unwrap();
        assert_eq!(draft.output_mode, "table");
        assert_eq!(draft.icon_type, "amber");
        assert_eq!(draft.summary_human, "油价");
        assert_eq!(draft.task_prompt, "查油价");
    }

    #[cfg(unix)]
    #[test]
    fn a_failing_or_missing_executable_is_unavailable() {
        let dir = TempDir::new("unavailable");
        let failing = write_script(
            dir.path(),
            "opencode",
            "printf 'not configured\\n' >&2\nexit 3",
        );
        let client = IntentClient::new(failing, "mock/fast-model");
        let error = client.parse_intent("每天十点查油价", "zh-CN").unwrap_err();
        assert!(matches!(error, IntentError::Unavailable(_)));
        assert!(error.friendly_message("zh-CN").contains("智能助手"));

        let missing = IntentClient::new(dir.path().join("nope"), "mock/fast-model");
        let error = missing.parse_intent("每天十点查油价", "en").unwrap_err();
        assert!(matches!(error, IntentError::Unavailable(_)));
        assert!(error.friendly_message("en").contains("OpenCode"));
    }

    #[cfg(unix)]
    #[test]
    fn a_slow_answer_is_killed_at_the_timeout() {
        let dir = TempDir::new("timeout");
        let script = write_script(dir.path(), "opencode", "while :; do :; done");
        let client =
            IntentClient::new(script, "mock/fast-model").with_timeout(Duration::from_millis(150));
        let error = client
            .parse_intent("每天早上十点提醒我喝水", "zh-CN")
            .unwrap_err();
        assert!(matches!(error, IntentError::TimedOut(_)));
        assert!(error.friendly_message("zh-CN").contains("稍后"));
    }

    // ---- execution prompts ------------------------------------------------

    #[test]
    fn execution_prompts_carry_the_task_and_the_output_shape() {
        let table = execution_prompt("查询深圳和杭州油价", "table", "zh-CN", None);
        assert!(table.contains("查询深圳和杭州油价"));
        assert!(table.contains(RESULT_START));
        assert!(table.contains(RESULT_END));
        assert!(table.contains("\"columns\""));
        assert!(table.contains("\"rows\""));

        let report = execution_prompt("a morning US market brief", "report", "en-US", None);
        assert!(report.contains("a morning US market brief"));
        assert!(report.contains("\"sections\""));
        assert!(report.contains("\"kpis\""));

        let summary = execution_prompt("总结今天的日程", "summary", "zh-CN", None);
        assert!(summary.contains("总结今天的日程"));
        assert!(summary.contains("Markdown"));

        let boosted = execution_prompt("查询油价", "table", "zh-CN", Some(&browser_note("zh-CN")));
        assert!(boosted.contains("Ego Lite"));
        assert!(boosted.contains("浏览器"));
        assert!(!execution_prompt("查询油价", "table", "zh-CN", None).contains("Ego Lite"));
    }

    #[test]
    fn step_prompts_include_goal_progress_workspace_and_safe_truncation() {
        let steps = vec![
            crate::db::TaskStep {
                title: "Discover".to_owned(),
                instruction: "Find trending repos".to_owned(),
            },
            crate::db::TaskStep {
                title: "Deep dive".to_owned(),
                instruction: "Inspect the shortlist".to_owned(),
            },
        ];
        let run_dir = Path::new("/tmp/cadence-run-test");
        let long_output = format!("HEAD-{}", "x".repeat(13_000));
        let previous = vec![crate::db::TaskRunStep {
            id: "step-row".to_owned(),
            run_id: "run".to_owned(),
            step_index: 0,
            title: "Discover".to_owned(),
            status: "success".to_owned(),
            started_at: 1,
            finished_at: Some(2),
            duration_ms: Some(1),
            output_text: Some(long_output.clone()),
        }];

        let zh = intermediate_step_prompt(
            "整体目标",
            &steps,
            1,
            run_dir,
            &previous,
            "zh-CN",
            Some("浏览器补充说明"),
        );
        assert!(zh.contains("整体目标"));
        assert!(zh.contains("第 2 步"));
        assert!(zh.contains("Deep dive"));
        assert!(zh.contains("Inspect the shortlist"));
        assert!(zh.contains("/tmp/cadence-run-test"));
        assert!(zh.contains("step-1.md"));
        assert!(zh.contains("12000"));
        assert!(zh.contains("已截断"));
        assert!(zh.contains(&format!(
            "HEAD-{}",
            "x".repeat(STEP_CONTEXT_INLINE_LIMIT - 5)
        )));
        assert!(!zh.contains(&long_output));
        assert!(zh.contains("浏览器补充说明"));
        assert!(!zh.contains(RESULT_START));
        assert!(!zh.contains(RESULT_END));

        let en = intermediate_step_prompt(
            "overall goal",
            &steps,
            0,
            run_dir,
            &[],
            "en-US",
            None,
        );
        assert!(en.contains("overall goal"));
        assert!(en.contains("step 1 of 2"));
        assert!(en.contains("Step title: Discover"));
        assert!(en.contains("Find trending repos"));
        assert!(en.contains("(no previous steps yet)"));
        assert!(!en.contains("Ego Lite"));

        let final_instruction = final_step_instruction(
            "overall goal",
            &steps[1],
            2,
            run_dir,
            &previous,
            Some("Structure lock here"),
            "en-US",
        );
        assert!(final_instruction.contains("overall goal"));
        assert!(final_instruction.contains("final step"));
        assert!(final_instruction.contains("Deep dive"));
        assert!(final_instruction.contains("Inspect the shortlist"));
        assert!(final_instruction.contains("step-1.md"));
        assert!(final_instruction.contains("12000"));
        assert!(final_instruction.contains("Structure lock here"));
        assert!(!final_instruction.contains(&long_output));

        let zh_final = final_step_instruction(
            "整体目标",
            &steps[1],
            2,
            run_dir,
            &previous,
            None,
            "zh-CN",
        );
        assert!(zh_final.contains("最后一步"));
        assert!(zh_final.contains("Deep dive"));
        assert!(zh_final.contains("step-1.md"));
    }

    // ---- execution result parsing -----------------------------------------

    #[test]
    fn table_json_is_the_first_parsing_layer() {
        let output = format!(
            "Here is what I found.\n{RESULT_START}\n{{\"columns\":[\"城市\",\"92号\"],\"rows\":[[\"深圳\",\"7.52\"],[\"杭州\",7.61]],\"note\":\"两地小幅上调\"}}\n{RESULT_END}\n"
        );
        let parsed = parse_execution_output(&output, "table", "zh-CN").unwrap();
        assert_eq!(parsed.result_type, "table");
        let table: TableResult = serde_json::from_str(&parsed.payload).unwrap();
        assert_eq!(table.columns, vec!["城市", "92号"]);
        assert_eq!(table.rows, vec![vec!["深圳", "7.52"], vec!["杭州", "7.61"]]);
        assert_eq!(table.note.as_deref(), Some("两地小幅上调"));
        assert_eq!(parsed.summary_line, "两地小幅上调");
    }

    #[test]
    fn table_json_tolerates_short_and_object_rows() {
        let output = format!(
            "{RESULT_START}\n{{\"columns\":[\"城市\",\"价格\"],\"rows\":[[\"深圳\"],{{\"城市\":\"杭州\",\"价格\":\"7.61\"}},3]}}\n{RESULT_END}"
        );
        let parsed = parse_execution_output(output.as_str(), "table", "zh-CN").unwrap();
        let table: TableResult = serde_json::from_str(&parsed.payload).unwrap();
        assert_eq!(
            table.rows,
            vec![
                vec!["深圳".to_owned(), String::new()],
                vec!["杭州".to_owned(), "7.61".to_owned()],
            ]
        );
        assert_eq!(parsed.summary_line, "共 2 行数据");
    }

    #[test]
    fn report_json_is_the_second_parsing_layer() {
        let output = format!(
            "{RESULT_START}\n{{\"kpis\":[{{\"label\":\"涨幅\",\"value\":\"1.2%\",\"trend\":\"+0.1\"}}],\"sections\":[{{\"heading\":\"概览\",\"body\":\"市场整体平稳。\"}},{{\"heading\":\"风险\",\"body\":\"注意波动。\"}}],\"note\":\"整体平稳\"}}\n{RESULT_END}"
        );
        let parsed = parse_execution_output(&output, "report", "zh-CN").unwrap();
        assert_eq!(parsed.result_type, "report");
        let report: ReportResult = serde_json::from_str(&parsed.payload).unwrap();
        assert_eq!(report.sections.len(), 2);
        assert_eq!(report.sections[0].heading, "概览");
        assert_eq!(report.kpis[0].label, "涨幅");
        assert_eq!(report.kpis[0].trend.as_deref(), Some("+0.1"));
        assert_eq!(parsed.summary_line, "整体平稳");
    }

    #[test]
    fn report_kpis_accept_the_older_delta_spelling() {
        let output = format!(
            "{RESULT_START}\n{{\"kpis\":[{{\"label\":\"涨幅\",\"value\":\"1.2%\",\"delta\":\"-0.2\"}}],\"sections\":[{{\"heading\":\"概览\",\"body\":\"小幅回落。\"}}]}}\n{RESULT_END}"
        );
        let parsed = parse_execution_output(&output, "report", "en-US").unwrap();
        let report: ReportResult = serde_json::from_str(&parsed.payload).unwrap();
        assert_eq!(report.kpis[0].trend.as_deref(), Some("-0.2"));
    }

    #[test]
    fn markdown_is_the_last_resort_and_keeps_readable_text() {
        let output =
            format!("{RESULT_START}\n## 今日油价\n\n- 深圳 7.52\n- 杭州 7.61\n{RESULT_END}");
        let parsed = parse_execution_output(&output, "table", "zh-CN").unwrap();
        assert_eq!(parsed.result_type, "markdown");
        assert_eq!(parsed.payload, "## 今日油价\n\n- 深圳 7.52\n- 杭州 7.61");
        assert!(!parsed.payload.contains(RESULT_START));
        assert_eq!(parsed.summary_line, "今日油价");
    }

    #[test]
    fn raw_stacktraces_and_unknown_json_never_reach_the_user() {
        let output = "Task failed:\nTraceback (most recent call last):\n  File \"/app/run.py\", line 3, in <module>\n    raise ValueError('boom')\nValueError: boom\n";
        let parsed = parse_execution_output(output, "summary", "zh-CN").unwrap();
        assert!(!parsed.payload.contains("Traceback"));
        assert!(!parsed.payload.contains("File \""));
        assert!(!parsed.payload.contains("raise ValueError"));
        assert!(parsed.payload.contains("Task failed:"));
        assert!(parsed.payload.contains("ValueError: boom"));

        // A trace with nothing else readable is a failed run, not an answer.
        assert!(
            parse_execution_output(
                "Traceback (most recent call last):\n  File \"/app/run.py\", line 3, in <module>\n",
                "summary",
                "zh-CN",
            )
            .is_err()
        );

        // An unknown JSON shape becomes readable markdown, never raw JSON.
        let parsed =
            parse_execution_output("{\"status\":\"ok\",\"items\":[1,2]}", "summary", "zh-CN")
                .unwrap();
        assert_eq!(parsed.result_type, "markdown");
        assert!(!parsed.payload.contains('{'));
        assert!(!parsed.payload.contains('}'));
        assert!(parsed.payload.contains("status"));
        assert!(parsed.payload.contains("ok"));
    }

    #[test]
    fn execution_errors_are_plain_language() {
        let unavailable = ExecutionError::Unavailable("spawn failed: os error 2".to_owned());
        let zh = unavailable.friendly_message("zh-CN");
        assert!(zh.contains("执行助手"));
        assert!(!zh.contains("os error"));
        assert!(!zh.to_ascii_lowercase().contains("spawn"));

        let en = ExecutionError::TimedOut(300).friendly_message("en");
        assert!(en.contains("too long"));
        assert!(!en.contains("300"));
    }

    #[test]
    fn model_unavailable_messages_name_the_model_and_settings() {
        let model = "magpie/opencode-go/deepseek-v4.1-flash-fast";
        let execution = ExecutionError::ModelUnavailable(model.to_owned());
        let zh = execution.friendly_message("zh-CN");
        assert!(zh.contains(model));
        assert!(zh.contains("设置"));
        assert!(zh.contains("模型"));
        let en = execution.friendly_message("en-US");
        assert!(en.contains(model));
        assert!(en.contains("Settings"));
        assert!(en.contains("no longer available"));

        let intent = IntentError::ModelUnavailable(model.to_owned());
        assert_eq!(intent.friendly_message("zh-CN"), zh);
        assert_eq!(intent.friendly_message("en"), en);

        let empty = ExecutionError::ModelUnavailable(String::new());
        assert!(!empty.friendly_message("zh-CN").contains("「」"));
        assert!(!empty.friendly_message("en").contains("\"\""));
    }

    #[cfg(unix)]
    #[test]
    fn a_model_unavailable_failure_is_classified_apart_from_unavailable() {
        let dir = TempDir::new("model-unavailable");
        let script = write_script(
            dir.path(),
            "opencode",
            "printf 'Error: Model unavailable: magpie/opencode-go/deepseek-v4.1-flash-fast\\n' >&2\nexit 1",
        );

        let intent_client = IntentClient::new(&script, "magpie/opencode-go/deepseek-v4.1-flash-fast");
        let intent_error = intent_client
            .parse_intent("每天十点查油价", "zh-CN")
            .unwrap_err();
        assert!(matches!(
            intent_error,
            IntentError::ModelUnavailable(ref model)
                if model == "magpie/opencode-go/deepseek-v4.1-flash-fast"
        ));

        let execution_client =
            ExecutionClient::new(&script, "magpie/opencode-go/deepseek-v4.1-flash-fast");
        let execution_error = execution_client
            .execute(&ExecutionTask::new("查询深圳油价", "table", "zh-CN"))
            .unwrap_err();
        assert!(matches!(
            execution_error,
            ExecutionError::ModelUnavailable(ref model)
                if model == "magpie/opencode-go/deepseek-v4.1-flash-fast"
        ));
        let message = execution_error.friendly_message("zh-CN");
        assert!(message.contains("设置"));
        assert!(message.contains("magpie/opencode-go/deepseek-v4.1-flash-fast"));
    }

    #[cfg(unix)]
    #[test]
    fn model_unavailable_patterns_are_detected_case_insensitively_in_stdout_or_stderr() {
        let dir = TempDir::new("model-patterns");
        for (index, (pattern, to_stdout)) in [
            ("Model Unavailable", false),
            ("model not found", true),
            ("Unknown Model", false),
            ("INVALID MODEL", true),
        ]
        .into_iter()
        .enumerate()
        {
            let body = format!(
                "printf 'Error: {pattern}: test/model\\n' > {}\nexit 1",
                if to_stdout { "&1" } else { "&2" }
            );
            let script = write_script(dir.path(), &format!("opencode-{index}"), &body);
            let failure = run_opencode_in_dir(
                &script,
                "test/model",
                "prompt",
                Duration::from_secs(5),
                None,
            )
            .err()
            .expect("should fail");
            assert!(matches!(
                failure,
                RunFailure::ModelUnavailable(ref model) if model == "test/model"
            ));
        }
    }

    #[cfg(unix)]
    #[test]
    fn execution_calls_opencode_run_with_the_model_and_prompt() {
        let dir = TempDir::new("execution-args");
        let args_file = dir.path().join("args.txt");
        let body = format!(
            "printf '%s\\n' \"$@\" > '{}'\ncat <<'CHRONO_JSON'\n<<<CHRONO_RESULT_START>>>\n{{\"columns\":[\"城市\"],\"rows\":[[\"深圳\"]]}}\n<<<CHRONO_RESULT_END>>>\nCHRONO_JSON",
            args_file.display()
        );
        let script = write_script(dir.path(), "opencode", &body);

        let client = ExecutionClient::new(script, "mock/exec-model");
        let parsed = client
            .execute(&ExecutionTask::new("查询深圳油价", "table", "zh-CN"))
            .expect("execute");
        assert_eq!(parsed.result_type, "table");
        assert_eq!(client.model(), "mock/exec-model");

        let args = fs::read_to_string(&args_file).unwrap();
        let mut lines = args.lines();
        assert_eq!(lines.next(), Some("run"));
        assert_eq!(lines.next(), Some("--model"));
        assert_eq!(lines.next(), Some("mock/exec-model"));
        let prompt = lines.collect::<Vec<_>>().join("\n");
        assert!(prompt.contains("查询深圳油价"));
        assert!(prompt.contains(RESULT_START));
    }

    // ---- execution manager ------------------------------------------------

    #[cfg(unix)]
    fn manager_for(dir: &TempDir, opencode: &Path, timeout: Duration) -> ExecutionManager {
        ExecutionManager::new(ManagerConfig {
            db_path: dir.path().join("nested").join("chrono.db"),
            opencode: Some(opencode.to_path_buf()),
            model: Some("mock/exec-model".to_owned()),
            browser_boost: Some(false),
            ego_lite_installed: Some(false),
            timeout,
            max_concurrency: 2,
        })
    }

    #[cfg(unix)]
    fn table_script_body(sleep_seconds: &str) -> String {
        format!(
            "sleep {sleep_seconds}\ncat <<'CHRONO_JSON'\n<<<CHRONO_RESULT_START>>>\n{{\"columns\":[\"城市\",\"92号\"],\"rows\":[[\"深圳\",\"7.52\"],[\"杭州\",\"7.61\"]],\"note\":\"两地小幅上调\"}}\n<<<CHRONO_RESULT_END>>>\nCHRONO_JSON"
        )
    }

    fn db_task_draft(cron_expr: &str) -> crate::db::TaskDraft {
        crate::db::TaskDraft {
            title: "深圳与杭州每日油价查询".to_owned(),
            cron_expr: cron_expr.to_owned(),
            schedule_human_zh: "每天 上午 10:00".to_owned(),
            schedule_human_en: "Daily at 10:00".to_owned(),
            task_prompt: "获取深圳、杭州两地当日最新油价，按标号整理成表格".to_owned(),
            output_mode: "table".to_owned(),
            icon_type: "amber".to_owned(),
            icon: None,
            summary_human: "获取两地油价并按标号整理".to_owned(),
            expected_result: "一张按城市与油品标号对比的价格表".to_owned(),
            steps: Vec::new(),
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_task_run_records_success_and_never_overlaps_itself() {
        let dir = TempDir::new("execution-dedup");
        let db_path = dir.path().join("nested").join("chrono.db");
        let task = {
            let db = crate::db::Db::open(&db_path).unwrap();
            db.create_task(&db_task_draft("0 10 * * *"), "查油价")
                .unwrap()
        };
        let script = write_script(dir.path(), "opencode", &table_script_body("0.3"));
        let manager = manager_for(&dir, &script, Duration::from_secs(5));

        let first = manager.start(&task.id, "manual").unwrap();
        assert!(!first.already_running);
        assert!(manager.is_running(&task.id));

        let second = manager.start(&task.id, "manual").unwrap();
        assert!(second.already_running);
        assert_eq!(second.run_id, first.run_id);
        assert_eq!(manager.running_task_ids(), vec![task.id.clone()]);

        assert!(manager.wait_for_idle(Duration::from_secs(5)));

        let db = crate::db::Db::open(&db_path).unwrap();
        let page = db.list_task_runs(&task.id, "all", 10, 0).unwrap();
        assert_eq!(page.total, 1);
        assert_eq!(page.runs[0].id, first.run_id);
        assert_eq!(page.runs[0].status, "success");
        assert_eq!(page.runs[0].result_type.as_deref(), Some("table"));
        assert_eq!(page.runs[0].summary_line.as_deref(), Some("两地小幅上调"));

        let detail = db.get_run_detail(&first.run_id).unwrap().unwrap();
        let table: TableResult = serde_json::from_str(&detail.result_payload.unwrap()).unwrap();
        assert_eq!(table.columns, vec!["城市", "92号"]);
        assert_eq!(table.rows.len(), 2);

        // The run is announced once, for the UI to refresh that task.
        assert_eq!(manager.take_changed_task_ids(), vec![task.id.clone()]);
        assert!(manager.take_changed_task_ids().is_empty());
        assert!(manager.running_task_ids().is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn a_second_task_waits_for_a_free_slot() {
        let dir = TempDir::new("execution-queue");
        let db_path = dir.path().join("nested").join("chrono.db");
        let task_ids = {
            let db = crate::db::Db::open(&db_path).unwrap();
            (0..3)
                .map(|index| {
                    let draft = crate::db::TaskDraft {
                        title: format!("油价任务 {index}"),
                        ..db_task_draft("0 10 * * *")
                    };
                    db.create_task(&draft, "排队").unwrap().id
                })
                .collect::<Vec<_>>()
        };

        let script = write_script(dir.path(), "opencode", &table_script_body("0.4"));
        let manager = manager_for(&dir, &script, Duration::from_secs(10));

        for task_id in &task_ids {
            let outcome = manager.start(task_id, "schedule").unwrap();
            assert!(!outcome.already_running);
        }

        // Two run at once, the third waits in line.
        assert_eq!(manager.active_executions(), 2);
        assert_eq!(manager.queued_executions(), 1);
        assert_eq!(manager.running_task_ids().len(), 3);

        assert!(manager.wait_for_idle(Duration::from_secs(15)));

        let db = crate::db::Db::open(&db_path).unwrap();
        for task_id in &task_ids {
            let page = db.list_task_runs(task_id, "all", 10, 0).unwrap();
            assert_eq!(page.total, 1);
            assert_eq!(page.runs[0].status, "success");
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_missing_executable_becomes_a_friendly_failure() {
        let dir = TempDir::new("execution-missing");
        let db_path = dir.path().join("nested").join("chrono.db");
        let task = {
            let db = crate::db::Db::open(&db_path).unwrap();
            db.create_task(&db_task_draft("0 10 * * *"), "查油价")
                .unwrap()
        };
        let manager = ExecutionManager::new(ManagerConfig {
            db_path,
            opencode: Some(dir.path().join("does-not-exist")),
            model: Some("mock/exec-model".to_owned()),
            browser_boost: Some(false),
            ego_lite_installed: Some(false),
            timeout: Duration::from_secs(2),
            max_concurrency: 2,
        });

        let outcome = manager.start(&task.id, "manual").unwrap();
        assert!(manager.wait_for_idle(Duration::from_secs(5)));

        let db = crate::db::Db::open(manager.db_path()).unwrap();
        let detail = db.get_run_detail(&outcome.run_id).unwrap().unwrap();
        assert_eq!(detail.status, "failed");
        assert_eq!(detail.result_type.as_deref(), Some("error"));
        let payload = detail.result_payload.unwrap();
        assert!(
            payload.contains("执行助手"),
            "unexpected payload: {payload}"
        );
        assert!(
            !payload.contains("No such file"),
            "raw error leaked: {payload}"
        );
        assert!(!payload.contains("os error"), "raw error leaked: {payload}");
    }

    #[test]
    fn step_failure_friendly_message_wraps_the_inner_message() {
        let error = ExecutionError::StepFailed {
            step_number: 2,
            title: "Deep dive".to_owned(),
            message: "inner reason".to_owned(),
        };
        assert_eq!(
            error.friendly_message("zh-CN"),
            "第 2 步「Deep dive」未能完成：inner reason"
        );
        assert_eq!(
            error.friendly_message("en-US"),
            "Step 2 (\"Deep dive\") couldn't finish: inner reason"
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_multi_step_run_shares_workspace_and_records_every_step() {
        let dir = TempDir::new("multi-step-ok");
        let db_path = dir.path().join("nested").join("chrono.db");
        let steps = vec![
            crate::db::TaskStep {
                title: "Discover trending repos".to_owned(),
                instruction: "Find the top GitHub trending repositories.".to_owned(),
            },
            crate::db::TaskStep {
                title: "Deep dive shortlist".to_owned(),
                instruction: "Inspect the shortlisted repositories in depth.".to_owned(),
            },
            crate::db::TaskStep {
                title: "Final synthesis".to_owned(),
                instruction: "Write the final report.".to_owned(),
            },
        ];
        let task_id = {
            let db = crate::db::Db::open(&db_path).unwrap();
            let mut draft = db_task_draft("0 10 * * *");
            draft.output_mode = "report".to_owned();
            draft.steps = steps.clone();
            db.create_task(&draft, "每天十点扫描 GitHub Trending").unwrap().id
        };

        let count_file = dir.path().join("count.txt");
        let cwd_log = dir.path().join("cwd.log");
        let checks = dir.path().join("checks.log");
        let body = r#"
count=0
if [ -f '__COUNT__' ]; then count=$(cat '__COUNT__'); fi
count=$((count + 1))
printf '%s' "$count" > '__COUNT__'
pwd >> '__CWD__'
prompt="$4"
if [ "$count" -eq 1 ]; then
  printf 'artifact-from-step-1' > shared-artifact.txt
  cat <<'CHRONO_MD'
## Trending
- owner/repo-alpha 12345
- owner/repo-beta 6789
CHRONO_MD
elif [ "$count" -eq 2 ]; then
  if [ -f shared-artifact.txt ] && [ "$(cat shared-artifact.txt)" = "artifact-from-step-1" ]; then
    printf 'shared-file-ok\n' >> '__CHECKS__'
  else
    printf 'missing shared file\n' >&2
    exit 4
  fi
  if [ -f step-1.md ] && grep -F -q 'owner/repo-alpha' step-1.md; then
    printf 'step-1-file-ok\n' >> '__CHECKS__'
  else
    printf 'missing step-1.md\n' >&2
    exit 5
  fi
  if printf '%s' "$prompt" | grep -F -q 'owner/repo-alpha' && printf '%s' "$prompt" | grep -F -q 'step-1.md'; then
    printf 'inline-handoff-ok\n' >> '__CHECKS__'
  else
    printf 'inline handoff missing\n' >&2
    exit 6
  fi
  artifact=$(cat shared-artifact.txt)
  printf '## Deep dive\n\n- owner/repo-alpha: 12345 stars (%s)\n' "$artifact"
elif [ "$count" -eq 3 ]; then
  if printf '%s' "$prompt" | grep -F -q 'owner/repo-alpha' && printf '%s' "$prompt" | grep -F -q 'step-2.md'; then
    printf 'final-context-ok\n' >> '__CHECKS__'
  else
    printf 'final context missing\n' >&2
    exit 7
  fi
  if printf '%s' "$prompt" | grep -F -q '<<<CHRONO_RESULT_START>>>' && printf '%s' "$prompt" | grep -F -q 'sections'; then
    printf 'final-format-ok\n' >> '__CHECKS__'
  else
    printf 'final output mode prompt missing\n' >&2
    exit 8
  fi
  cat <<'CHRONO_JSON'
<<<CHRONO_RESULT_START>>>
{"kpis":[{"label":"Repos","value":"2"}],"sections":[{"heading":"Final synthesis","body":"owner/repo-alpha and owner/repo-beta"}],"note":"Two repos analyzed"}
<<<CHRONO_RESULT_END>>>
CHRONO_JSON
else
  printf 'unexpected invocation\n' >&2
  exit 9
fi
"#
        .replace("__COUNT__", &count_file.display().to_string())
        .replace("__CWD__", &cwd_log.display().to_string())
        .replace("__CHECKS__", &checks.display().to_string());
        let script = write_script(dir.path(), "opencode", &body);
        let manager = manager_for(&dir, &script, Duration::from_secs(10));

        let outcome = manager.start(&task_id, "manual").unwrap();
        assert!(manager.wait_for_idle(Duration::from_secs(10)));

        // One OpenCode invocation per step.
        assert_eq!(fs::read_to_string(&count_file).unwrap(), "3");

        // Shared files, step-1.md, inline handoff and final formatting all
        // reached the model across fresh invocations.
        let checks_text = fs::read_to_string(&checks).unwrap();
        for marker in [
            "shared-file-ok",
            "step-1-file-ok",
            "inline-handoff-ok",
            "final-context-ok",
            "final-format-ok",
        ] {
            assert!(
                checks_text.contains(marker),
                "missing marker {marker} in: {checks_text}"
            );
        }

        // Every step ran in the same per-run workspace, which is cleaned up.
        let cwds: Vec<String> = fs::read_to_string(&cwd_log)
            .unwrap()
            .lines()
            .map(str::to_owned)
            .collect();
        assert_eq!(cwds.len(), 3);
        assert_eq!(cwds[0], cwds[1]);
        assert_eq!(cwds[1], cwds[2]);
        assert!(cwds[0].ends_with(&format!("cadence-run-{}", outcome.run_id)));
        assert!(!Path::new(&cwds[0]).exists());

        let db = crate::db::Db::open(&db_path).unwrap();
        let detail = db.get_run_detail(&outcome.run_id).unwrap().unwrap();
        assert_eq!(detail.status, "success");
        assert_eq!(detail.result_type.as_deref(), Some("report"));
        assert_eq!(detail.summary_line.as_deref(), Some("Two repos analyzed"));
        let report: ReportResult =
            serde_json::from_str(detail.result_payload.as_ref().unwrap()).unwrap();
        assert_eq!(report.sections[0].heading, "Final synthesis");
        assert_eq!(report.sections[0].body, "owner/repo-alpha and owner/repo-beta");

        // All three steps are recorded in order with their outputs.
        assert_eq!(detail.steps.len(), 3);
        for (index, step) in detail.steps.iter().enumerate() {
            assert_eq!(step.step_index, index as i64);
            assert_eq!(step.status, "success");
            assert_eq!(step.title, steps[index].title);
            assert!(step.finished_at.is_some());
            assert!(step.duration_ms.is_some());
        }
        assert!(detail.steps[0]
            .output_text
            .as_deref()
            .unwrap()
            .contains("owner/repo-alpha"));
        assert!(detail.steps[1]
            .output_text
            .as_deref()
            .unwrap()
            .contains("artifact-from-step-1"));
        assert_eq!(detail.steps[2].output_text.as_deref(), Some("Two repos analyzed"));
    }

    #[cfg(unix)]
    #[test]
    fn a_multi_step_failure_preserves_completed_steps_and_names_the_failed_step() {
        let dir = TempDir::new("multi-step-fail");
        let db_path = dir.path().join("nested").join("chrono.db");
        let steps = vec![
            crate::db::TaskStep {
                title: "Discover".to_owned(),
                instruction: "Find trending repos.".to_owned(),
            },
            crate::db::TaskStep {
                title: "Deep dive".to_owned(),
                instruction: "Inspect the shortlist.".to_owned(),
            },
            crate::db::TaskStep {
                title: "Synthesize".to_owned(),
                instruction: "Write the final result.".to_owned(),
            },
        ];
        let task_id = {
            let db = crate::db::Db::open(&db_path).unwrap();
            let mut draft = db_task_draft("0 10 * * *");
            draft.output_mode = "report".to_owned();
            draft.steps = steps.clone();
            db.create_task(&draft, "每天十点扫描 GitHub Trending").unwrap().id
        };

        let count_file = dir.path().join("count.txt");
        let body = r#"
count=0
if [ -f '__COUNT__' ]; then count=$(cat '__COUNT__'); fi
count=$((count + 1))
printf '%s' "$count" > '__COUNT__'
if [ "$count" -eq 1 ]; then
  printf '## Discovery\n\n- owner/repo-alpha\n'
elif [ "$count" -eq 2 ]; then
  printf 'boom\n' >&2
  exit 1
else
  printf 'should not run\n' >&2
  exit 9
fi
"#
        .replace("__COUNT__", &count_file.display().to_string());
        let script = write_script(dir.path(), "opencode", &body);
        let manager = manager_for(&dir, &script, Duration::from_secs(10));

        let outcome = manager.start(&task_id, "manual").unwrap();
        assert!(manager.wait_for_idle(Duration::from_secs(10)));
        assert_eq!(fs::read_to_string(&count_file).unwrap(), "2");

        let db = crate::db::Db::open(&db_path).unwrap();
        let detail = db.get_run_detail(&outcome.run_id).unwrap().unwrap();
        let inner = ExecutionError::Unavailable("hidden".to_owned()).friendly_message("zh-CN");
        let expected = format!("第 2 步「Deep dive」未能完成：{inner}");
        assert_eq!(detail.status, "failed");
        assert_eq!(detail.result_type.as_deref(), Some("error"));
        assert_eq!(detail.summary_line.as_deref(), Some(expected.as_str()));
        assert_eq!(detail.result_payload.as_deref(), Some(expected.as_str()));

        // Step 1 stays persisted as success, step 2 is failed, and step 3
        // never started.
        assert_eq!(detail.steps.len(), 2);
        assert_eq!(detail.steps[0].step_index, 0);
        assert_eq!(detail.steps[0].title, "Discover");
        assert_eq!(detail.steps[0].status, "success");
        assert!(detail.steps[0]
            .output_text
            .as_deref()
            .unwrap()
            .contains("owner/repo-alpha"));
        assert!(detail.steps[0].finished_at.is_some());
        assert_eq!(detail.steps[1].step_index, 1);
        assert_eq!(detail.steps[1].title, "Deep dive");
        assert_eq!(detail.steps[1].status, "failed");
        assert_eq!(detail.steps[1].output_text.as_deref(), Some(inner.as_str()));
        assert!(detail.steps[1].finished_at.is_some());
        assert!(detail.steps[1].duration_ms.is_some());
    }

    #[cfg(unix)]
    #[test]
    fn a_task_that_runs_too_long_is_stopped_with_a_friendly_message() {
        let dir = TempDir::new("execution-timeout");
        let db_path = dir.path().join("nested").join("chrono.db");
        let task = {
            let db = crate::db::Db::open(&db_path).unwrap();
            db.create_task(&db_task_draft("0 10 * * *"), "查油价")
                .unwrap()
        };
        let script = write_script(dir.path(), "opencode", "while :; do :; done");
        let manager = manager_for(&dir, &script, Duration::from_millis(200));

        let outcome = manager.start(&task.id, "schedule").unwrap();
        assert!(manager.wait_for_idle(Duration::from_secs(5)));

        let db = crate::db::Db::open(manager.db_path()).unwrap();
        let detail = db.get_run_detail(&outcome.run_id).unwrap().unwrap();
        assert_eq!(detail.status, "failed");
        let payload = detail.result_payload.unwrap();
        assert!(payload.contains("太久"), "unexpected payload: {payload}");
        assert!(
            !payload.contains("timed out"),
            "raw error leaked: {payload}"
        );
    }
}
