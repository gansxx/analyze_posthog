/**
 * Stateless PostHog-style Automate Workflows engine (modeled on PostHog `HogFlow` / `products/workflows`).
 *
 * Strict per-project isolation: every workflow and run carries `project_id`.
 * Supported trigger types: event, survey_response, manual
 * Supported action types:
 * - conditional_branch
 * - delay (simulated trace in stateless mode)
 * - set_person_property
 * - http_webhook (with template interpolation, SSRF protection, and dry_run mode)
 * - create_survey_demand
 * - capture_event (guarded by `$from_workflow_id` loop prevention)
 */

import { randomUUID } from 'node:crypto'

export const WORKFLOW_STATUSES = ['active', 'draft', 'archived']
export const TRIGGER_TYPES = ['event', 'survey_response', 'manual']
export const ACTION_TYPES = [
    'conditional_branch',
    'delay',
    'set_person_property',
    'http_webhook',
    'create_survey_demand',
    'capture_event',
]

export const WORKFLOW_TEMPLATES = [
    {
        template_id: 'tpl_onboarding_pro',
        name: 'Pro 注册用户激活打标与欢迎通知',
        description: '当用户完成注册且 plan=pro 时，自动写入生命周期属性、发送欢迎 Webhook（默认 Dry Run）并记录激活事件。',
        category: 'Onboarding',
        trigger: {
            type: 'event',
            event_name: 'signup_completed',
            filters: [{ field: 'plan', operator: 'equals', value: 'pro' }],
        },
        actions: [
            {
                id: 'act_tag_pro',
                type: 'set_person_property',
                name: '标记 Pro 激活状态',
                config: {
                    properties: {
                        lifecycle_stage: 'pro_activated',
                        onboarding_welcomed: true,
                    },
                },
            },
            {
                id: 'act_welcome_webhook',
                type: 'http_webhook',
                name: '发送欢迎通知 Webhook',
                config: {
                    url: 'https://hooks.example.com/posthog-onboarding',
                    method: 'POST',
                    dry_run: true,
                    body_template: JSON.stringify(
                        {
                            event: 'pro_user_onboarded',
                            project_id: '{{project_id}}',
                            distinct_id: '{{person.distinct_id}}',
                            email: '{{person.email}}',
                            plan: '{{event.properties.plan}}',
                        },
                        null,
                        2
                    ),
                },
            },
            {
                id: 'act_emit_done',
                type: 'capture_event',
                name: '记录激活完成事件',
                config: {
                    event_name: 'workflow_onboarding_completed',
                    properties: { source_template: 'tpl_onboarding_pro' },
                },
            },
        ],
    },
    {
        template_id: 'tpl_rageclick_demand',
        name: '定价页 Rage Click 自动转 UX 需求单',
        description: '监控 /pricing 页面的连续狂点 ($rageclick)，自动给用户打标并在 Surveys 需求库创建高优先级修复任务。',
        category: 'Product Ops',
        trigger: {
            type: 'event',
            event_name: '$rageclick',
            filters: [{ field: '$pathname', operator: 'contains', value: '/pricing' }],
        },
        actions: [
            {
                id: 'act_flag_ux',
                type: 'set_person_property',
                name: '标记 UX 摩擦用户',
                config: {
                    properties: { ux_friction_flagged: true },
                },
            },
            {
                id: 'act_create_demand',
                type: 'create_survey_demand',
                name: '自动生成 UX 需求单',
                config: {
                    title: '自动捕获：{{event.properties.$pathname}} 页面发生 Rage Click',
                    summary: '用户 {{person.distinct_id}} 在 {{event.properties.$pathname}} 触发连续点击异常，请检查交互阻塞或接口超时。',
                    priority: 'high',
                    tags: ['auto-workflow', 'rageclick'],
                },
            },
        ],
    },
    {
        template_id: 'tpl_paid_lead_qualify',
        name: '付费广告高意向线索标记 (Paid Search / Social)',
        description: '捕获 utm_medium=cpc 的付费着陆流量，等待观察窗口后标记为高意向线索并发送 MQL 事件。',
        category: 'Marketing',
        trigger: {
            type: 'event',
            event_name: '$pageview',
            filters: [{ field: 'utm_medium', operator: 'equals', value: 'cpc' }],
        },
        actions: [
            {
                id: 'act_delay_check',
                type: 'delay',
                name: '观察窗口延迟 (5s)',
                config: { duration_seconds: 5 },
            },
            {
                id: 'act_mark_lead',
                type: 'set_person_property',
                name: '写入付费线索分层',
                config: {
                    properties: { acquisition_tier: 'paid_cpc_lead' },
                },
            },
            {
                id: 'act_emit_mql',
                type: 'capture_event',
                name: '发送 MQL 线索事件',
                config: {
                    event_name: 'marketing_qualified_lead',
                    properties: { channel: 'paid_cpc' },
                },
            },
        ],
    },
]

const MAX_RUNS_PER_PROJECT = 200

function makeId(prefix) {
    return `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 12)}`
}

function nowIso(now = new Date()) {
    return (now instanceof Date ? now : new Date(now)).toISOString()
}

function normalizeProjectId(projectId) {
    return String(projectId || '1').trim() || '1'
}

export function isSafeWebhookUrl(rawUrl, { allowLocal = false } = {}) {
    if (!rawUrl || typeof rawUrl !== 'string') return false
    let parsed
    try {
        parsed = new URL(rawUrl.trim())
    } catch {
        return false
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false
    if (allowLocal) return true

    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '')
    if (
        host === 'localhost' ||
        host.endsWith('.localhost') ||
        host === 'metadata.google.internal' ||
        host === '0.0.0.0' ||
        host === '::1'
    ) {
        return false
    }
    // Block IPv4 private / link-local / loopback ranges
    const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
    if (ipv4Match) {
        const a = Number(ipv4Match[1])
        const b = Number(ipv4Match[2])
        if (a === 127 || a === 10 || a === 0) return false
        if (a === 169 && b === 254) return false
        if (a === 192 && b === 168) return false
        if (a === 172 && b >= 16 && b <= 31) return false
    }
    return true
}

function getFieldValue(field, { event, person }) {
    if (!field) return undefined
    const key = String(field).trim()
    if (key.startsWith('person.')) {
        const pKey = key.slice('person.'.length)
        return person?.[pKey] ?? person?.properties?.[pKey]
    }
    if (key.startsWith('event.properties.')) {
        return event?.properties?.[key.slice('event.properties.'.length)]
    }
    if (key === 'event.event' || key === 'event') return event?.event
    if (key === 'distinct_id' || key === 'event.distinct_id') return event?.distinct_id
    if (event?.properties && key in event.properties) return event.properties[key]
    if (person?.properties && key in person.properties) return person.properties[key]
    if (event?.person_properties && key in event.person_properties) return event.person_properties[key]
    return undefined
}

function evaluateFilter(filter, ctx) {
    if (!filter || !filter.field) return true
    const actual = getFieldValue(filter.field, ctx)
    const expected = filter.value
    const op = String(filter.operator || 'equals').toLowerCase()

    switch (op) {
        case 'exists':
            return actual !== undefined && actual !== null && String(actual) !== ''
        case 'not_exists':
            return actual === undefined || actual === null || String(actual) === ''
        case 'equals':
            return String(actual ?? '').toLowerCase() === String(expected ?? '').toLowerCase()
        case 'not_equals':
            return String(actual ?? '').toLowerCase() !== String(expected ?? '').toLowerCase()
        case 'contains':
            return String(actual ?? '').toLowerCase().includes(String(expected ?? '').toLowerCase())
        case 'gt':
            return Number(actual) > Number(expected)
        case 'gte':
            return Number(actual) >= Number(expected)
        case 'lt':
            return Number(actual) < Number(expected)
        case 'lte':
            return Number(actual) <= Number(expected)
        default:
            return String(actual ?? '').toLowerCase() === String(expected ?? '').toLowerCase()
    }
}

export function renderTemplate(input, ctx) {
    const resolvePath = (path) => {
        const clean = path.trim()
        if (clean === 'project_id') return ctx.project_id ?? '1'
        if (clean === 'event.event') return ctx.event?.event ?? ''
        if (clean === 'event.distinct_id') return ctx.event?.distinct_id ?? ''
        if (clean.startsWith('event.properties.')) {
            const k = clean.slice('event.properties.'.length)
            return ctx.event?.properties?.[k] ?? ''
        }
        if (clean === 'person.distinct_id') return ctx.person?.primary_distinct_id ?? ctx.event?.distinct_id ?? ''
        if (clean === 'person.email') return ctx.person?.email ?? ctx.person?.properties?.email ?? ''
        if (clean === 'person.name') return ctx.person?.name ?? ctx.person?.properties?.name ?? ''
        if (clean.startsWith('person.properties.')) {
            const k = clean.slice('person.properties.'.length)
            return ctx.person?.properties?.[k] ?? ''
        }
        return ''
    }

    if (typeof input === 'string') {
        return input.replace(/\{\{([^}]+)\}\}/g, (_, expr) => String(resolvePath(expr)))
    }
    if (Array.isArray(input)) {
        return input.map((item) => renderTemplate(item, ctx))
    }
    if (input && typeof input === 'object') {
        const out = {}
        for (const [k, v] of Object.entries(input)) {
            out[k] = renderTemplate(v, ctx)
        }
        return out
    }
    return input
}

function normalizeActions(rawActions) {
    if (!Array.isArray(rawActions)) return []
    return rawActions
        .filter((a) => a && typeof a === 'object')
        .map((a, idx) => ({
            id: typeof a.id === 'string' && a.id.trim() ? a.id.trim() : `act_${idx + 1}`,
            type: ACTION_TYPES.includes(a.type) ? a.type : 'set_person_property',
            name: typeof a.name === 'string' && a.name.trim() ? a.name.trim() : `${a.type || 'step'} #${idx + 1}`,
            config: a.config && typeof a.config === 'object' ? { ...a.config } : {},
        }))
}

function normalizeTrigger(rawTrigger) {
    const t = rawTrigger && typeof rawTrigger === 'object' ? rawTrigger : {}
    return {
        type: TRIGGER_TYPES.includes(t.type) ? t.type : 'event',
        event_name: typeof t.event_name === 'string' && t.event_name.trim() ? t.event_name.trim() : 'signup_completed',
        filters: Array.isArray(t.filters)
            ? t.filters
                  .filter((f) => f && f.field)
                  .map((f) => ({
                      field: String(f.field).trim(),
                      operator: String(f.operator || 'equals').trim(),
                      value: f.value !== undefined && f.value !== null ? String(f.value) : '',
                  }))
            : [],
    }
}

export function createWorkflowStore(initialState = null, options = {}) {
    const allowLocalWebhooks = Boolean(options.allowLocalWebhooks)
    /** @type {Map<string, Record<string, any>>} */
    const workflows = new Map()
    /** @type {Map<string, Array<Record<string, any>>>} */
    const runsByProject = new Map()

    function getRunsList(projectId) {
        const pid = normalizeProjectId(projectId)
        if (!runsByProject.has(pid)) runsByProject.set(pid, [])
        return runsByProject.get(pid)
    }

    function listTemplates() {
        return WORKFLOW_TEMPLATES.map((t) => structuredClone(t))
    }

    function listWorkflows(projectId) {
        const pid = normalizeProjectId(projectId)
        return Array.from(workflows.values())
            .filter((wf) => wf.project_id === pid)
            .sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')))
    }

    function countWorkflows(projectId) {
        const pid = normalizeProjectId(projectId)
        let n = 0
        for (const wf of workflows.values()) {
            if (wf.project_id === pid) n += 1
        }
        return n
    }

    function getWorkflow(projectId, workflowId) {
        const pid = normalizeProjectId(projectId)
        const wf = workflows.get(String(workflowId || ''))
        if (!wf || wf.project_id !== pid) return null
        return wf
    }

    function createWorkflow(projectId, input = {}) {
        const pid = normalizeProjectId(projectId)
        let base = input
        if (input.template_id) {
            const tpl = WORKFLOW_TEMPLATES.find((t) => t.template_id === input.template_id)
            if (!tpl) {
                const err = new Error(`Workflow template not found: ${input.template_id}`)
                err.code = 'NOT_FOUND'
                throw err
            }
            base = {
                ...structuredClone(tpl),
                ...input,
                trigger: input.trigger || structuredClone(tpl.trigger),
                actions: input.actions || structuredClone(tpl.actions),
            }
        }
        const name = typeof base.name === 'string' ? base.name.trim() : ''
        if (!name) {
            const err = new Error('Workflow name is required')
            err.code = 'BAD_REQUEST'
            throw err
        }
        const ts = nowIso()
        const workflow = {
            id: typeof base.id === 'string' && base.id.trim() ? base.id.trim() : makeId('wf'),
            project_id: pid,
            name,
            description: typeof base.description === 'string' ? base.description.trim() : '',
            status: WORKFLOW_STATUSES.includes(base.status) ? base.status : 'draft',
            trigger: normalizeTrigger(base.trigger),
            actions: normalizeActions(base.actions),
            stats: {
                total_runs: 0,
                succeeded_runs: 0,
                filtered_runs: 0,
                failed_runs: 0,
                last_run_at: null,
            },
            created_at: ts,
            updated_at: ts,
        }
        workflows.set(workflow.id, workflow)
        return workflow
    }

    function updateWorkflow(projectId, workflowId, patch = {}) {
        const existing = getWorkflow(projectId, workflowId)
        if (!existing) {
            const err = new Error(`Workflow not found: ${workflowId}`)
            err.code = 'NOT_FOUND'
            throw err
        }
        const next = { ...existing }
        if (typeof patch.name === 'string' && patch.name.trim()) next.name = patch.name.trim()
        if (typeof patch.description === 'string') next.description = patch.description.trim()
        if (WORKFLOW_STATUSES.includes(patch.status)) next.status = patch.status
        if (patch.trigger !== undefined) next.trigger = normalizeTrigger(patch.trigger)
        if (patch.actions !== undefined) next.actions = normalizeActions(patch.actions)
        next.updated_at = nowIso()
        workflows.set(next.id, next)
        return next
    }

    function deleteWorkflow(projectId, workflowId) {
        const existing = getWorkflow(projectId, workflowId)
        if (!existing) {
            const err = new Error(`Workflow not found: ${workflowId}`)
            err.code = 'NOT_FOUND'
            throw err
        }
        workflows.delete(existing.id)
        return { deleted: true, id: existing.id }
    }

    function listRuns(projectId, { workflow_id = '', limit = 50 } = {}) {
        const list = getRunsList(projectId)
        const wfFilter = String(workflow_id || '').trim()
        const maxItems = Math.max(1, Math.min(200, Number(limit) || 50))
        return list
            .filter((r) => !wfFilter || r.workflow_id === wfFilter)
            .slice(0, maxItems)
    }

    async function executeWorkflow(workflow, event, hooks = {}, { isTest = false } = {}) {
        const pid = workflow.project_id
        const startedAt = nowIso()
        const person = typeof hooks.getPerson === 'function'
            ? hooks.getPerson(pid, event?.distinct_id)
            : null
        const ctx = { project_id: pid, event, person }

        const steps = []
        let overallStatus = 'succeeded'

        // Check trigger filters
        const filters = workflow.trigger?.filters || []
        const filterFailed = filters.find((f) => !evaluateFilter(f, ctx))
        if (filterFailed) {
            overallStatus = 'filtered'
            steps.push({
                step_id: 'trigger_filter',
                name: '触发条件过滤',
                type: 'trigger',
                status: 'filtered',
                detail: `条件未满足: ${filterFailed.field} ${filterFailed.operator} ${filterFailed.value}`,
            })
        } else {
            for (const action of workflow.actions || []) {
                try {
                    if (action.type === 'conditional_branch') {
                        const condition = action.config?.condition || action.config
                        const passed = evaluateFilter(condition, ctx)
                        steps.push({
                            step_id: action.id,
                            name: action.name,
                            type: action.type,
                            status: passed ? 'ok' : 'filtered',
                            detail: passed
                                ? `条件命中: ${condition?.field || 'expression'} ${condition?.operator || 'equals'} ${condition?.value ?? ''}`
                                : `条件未命中，中止后续步骤: ${condition?.field || ''} ${condition?.operator || ''} ${condition?.value ?? ''}`,
                        })
                        if (!passed) {
                            overallStatus = 'filtered'
                            break
                        }
                    } else if (action.type === 'delay') {
                        const secs = Number(action.config?.duration_seconds ?? action.config?.seconds ?? 0)
                        steps.push({
                            step_id: action.id,
                            name: action.name,
                            type: action.type,
                            status: 'ok',
                            detail: `已调度延迟 ${secs}s（无状态模式立即继续执行）`,
                        })
                    } else if (action.type === 'set_person_property') {
                        const renderedProps = renderTemplate(action.config?.properties || {}, ctx)
                        if (typeof hooks.setPersonProperties === 'function' && event?.distinct_id) {
                            const updated = hooks.setPersonProperties(pid, event.distinct_id, renderedProps)
                            if (updated) ctx.person = updated
                        }
                        steps.push({
                            step_id: action.id,
                            name: action.name,
                            type: action.type,
                            status: 'ok',
                            detail: `更新用户属性: ${JSON.stringify(renderedProps)}`,
                            output: renderedProps,
                        })
                    } else if (action.type === 'http_webhook') {
                        const url = String(renderTemplate(action.config?.url || '', ctx)).trim()
                        const method = String(action.config?.method || 'POST').toUpperCase()
                        const dryRun = action.config?.dry_run !== false
                        const rawBody = action.config?.body_template ?? {
                            workflow_id: workflow.id,
                            project_id: pid,
                            event: event?.event,
                            distinct_id: event?.distinct_id,
                        }
                        const body = renderTemplate(rawBody, ctx)
                        if (!isSafeWebhookUrl(url, { allowLocal: allowLocalWebhooks })) {
                            steps.push({
                                step_id: action.id,
                                name: action.name,
                                type: action.type,
                                status: 'error',
                                detail: `Webhook URL 被 SSRF 安全策略拦截: ${url || '(empty)'}`,
                            })
                            overallStatus = 'failed'
                            continue
                        }
                        if (dryRun) {
                            steps.push({
                                step_id: action.id,
                                name: action.name,
                                type: action.type,
                                status: 'ok',
                                detail: `[Dry Run] ${method} ${url}`,
                                output: body,
                            })
                        } else {
                            const resp = await fetch(url, {
                                method,
                                headers: { 'Content-Type': 'application/json' },
                                body: method === 'GET' ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
                                signal: AbortSignal.timeout(5000),
                            })
                            steps.push({
                                step_id: action.id,
                                name: action.name,
                                type: action.type,
                                status: resp.ok ? 'ok' : 'error',
                                detail: `${method} ${url} -> HTTP ${resp.status}`,
                            })
                            if (!resp.ok) overallStatus = 'failed'
                        }
                    } else if (action.type === 'create_survey_demand') {
                        const title = String(renderTemplate(action.config?.title || 'Workflow Generated Demand', ctx))
                        const summary = String(renderTemplate(action.config?.summary || '', ctx))
                        const priority = String(action.config?.priority || 'medium')
                        const tags = Array.isArray(action.config?.tags) ? action.config.tags : ['auto-workflow']
                        let demand = null
                        if (typeof hooks.createDemand === 'function') {
                            demand = hooks.createDemand(pid, {
                                title,
                                summary,
                                priority,
                                tags,
                                distinct_id: event?.distinct_id || 'workflow',
                                metadata: { workflow_id: workflow.id, workflow_name: workflow.name },
                            })
                        }
                        steps.push({
                            step_id: action.id,
                            name: action.name,
                            type: action.type,
                            status: 'ok',
                            detail: `创建需求单: ${title}${demand?.id ? ` (${demand.id})` : ''}`,
                            output: demand ? { demand_id: demand.id, title: demand.title } : { title },
                        })
                    } else if (action.type === 'capture_event') {
                        const eventName = String(renderTemplate(action.config?.event_name || 'workflow_action', ctx)).trim()
                        const extraProps = renderTemplate(action.config?.properties || {}, ctx)
                        const derivedEvent = {
                            event: eventName,
                            distinct_id: event?.distinct_id || 'workflow',
                            properties: {
                                ...extraProps,
                                $from_workflow_id: workflow.id,
                                $workflow_name: workflow.name,
                                $trigger_event: event?.event,
                            },
                        }
                        if (typeof hooks.emitDerivedEvent === 'function') {
                            hooks.emitDerivedEvent(pid, derivedEvent)
                        }
                        steps.push({
                            step_id: action.id,
                            name: action.name,
                            type: action.type,
                            status: 'ok',
                            detail: `写入衍生事件: ${eventName}`,
                            output: derivedEvent,
                        })
                    } else {
                        steps.push({
                            step_id: action.id,
                            name: action.name,
                            type: action.type,
                            status: 'skipped',
                            detail: `未知动作类型: ${action.type}`,
                        })
                    }
                } catch (err) {
                    overallStatus = 'failed'
                    steps.push({
                        step_id: action.id,
                        name: action.name,
                        type: action.type,
                        status: 'error',
                        detail: err instanceof Error ? err.message : String(err),
                    })
                }
            }
        }

        const finishedAt = nowIso()
        const run = {
            id: makeId('wfr'),
            project_id: pid,
            workflow_id: workflow.id,
            workflow_name: workflow.name,
            is_test: Boolean(isTest),
            status: overallStatus,
            trigger_event: event?.event || 'manual',
            distinct_id: event?.distinct_id || 'manual',
            started_at: startedAt,
            finished_at: finishedAt,
            steps,
        }

        const runs = getRunsList(pid)
        runs.unshift(run)
        if (runs.length > MAX_RUNS_PER_PROJECT) {
            runs.length = MAX_RUNS_PER_PROJECT
        }

        workflow.stats = {
            total_runs: (workflow.stats?.total_runs || 0) + 1,
            succeeded_runs: (workflow.stats?.succeeded_runs || 0) + (overallStatus === 'succeeded' ? 1 : 0),
            filtered_runs: (workflow.stats?.filtered_runs || 0) + (overallStatus === 'filtered' ? 1 : 0),
            failed_runs: (workflow.stats?.failed_runs || 0) + (overallStatus === 'failed' ? 1 : 0),
            last_run_at: finishedAt,
        }
        workflow.updated_at = finishedAt

        return run
    }

    async function evaluateEventForProject(projectId, processedEvent, hooks = {}) {
        if (!processedEvent) return []
        // Loop guard: never re-trigger workflows from workflow-emitted events
        if (processedEvent?.properties?.$from_workflow_id) return []

        const pid = normalizeProjectId(projectId)
        const matching = listWorkflows(pid).filter((wf) => {
            if (wf.status !== 'active') return false
            if (wf.trigger?.type === 'survey_response') {
                return processedEvent.event === '$survey_sent'
            }
            if (wf.trigger?.type === 'event') {
                return (
                    wf.trigger.event_name === '*' ||
                    wf.trigger.event_name === processedEvent.event
                )
            }
            return false
        })

        const runs = []
        for (const wf of matching) {
            const run = await executeWorkflow(wf, processedEvent, hooks, { isTest: false })
            runs.push(run)
        }
        return runs
    }

    async function testWorkflow(projectId, workflowId, sampleEvent = {}, hooks = {}) {
        const wf = getWorkflow(projectId, workflowId)
        if (!wf) {
            const err = new Error(`Workflow not found: ${workflowId}`)
            err.code = 'NOT_FOUND'
            throw err
        }
        const event = {
            event: sampleEvent?.event || wf.trigger?.event_name || 'manual',
            distinct_id: sampleEvent?.distinct_id || 'test_user_1',
            timestamp: sampleEvent?.timestamp || nowIso(),
            properties: sampleEvent?.properties && typeof sampleEvent.properties === 'object'
                ? { ...sampleEvent.properties }
                : {},
        }
        return executeWorkflow(wf, event, hooks, { isTest: true })
    }

    function resetRuns(projectId) {
        const pid = normalizeProjectId(projectId)
        runsByProject.set(pid, [])
    }

    function deleteByProject(projectId) {
        const pid = normalizeProjectId(projectId)
        if (pid === '1') return { deletedWorkflows: 0 }
        let deletedWorkflows = 0
        for (const [id, wf] of workflows.entries()) {
            if (wf.project_id === pid) {
                workflows.delete(id)
                deletedWorkflows += 1
            }
        }
        runsByProject.delete(pid)
        return { deletedWorkflows }
    }

    function exportState() {
        const runs = {}
        for (const [pid, list] of runsByProject.entries()) {
            runs[pid] = list.slice(0, MAX_RUNS_PER_PROJECT)
        }
        return {
            version: 1,
            exported_at: nowIso(),
            workflows: Array.from(workflows.values()),
            runs,
        }
    }

    function importState(snapshot) {
        if (!snapshot || typeof snapshot !== 'object') return false
        if (Array.isArray(snapshot.workflows)) {
            workflows.clear()
            for (const wf of snapshot.workflows) {
                if (wf && wf.id) {
                    workflows.set(String(wf.id), {
                        ...wf,
                        project_id: normalizeProjectId(wf.project_id),
                    })
                }
            }
        }
        if (snapshot.runs && typeof snapshot.runs === 'object') {
            runsByProject.clear()
            for (const [pid, list] of Object.entries(snapshot.runs)) {
                if (Array.isArray(list)) {
                    runsByProject.set(normalizeProjectId(pid), list.slice(0, MAX_RUNS_PER_PROJECT))
                }
            }
        }
        return true
    }

    if (initialState && typeof initialState === 'object') {
        importState(initialState)
    }

    return {
        listTemplates,
        listWorkflows,
        countWorkflows,
        getWorkflow,
        createWorkflow,
        updateWorkflow,
        deleteWorkflow,
        listRuns,
        evaluateEventForProject,
        testWorkflow,
        resetRuns,
        deleteByProject,
        exportState,
        importState,
    }
}
