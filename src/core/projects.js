/**
 * Stateless PostHog-style Multi-Project Management store.
 *
 * Isolates analytics streams (events, sessions, heatmaps, session replays)
 * per `project_id`. Default project `'1'` is protected from deletion for
 * full backwards compatibility with single-project clients.
 */

import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'

function nowIso(now = new Date()) {
    return (now instanceof Date ? now : new Date(now)).toISOString()
}

function sha256Hex(value) {
    return createHash('sha256').update(String(value), 'utf8').digest('hex')
}

function safeHexEqual(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string' || !a || !b || a.length !== b.length) {
        return false
    }
    try {
        return timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'))
    } catch {
        return false
    }
}

function generateProjectToken() {
    return `phc_${randomBytes(12).toString('hex')}`
}

function generateProjectApiKey() {
    const apiKey = `phk_${randomBytes(24).toString('hex')}`
    const apiKeyId = `key_${randomBytes(6).toString('hex')}`
    const apiKeyHash = sha256Hex(apiKey)
    const apiKeyPreview = `${apiKey.slice(0, 10)}...${apiKey.slice(-4)}`
    return {
        apiKey,
        apiKeyId,
        apiKeyHash,
        apiKeyPreview,
        apiKeyCreatedAt: nowIso(),
    }
}

function sanitizeProject(record) {
    if (!record) return null
    const { api_key_hash, ...rest } = record
    return {
        ...rest,
        has_api_key: Boolean(api_key_hash),
    }
}

function slugify(name) {
    return String(name || '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 48) || `proj-${randomUUID().slice(0, 6)}`
}

export function createDefaultProjects(now = new Date()) {
    const ts = nowIso(now)
    return [
        {
            id: '1',
            name: 'CloudNote Production',
            slug: 'cloudnote-prod',
            project_token: 'phc_proj_1',
            app_id: 'analyze-posthog',
            description: '默认生产项目（与历史采集客户端完全兼容）',
            api_key_id: null,
            api_key_hash: null,
            api_key_preview: null,
            api_key_created_at: null,
            created_at: ts,
            updated_at: ts,
        },
    ]
}

export function createProjectStore(initialState = null) {
    /** @type {Map<string, Record<string, any>>} */
    const projects = new Map()

    function seedDefaultsIfEmpty() {
        if (projects.size === 0) {
            for (const p of createDefaultProjects()) {
                projects.set(p.id, p)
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
            projects: Array.from(projects.values()),
        }
    }

    function importState(snapshot) {
        if (!snapshot || typeof snapshot !== 'object' || !Array.isArray(snapshot.projects)) {
            return false
        }
        projects.clear()
        for (const p of snapshot.projects) {
            if (p && p.id) {
                projects.set(String(p.id), { ...p, id: String(p.id) })
            }
        }
        seedDefaultsIfEmpty()
        return true
    }

    function listProjects() {
        return Array.from(projects.values())
            .sort((a, b) => {
                if (a.id === '1') return -1
                if (b.id === '1') return 1
                return String(a.created_at || '').localeCompare(String(b.created_at || ''))
            })
            .map(sanitizeProject)
    }

    function getProject(id) {
        const key = String(id || '1').trim() || '1'
        const record = projects.get(key)
        return record ? sanitizeProject(record) : null
    }

    function ensureProjectExists(id) {
        const key = String(id || '1').trim() || '1'
        let proj = projects.get(key)
        if (!proj) {
            const ts = nowIso()
            proj = {
                id: key,
                name: `Project ${key}`,
                slug: slugify(`project-${key}`),
                project_token: generateProjectToken(),
                app_id: key,
                description: 'Auto-created project bucket',
                api_key_id: null,
                api_key_hash: null,
                api_key_preview: null,
                api_key_created_at: null,
                created_at: ts,
                updated_at: ts,
            }
            projects.set(key, proj)
        }
        return sanitizeProject(proj)
    }

    function createProjectWithKey(input = {}) {
        const name = typeof input.name === 'string' ? input.name.trim() : ''
        if (!name) {
            const err = new Error('Project name is required')
            err.code = 'BAD_REQUEST'
            throw err
        }
        const customId = typeof input.id === 'string' ? input.id.trim() : ''
        const id = customId || `proj_${randomUUID().replace(/-/g, '').slice(0, 10)}`
        if (projects.has(id)) {
            const err = new Error(`Project ID already exists: ${id}`)
            err.code = 'CONFLICT'
            throw err
        }
        const ts = nowIso()
        const keyData = generateProjectApiKey()
        const projectToken =
            typeof input.project_token === 'string' && input.project_token.trim()
                ? input.project_token.trim()
                : generateProjectToken()
        const record = {
            id,
            name,
            slug: typeof input.slug === 'string' && input.slug.trim() ? slugify(input.slug) : slugify(name),
            project_token: projectToken,
            app_id: typeof input.app_id === 'string' && input.app_id.trim() ? input.app_id.trim() : id,
            description: typeof input.description === 'string' ? input.description.trim() : '',
            api_key_id: keyData.apiKeyId,
            api_key_hash: keyData.apiKeyHash,
            api_key_preview: keyData.apiKeyPreview,
            api_key_created_at: keyData.apiKeyCreatedAt,
            created_at: ts,
            updated_at: ts,
        }
        projects.set(id, record)
        return {
            project: sanitizeProject(record),
            api_key: keyData.apiKey,
        }
    }

    function createProject(input = {}) {
        return createProjectWithKey(input).project
    }

    function rotateProjectKey(id) {
        const key = String(id || '').trim()
        const existing = projects.get(key)
        if (!existing) {
            const err = new Error(`Project not found: ${id}`)
            err.code = 'NOT_FOUND'
            throw err
        }
        const keyData = generateProjectApiKey()
        const next = {
            ...existing,
            api_key_id: keyData.apiKeyId,
            api_key_hash: keyData.apiKeyHash,
            api_key_preview: keyData.apiKeyPreview,
            api_key_created_at: keyData.apiKeyCreatedAt,
            updated_at: nowIso(),
        }
        projects.set(key, next)
        return {
            project: sanitizeProject(next),
            api_key: keyData.apiKey,
        }
    }

    function verifyProjectApiKey(rawKey) {
        if (!rawKey || typeof rawKey !== 'string') return null
        const trimmed = rawKey.trim()
        if (!trimmed) return null
        const candidateHash = sha256Hex(trimmed)
        for (const p of projects.values()) {
            if (p.api_key_hash && safeHexEqual(candidateHash, p.api_key_hash)) {
                return sanitizeProject(p)
            }
        }
        return null
    }

    function updateProject(id, patch = {}) {
        const key = String(id || '').trim()
        const existing = projects.get(key)
        if (!existing) {
            const err = new Error(`Project not found: ${id}`)
            err.code = 'NOT_FOUND'
            throw err
        }
        const next = { ...existing }
        if (typeof patch.name === 'string' && patch.name.trim()) next.name = patch.name.trim()
        if (typeof patch.slug === 'string' && patch.slug.trim()) next.slug = slugify(patch.slug)
        if (typeof patch.app_id === 'string') next.app_id = patch.app_id.trim()
        if (typeof patch.description === 'string') next.description = patch.description.trim()
        next.updated_at = nowIso()
        projects.set(key, next)
        return sanitizeProject(next)
    }

    function deleteProject(id) {
        const key = String(id || '').trim()
        if (key === '1') {
            const err = new Error('Default project "1" cannot be deleted')
            err.code = 'BAD_REQUEST'
            throw err
        }
        if (!projects.has(key)) {
            const err = new Error(`Project not found: ${id}`)
            err.code = 'NOT_FOUND'
            throw err
        }
        projects.delete(key)
        return { deleted: true, id: key }
    }

    return {
        exportState,
        importState,
        listProjects,
        getProject,
        ensureProjectExists,
        createProject,
        createProjectWithKey,
        rotateProjectKey,
        verifyProjectApiKey,
        updateProject,
        deleteProject,
    }
}
