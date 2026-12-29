/**
 * Surveys & Passive Demand Repository MCP route module (`/mcp/surveys`, alias `/mcp/survey`).
 *
 * Preserves the exact 7 passive-pull tools previously mounted at `/mcp` under
 * serverInfo.name `posthog-survey-demand-mcp`.
 */

import { DEMAND_STATUSES } from '../../core/surveys.js'

export function createSurveysMcpModule(deps) {
    const { surveyStore, ensureSurveyStateLoaded, persistSurveyStateAsync } = deps

    const tools = [
        {
            name: 'list_survey_apps',
            feature: 'surveys',
            readOnly: true,
            scopes: ['survey:read'],
            description: 'List all registered apps bound to GitHub repositories and their survey/demand queue counts.',
            annotations: {
                readOnlyHint: true,
                destructiveHint: false,
                idempotentHint: true,
            },
            inputSchema: { type: 'object', properties: {}, additionalProperties: false },
            async handler() {
                await ensureSurveyStateLoaded()
                return { apps: surveyStore.listApps() }
            },
        },
        {
            name: 'list_demands',
            feature: 'surveys',
            readOnly: true,
            scopes: ['survey:read'],
            description: 'Passively pull user demands stored from surveys. Filter by app_id, status, or consumer_agent_id.',
            annotations: {
                readOnlyHint: true,
                destructiveHint: false,
                idempotentHint: true,
            },
            inputSchema: {
                type: 'object',
                properties: {
                    app_id: { type: 'string', description: 'Optional application ID filter (e.g. analyze-posthog)' },
                    status: {
                        type: 'string',
                        enum: ['all', ...DEMAND_STATUSES],
                        description: 'Filter by lifecycle status (default: all)',
                    },
                    consumer_agent_id: { type: 'string', description: 'Filter by agent that claimed the demand' },
                    limit: { type: 'number', description: 'Max demands to return (default 50)' },
                },
            },
            async handler(args = {}) {
                await ensureSurveyStateLoaded()
                return {
                    demands: surveyStore.listDemands({
                        app_id: args.app_id,
                        status: args.status,
                        consumer_agent_id: args.consumer_agent_id,
                        limit: args.limit ?? 50,
                    }),
                }
            },
        },
        {
            name: 'get_demand',
            feature: 'surveys',
            readOnly: true,
            scopes: ['survey:read'],
            description: 'Fetch full details of a single demand including target github_repo, Q&A responses, PR info, and status history.',
            annotations: {
                readOnlyHint: true,
                destructiveHint: false,
                idempotentHint: true,
            },
            inputSchema: {
                type: 'object',
                properties: {
                    demand_id: { type: 'string', description: 'Demand identifier (dem_...)' },
                },
                required: ['demand_id'],
            },
            async handler(args = {}) {
                await ensureSurveyStateLoaded()
                const demand = surveyStore.getDemand(args.demand_id)
                if (!demand) {
                    const err = new Error(`Demand not found: ${args.demand_id}`)
                    err.code = 'NOT_FOUND'
                    throw err
                }
                return { demand }
            },
        },
        {
            name: 'claim_demand',
            feature: 'surveys',
            readOnly: false,
            scopes: ['survey:write'],
            description: 'Claim a pending demand for an external agent. Returns a unique claim_token and target github_repo so the agent can open a PR.',
            annotations: {
                readOnlyHint: false,
                destructiveHint: false,
                idempotentHint: false,
            },
            inputSchema: {
                type: 'object',
                properties: {
                    demand_id: { type: 'string', description: 'Demand identifier (dem_...)' },
                    agent_id: { type: 'string', description: 'Unique identifier of the consuming agent' },
                    agent_name: { type: 'string', description: 'Human-readable display name of the consuming agent' },
                    lease_minutes: { type: 'number', description: 'Claim lease duration in minutes (5-1440, default 60)' },
                },
                required: ['demand_id', 'agent_id'],
            },
            async handler(args = {}) {
                await ensureSurveyStateLoaded()
                const demand = surveyStore.claimDemand(args.demand_id, {
                    agent_id: args.agent_id,
                    agent_name: args.agent_name,
                    lease_minutes: args.lease_minutes,
                })
                persistSurveyStateAsync()
                return { demand }
            },
        },
        {
            name: 'update_demand_status',
            feature: 'surveys',
            readOnly: false,
            scopes: ['survey:write'],
            description: 'Update demand lifecycle status (in_progress, pr_opened, completed, rejected, failed) and attach GitHub PR metadata.',
            annotations: {
                readOnlyHint: false,
                destructiveHint: false,
                idempotentHint: false,
            },
            inputSchema: {
                type: 'object',
                properties: {
                    demand_id: { type: 'string' },
                    agent_id: { type: 'string', description: 'Must match the claiming agent_id' },
                    claim_token: { type: 'string', description: 'Optional claim_token returned by claim_demand' },
                    status: { type: 'string', enum: DEMAND_STATUSES },
                    pr_url: { type: 'string' },
                    pr_number: { type: 'number' },
                    branch_name: { type: 'string' },
                    commit_sha: { type: 'string' },
                    note: { type: 'string' },
                },
                required: ['demand_id', 'agent_id', 'status'],
            },
            async handler(args = {}) {
                await ensureSurveyStateLoaded()
                const demand = surveyStore.updateDemandStatus(args.demand_id, args)
                persistSurveyStateAsync()
                return { demand }
            },
        },
        {
            name: 'release_demand',
            feature: 'surveys',
            readOnly: false,
            scopes: ['survey:write'],
            description: 'Release a claimed demand back to pending status so another agent can consume it.',
            annotations: {
                readOnlyHint: false,
                destructiveHint: false,
                idempotentHint: true,
            },
            inputSchema: {
                type: 'object',
                properties: {
                    demand_id: { type: 'string' },
                    agent_id: { type: 'string' },
                    reason: { type: 'string' },
                },
                required: ['demand_id', 'agent_id'],
            },
            async handler(args = {}) {
                await ensureSurveyStateLoaded()
                const demand = surveyStore.releaseDemand(args.demand_id, args)
                persistSurveyStateAsync()
                return { demand }
            },
        },
        {
            name: 'create_survey_demand',
            feature: 'surveys',
            readOnly: false,
            scopes: ['survey:write'],
            description: 'Submit a new demand directly into the Survey demand repository for a given app_id (and optional survey_id).',
            annotations: {
                readOnlyHint: false,
                destructiveHint: false,
                idempotentHint: false,
            },
            inputSchema: {
                type: 'object',
                properties: {
                    app_id: { type: 'string' },
                    survey_id: { type: 'string' },
                    github_repo: { type: 'string', description: 'Optional owner/repo if app_id is not yet bound' },
                    title: { type: 'string' },
                    summary: { type: 'string' },
                    priority: { type: 'string', enum: ['low', 'medium', 'high', 'critical'] },
                    tags: { type: 'array', items: { type: 'string' } },
                    distinct_id: { type: 'string' },
                    responses: { type: 'array', items: { type: 'object' } },
                },
                required: ['app_id', 'title'],
            },
            async handler(args = {}) {
                await ensureSurveyStateLoaded()
                const result = surveyStore.submitResponse({
                    app_id: args.app_id,
                    survey_id: args.survey_id,
                    github_repo: args.github_repo,
                    title: args.title,
                    summary: args.summary,
                    priority: args.priority,
                    tags: args.tags,
                    distinct_id: args.distinct_id || 'mcp-client',
                    responses: args.responses || [
                        { question_id: 'q_title', answer: args.title },
                        ...(args.summary ? [{ question_id: 'q_detail', answer: args.summary }] : []),
                    ],
                    metadata: { source: 'mcp' },
                })
                persistSurveyStateAsync()
                return result
            },
        },
    ]

    const resources = [
        {
            uri: 'survey://apps',
            feature: 'surveys',
            name: 'Survey Bound Apps',
            description: 'All app_id -> github_repo mappings and demand counters.',
            mimeType: 'application/json',
            async read() {
                await ensureSurveyStateLoaded()
                return { apps: surveyStore.listApps() }
            },
        },
        {
            uri: 'survey://demands/pending',
            feature: 'surveys',
            name: 'Pending Demands Queue',
            description: 'All unclaimed pending user demands ready for external agents.',
            mimeType: 'application/json',
            async read() {
                await ensureSurveyStateLoaded()
                return { demands: surveyStore.listDemands({ status: 'pending' }) }
            },
        },
    ]

    return { feature: 'surveys', tools, resources }
}
