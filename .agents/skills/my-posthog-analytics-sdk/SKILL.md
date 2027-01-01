---
name: my-posthog-analytics-sdk
description: >-
  Integration guide and runbook for Analyze PostHog Web Analytics,
  Multi-Project isolation (`project_id`), PostHog-style Survey popover widgets,
  and the Multi-Route MCP Platform (`/mcp`, `/mcp/projects`, `/mcp/surveys`,
  `/mcp/analytics`) with AI-driven `create_project` dynamic project creation,
  per-project `phk_...` ingest API key issuance/rotation, and passive-pull
  Survey Demand consumption.
---

# my-posthog-analytics-sdk

Use this skill whenever integrating **Analyze PostHog** analytics tracking, **Surveys** feedback widgets, **AI-driven dynamic project creation & key issuance**, or **MCP passive demand consumption** into an application or AI agent workflow.

> **Zero-Secret Rule**: Never commit `MCP_API_KEY`, global `INGEST_API_KEY`, or project-scoped `phk_...` ingest keys into frontend code, repos, or documentation. Always proxy browser telemetry through a backend endpoint (`X-API-Key` stays server-side).

## 1. Live Endpoints

- **Service Base URL**: `https://posthog-web-analytics-154630058653.us-central1.run.app`
- **HK Data Relay (Alibaba Cloud FC 3.0, `cn-hongkong`)**: `https://posthoghk-relay-ukvqldekpf.cn-hongkong.fcapp.run` — forwards `/api/capture`, `/api/replay/capture`, `/api/surveys/active`, `/api/surveys/responses`, `/sdk/*`, `/mcp`, `/mcp/*` (plus local `/health`, `/api/health`) to GCP Cloud Run with transparent auth passthrough (`X-API-Key`, `Authorization`, `X-Project-Id`, etc.) and CORS; blocks admin/dashboard routes with `403`. Use this endpoint when mainland networks block Cloudflare or `*.run.app`.
- **Dashboard**: `/dashboard` (Google OAuth + Email/Password via `cf-d1-auth`)
- **Surveys & Demand Repo UI**: `/surveys`
- **Public Docs Site**: `/docs`
- **Browser SDK Bundle**: `/sdk/posthog-stateless-sdk.js`
- **Multi-Route Streamable HTTP MCP Endpoints** (also support `GET` discovery manifest):
  - `POST /mcp` — Unified hub (`posthog-platform-mcp`: `projects`, `surveys`, `analytics`)
  - `POST /mcp/projects` (alias `/mcp/project`) — Project provisioning & key issuance (`posthog-project-mcp`)
  - `POST /mcp/surveys` (alias `/mcp/survey`) — Passive Survey demand queue (`posthog-survey-demand-mcp`)
  - `POST /mcp/analytics` — Read-only metrics verification (`posthog-analytics-mcp`)

## 2. Three-Tier Credential Model

| Layer | Format | Storage | Allowed | Forbidden |
| :--- | :--- | :--- | :--- | :--- |
| **Control Plane** | `MCP_API_KEY` / global `INGEST_API_KEY` / `cf-d1-auth` admin JWT | Backend / MCP host config | `/mcp*`, `/api/projects*`, `/api/surveys*`, admin APIs | Never embed in browsers or target app repos |
| **Project Ingest Key** | `phk_<48-hex>` (issued once by `create_project` or `rotate_project_key`) | SHA-256 hash stored server-side; plaintext stored strictly in target app backend Secret | `POST /api/capture`, `POST /api/replay/capture`, `POST /api/surveys/responses` (locked to its own `project_id`) | Rejected with `401` on `/mcp*` & `/api/projects*`; rejected with `403` on mismatched `X-Project-Id` |
| **Public Project Token** | `phc_<24-hex>` (default project `'1'` keeps `phc_proj_1`) | Public metadata | SDK identification & dashboard display | Cannot authenticate requests alone |

## 3. AI-Driven SDK Onboarding Workflow (Dynamic `create_project`)

When an AI agent integrates Analyze PostHog into a **new** application:

1. **Create a project & issue its key** via `POST /mcp/projects` (or `POST /mcp?features=projects`):
   - Call `create_project` with `{ name, app_id, description, github_repo?, default_branch? }`.
   - When `github_repo` (`owner/repo`) is provided, a default active Survey bound to `app_id` is auto-created (`create_default_survey: true` by default).
   - Capture from the response:
     - `project.id` (`project_id`)
     - `project.project_token` (`phc_...`)
     - `credentials.ingest_api_key` (`phk_...` — **returned only once**)
     - `integration.proxy_snippet` & `integration.frontend_snippet` (zero-secret templates)
2. **Store `phk_...` strictly in backend secrets** (Cloudflare Worker secret, `.env` ignored by git, or Cloud Run secret) as `POSTHOG_INGEST_API_KEY`.
3. **Wire the backend S2S proxy** (Cloudflare Worker / Node.js):
   ```js
   import { createServerProxyHandler } from 'posthog-stateless-sdk'

   const forward = createServerProxyHandler({
     targetBaseUrl: 'https://posthog-web-analytics-154630058653.us-central1.run.app',
     apiKey: env.POSTHOG_INGEST_API_KEY, // project-scoped phk_... key
     // Optional with phk_... key: server automatically resolves and locks project_id from the key
   })

   // Map browser calls:
   // POST /api/analytics-proxy/api/capture           -> forward(req, '/api/capture')
   // POST /api/analytics-proxy/api/replay/capture    -> forward(req, '/api/replay/capture')
   // GET  /api/analytics-proxy/api/surveys/active    -> forward(req, '/api/surveys/active')
   // POST /api/analytics-proxy/api/surveys/responses -> forward(req, '/api/surveys/responses')
   ```
4. **Wire the browser SDK** pointing to your proxy:
   ```js
   import { createAnalyticsClient } from 'https://posthog-web-analytics-154630058653.us-central1.run.app/sdk/posthog-stateless-sdk.js'

   const ph = createAnalyticsClient({
     endpoint: '/api/analytics-proxy', // keeps phk_... key server-side
     appId: 'my-app-id',
     projectId: '<PROJECT_ID>',        // optional when using a project-scoped phk_... key
     projectToken: '<PHC_TOKEN>',      // optional metadata
   })

   const stopTracking = ph.startAutoTracking()
   ph.identify('user_42', { plan: 'pro' })
   ph.capture('checkout_started', { amount: 99 })
   await ph.mountSurveyWidget()
   ```
5. **Verify ingestion** via `POST /mcp/analytics` (or `/mcp`):
   - Call `get_project_metrics({ project_id })` and confirm `overview.totalEvents > 0`.
6. **Rotate a compromised/stale key** via `rotate_project_key({ project_id })` (old `phk_...` is immediately invalidated) or REST `POST /api/projects/:id/rotate-key`.

## 4. Multi-Route MCP Filtering & Stdio Bridge

PostHog-style query parameters & headers work across `/mcp*`:
- `?features=projects,surveys` (aliases: `workspace` / `project` → `projects`, `survey` → `surveys`, `analytics`)
- `?tools=create_project,get_project_metrics` (explicit allowlist)
- `?readonly=true` or header `X-PostHog-Read-Only: true` / `X-MCP-Read-Only: true` (hides & blocks all write tools)
- `X-Project-Id: <id>` / `X-PostHog-Project-Id: <id>` / `?project_id=<id>` (pins default project context)

Example `mcp_config.json`:

```json
{
  "mcpServers": {
    "posthog-platform": {
      "url": "https://posthog-web-analytics-154630058653.us-central1.run.app/mcp",
      "headers": { "X-API-Key": "<YOUR_MCP_OR_INGEST_API_KEY>" }
    },
    "posthog-projects": {
      "url": "https://posthog-web-analytics-154630058653.us-central1.run.app/mcp/projects",
      "headers": { "X-API-Key": "<YOUR_MCP_OR_INGEST_API_KEY>" }
    },
    "posthog-survey-demands": {
      "url": "https://posthog-web-analytics-154630058653.us-central1.run.app/mcp/surveys",
      "headers": { "X-API-Key": "<YOUR_MCP_OR_INGEST_API_KEY>" }
    }
  }
}
```

Stdio bridge (zero-dependency):
- `node mcp/posthog-mcp-server.js --route=hub|projects|surveys|analytics [--features=...] [--tools=...] [--readonly] [--project-id=...]`
- Legacy wrapper `node mcp/survey-mcp-server.js` automatically defaults to `--route=surveys`.
- Env vars: `POSTHOG_BASE_URL`, `POSTHOG_API_KEY`, `POSTHOG_MCP_ROUTE`, `POSTHOG_MCP_FEATURES`, `POSTHOG_MCP_TOOLS`, `POSTHOG_MCP_READONLY`, `POSTHOG_PROJECT_ID`.

## 5. Multi-Project Isolation & REST API

- **Project-scoped `phk_...` key**: automatically routes and locks writes to its bound `project_id` (mismatching `X-Project-Id` returns `403`).
- **Global `INGEST_API_KEY`**: pass `project_id` via `X-Project-Id`, `?project_id=`, or JSON body `project_id` (defaults to `'1'`).
- **REST endpoints**: `GET/POST /api/projects`, `GET/PATCH/DELETE /api/projects/:id`, `POST /api/projects/:id/rotate-key`. Default project `'1'` cannot be deleted.

## 6. Consuming Survey Demands via MCP (Passive Pull Only)

External agents **pull** demands from `POST /mcp/surveys` (or `POST /mcp?features=surveys`) on their own schedule (no webhooks pushed):

1. `list_survey_apps` → inspect `app_id` → `github_repo` bindings.
2. `list_demands({ app_id, status: "pending" })` → pull pending demands.
3. `claim_demand({ demand_id, agent_id, agent_name })` → lock lease, receive `claim_token` and target `github_repo`.
4. `update_demand_status({ demand_id, agent_id, claim_token, status: "in_progress", branch_name })`.
5. Implement change in `github_repo`, open GitHub PR.
6. `update_demand_status({ demand_id, agent_id, claim_token, status: "pr_opened", pr_url, pr_number })`.
7. After merge & deployment verification: `update_demand_status({ ..., status: "completed", note })`.
