# Notification Relay

Cadence can send every Discord and Telegram notification HTTP request through
an optional user-configured relay base URL. The relay is expected to check the
shared key, forward only allowlisted provider paths, and pass the upstream
status and body straight back — no retries or sleeps inside the relay.

## Settings

Stored in the local `settings` table and exposed in **Settings → Notification
Channels**:

| Setting | Key | Default | Notes |
| --- | --- | --- | --- |
| Notification relay URL | `notification_relay_url` | `""` | Empty disables the relay. A non-empty value must start with `https://` (plain `http://127.0.0.1` / `http://localhost` is accepted only in Rust unit tests). Trailing `/` is ignored when building request URLs. |
| Relay key | `notification_relay_key` | `""` | Optional shared secret; trimmed before saving. Sent as `X-Cadence-Relay-Key` when non-empty. |

Both values are trimmed on save. When the URL is empty, notification requests
keep using the provider URLs directly, exactly as before.

## Request convention

Every relayed request carries `X-Cadence-Relay-Key: <key>` when a key is
configured. The relay base URL is prefixed to these paths (the original scheme
and host are dropped, path and query are kept):

| Provider | Method | Relayed path |
| --- | --- | --- |
| Discord webhook | `POST` | `/api/webhooks/<id>/<token>?thread_id=<n>` |
| Discord bot | `POST` | `/api/v10/channels/<channel_id>/messages` |
| Telegram send | `POST` | `/bot<token>/sendMessage` |
| Telegram discovery | `GET` | `/bot<token>/getUpdates?limit=50` |

Discord bot requests keep their `Authorization: Bot <token>` header in
addition to the relay key. JSON bodies, `Content-Type`, `User-Agent`, and
HTTP 429 handling stay unchanged.

## EdgeOne Makers deployment

The reference deployment uses an **EdgeOne Makers** project in the **全球可用区（不含中国大陆）** region (mainland edge nodes cannot reach Telegram/Discord):

- `edge-functions/proxy/[[default]].js` is a catch-all function for `/proxy/*`.
- The relay URL configured in Cadence is `https://<project-domain>/proxy`
  (e.g. `https://cadence-relay.krabs.wang/proxy`).
- `GET /proxy/health` answers `cadence-relay ok` for a quick reachability check.
- The custom domain needs a CNAME record pointing to the target shown in
  Makers Domain Management, plus a free HTTPS certificate.
- Environment: the reference copy keeps `RELAY_KEY` as a constant inside the
  function; keep the same value in Cadence's **Relay key** setting.

### Function source

```js
// edge-functions/proxy/[[default]].js
const RELAY_KEY = "replace-with-a-long-random-secret";
const DISCORD_ORIGIN = "https://discord.com";
const TELEGRAM_ORIGIN = "https://api.telegram.org";

function jsonResponse(status, payload) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function resolveUpstream(path, method) {
  if (
    method === "POST" &&
    /^\/api\/(?:v\d+\/)?webhooks\/[^/]+\/[^/]+$/.test(path)
  ) {
    return DISCORD_ORIGIN;
  }
  if (
    method === "POST" &&
    /^\/api\/v\d+\/channels\/[^/]+\/messages$/.test(path)
  ) {
    return DISCORD_ORIGIN;
  }
  if (method === "POST" && /^\/bot[^/]+\/sendMessage$/.test(path)) {
    return TELEGRAM_ORIGIN;
  }
  if (method === "GET" && /^\/bot[^/]+\/getUpdates$/.test(path)) {
    return TELEGRAM_ORIGIN;
  }
  return null;
}

export default async function onRequest(context) {
  const { request } = context;
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/proxy/, "") || "/";

  if (path === "/health" && request.method === "GET") {
    return new Response("cadence-relay ok", {
      status: 200,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }

  const providedKey = request.headers.get("x-cadence-relay-key") || "";
  if (providedKey !== RELAY_KEY) {
    return jsonResponse(403, { error: "forbidden" });
  }

  const origin = resolveUpstream(path, request.method);
  if (!origin) {
    return jsonResponse(404, { error: "not_found" });
  }

  const headers = new Headers();
  headers.set(
    "content-type",
    request.headers.get("content-type") || "application/json",
  );
  headers.set("user-agent", "Cadence-Relay/1.0");
  const authorization = request.headers.get("authorization");
  if (authorization) {
    headers.set("authorization", authorization);
  }

  try {
    const upstream = await fetch(origin + path + url.search, {
      method: request.method,
      headers,
      body: request.method === "GET" ? undefined : await request.text(),
    });
    const responseHeaders = new Headers();
    const contentType = upstream.headers.get("content-type");
    if (contentType) {
      responseHeaders.set("content-type", contentType);
    }
    responseHeaders.set("cache-control", "no-store");
    return new Response(await upstream.text(), {
      status: upstream.status,
      headers: responseHeaders,
    });
  } catch (error) {
    return jsonResponse(502, {
      error: "upstream_fetch_failed",
      detail: String(error),
    });
  }
}
```

For direct upload, put the function at `edge-functions/proxy/[[default]].js`
with a root `index.html` placeholder and upload the folder/ZIP in Makers.
