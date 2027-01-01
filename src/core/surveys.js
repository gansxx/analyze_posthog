/**
 * Stateless PostHog-style Survey & Passive Pull Demand Repository.
 *
 * Each survey binds an `app_id` to a target `github_repo` (e.g. `owner/repo`).
 * User submissions create passive `pending` demands in the repository without
 * pushing webhooks. External agents autonomously poll, claim (with unique
 * `agent_id` + `claim_token` lease), open GitHub PRs, and update status.
 */

import { randomUUID } from 'node:crypto'

export const DEMAND_STATUSES = [
    'pending',
    'claimed',
    'in_progress',
    'pr_opened',
    'completed',
    'rejected',
    'failed',
]

export const SURVEY_TYPES = ['popover', 'widget', 'api']
export const SURVEY_STATUSES = ['active', 'draft', 'archived']
export const QUESTION_TYPES = ['open', 'rating', 'single_choice', 'multiple_choice', 'link']
export const DEMAND_PRIORITIES = ['low', 'medium', 'high', 'critical']

function makeId(prefix) {
    return `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 16)}`
}

function nowIso(now = new Date()) {
    return (now instanceof Date ? now : new Date(now)).toISOString()
}

function normalizeString(val, fallback = '') {
    return typeof val === 'string' ? val.trim() : fallback
}

function normalizeRepo(rawRepo) {
    const cleaned = normalizeString(rawRepo)
        .replace(/^https?:\/\/github\.com\//i, '')
        .replace(/\.git$/i, '')
        .replace(/^\/+|\/+$/g, '')
    return cleaned
}

function isValidStatus(status) {
    return DEMAND_STATUSES.includes(status)
}

function isLeaseActive(demand, nowMs = Date.now()) {
    if (!demand?.consumer_agent_id) return false
    if (!demand?.lease_expires_at) return false
    const exp = Date.parse(demand.lease_expires_at)
    return Number.isFinite(exp) && exp > nowMs
}

function deriveTitleAndSummary(inputTitle, inputSummary, responses, survey) {
    let title = normalizeString(inputTitle)
    let summary = normalizeString(inputSummary)

    const entries = Array.isArray(responses)
        ? responses
        : responses && typeof responses === 'object'
          ? Object.entries(responses).map(([question_id, answer]) => ({ question_id, answer }))
          : []

    if (!title && entries.length > 0) {
        const firstOpen = entries.find((e) => {
            const val = e.answer
            return typeof val === 'string' && val.trim().length > 0
        })
        if (firstOpen) {
            title = String(firstOpen.answer).trim().slice(0, 100)
        }
    }
    if (!title) {
        title = survey?.name ? `来自「${survey.name}」的需求反馈` : '用户需求反馈'
    }

    if (!summary && entries.length > 0) {
        const qMap = new Map()
        for (const q of survey?.questions || []) {
            qMap.set(q.id, q.question)
        }
        summary = entries
            .map((e) => {
                const label = qMap.get(e.question_id) || e.question || e.question_id || '回答'
                const val = Array.isArray(e.answer) ? e.answer.join(', ') : String(e.answer ?? '')
                return `${label}: ${val}`
            })
            .join('\n')
    }

    return { title, summary, normalizedResponses: entries }
}

export function createDefaultSurveys(now = new Date()) {
    const ts = nowIso(now)
    return [
        {
            id: 'surv_analyze_posthog_default',
            project_id: '1',
            app_id: 'analyze-posthog',
            github_repo: 'gansxx/analyze_posthog',
            default_branch: 'main',
            name: '功能需求与反馈收集 (Product Demand Survey)',
            description: '收集关于 Analyze PostHog 平台的缺陷、新功能需求与体验建议，自动入库等待外部 Agent 被动消费并向 GitHub 发起 PR。',
            type: 'popover',
            status: 'active',
            questions: [
                {
                    id: 'q_title',
                    type: 'open',
                    question: '您希望新增或改进的功能是什么？（简要标题）',
                    required: true,
                },
                {
                    id: 'q_priority',
                    type: 'single_choice',
                    question: '该需求的优先级如何？',
                    choices: ['low', 'medium', 'high', 'critical'],
                    required: false,
                },
                {
                    id: 'q_detail',
                    type: 'open',
                    question: '请描述使用场景、预期效果或验收标准',
                    required: false,
                },
            ],
            targeting: {
                urlMatch: '*',
                eventTrigger: '$pageview',
            },
            created_at: ts,
            updated_at: ts,
        },
    ]
}

export function createSurveyStore(initialState = null) {
    /** @type {Map<string, Record<string, any>>} */
    const surveys = new Map()
    /** @type {Map<string, Record<string, any>>} */
    const demands = new Map()

    function seedDefaultsIfEmpty() {
        if (surveys.size === 0) {
            for (const s of createDefaultSurveys()) {
                surveys.set(s.id, s)
            }
        }
    }

    if (initialState && typeof initialState === 'object') {
        importState(initialState)
    }
    seedDefaultsIfEmpty()

    function exportState() {
        return {
            version: 1,
            exported_at: nowIso(),
            surveys: Array.from(surveys.values()),
            demands: Array.from(demands.values()),
        }
    }

    function importState(snapshot) {
        if (!snapshot || typeof snapshot !== 'object') return false
        if (Array.isArray(snapshot.surveys)) {
            surveys.clear()
            for (const s of snapshot.surveys) {
                if (s && s.id) surveys.set(String(s.id), { ...s })
            }
        }
        if (Array.isArray(snapshot.demands)) {
            demands.clear()
            for (const d of snapshot.demands) {
                if (d && d.id) demands.set(String(d.id), { ...d })
            }
        }
        seedDefaultsIfEmpty()
        return true
    }

    function matchesProject(item, projectId) {
        const target = normalizeString(projectId)
        if (!target) return true
        return String(item?.project_id || '1') === target
    }

    function listSurveys({ app_id = '', status = '', project_id = '' } = {}) {
        const targetApp = normalizeString(app_id)
        const targetStatus = normalizeString(status)
        return Array.from(surveys.values())
            .filter(
                (s) =>
                    matchesProject(s, project_id) &&
                    (!targetApp || s.app_id === targetApp) &&
                    (!targetStatus || s.status === targetStatus)
            )
            .sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')))
    }

    function getSurvey(id) {
        return surveys.get(String(id || '')) || null
    }

    function getActiveSurveys(appId = '', projectId = '') {
        return listSurveys({ app_id: appId, status: 'active', project_id: projectId })
    }

    function createSurvey(input = {}) {
        const appId = normalizeString(input.app_id)
        const githubRepo = normalizeRepo(input.github_repo)
        const name = normalizeString(input.name)
        if (!appId) {
            const err = new Error('app_id is required')
            err.code = 'BAD_REQUEST'
            throw err
        }
        if (!githubRepo || !githubRepo.includes('/')) {
            const err = new Error('github_repo must be in "owner/repo" format')
            err.code = 'BAD_REQUEST'
            throw err
        }
        if (!name) {
            const err = new Error('name is required')
            err.code = 'BAD_REQUEST'
            throw err
        }

        const type = SURVEY_TYPES.includes(input.type) ? input.type : 'popover'
        const status = SURVEY_STATUSES.includes(input.status) ? input.status : 'active'
        const rawQuestions = Array.isArray(input.questions) && input.questions.length > 0
            ? input.questions
            : [{ id: 'q1', type: 'open', question: '请描述您的需求或建议', required: true }]

        const questions = rawQuestions.map((q, idx) => ({
            id: normalizeString(q.id, `q${idx + 1}`),
            type: QUESTION_TYPES.includes(q.type) ? q.type : 'open',
            question: normalizeString(q.question, `问题 ${idx + 1}`),
            ...(q.description ? { description: normalizeString(q.description) } : {}),
            required: Boolean(q.required),
            ...(Array.isArray(q.choices) ? { choices: q.choices.map((c) => String(c).trim()).filter(Boolean) } : {}),
            ...(typeof q.scale === 'number' ? { scale: q.scale } : {}),
        }))

        const ts = nowIso()
        const survey = {
            id: normalizeString(input.id) || makeId('surv'),
            project_id: normalizeString(input.project_id, '1') || '1',
            app_id: appId,
            github_repo: githubRepo,
            default_branch: normalizeString(input.default_branch, 'main'),
            name,
            description: normalizeString(input.description, ''),
            type,
            status,
            questions,
            targeting: {
                urlMatch: normalizeString(input.targeting?.urlMatch, '*'),
                eventTrigger: normalizeString(input.targeting?.eventTrigger, '$pageview'),
            },
            created_at: ts,
            updated_at: ts,
        }
        surveys.set(survey.id, survey)
        return survey
    }

    function updateSurvey(id, patch = {}) {
        const existing = surveys.get(String(id || ''))
        if (!existing) {
            const err = new Error(`Survey not found: ${id}`)
            err.code = 'NOT_FOUND'
            throw err
        }
        const next = { ...existing }
        if (patch.name !== undefined) next.name = normalizeString(patch.name, existing.name)
        if (patch.description !== undefined) next.description = normalizeString(patch.description, '')
        if (patch.app_id !== undefined && normalizeString(patch.app_id)) next.app_id = normalizeString(patch.app_id)
        if (patch.github_repo !== undefined) {
            const repo = normalizeRepo(patch.github_repo)
            if (!repo.includes('/')) {
                const err = new Error('github_repo must be in "owner/repo" format')
                err.code = 'BAD_REQUEST'
                throw err
            }
            next.github_repo = repo
        }
        if (patch.default_branch !== undefined && normalizeString(patch.default_branch)) {
            next.default_branch = normalizeString(patch.default_branch)
        }
        if (patch.type !== undefined && SURVEY_TYPES.includes(patch.type)) next.type = patch.type
        if (patch.status !== undefined && SURVEY_STATUSES.includes(patch.status)) next.status = patch.status
        if (Array.isArray(patch.questions) && patch.questions.length > 0) {
            next.questions = patch.questions.map((q, idx) => ({
                id: normalizeString(q.id, `q${idx + 1}`),
                type: QUESTION_TYPES.includes(q.type) ? q.type : 'open',
                question: normalizeString(q.question, `问题 ${idx + 1}`),
                ...(q.description ? { description: normalizeString(q.description) } : {}),
                required: Boolean(q.required),
                ...(Array.isArray(q.choices) ? { choices: q.choices.map((c) => String(c).trim()).filter(Boolean) } : {}),
                ...(typeof q.scale === 'number' ? { scale: q.scale } : {}),
            }))
        }
        if (patch.targeting && typeof patch.targeting === 'object') {
            next.targeting = {
                urlMatch: normalizeString(patch.targeting.urlMatch, existing.targeting?.urlMatch || '*'),
                eventTrigger: normalizeString(patch.targeting.eventTrigger, existing.targeting?.eventTrigger || '$pageview'),
            }
        }
        next.updated_at = nowIso()
        surveys.set(next.id, next)
        return next
    }

    function deleteSurvey(id) {
        const key = String(id || '')
        if (!surveys.has(key)) {
            const err = new Error(`Survey not found: ${id}`)
            err.code = 'NOT_FOUND'
            throw err
        }
        surveys.delete(key)
        return { deleted: true, id: key }
    }

    function listApps({ project_id = '' } = {}) {
        /** @type {Map<string, Record<string, any>>} */
        const apps = new Map()
        const ensure = (appId, githubRepo = '', defaultBranch = 'main', projId = '1') => {
            if (!apps.has(appId)) {
                apps.set(appId, {
                    app_id: appId,
                    project_id: projId || '1',
                    github_repo: githubRepo,
                    default_branch: defaultBranch || 'main',
                    survey_count: 0,
                    active_survey_count: 0,
                    pending_demands: 0,
                    claimed_demands: 0,
                    in_progress_demands: 0,
                    pr_opened_demands: 0,
                    completed_demands: 0,
                    total_demands: 0,
                })
            }
            const entry = apps.get(appId)
            if (!entry.github_repo && githubRepo) entry.github_repo = githubRepo
            return entry
        }

        for (const s of surveys.values()) {
            if (!matchesProject(s, project_id)) continue
            const entry = ensure(s.app_id, s.github_repo, s.default_branch, s.project_id)
            entry.survey_count += 1
            if (s.status === 'active') entry.active_survey_count += 1
        }
        for (const d of demands.values()) {
            if (!matchesProject(d, project_id)) continue
            const entry = ensure(d.app_id, d.github_repo, d.default_branch, d.project_id)
            entry.total_demands += 1
            if (d.status === 'pending') entry.pending_demands += 1
            else if (d.status === 'claimed') entry.claimed_demands += 1
            else if (d.status === 'in_progress') entry.in_progress_demands += 1
            else if (d.status === 'pr_opened') entry.pr_opened_demands += 1
            else if (d.status === 'completed') entry.completed_demands += 1
        }
        return Array.from(apps.values()).sort((a, b) => a.app_id.localeCompare(b.app_id))
    }

    function submitResponse(input = {}) {
        const surveyId = normalizeString(input.survey_id)
        let survey = surveyId ? surveys.get(surveyId) || null : null
        const inputAppId = normalizeString(input.app_id)

        if (!survey && inputAppId) {
            survey = getActiveSurveys(inputAppId)[0] || listSurveys({ app_id: inputAppId })[0] || null
        }

        const appId = survey?.app_id || inputAppId
        const githubRepo = survey?.github_repo || normalizeRepo(input.github_repo)
        const defaultBranch = survey?.default_branch || normalizeString(input.default_branch, 'main')

        if (!appId) {
            const err = new Error('app_id or valid survey_id is required')
            err.code = 'BAD_REQUEST'
            throw err
        }
        if (!githubRepo || !githubRepo.includes('/')) {
            const err = new Error('No github_repo bound to this app_id; provide github_repo ("owner/repo") or create a survey first')
            err.code = 'BAD_REQUEST'
            throw err
        }

        const { title, summary, normalizedResponses } = deriveTitleAndSummary(
            input.title,
            input.summary,
            input.responses,
            survey
        )

        const rawPriority = normalizeString(input.priority).toLowerCase()
        let priority = DEMAND_PRIORITIES.includes(rawPriority) ? rawPriority : ''
        if (!priority) {
            const priResp = normalizedResponses.find((r) => String(r.question_id || '').includes('priority'))
            const cand = normalizeString(String(priResp?.answer ?? '')).toLowerCase()
            priority = DEMAND_PRIORITIES.includes(cand) ? cand : 'medium'
        }

        const tags = Array.isArray(input.tags)
            ? input.tags.map((t) => String(t).trim()).filter(Boolean)
            : []

        const ts = nowIso()
        const demand = {
            id: makeId('dem'),
            project_id: normalizeString(input.project_id, survey?.project_id || '1') || '1',
            survey_id: survey?.id || null,
            app_id: appId,
            github_repo: githubRepo,
            default_branch: defaultBranch,
            title,
            summary,
            responses: normalizedResponses,
            priority,
            tags,
            distinct_id: normalizeString(input.distinct_id, 'anonymous'),
            metadata: input.metadata && typeof input.metadata === 'object' ? { ...input.metadata } : {},
            status: 'pending',
            consumer_agent_id: null,
            consumer_agent_name: null,
            claim_token: null,
            claimed_at: null,
            lease_expires_at: null,
            pr_url: null,
            pr_number: null,
            branch_name: null,
            commit_sha: null,
            resolution_note: null,
            status_history: [
                {
                    status: 'pending',
                    agent_id: null,
                    note: 'Submitted to passive demand repository',
                    at: ts,
                },
            ],
            created_at: ts,
            updated_at: ts,
        }

        demands.set(demand.id, demand)
        return { demand, survey }
    }

    function listDemands({ app_id = '', status = '', consumer_agent_id = '', survey_id = '', project_id = '', limit = 100 } = {}) {
        const targetApp = normalizeString(app_id)
        const targetStatus = normalizeString(status)
        const targetAgent = normalizeString(consumer_agent_id)
        const targetSurvey = normalizeString(survey_id)
        const maxItems = Math.max(1, Math.min(500, Number(limit) || 100))

        return Array.from(demands.values())
            .filter((d) => {
                if (!matchesProject(d, project_id)) return false
                if (targetApp && d.app_id !== targetApp) return false
                if (targetStatus && targetStatus !== 'all' && d.status !== targetStatus) return false
                if (targetAgent && d.consumer_agent_id !== targetAgent) return false
                if (targetSurvey && d.survey_id !== targetSurvey) return false
                return true
            })
            .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
            .slice(0, maxItems)
            .map((d) => sanitizeDemandForRead(d))
    }

    function deleteByProject(projectId) {
        const target = normalizeString(projectId)
        if (!target || target === '1') return { deletedSurveys: 0, deletedDemands: 0 }
        let deletedSurveys = 0
        let deletedDemands = 0
        for (const [id, s] of surveys.entries()) {
            if (String(s.project_id || '1') === target) {
                surveys.delete(id)
                deletedSurveys += 1
            }
        }
        for (const [id, d] of demands.entries()) {
            if (String(d.project_id || '1') === target) {
                demands.delete(id)
                deletedDemands += 1
            }
        }
        return { deletedSurveys, deletedDemands }
    }

    function sanitizeDemandForRead(demand, includeClaimToken = false) {
        if (!demand) return null
        if (includeClaimToken) return { ...demand }
        const { claim_token: _hidden, ...rest } = demand
        return rest
    }

    function getDemand(id, { includeClaimToken = false } = {}) {
        const demand = demands.get(String(id || ''))
        if (!demand) return null
        return sanitizeDemandForRead(demand, includeClaimToken)
    }

    function claimDemand(id, { agent_id, agent_name = '', lease_minutes = 60 } = {}) {
        const demand = demands.get(String(id || ''))
        if (!demand) {
            const err = new Error(`Demand not found: ${id}`)
            err.code = 'NOT_FOUND'
            throw err
        }
        const agentId = normalizeString(agent_id)
        if (!agentId) {
            const err = new Error('agent_id is required to claim a demand')
            err.code = 'BAD_REQUEST'
            throw err
        }

        const nowMs = Date.now()
        if (
            (demand.status === 'claimed' || demand.status === 'in_progress' || demand.status === 'pr_opened') &&
            demand.consumer_agent_id &&
            demand.consumer_agent_id !== agentId &&
            isLeaseActive(demand, nowMs)
        ) {
            const err = new Error(
                `Demand ${demand.id} is already claimed by agent "${demand.consumer_agent_id}" until ${demand.lease_expires_at}`
            )
            err.code = 'CONFLICT'
            throw err
        }

        if (demand.status === 'completed') {
            const err = new Error(`Demand ${demand.id} is already completed`)
            err.code = 'CONFLICT'
            throw err
        }

        const minutes = Math.max(5, Math.min(24 * 60, Number(lease_minutes) || 60))
        const ts = nowIso(new Date(nowMs))
        const leaseExp = new Date(nowMs + minutes * 60_000).toISOString()

        demand.status = 'claimed'
        demand.consumer_agent_id = agentId
        demand.consumer_agent_name = normalizeString(agent_name, agentId)
        demand.claim_token = makeId('clm')
        demand.claimed_at = ts
        demand.lease_expires_at = leaseExp
        demand.updated_at = ts
        demand.status_history = [
            ...(demand.status_history || []),
            {
                status: 'claimed',
                agent_id: agentId,
                note: `Claimed by ${demand.consumer_agent_name} (lease ${minutes}m)`,
                at: ts,
            },
        ]

        return { ...demand }
    }

    function updateDemandStatus(id, payload = {}) {
        const demand = demands.get(String(id || ''))
        if (!demand) {
            const err = new Error(`Demand not found: ${id}`)
            err.code = 'NOT_FOUND'
            throw err
        }

        const nextStatus = normalizeString(payload.status)
        if (!isValidStatus(nextStatus)) {
            const err = new Error(`Invalid status "${nextStatus}". Allowed: ${DEMAND_STATUSES.join(', ')}`)
            err.code = 'BAD_REQUEST'
            throw err
        }

        const agentId = normalizeString(payload.agent_id)
        const claimToken = normalizeString(payload.claim_token)
        if (!agentId) {
            const err = new Error('agent_id is required to update demand status')
            err.code = 'BAD_REQUEST'
            throw err
        }

        if (demand.consumer_agent_id && demand.consumer_agent_id !== agentId && isLeaseActive(demand)) {
            const err = new Error(
                `Forbidden: demand ${demand.id} is owned by agent "${demand.consumer_agent_id}"`
            )
            err.code = 'FORBIDDEN'
            throw err
        }

        if (claimToken && demand.claim_token && claimToken !== demand.claim_token) {
            const err = new Error('Invalid claim_token for this demand')
            err.code = 'FORBIDDEN'
            throw err
        }

        const ts = nowIso()
        demand.status = nextStatus
        demand.consumer_agent_id = demand.consumer_agent_id || agentId
        if (payload.pr_url !== undefined && normalizeString(payload.pr_url)) {
            demand.pr_url = normalizeString(payload.pr_url)
        }
        if (payload.pr_number !== undefined && payload.pr_number !== null && payload.pr_number !== '') {
            demand.pr_number = Number(payload.pr_number)
        }
        if (payload.branch_name !== undefined && normalizeString(payload.branch_name)) {
            demand.branch_name = normalizeString(payload.branch_name)
        }
        if (payload.commit_sha !== undefined && normalizeString(payload.commit_sha)) {
            demand.commit_sha = normalizeString(payload.commit_sha)
        }
        if (payload.note !== undefined) {
            demand.resolution_note = normalizeString(payload.note)
        }
        demand.updated_at = ts
        demand.status_history = [
            ...(demand.status_history || []),
            {
                status: nextStatus,
                agent_id: agentId,
                note: normalizeString(payload.note, `Status updated to ${nextStatus}`),
                ...(demand.pr_url ? { pr_url: demand.pr_url } : {}),
                at: ts,
            },
        ]

        return sanitizeDemandForRead(demand, false)
    }

    function releaseDemand(id, { agent_id, reason = '' } = {}) {
        const demand = demands.get(String(id || ''))
        if (!demand) {
            const err = new Error(`Demand not found: ${id}`)
            err.code = 'NOT_FOUND'
            throw err
        }
        const agentId = normalizeString(agent_id)
        if (demand.consumer_agent_id && demand.consumer_agent_id !== agentId && isLeaseActive(demand)) {
            const err = new Error(
                `Forbidden: demand ${demand.id} is actively claimed by agent "${demand.consumer_agent_id}"`
            )
            err.code = 'FORBIDDEN'
            throw err
        }

        const ts = nowIso()
        demand.status = 'pending'
        demand.consumer_agent_id = null
        demand.consumer_agent_name = null
        demand.claim_token = null
        demand.claimed_at = null
        demand.lease_expires_at = null
        demand.updated_at = ts
        demand.status_history = [
            ...(demand.status_history || []),
            {
                status: 'pending',
                agent_id: agentId || null,
                note: normalizeString(reason, 'Released back to pending queue'),
                at: ts,
            },
        ]

        return sanitizeDemandForRead(demand, false)
    }

    return {
        exportState,
        importState,
        listApps,
        listSurveys,
        getSurvey,
        getActiveSurveys,
        createSurvey,
        updateSurvey,
        deleteSurvey,
        submitResponse,
        listDemands,
        getDemand,
        claimDemand,
        updateDemandStatus,
        releaseDemand,
        deleteByProject,
    }
}
