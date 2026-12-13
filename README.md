# Cadence

**Describe what you want done on a schedule — Cadence handles the rest.**

Cadence is a compact, native macOS desktop app for scheduling recurring personal workflows using plain language. Powered by your local [OpenCode](https://opencode.ai) installation, it turns a single sentence into a reliable recurring routine and presents every run as a clean, readable table or report.

| Light | Dark |
|:----:|:-----:|
| <img width="400" alt="image" src="https://github.com/user-attachments/assets/713eb887-20ba-4fb3-a6a6-03082ff3a237" /> | <img width="400" alt="image" src="https://github.com/user-attachments/assets/94a3dbd3-150d-4f98-a7ec-c6e58cb8d435" /> |
| <img width="400" alt="image" src="https://github.com/user-attachments/assets/ee6de020-f926-4fe2-aa64-6611485c7d7e" /> | <img width="400" alt="image" src="https://github.com/user-attachments/assets/eab0bd45-a124-4ab0-aaf3-6349cef2cb36" /> |
| <img width="400" alt="image" src="https://github.com/user-attachments/assets/c0c41980-4d6e-453d-a48d-9ba98f293440" /> | <img width="400" alt="image" src="https://github.com/user-attachments/assets/6880a906-dca8-4121-be10-911496845cf3" /> |

---

## Key Features

- **Natural-Language Scheduling**
  Describe when and what you want in a single sentence. Cadence translates your request into a clear, human-readable schedule and lets you refine the details through quick follow-up notes until everything matches your intent.

- **Consistent, Readable Results**
  View every execution directly inside the app — formatted as structured tables, concise reports with headline metrics, or clean prose. Output layouts stay consistent across runs so you can compare results effortlessly over time.

- **Full Run History at Your Fingertips**
  Browse past runs from a pinned history selector without losing your place, filter to issues only, inspect elapsed time, or retry any failed run with a single click.

- **Flexible Triggers**
  - **Automatic schedule**: Runs quietly on time whenever Cadence is open on your Mac (with optional menu-bar keep-alive when closing the window).
  - **One-click manual run**: Trigger any routine immediately from the task board or detail view.
  - **Local quick link**: Optionally enable a per-task local trigger link for Apple Shortcuts or external tools — strictly local to your Mac, with one-click copy and link reset.

- **Optional Browser Boost**
  When [Ego Lite](https://ego.app) is installed on your Mac, Cadence can automatically use it for deeper web research tasks.

- **Designed for Calm Daily Use**
  - Bilingual interface (**English** and **简体中文**)
  - Adaptive **System**, **Light**, and **Dark** themes
  - Choose directly from the models already configured in your local OpenCode setup

---

## Example Routines

- **Morning Market Brief** — Summarize the previous U.S. trading session every weekday at 09:30 with key index moves and deep-dive notes on tracked tickers.
- **Daily Price Tracker** — Check local fuel prices every morning at 10:00 and present each grade in a clean, consistent comparison table.
- **Workspace Maintenance** — Sync local repositories with upstream every morning at 09:00 and report what updated or needs attention.

---

## Requirements

- **macOS**
- **OpenCode** installed locally (Cadence checks your local OpenCode environment on launch and runs entirely through your own configured models)
- **Ego Lite** *(optional)* — enables enhanced web research for analysis routines

---

## Privacy & Local-First Design

- All routines, schedules, and execution history are stored locally on your Mac.
- Scheduled tasks only run while Cadence is open; nothing runs hidden in the background after you quit the app.
- External quick-trigger links listen exclusively on `127.0.0.1` (localhost) and are never exposed to the public internet.
