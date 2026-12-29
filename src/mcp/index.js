/**
 * Analyze PostHog Multi-Route MCP Platform entrypoint.
 */

import { createMcpRegistry } from './registry.js'
import { createProjectsMcpModule } from './routes/projects.js'
import { createSurveysMcpModule } from './routes/surveys.js'
import { createAnalyticsMcpModule } from './routes/analytics.js'

export { createMcpRegistry } from './registry.js'
export { createProjectsMcpModule } from './routes/projects.js'
export { createSurveysMcpModule } from './routes/surveys.js'
export { createAnalyticsMcpModule } from './routes/analytics.js'

export function createMcpRouter(deps) {
    const modules = [
        createProjectsMcpModule(deps),
        createSurveysMcpModule(deps),
        createAnalyticsMcpModule(deps),
    ]
    return createMcpRegistry(modules)
}
