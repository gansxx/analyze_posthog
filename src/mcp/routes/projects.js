/**
 * Projects MCP route module (`/mcp/projects`, alias `/mcp/project`).
 *
 * Provides dynamic project provisioning and per-project `phk_...` ingest key
 * issuance/rotation so AI agents onboarding an app to the SDK can create an
 * isolated project bucket and receive credentials + zero-secret integration
 * snippets in a single call.
 */

const KEY_HANDLING_WARNING =
    'Store credentials.ingest_api_key strictly in your backend secret storage (Cloudflare Worker secret / .env / Cloud Run secret). It is shown only once and must NEVER be committed to git or placed in frontend code.'

function buildIntegrationBundle({ baseUrl, project }) {
    const cleanBase = String(baseUrl || '').replace(/\/+$/, '')
    const sdkUrl = `${cleanBase}/sdk/posthog-stateless-sdk.js`
    const captureEndpoint = `${cleanBase}/api/capture`
    return {
        service_base_url: cleanBase,
        sdk_url: sdkUrl,
        capture_endpoint: captureEndpoint,
        env_vars: {
            POSTHOG_BASE_URL: cleanBase,
            POSTHOG_PROJECT_ID: project.id,
            POSTHOG_PROJECT_TOKEN: project.project_token,
            POSTHOG_INGEST_API_KEY: '<SET_FROM_credentials.ingest_api_key>',
        },
        proxy_snippet: [
            `import { createServerProxyHandler } from 'posthog-stateless-sdk'`,
            ``,
            `const forward = createServerProxyHandler({`,
            `  targetBaseUrl: '${cleanBase}',`,
            `  apiKey: env.POSTHOG_INGEST_API_KEY, // project-scoped phk_... key from credentials.ingest_api_key`,
            `  projectId: '${project.id}',`,
            `})`,
            ``,
            `// POST /api/analytics-proxy/api/capture           -> forward(req, '/api/capture')`,
            `// POST /api/analytics-proxy/api/replay/capture    -> forward(req, '/api/replay/capture')`,
            `// GET  /api/analytics-proxy/api/surveys/active    -> forward(req, '/api/surveys/active')`,
            `// POST /api/analytics-proxy/api/surveys/responses -> forward(req, '/api/surveys/responses')`,
        ].join('\n'),
        frontend_snippet: [
            `import { createAnalyticsClient } from '${sdkUrl}'`,
            ``,
            `const ph = createAnalyticsClient({`,
            `  endpoint: '/api/analytics-proxy', // your backend S2S proxy (never expose phk_... key in browser)`,
            `  appId: '${project.app_id}',`,
            `  projectId: '${project.id}',`,
            `  projectToken: '${project.project_token}',`,
            `})`,
            ``,
            `ph.startAutoTracking()`,
        ].join('\n'),
    }
}

export function createProjectsMcpModule(deps) {
    const {
        projectStore,
        surveyStore,
        ensureProjectStateLoaded,
        persistProjectStateAsync,
        ensureSurveyStateLoaded,
        persistSurveyStateAsync,
        getProjectStats,
        deleteProjectBucket,
        getPublicBaseUrl,
    } = deps

    const tools = [
        {
            name: 'create_project',
            feature: 'projects',
            readOnly: false,
            scopes: ['project:write'],
            description:
                'Create a new isolated analytics project, issue a one-time project-scoped ingest API key (phk_...), optionally bind a default Survey to a github_repo, and return zero-secret SDK integration snippets.',
            annotations: {
                readOnlyHint: false,
                destructiveHint: false,
                idempotentHint: false,
            },
            inputSchema: {
                type: 'object',
                properties: {
                    name: { type: 'string', description: 'Human-readable project name (required)' },
                    id: { type: 'string', description: 'Optional custom project ID (auto-generated if omitted)' },
                    slug: { type: 'string', description: 'Optional URL-safe slug' },
                    app_id: { type: 'string', description: 'Optional application identifier used by SDK & Surveys' },
                    description: { type: 'string', description: 'Optional project description' },
                    github_repo: {
                        type: 'string',
                        description: 'Optional GitHub repo ("owner/repo") to auto-create a default Survey bound to app_id',
                    },
                    default_branch: { type: 'string', description: 'Default branch for the optional Survey (default: main)' },
                    create_default_survey: {
                        type: 'boolean',
                        description: 'When github_repo is supplied, create a default active Survey (default: true)',
                    },
                },
                required: ['name'],
            },
            async handler(args = {}, ctx = {}) {
                await ensureProjectStateLoaded()
                const { project, api_key } = projectStore.createProjectWithKey({
                    name: args.name,
                    id: args.id,
                    slug: args.slug,
                    app_id: args.app_id,
                    description: args.description,
                })
                if (typeof getProjectStats === 'function') {
                    getProjectStats(project.id)
                }
                persistProjectStateAsync()

                let survey = null
                if (args.github_repo && args.create_default_survey !== false && surveyStore) {
                    await ensureSurveyStateLoaded()
                    survey = surveyStore.createSurvey({
                        project_id: project.id,
                        app_id: project.app_id,
                        github_repo: args.github_repo,
                        default_branch: args.default_branch || 'main',
                        name: `${project.name} Demand Survey`,
                        description: `Auto-created feedback & demand survey for ${project.name} (${project.app_id}).`,
                        type: 'popover',
                        status: 'active',
                    })
                    persistSurveyStateAsync()
                }

                const baseUrl = typeof getPublicBaseUrl === 'function' ? getPublicBaseUrl(ctx.req) : ''
                return {
                    project,
                    credentials: {
                        project_id: project.id,
                        project_token: project.project_token,
                        ingest_api_key: api_key,
                        key_type: 'project_ingest_key',
                        warning: KEY_HANDLING_WARNING,
                    },
                    survey,
                    integration: buildIntegrationBundle({ baseUrl, project }),
                }
            },
        },
        {
            name: 'list_projects',
            feature: 'projects',
            readOnly: true,
            scopes: ['project:read'],
            description: 'List all projects with their telemetry counts and masked API key previews (never returns plaintext keys or hashes).',
            annotations: {
                readOnlyHint: true,
                destructiveHint: false,
                idempotentHint: true,
            },
            inputSchema: { type: 'object', properties: {}, additionalProperties: false },
            async handler() {
                await ensureProjectStateLoaded()
                const projects = projectStore.listProjects().map((p) => {
                    const stats = typeof getProjectStats === 'function' ? getProjectStats(p.id, { create: false }) : null
                    return {
                        ...p,
                        event_count: stats?.event_count ?? 0,
                        session_count: stats?.session_count ?? 0,
                        replay_count: stats?.replay_count ?? 0,
                        heatmap_count: stats?.heatmap_count ?? 0,
                    }
                })
                return { projects }
            },
        },
        {
            name: 'get_project',
            feature: 'projects',
            readOnly: true,
            scopes: ['project:read'],
            description: 'Get details and telemetry counts for a single project (defaults to pinned X-Project-Id or "1").',
            annotations: {
                readOnlyHint: true,
                destructiveHint: false,
                idempotentHint: true,
            },
            inputSchema: {
                type: 'object',
                properties: {
                    project_id: { type: 'string', description: 'Project ID (defaults to pinned project or "1")' },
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
                const stats = typeof getProjectStats === 'function' ? getProjectStats(pid, { create: false }) : null
                return {
                    project: {
                        ...project,
                        event_count: stats?.event_count ?? 0,
                        session_count: stats?.session_count ?? 0,
                        replay_count: stats?.replay_count ?? 0,
                        heatmap_count: stats?.heatmap_count ?? 0,
                    },
                }
            },
        },
        {
            name: 'update_project',
            feature: 'projects',
            readOnly: false,
            scopes: ['project:write'],
            description: 'Update project metadata (name, slug, app_id, description).',
            annotations: {
                readOnlyHint: false,
                destructiveHint: false,
                idempotentHint: true,
            },
            inputSchema: {
                type: 'object',
                properties: {
                    project_id: { type: 'string', description: 'Project ID to update' },
                    name: { type: 'string' },
                    slug: { type: 'string' },
                    app_id: { type: 'string' },
                    description: { type: 'string' },
                },
                required: ['project_id'],
            },
            async handler(args = {}) {
                await ensureProjectStateLoaded()
                const project = projectStore.updateProject(args.project_id, {
                    name: args.name,
                    slug: args.slug,
                    app_id: args.app_id,
                    description: args.description,
                })
                persistProjectStateAsync()
                return { project }
            },
        },
        {
            name: 'rotate_project_key',
            feature: 'projects',
            readOnly: false,
            scopes: ['project:write'],
            description: 'Rotate a project ingest API key, issuing a new one-time phk_... key and immediately invalidating the previous key.',
            annotations: {
                readOnlyHint: false,
                destructiveHint: false,
                idempotentHint: false,
            },
            inputSchema: {
                type: 'object',
                properties: {
                    project_id: { type: 'string', description: 'Project ID whose ingest key should be rotated' },
                },
                required: ['project_id'],
            },
            async handler(args = {}) {
                await ensureProjectStateLoaded()
                const { project, api_key } = projectStore.rotateProjectKey(args.project_id)
                persistProjectStateAsync()
                return {
                    project,
                    credentials: {
                        project_id: project.id,
                        project_token: project.project_token,
                        ingest_api_key: api_key,
                        key_type: 'project_ingest_key',
                        warning: KEY_HANDLING_WARNING,
                    },
                }
            },
        },
        {
            name: 'delete_project',
            feature: 'projects',
            readOnly: false,
            scopes: ['project:write'],
            description: 'Delete a non-default project and clear its in-memory telemetry bucket. Default project "1" is protected.',
            annotations: {
                readOnlyHint: false,
                destructiveHint: true,
                idempotentHint: false,
            },
            inputSchema: {
                type: 'object',
                properties: {
                    project_id: { type: 'string', description: 'Non-default project ID to delete' },
                },
                required: ['project_id'],
            },
            async handler(args = {}) {
                await ensureProjectStateLoaded()
                const out = projectStore.deleteProject(args.project_id)
                if (typeof deleteProjectBucket === 'function') {
                    deleteProjectBucket(out.id)
                }
                persistProjectStateAsync()
                return out
            },
        },
    ]

    const resources = [
        {
            uri: 'project://list',
            feature: 'projects',
            name: 'Projects Directory',
            description: 'All registered analytics projects and masked API key metadata.',
            mimeType: 'application/json',
            async read() {
                await ensureProjectStateLoaded()
                const projects = projectStore.listProjects().map((p) => {
                    const stats = typeof getProjectStats === 'function' ? getProjectStats(p.id, { create: false }) : null
                    return {
                        ...p,
                        event_count: stats?.event_count ?? 0,
                        session_count: stats?.session_count ?? 0,
                        replay_count: stats?.replay_count ?? 0,
                        heatmap_count: stats?.heatmap_count ?? 0,
                    }
                })
                return { projects }
            },
        },
    ]

    return { feature: 'projects', tools, resources }
}
