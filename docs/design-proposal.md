# 如期（Cadence）— 产品与技术方案设计（评审修订版）

> **产品定位**：一款面向广泛非研发用户的轻量级、小巧简洁的个人智能定时任务管理器。底层基于标准 Crontab 定时引擎与本地 OpenCode 无头模式，通过自然语言即可完成任务创建、多轮确认与管理；当前阶段聚焦 **macOS 原生桌面 GUI** 极致打磨，核心引擎与界面完全解耦，后续可平滑扩展终端 TUI 形态。
>
> **交互原型预览**：[docs/prototype.html](./prototype.html)（可直接在浏览器打开体验完整深浅双主题、中英文切换、纵向历史浮层与自然语言创建流）

---

## 一、核心产品与视觉原则

1. **彻底去研发化（面向广泛用户）**
   - 界面中**严禁出现** `Cron 表达式`、`Webhook Payload`、`Headless CLI`、`Stdout/Stderr`、`Prompt`、`Exit Code`、`JSON` 等研发术语。
   - 所有时间展示为自然语言（如 `每天 09:00`、`工作日 09:30`）；外部触发统一表述为「外部快捷链接」；执行异常统一转译为通俗说明与「立即重试」引导。
2. **紧凑克制的视觉风格（Pake / Linear × Craft）**
   - 桌面窗体默认尺寸 **`528 × 740 pt`**，统一无边框 macOS 顶栏（红黄绿三点与主画布融合）。
   - **低信息密度**：首页每张任务卡片仅保留「图标锚点、任务名称、自然语言时间、展示形式、柔和状态标签、启停开关」必要信息。
   - **温润双主题**：
     - 深色模式：暖炭黑画布 `#151618` + 卡片 `#1D1E21` + 柔和鼠尾草绿 `#4E9F7E`
     - 浅色模式：Craft 暖白纸感 `#F7F6F3` + 纯白卡片 `#FFFFFF` + 暖石炭文字 `#1C1917`
3. **舒适字号与多语言适配**
   - **字号底线**：全应用最小字号严格 `>= 13px`（主标题 `19px`、任务标题 `16px`、正文与表格 `14–15px`、辅助信息 `13px`），时间与数据列统一使用等宽对齐数字（`tabular-nums`）。
   - **多语言（i18n）**：首发内置 `简体中文` 与 `English`，所有控件采用弹性布局，不因英文文案变长而截断错位。
4. **可扩展的历史记录交互**
   - 详情页采用 **「紧凑翻页栏 + 纵向可滚动历史浮层」**（替代易溢出的横向标签）：默认展示当前记录与 `‹` / `›` 快捷翻页；点击展开纵向可滚动列表（支持上百条历史记录），清晰呈现状态点、时间、触发来源（定时 / 手动 / 快捷链接）、耗时，并支持「全部 / 仅异常」快速筛选。

---

## 二、技术架构设计（基于 `nsh.dev` `mixed` 混合工程）

使用本机已安装的 `nsh 0.10.1`，采用 `nsh init --template mixed` 构建 **TSX 表现层 + 内置 Rust 原生引擎（`ext/chrono-native/`）** 的清晰分层架构：

```mermaid
flowchart TD
    subgraph UI["表现层 · NSH TSX + 官方组件 (纯 GUI 优先)"]
        Views["页面: 启动强校验 / 任务列表 / AI新建 / 结果详情 / 设置"]
        Base["尽可能全量复用 nsh / nsh/base 官方组件<br/>Tabs · List · Table · Popover · Switch · Select · Dialog"]
        I18nTheme["语义化双主题 Token + i18n 多语言层"]
    end

    subgraph Core["核心引擎层 · Rust Crate (ext/chrono-native)"]
        Preflight["环境强校验 (opencode 路径探测 & ego-lite 检测)"]
        Scheduler["进程内本地时区 Crontab 调度器"]
        Webhook["本地 127.0.0.1 轻量 HTTP 快捷触发服务"]
        Runner["OpenCode 无头执行器 (并发控制 · 超时 · 输出解析)"]
        Store["SQLite 持久化 (nsh_core::data_dir)"]
    end

    UI <-->|"类型安全模块调用 & 事件流"| Core
    Scheduler --> Runner
    Webhook --> Runner
    Runner --> Store
    Preflight -.->|"未安装则阻断进入主界面"| UI
```

> **后续 TUI 扩展预留**：所有核心逻辑（调度、执行、存储、意图识别、HTTP 触发）全部收敛在 `ext/chrono-native/` 中，UI 层仅消费状态与触发命令。未来引入 TUI 时，只需新增终端布局视图并运行 `nsh run --target tui`，核心引擎零重写。

---

## 三、方案深度 Review 与关键风险兜底

在正式进入开发前，针对桌面端落地过程中的 6 个高频工程隐患做了专项补强：

### 1. macOS GUI 启动 `PATH` 缺失问题（启动强校验关键细节）
- **隐患**：macOS 从 Finder / Dock 启动 GUI 应用时，系统默认环境变量通常不含 `/opt/homebrew/bin` 或 `~/.local/bin`，直接执行 `which opencode` 极易误报「未安装」。
- **方案**：启动强校验模块按顺序显式探测 `PATH`、`/opt/homebrew/bin/opencode`、`/usr/local/bin/opencode`、`~/.local/bin/opencode`、`~/.opencode/bin/opencode`，找到后缓存绝对路径供后续所有 `opencode` 调用使用；同时检测是否配置了至少 1 个可用模型（`opencode models`）。未安装时展示友好阻断引导页并禁止进入主界面。

### 2. OpenCode 无头执行的并发、超时与进程清理
- **隐患**：任务执行耗时较长（如深度分析或网络波动）时，可能发生重复触发、卡死、或退出应用后残留孤儿进程。
- **方案**：
  - **单任务互斥锁**：同一任务正在执行时，跳过重复定时触发；手动点击则温和提示「当前任务正在执行中」。
  - **全局并发上限**：默认同时最多运行 `2` 个 OpenCode 子进程，其余进入轻量内存队列，避免占满本地资源。
  - **超时与优雅终止**：意图识别默认超时 `60s`，任务执行默认超时 `300s`；超时或应用退出时向子进程发送终止信号并清理。
  - **异常重启恢复**：应用启动时自动扫描 SQLite 中残留的 `running` 记录，将其修正为 `interrupted`（「应用提前关闭，任务未完成」）。

### 3. 结构化输出协议与容错降级（保障高可读性）
- **隐患**：大模型偶发在 JSON 外包裹解释性文字或 Markdown 代码块，直接解析容易失败。
- **方案**：
  - 向 `opencode run --model <id>` 注入统一的边界标记协议（`<<<CHRONO_RESULT_START>>> ... <<<CHRONO_RESULT_END>>>`）。
  - Rust 解析器采用 **三层容错**：提取边界标记内 JSON -> 兜底提取 Markdown 代码块内 JSON -> 最终平滑降级为排版良好的 Markdown 报告，**绝不向用户裸露报错堆栈或原始 JSON**。

### 4. 本地时区 Crontab 调度与防重触发
- **规则**：严格按照用户本机时区解析标准 5 位 Crontab（`分 时 日 月 周`），调度器每 15 秒校准一次时钟，并通过 `last_fired_minute` 确保同一分钟内只触发一次。
- **仅启动后生效**：不注册系统级后台守护进程；应用启动时不补跑关机期间错过的历史任务，但在卡片与详情中清晰提示下次执行时间。桌面端提供「关闭窗口时保留在顶部菜单栏运行」开关。

### 5. 外部快捷链接（Webhook）安全边界
- 本地 HTTP 服务**严格仅监听 `127.0.0.1`**（默认端口 `19820`，端口冲突时自动递增探测并持久化），不暴露到局域网。
- 每个任务拥有独立 32 位随机 URL-safe 令牌（`http://127.0.0.1:19820/trigger/<token>`），支持 `GET`/`POST`，并在详情页提供开关、一键复制与「重置链接」功能。

### 6. 历史记录性能与分页
- SQLite `task_runs` 表建立 `(task_id, started_at DESC)` 联合索引。
- 详情页默认仅加载最新 1 条完整结果 + 最近 50 条历史索引元数据（用于纵向历史浮层），按需懒加载更早记录，确保运行一年（365+ 条）依然毫秒级响应。

---

## 四、自然语言创建与多轮确认流程

```mermaid
sequenceDiagram
    actor User as 用户
    participant UI as NSH GUI
    participant Core as Rust 核心层
    participant OC as 本地 OpenCode

    User->>UI: 输入自然语言描述
    UI->>Core: parse_intent(text, model_id, locale)
    Core->>OC: opencode run --model <id> "<意图识别指令>"
    OC-->>Core: 返回结构化意图 (title / cron / schedule_human / task_prompt / output_mode)
    Core-->>UI: 展示通俗版「任务确认卡片」
    loop 直至用户确认无误
        User->>UI: 提交补充或修改意见 (如"改成工作日9点" / "加一个北京")
        UI->>Core: refine_intent(draft, feedback, model_id, locale)
        Core->>OC: opencode run --model <id> "<多轮优化指令>"
        OC-->>Core: 返回修正后的结构化意图
        Core-->>UI: 刷新「任务确认卡片」并递增轮次标签
    end
    User->>UI: 点击「确认无误，创建任务」
    UI->>Core: create_task(confirmed_draft)
    Core-->>UI: 持久化入库并注册到调度器
```

---

## 五、SQLite 数据模型（`nsh_core::data_dir()/chrono.db`）

1. **`tasks`（任务表）**
   - `id` (TEXT PK), `title` (TEXT), `user_input` (TEXT), `task_prompt` (TEXT), `cron_expr` (TEXT), `schedule_human_zh` (TEXT), `schedule_human_en` (TEXT), `output_mode` (`table|report|summary`), `icon_type` (`amber|sage|slate`), `enabled` (INTEGER), `webhook_enabled` (INTEGER), `webhook_token` (TEXT UNIQUE), `last_fired_minute` (TEXT), `created_at` (INTEGER), `updated_at` (INTEGER)
2. **`task_runs`（执行历史表）**
   - `id` (TEXT PK), `task_id` (TEXT FK), `trigger_type` (`schedule|manual|webhook`), `status` (`running|success|failed|interrupted`), `started_at` (INTEGER), `finished_at` (INTEGER), `duration_ms` (INTEGER), `result_type` (`table|report|markdown|error`), `result_payload` (TEXT), `summary_line` (TEXT)
   - 索引：`CREATE INDEX idx_task_runs_task_time ON task_runs(task_id, started_at DESC);`
3. **`settings`（配置键值表）**
   - `locale` (`zh|en`), `theme` (`system|light|dark`), `opencode_model` (TEXT), `browser_boost_enabled` (`true|false`), `hide_on_close` (`true|false`), `webhook_global_enabled` (`true|false`), `webhook_port` (INTEGER)

---

## 六、三个真实场景的端到端校验目标

| 场景 | 核心能力验证点 |
| :--- | :--- |
| **Case 1：每天 09:00 同步 `xx` 目录所有 repo 并解决冲突** | 本地目录操作能力、耗时任务稳定性、执行结果以「项目同步摘要表」清晰展示而非原始 git 输出 |
| **Case 2：每天 10:00 查询深圳与杭州油价并表格输出** | 意图识别自动判定 `output_mode = table`、NSH 原生 `Table` 渲染对齐、历史翻页对比每日价格变化 |
| **Case 3：工作日 09:30 美股早报与标的深析（联动 Ego Lite）** | 工作日 Crontab (`30 9 * * 1-5`) 准确性、自动探测 `ego-lite` 并注入增强指引、长篇报告卡片可读性与历史回溯 |
