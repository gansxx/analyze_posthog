/**
 * PostHog-style multi-route MCP registry & JSON-RPC 2.0 dispatcher.
 *
 * Supports:
 *   - Dedicated domain sub-routes: `/mcp/projects` (`/mcp/project`), `/mcp/surveys` (`/mcp/survey`), `/mcp/analytics`
 *   - Unified platform hub: `/mcp`
 *   - Dynamic context pruning via `?features=`, `?tools=`, `?readonly=true|1`,
 *     `X-PostHog-Read-Only` / `X-MCP-Read-Only`, and `X-Project-Id` pinning.
 */

const ROUTE_CONFIGS = {
    '/mcp': {
        route: 'hub',
        serverName: 'posthog-platform-mcp',
        version: '2.0.0',
        defaultFeatures: ['projects', 'surveys', 'analytics'],
    },
    '/mcp/projects': {
        route: 'projects',
        serverName: 'posthog-project-mcp',
        version: '2.0.0',
        defaultFeatures: ['projects'],
    },
    '/mcp/project': {
        route: 'projects',
        serverName: 'posthog-project-mcp',
        version: '2.0.0',
        defaultFeatures: ['projects'],
    },
    '/mcp/surveys': {
        route: 'surveys',
        serverName: 'posthog-survey-demand-mcp',
        version: '2.0.0',
        defaultFeatures: ['surveys'],
    },
    '/mcp/survey': {
        route: 'surveys',
        serverName: 'posthog-survey-demand-mcp',
        version: '2.0.0',
        defaultFeatures: ['surveys'],
    },
    '/mcp/analytics': {
        route: 'analytics',
        serverName: 'posthog-analytics-mcp',
        version: '2.0.0',
        defaultFeatures: ['analytics'],
    },
}

const FEATURE_ALIASES = {
    workspace: 'projects',
    project: 'projects',
    projects: 'projects',
    survey: 'surveys',
    surveys: 'surveys',
    analytics: 'analytics',
}

function normalizeCsvList(raw) {
    if (!raw || typeof raw !== 'string') return []
    return raw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
}

function isTruthyFlag(val) {
    if (val === true) return true
    if (typeof val !== 'string') return false
    const norm = val.trim().toLowerCase()
    return norm === 'true' || norm === '1' || norm === 'yes'
}

function normalizePathname(pathname) {
    const clean = String(pathname || '').trim().replace(/\/+$/, '')
    return clean || '/'
}

function toPublicToolSchema(tool) {
    return {
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
        ...(tool.annotations ? { annotations: tool.annotations } : {}),
    }
}

export function createMcpRegistry(modules = []) {
    const allTools = modules.flatMap((m) => m.tools || [])
    const allResources = modules.flatMap((m) => m.resources || [])
    const toolsByName = new Map(allTools.map((t) => [t.name, t]))

    function resolveMcpContext(req, url) {
        const pathname = normalizePathname(url?.pathname)
        const cfg = ROUTE_CONFIGS[pathname]
        if (!cfg) return null

        const requestedFeaturesRaw = normalizeCsvList(url?.searchParams?.get('features'))
        const requestedFeatures = requestedFeaturesRaw
            .map((f) => FEATURE_ALIASES[f.toLowerCase()] || f.toLowerCase())
            .filter(Boolean)

        const enabledFeatures =
            requestedFeatures.length > 0
                ? cfg.defaultFeatures.filter((f) => requestedFeatures.includes(f))
                : [...cfg.defaultFeatures]

        const requestedTools = new Set(normalizeCsvList(url?.searchParams?.get('tools')))
        const hasToolFilter = requestedTools.size > 0

        const readOnly =
            isTruthyFlag(url?.searchParams?.get('readonly')) ||
            isTruthyFlag(req?.headers?.['x-posthog-read-only']) ||
            isTruthyFlag(req?.headers?.['x-mcp-read-only'])

        const pinnedProjectId =
            String(
                url?.searchParams?.get('project_id') ||
                    req?.headers?.['x-posthog-project-id'] ||
                    req?.headers?.['x-project-id'] ||
                    ''
            ).trim() || null

        const allowedTools = allTools.filter((tool) => {
            if (!enabledFeatures.includes(tool.feature)) return false
            if (readOnly && tool.readOnly === false) return false
            if (hasToolFilter && !requestedTools.has(tool.name)) return false
            return true
        })

        const allowedToolNames = new Set(allowedTools.map((t) => t.name))
        const allowedResources = allResources.filter((r) => enabledFeatures.includes(r.feature))

        return {
            req,
            pathname,
            route: cfg.route,
            serverName: cfg.serverName,
            version: cfg.version,
            enabledFeatures,
            readOnly,
            pinnedProjectId,
            allowedTools,
            allowedToolNames,
            allowedResources,
        }
    }

    function getDiscoveryManifest(ctx) {
        return {
            ok: true,
            protocolVersion: '2025-03-26',
            transport: 'streamable-http',
            endpoint: ctx.pathname,
            route: ctx.route,
            serverInfo: {
                name: ctx.serverName,
                version: ctx.version,
            },
            features: ctx.enabledFeatures,
            readOnly: ctx.readOnly,
            pinnedProjectId: ctx.pinnedProjectId,
            tools: ctx.allowedTools.map((t) => ({
                name: t.name,
                feature: t.feature,
                readOnly: Boolean(t.readOnly),
                scopes: t.scopes || [],
            })),
            resources: ctx.allowedResources.map((r) => ({
                uri: r.uri,
                name: r.name,
                feature: r.feature,
            })),
            availableRoutes: ['/mcp', '/mcp/projects', '/mcp/surveys', '/mcp/analytics'],
            queryOptions: {
                features: 'Comma-separated list: projects (alias: workspace, project), surveys (alias: survey), analytics',
                tools: 'Comma-separated explicit tool allowlist',
                readonly: 'Set readonly=true (or header X-PostHog-Read-Only: true) to hide and block write tools',
                project_id: 'Pin default project context (or header X-Project-Id / X-PostHog-Project-Id)',
            },
        }
    }

    async function handleJsonRpc(rpc, ctx) {
        const isNotification = rpc?.id === undefined || rpc?.id === null
        const id = rpc?.id ?? null

        if (
            rpc?.method === 'notifications/initialized' ||
            (isNotification && String(rpc?.method || '').startsWith('notifications/'))
        ) {
            return { status: 202, body: null }
        }

        if (rpc?.method === 'initialize') {
            return {
                status: 200,
                body: {
                    jsonrpc: '2.0',
                    id,
                    result: {
                        protocolVersion: '2025-03-26',
                        capabilities: {
                            tools: { listChanged: false },
                            resources: { subscribe: false, listChanged: false },
                        },
                        serverInfo: {
                            name: ctx.serverName,
                            version: ctx.version,
                        },
                    },
                },
            }
        }

        if (rpc?.method === 'ping') {
            return { status: 200, body: { jsonrpc: '2.0', id, result: {} } }
        }

        if (rpc?.method === 'tools/list') {
            return {
                status: 200,
                body: {
                    jsonrpc: '2.0',
                    id,
                    result: {
                        tools: ctx.allowedTools.map(toPublicToolSchema),
                    },
                },
            }
        }

        if (rpc?.method === 'tools/call') {
            const toolName = rpc?.params?.name
            const toolArgs = rpc?.params?.arguments || {}
            const tool = toolsByName.get(toolName)

            if (!tool) {
                return {
                    status: 200,
                    body: {
                        jsonrpc: '2.0',
                        id,
                        result: {
                            content: [
                                {
                                    type: 'text',
                                    text: JSON.stringify({
                                        ok: false,
                                        code: 'UNKNOWN_TOOL',
                                        error: `Unknown MCP tool: ${toolName}`,
                                    }),
                                },
                            ],
                            isError: true,
                        },
                    },
                }
            }

            if (!ctx.allowedToolNames.has(toolName)) {
                const blockedByReadOnly = ctx.readOnly && tool.readOnly === false
                const code = blockedByReadOnly ? 'READ_ONLY_MODE' : 'TOOL_NOT_AVAILABLE'
                const message = blockedByReadOnly
                    ? `Tool "${toolName}" is blocked in read-only mode`
                    : `Tool "${toolName}" is not enabled on route "${ctx.pathname}" with current filters`
                return {
                    status: 200,
                    body: {
                        jsonrpc: '2.0',
                        id,
                        result: {
                            content: [
                                {
                                    type: 'text',
                                    text: JSON.stringify({ ok: false, code, error: message }),
                                },
                            ],
                            isError: true,
                        },
                    },
                }
            }

            try {
                const result = await tool.handler(toolArgs, ctx)
                return {
                    status: 200,
                    body: {
                        jsonrpc: '2.0',
                        id,
                        result: {
                            content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
                            structuredContent: result,
                            isError: false,
                        },
                    },
                }
            } catch (err) {
                return {
                    status: 200,
                    body: {
                        jsonrpc: '2.0',
                        id,
                        result: {
                            content: [
                                {
                                    type: 'text',
                                    text: JSON.stringify({
                                        ok: false,
                                        code: err?.code || 'ERROR',
                                        error: err instanceof Error ? err.message : String(err),
                                    }),
                                },
                            ],
                            isError: true,
                        },
                    },
                }
            }
        }

        if (rpc?.method === 'resources/list') {
            return {
                status: 200,
                body: {
                    jsonrpc: '2.0',
                    id,
                    result: {
                        resources: ctx.allowedResources.map((r) => ({
                            uri: r.uri,
                            name: r.name,
                            description: r.description,
                            mimeType: r.mimeType,
                        })),
                    },
                },
            }
        }

        if (rpc?.method === 'resources/read') {
            const uri = rpc?.params?.uri
            const resource = ctx.allowedResources.find((r) => r.uri === uri)
            if (!resource) {
                return {
                    status: 200,
                    body: {
                        jsonrpc: '2.0',
                        id,
                        error: { code: -32002, message: `Resource not found: ${uri}` },
                    },
                }
            }
            const payload = await resource.read(ctx)
            return {
                status: 200,
                body: {
                    jsonrpc: '2.0',
                    id,
                    result: {
                        contents: [
                            {
                                uri: resource.uri,
                                mimeType: resource.mimeType,
                                text: JSON.stringify(payload, null, 2),
                            },
                        ],
                    },
                },
            }
        }

        return {
            status: 200,
            body: {
                jsonrpc: '2.0',
                id,
                error: { code: -32601, message: `Method not found: ${rpc?.method}` },
            },
        }
    }

    return {
        resolveMcpContext,
        getDiscoveryManifest,
        handleJsonRpc,
        allTools,
        allResources,
    }
}
