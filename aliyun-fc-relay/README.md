# PostHog Hong Kong FC 3.0 Relay (`posthog-hk-relay`)

Alibaba Cloud Function Compute 3.0 (`cn-hongkong`, `nodejs20`) HTTP data-forwarding relay for `posthog-web-analytics` (hosted on GCP Cloud Run). Routes mainland-accessible HTTPS telemetry, survey, SDK, and MCP traffic through Hong Kong without exposing admin/dashboard routes or storing secrets.

## Architecture

```text
Client / Backend S2S
  -> https://posthog-hk-relay-<hash>.cn-hongkong.fcapp.run (FC 3.0 HTTP Trigger)
  -> https://posthog-web-analytics-154630058653.us-central1.run.app (GCP Cloud Run)
```

## Allowed Routes

| Path | Behavior |
| :--- | :--- |
| `GET`/`HEAD` `/health`, `/api/health` | Handled locally (`200` JSON health status) |
| `POST` `/api/capture` | Forwarded to upstream |
| `POST` `/api/replay/capture` | Forwarded to upstream |
| `GET` `/api/surveys/active` | Forwarded to upstream |
| `POST` `/api/surveys/responses` | Forwarded to upstream |
| `GET`/`HEAD` `/sdk/*` | Forwarded to upstream |
| `GET`/`POST` `/mcp`, `/mcp/*` | Forwarded to upstream |
| All other paths (`/dashboard`, `/api/projects`, `/api/state`, etc.) | Blocked locally with `403` |

## Authentication & Security

- Transparent passthrough for `X-API-Key`, `X-MCP-API-Key`, `Authorization`, `X-Project-Id`, `X-PostHog-Project-Id`, `X-PostHog-Read-Only`, and `X-MCP-Read-Only`.
- Zero secrets are stored in this directory or in the FC function's environment variables.
- Browser `Origin` and `Host` headers are stripped before forwarding upstream; `X-Forwarded-For` preserves the caller IP.
- CORS preflight (`OPTIONS`) and response headers are emitted based on `ALLOWED_ORIGINS` (default `*`).

## Environment Variables (Non-Secret)

| Name | Default | Description |
| :--- | :--- | :--- |
| `UPSTREAM_BASE_URL` | `https://posthog-web-analytics-154630058653.us-central1.run.app` | Target GCP Cloud Run origin |
| `UPSTREAM_TIMEOUT_MS` | `25000` | Upstream fetch timeout (ms, kept below FC 30s timeout) |
| `ALLOWED_ORIGINS` | `*` | Comma-separated exact origins, or `*` |
| `ALLOWED_PATH_PREFIXES` | *(built-in allowlist)* | Optional comma-separated path allowlist override |

## Deploy

Requires the Alibaba Cloud `aliyun` CLI authenticated for region `cn-hongkong`:

```bash
# Preview payload without deploying
node aliyun-fc-relay/deploy.mjs --dry-run

# Create or update FC 3.0 function and HTTP trigger
npm run deploy:hk-relay
```

## Verify

```powershell
$relay = "https://<your-url>.cn-hongkong.fcapp.run"
Invoke-RestMethod "$relay/health"
Invoke-RestMethod "$relay/api/surveys/active?app_id=test"
```
