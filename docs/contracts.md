# 如期（Cadence）— 接口契约与原子编码工单

> 本文档是调度 `opencode run --model opencode-go/deepseek-v4.1-flash` 进行阶段编码的**唯一真相契约（Single Source of Truth）**。
> 每次下发工单时，Worker 必须先阅读本文件与 `.nsh/types/` 中的真实类型声明，严禁臆造 API。

---

## 一、工程目录约定

```text
schedule-manager/
├── nsh.json                     # NSH 应用配置（含 theme tokens & 窗口元数据）
├── App.tsx                      # 主入口（挂载 <Window> 与 <App />）
├── App.test.tsx                 # nsh test 无头 UI 验收测试
├── locales/
│   ├── zh-CN.json               # 简体中文文案（严禁研发术语）
│   └── en.json                  # 英文文案（严禁研发术语）
├── src/
│   ├── api/chrono.ts            # Rust ChronoCore 模块的强类型 TS 封装
│   ├── theme/tokens.ts          # 深浅色主题配色与 >=13px 字号常量
│   ├── state/appStore.ts        # 全局响应式信号（tasks / settings / nav / env）
│   └── views/
│       ├── PreflightView.tsx    # 启动强校验阻断页（未装 OpenCode）
│       ├── TaskListView.tsx     # 首页任务列表
│       ├── CreateTaskView.tsx   # 自然语言创建与多轮确认流
│       ├── TaskDetailView.tsx   # 执行结果渲染 + 翻页栏 + 纵向历史浮层
│       └── SettingsView.tsx     # 设置页（语言/外观/OpenCode模型/运行方式）
└── ext/chrono-native/
    ├── Cargo.toml               # 依赖: nsh-core, nsh-base, rusqlite, serde, serde_json, chrono, cron, tiny_http, uuid
    └── src/
        ├── lib.rs               # #[native_module("chrono-native")] 导出 ChronoCore
        ├── db.rs                # SQLite 初始化、迁移与 CRUD
        ├── env.rs               # opencode 路径探测、models 读取、ego-lite 检测
        ├── opencode.rs          # opencode run 无头意图识别/优化/执行 + 三层容错解析
        ├── scheduler.rs         # 本地时区 5 位 Crontab 后台调度器
        └── webhook.rs           # 127.0.0.1 本地 HTTP 快捷触发服务
```

---

## 二、Rust ↔ TSX 模块接口契约（`chrono-native`）

`ext/chrono-native/src/lib.rs` 通过 `#[module] pub struct ChronoCore;` 暴露以下静态方法（复杂对象统一使用 JSON 字符串传输，由 `src/api/chrono.ts` 反序列化为强类型 TS 对象）：

### 1. 环境与设置
- `ChronoCore.init_runtime() -> String`
  - 初始化 SQLite 数据库（路径优先取 `CHRONO_DB_PATH` 环境变量，否则使用 `~/.local/share/chrono/chrono.db` 或应用数据目录）、清理遗留 `running` 状态为 `interrupted`、启动后台 Crontab 调度器与本地 HTTP 触发服务。
  - 返回 JSON：`{ "ok": true, "webhookPort": 19820, "dbPath": "..." }`
- `ChronoCore.check_environment() -> String`
  - 探测 `opencode`（支持 `CHRONO_OPENCODE_BIN` 测试覆盖，否则依次检查 `PATH`、`/opt/homebrew/bin/opencode`、`/usr/local/bin/opencode`、`~/.local/bin/opencode`、`~/.opencode/bin/opencode`）以及 `ego-lite`。
  - 返回 JSON：
    ```json
    {
      "opencodeInstalled": true,
      "opencodePath": "/opt/homebrew/bin/opencode",
      "egoLiteInstalled": true,
      "egoLitePath": "/Applications/Ego Lite.app"
    }
    ```
- `ChronoCore.list_models(force_refresh: bool) -> String`
  - 调用 `<opencodePath> models` 解析模型列表。
  - 返回 JSON：`{ "ok": true, "models": ["opencode-go/deepseek-v4.1-flash", ...] }`
- `ChronoCore.get_settings() -> String` / `ChronoCore.update_settings(patch_json: String) -> String`
  - Settings JSON：
    ```json
    {
      "locale": "zh-CN",
      "theme": "dark",
      "opencodeModel": "opencode-go/deepseek-v4.1-flash",
      "browserBoostEnabled": true,
      "hideOnClose": true,
      "webhookGlobalEnabled": true,
      "webhookPort": 19820
    }
    ```

### 2. AI 自然语言意图识别与多轮优化
- `ChronoCore.parse_intent(user_input: String, locale: String) -> String`
- `ChronoCore.refine_intent(draft_json: String, feedback: String, locale: String) -> String`
  - 返回 JSON：
    ```json
    {
      "ok": true,
      "draft": {
        "title": "深圳与杭州每日油价查询",
        "cronExpr": "0 10 * * *",
        "scheduleHumanZh": "每天 上午 10:00",
        "scheduleHumanEn": "Daily at 10:00",
        "taskPrompt": "...",
        "summaryHuman": "用户原始需求的忠实复述（即 what_it_does，永不被 AI 改写）",
        "expectedResult": "润色后的高精度执行方案（真正驱动执行的规范）",
        "outputMode": "table",
        "iconType": "amber"
      },
      "errorMessage": null
    }
    ```
  - 契约：`summaryHuman` 是用户原始文档的忠实复述；`expectedResult` 是基于该文档润色出的、完整可直接执行的方案；`create_task` 将 `expectedResult` 写入 `task_prompt` 作为执行规范，同时把 `what_it_does` 保留为用户原文。

### 3. 任务管理、手动执行与历史查询
- `ChronoCore.list_tasks() -> String` -> `{ "ok": true, "tasks": TaskItem[] }`
- `ChronoCore.create_task(draft_json: String, user_input: String) -> String` -> `{ "ok": true, "task": TaskItem }`
  - `what_it_does` 保存 `summaryHuman`（缺省时用 `user_input`）原文；`expected_result` 保存润色方案；`task_prompt` 以 `expected_result` 为核心执行指令。
- `ChronoCore.update_task(task_id: String, draft_json: String, user_input: String) -> String` -> `{ "ok": true, "task": TaskItem }`
- `ChronoCore.toggle_task(task_id: String, enabled: bool) -> String` -> `{ "ok": true }`
- `ChronoCore.toggle_task_webhook(task_id: String, enabled: bool) -> String` -> `{ "ok": true }`
- `ChronoCore.reset_task_webhook_token(task_id: String) -> String` -> `{ "ok": true, "webhookUrl": "http://127.0.0.1:19820/trigger/..." }`
- `ChronoCore.delete_task(task_id: String) -> String` -> `{ "ok": true }`
- `ChronoCore.run_task_now(task_id: String) -> String` -> `{ "ok": true, "runId": "...", "alreadyRunning": false }`
- `ChronoCore.list_task_runs(task_id: String, filter: String, limit: u32, offset: u32) -> String`
  - `filter`: `"all"` | `"failed"`
  - 返回 `{ "ok": true, "total": 12, "runs": TaskRunSummary[] }`
- `ChronoCore.get_run_detail(run_id: String) -> String`
  - 返回 `{ "ok": true, "run": TaskRunDetail }`
- `ChronoCore.poll_events() -> String`
  - 返回后台调度/执行产生的增量状态变更（如 `{ "changedTaskIds": ["..."], "runningTaskIds": ["..."] }`），供 GUI 轻量刷新。

---

## 三、NSH 官方组件使用规范（严禁手写造轮子）

- 基础布局：`View`, `Text`, `Scroll`, `List`, `Clipboard`, `setColorScheme`, `colorScheme`, `signal`, `computed`, `effect`（来自 `"nsh"`）
- 桌面窗口与菜单栏：`Window`, `Tray`（来自 `"nsh/desktop"`）
- 多语言：`t`, `setLocale`（来自 `"nsh/i18n"`）
- 官方基础组件（来自 `"nsh/base"`）：
  - `Button`（操作按钮）
  - `Switch`（任务启停 / 设置开关）
  - `Select`（语言与 OpenCode 模型选择）
  - `Tabs` + `Tab`（顶部「任务 / 新建 / 设置」分段导航）
  - `Input`（自然语言与补充调整输入）
  - `Table` + `TableHeader` + `TableBody` + `TableRow` + `TableHead` + `TableCell`（表格结果展示）
  - `TextView`（`markdown` 属性渲染结构化报告）
  - `Popover`（纵向可滚动历史记录浮层）

---

## 四、原子编码工单清单（OpenCode Worker 执行顺序）

| 工单号 | 所属阶段 | 负责范围（精确文件） | 自动化验收命令 |
| :--- | :--- | :--- | :--- |
| **W1** | Phase 1A | `ext/chrono-native/Cargo.toml`, `db.rs`, `env.rs`, `lib.rs` | `cargo test` + `nsh check` |
| **W2** | Phase 1B | `locales/*.json`, `src/api/chrono.ts`, `src/theme/tokens.ts`, `src/state/appStore.ts`, `PreflightView.tsx`, `SettingsView.tsx`, `App.tsx` | `nsh check` + `nsh test` |
| **W3** | Phase 2A | `ext/chrono-native/src/opencode.rs`（意图识别 + 多轮优化 + 三层容错解析 + 单测） | `cargo test` + `nsh check` |
| **W4** | Phase 2B | `src/views/CreateTaskView.tsx` + 接入 `App.tsx` 与 `App.test.tsx` | `nsh check` + `nsh test` |
| **W5** | Phase 3 | `ext/chrono-native/src/scheduler.rs`, `webhook.rs`, `src/views/TaskListView.tsx`, 菜单栏保活 | `cargo test` + `nsh check` + `curl` 本地触发实测 |
| **W6** | Phase 4 | `opencode.rs` 并发执行队列 + `src/views/TaskDetailView.tsx`（表格/报告渲染 + 翻页栏 + 纵向历史浮层） | `cargo test` + `nsh check` + `nsh test` |
| **W7** | Phase 5 | 全量文案去研发化审计、三大真实 Case 端到端验证、`nsh build` / 本地可编译启动验证 | `cargo test` + `nsh check` + `nsh test` + `nsh build` |
