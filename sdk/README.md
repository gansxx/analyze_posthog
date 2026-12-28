# posthog-stateless-sdk

Zero-dependency browser + S2S proxy SDK for Analyze PostHog (`Web Analytics`, `Multi-Project Isolation`, and `Survey Demand Repository`).

See the full interactive docs at:
`https://posthog-web-analytics-154630058653.us-central1.run.app/docs`

```js
import { createAnalyticsClient } from '/sdk/posthog-stateless-sdk.js'

const ph = createAnalyticsClient({
  endpoint: '/api/analytics-proxy', // recommended S2S proxy endpoint
  appId: 'my-app',
  projectId: '1',
})

ph.startAutoTracking()
await ph.mountSurveyWidget()
```
