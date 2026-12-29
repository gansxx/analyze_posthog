/**
 * Analytics MCP route module (`/mcp/analytics`).
 *
 * Lets agents verify SDK event ingestion and read project-scoped dashboard
 * metrics after onboarding a project via `create_project`.
 */

export function createAnalyticsMcpModule(deps) {
    const { projectStore, ensureProjectStateLoaded, getDashboardMetrics } = deps

    const tools = [
        {
            name: 'get_project_metrics',
            feature: 'analytics',
            readOnly: true,
            scopes: ['analytics:read'],
            description: 'Read computed web analytics metrics (overview, channels, top pages, funnel, web vitals, replay summary) for a project.',
            annotations: {
                readOnlyHint: true,
                destructiveHint: false,
                idempotentHint: true,
            },
            inputSchema: {
                type: 'object',
                properties: {
                    project_id: {
                        type: 'string',
                        description: 'Target project ID (defaults to pinned X-Project-Id or "1")',
                    },
                    channel: {
                        type: 'string',
                        description: 'Optional channel filter (e.g. AI, Paid Search, Direct)',
                    },
                },
            },
            async handler(args = {}, ctx = {}) {
                await ensureProjectStateLoaded()
                const pid = String(args.project_id || ctx.pinnedProjectId || '1').trim() || '1'
                const project = projectStore.getProject(pid)
                if (!project) {
                    const err = new Error(`Project not found: ${pid}`)
                    err.code = 'NOT_FOUND'
                    throw err
                }
                const metrics = getDashboardMetrics(pid, { channelFilter: args.channel || null })
                return {
                    project_id: project.id,
                    project_name: project.name,
                    metrics,
                }
            },
        },
    ]

    const resources = [
        {
            uri: 'analytics://overview',
            feature: 'analytics',
            name: 'Project Analytics Overview',
            description: 'Overview metrics for the currently pinned project (default "1").',
            mimeType: 'application/json',
            async read(ctx = {}) {
                await ensureProjectStateLoaded()
                const pid = String(ctx.pinnedProjectId || '1').trim() || '1'
                const project = projectStore.getProject(pid)
                const metrics = getDashboardMetrics(pid, { channelFilter: null })
                return {
                    project_id: pid,
                    project_name: project?.name || `Project ${pid}`,
                    overview: metrics.overview,
                    channels: metrics.channels,
                }
            },
        },
    ]

    return { feature: 'analytics', tools, resources }
}
