---
name: my-posthog-analytics-sdk
description: >-
  Integration guide and runbook for importing Analyze PostHog Web Analytics,
  Multi-Project isolation (`project_id`), PostHog-style Survey popover widgets,
  and the passive-pull Survey Demand MCP server (`posthog-survey-demand-mcp`)
  into any web app or agent workflow.
---

# my-posthog-analytics-sdk

Use this skill whenever integrating **Analyze PostHog** analytics tracking, **Surveys** feedback widgets, or **MCP passive demand consumption** into an application or AI agent workflow.

> **Zero-Secret Rule**: Never commit `INGEST_API_KEY` or `MCP_API_KEY` into frontend code, repos, or documentation. Always proxy browser telemetry through a backend endpoint (`X-API-Key` stays server-side).

## 1. Live Endpoints

- **Service Base URL**: `https://posthog-web-analytics-154630058653.us-central1.run.app`
- **Dashboard**: `/dashboard` (Google OAuth + Email/Password via `cf-d1-auth`)
- **Surveys & Demand Repo UI**: `/surveys`
- **Public Docs Site**: `/docs`
- **Browser SDK Bundle**: `/sdk/posthog-stateless-sdk.js`
- **Streamable HTTP MCP Endpoint**: `POST /mcp`

## 2. Integrating Web Analytics + Survey Widget (Frontend)

```js
import { createAnalyticsClient } from 'https://posthog-web-analytics-154630058653.us-central1.run.app/sdk/posthog-stateless-sdk.js'

const ph = createAnalyticsClient({
  // Point to your own backend S2S proxy so INGEST_API_KEY stays secret
  endpoint: '/api/analytics-proxy',
  appId: 'my-app-id',
  projectId: '1', // isolate analytics data per project
})

// Automatic $pageview + button/link $autocapture tracking
const stopTracking = ph.startAutoTracking()

// Custom event & user identify
ph.identify('user_42', { plan: 'pro' })
ph.capture('checkout_started', { amount: 99 })

// Mount PostHog-style floating Survey popover
await ph.mountSurveyWidget()
```

## 3. Recommended Backend S2S Proxy (Cloudflare Worker / Node.js)

```js
import { createServerProxyHandler } from 'posthog-stateless-sdk'

const forward = createServerProxyHandler({
  targetBaseUrl: 'https://posthog-web-analytics-154630058653.us-central1.run.app',
  apiKey: env.POSTHOG_INGEST_API_KEY,
  projectId: '1',
})

// Map browser calls:
// POST /api/analytics-proxy/api/capture           -> forward(req, '/api/capture')
// GET  /api/analytics-proxy/api/surveys/active    -> forward(req, '/api/surveys/active')
// POST /api/analytics-proxy/api/surveys/responses -> forward(req, '/api/surveys/responses')
```

## 4. Multi-Project Isolation

Pass `project_id` via any of:
- HTTP header: `X-Project-Id: <project_id>`
- Query string: `?project_id=<project_id>`
- Request JSON body: `{ "project_id": "<project_id>", ... }`

Manage projects via `GET/POST/PATCH/DELETE /api/projects`. Default project ID is `'1'`.

## 5. Consuming Survey Demands via MCP (Passive Pull Only)

External agents **pull** demands on their own schedule (no webhooks pushed):

1. Configure `mcp_config.json`:
   ```json
   {
     "mcpServers": {
       "posthog-survey-demands": {
         "url": "https://posthog-web-analytics-154630058653.us-central1.run.app/mcp",
         "headers": { "X-API-Key": "<YOUR_INGEST_API_KEY>" }
       }
     }
   }
   ```
   Or via Stdio bridge: `node mcp/survey-mcp-server.js` with `POSTHOG_BASE_URL` and `POSTHOG_API_KEY`.
2. Agent workflow:
   - `list_survey_apps` → inspect `app_id` → `github_repo` bindings.
   - `list_demands({ app_id, status: "pending" })` → pull pending demands.
   - `claim_demand({ demand_id, agent_id, agent_name })` → lock lease, receive `claim_token` and target `github_repo`.
   - `update_demand_status({ demand_id, agent_id, claim_token, status: "in_progress", branch_name })`.
   - Implement change in `github_repo`, open GitHub PR.
   - `update_demand_status({ demand_id, agent_id, claim_token, status: "pr_opened", pr_url, pr_number })`.
   - After merge & deployment verification: `update_demand_status({ ..., status: "completed", note })`.
