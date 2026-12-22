# Cadence

**Describe what you want done on a schedule — Cadence handles the rest.**

Cadence is a compact, native macOS desktop app for scheduling recurring personal workflows using plain language. Powered by your local [OpenCode](https://opencode.ai) installation, it turns a single sentence into a reliable recurring routine and presents every run as a clean, readable table or report.


<details>
<summary>See Cadence in Action (4 Screenshots)</summary>
  <img width="400" alt="image" src="https://github.com/user-attachments/assets/73b18be2-9ce3-4ee0-bf1d-a6f6c7c2572b" /><br />
  <img width="400" alt="image" src="https://github.com/user-attachments/assets/d002907b-5e36-4c71-a72b-ff55085f18d4" /><br />
  <img width="400" alt="image" src="https://github.com/user-attachments/assets/df2dc27a-fdbb-4389-8ae3-78a534721d89" /><br />
  <img width="400" alt="image" src="https://github.com/user-attachments/assets/46f0f18c-a633-4636-b0e7-b19016355a91" />
</details>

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

- **Completion Notifications**
  Send a concise result card to Telegram or Discord when a routine finishes. Notifications can connect directly or through your own HTTPS relay when direct provider access is restricted.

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

## Notification Relay (Optional)

Cadence can send all Discord and Telegram notification requests through an optional HTTPS relay, which then forwards them to the official provider endpoints. Leave the relay URL empty to connect directly.

### Configuration

1. Deploy a small relay that accepts the paths listed below and forwards them to `https://discord.com` or `https://api.telegram.org`. See [docs/notification-relay.md](docs/notification-relay.md) for the request contract and a ready-to-adapt EdgeOne Makers Edge Function example.
2. Open **Settings → Notification Channels** in Cadence and fill in:
   - **Notification relay URL** — the full base URL including any path prefix, for example `https://cadence-relay.krabs.wang/proxy`. It must start with `https://`; a trailing slash is ignored.
   - **Relay key** — an optional shared secret sent as the `X-Cadence-Relay-Key` header so the relay can reject unknown callers.
3. Add or edit your Telegram / Discord channel as usual. When a relay URL is configured, every notification request and the Telegram chat-discovery call go through the relay.

### Relay Paths

| Provider | Method | Path |
| --- | --- | --- |
| Discord webhook | `POST` | `/api/webhooks/<id>/<token>?thread_id=<n>` |
| Discord bot | `POST` | `/api/v10/channels/<channel_id>/messages` |
| Telegram send | `POST` | `/bot<token>/sendMessage` |
| Telegram chat discovery | `GET` | `/bot<token>/getUpdates?limit=50` |

The relay should pass the upstream HTTP status, body, and relevant headers straight back to Cadence without retrying inside the relay. When using EdgeOne Makers, choose a region outside mainland China (for example **Global excluding mainland China**) so the function can reach Telegram and Discord, then bind a custom domain with HTTPS.

---

## Privacy & Local-First Design

- All routines, schedules, and execution history are stored locally on your Mac.
- Scheduled tasks only run while Cadence is open; nothing runs hidden in the background after you quit the app.
- External quick-trigger links listen exclusively on `127.0.0.1` (localhost) and are never exposed to the public internet.
