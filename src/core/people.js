/**
 * Stateless PostHog-style People (Persons) Store with strict per-project isolation.
 *
 * Upstream PostHog references:
 * - nodejs/src/common/persons/person-property-utils.ts
 * - frontend/src/scenes/persons/
 *
 * Supports:
 * - Per-project Map<projectId, { people: Map, distinctIndex: Map }>
 * - `$identify` / `$create_alias` anonymous-to-identified profile merging
 * - `$set` (overwrite), `$set_once` (write-if-missing, `$initial_*`), `$unset`
 * - Manual profile creation, property editing, deletion, GCS JSON export/import
 */

import { isDistinctIdIllegal, uuidFromDistinctId } from './validation.js'

const IGNORED_INTERNAL_PROPS = new Set([
    '$set',
    '$set_once',
    '$unset',
    '$heatmap_data',
    '$snapshot_data',
    '$elements',
    '$elements_chain',
    '$anon_distinct_id',
    '$from_workflow_id',
])

const IDENTIFY_TRAIT_KEYS = ['email', 'name', 'plan', 'role', 'company', 'avatar_url', 'phone']

function nowIso(now = new Date()) {
    return (now instanceof Date ? now : new Date(now)).toISOString()
}

function normalizeProjectId(projectId) {
    return String(projectId || '1').trim() || '1'
}

function isPlainObject(val) {
    return Boolean(val) && typeof val === 'object' && !Array.isArray(val)
}

function isSyntheticAnonId(distinctId) {
    const id = String(distinctId || '')
    return id.startsWith('anon_') || id.startsWith('$') || id.startsWith('ph_anon_')
}

function derivePersonDisplay(person) {
    const props = person.properties || {}
    const email = typeof props.email === 'string' && props.email.trim() ? props.email.trim() : null
    const propName = typeof props.name === 'string' && props.name.trim() ? props.name.trim() : null
    const name = propName || email || person.primary_distinct_id
    return { name, email }
}

function serializePerson(person) {
    const { name, email } = derivePersonDisplay(person)
    return {
        id: person.id,
        project_id: person.project_id,
        primary_distinct_id: person.primary_distinct_id,
        distinct_ids: [...(person.distinct_ids || [person.primary_distinct_id])],
        name,
        email,
        is_identified: Boolean(person.is_identified),
        properties: { ...(person.properties || {}) },
        event_count: Number(person.event_count || 0),
        session_ids: [...(person.session_ids || [])],
        session_count: Array.isArray(person.session_ids) ? person.session_ids.length : 0,
        first_seen_at: person.first_seen_at,
        last_seen_at: person.last_seen_at,
        last_event_name: person.last_event_name || null,
        created_at: person.created_at,
        updated_at: person.updated_at,
    }
}

export function createPeopleStore(initialState = null) {
    /** @type {Map<string, { people: Map<string, Record<string, any>>, distinctIndex: Map<string, string> }>} */
    const buckets = new Map()

    function getBucket(projectId, create = true) {
        const key = normalizeProjectId(projectId)
        let bucket = buckets.get(key)
        if (!bucket && create) {
            bucket = { people: new Map(), distinctIndex: new Map() }
            buckets.set(key, bucket)
        }
        return bucket || null
    }

    function computePersonUuid(projectId, distinctId) {
        const scope = normalizeProjectId(projectId) !== '1' ? normalizeProjectId(projectId) : 1
        return uuidFromDistinctId(scope, distinctId)
    }

    function getOrCreatePerson(bucket, projectId, distinctId, ts) {
        const existingId = bucket.distinctIndex.get(distinctId)
        if (existingId && bucket.people.has(existingId)) {
            return bucket.people.get(existingId)
        }
        const id = computePersonUuid(projectId, distinctId)
        const person = {
            id,
            project_id: normalizeProjectId(projectId),
            primary_distinct_id: distinctId,
            distinct_ids: [distinctId],
            is_identified: false,
            properties: {},
            event_count: 0,
            session_ids: [],
            first_seen_at: ts,
            last_seen_at: ts,
            last_event_name: null,
            created_at: ts,
            updated_at: ts,
        }
        bucket.people.set(id, person)
        bucket.distinctIndex.set(distinctId, id)
        return person
    }

    function applyProperties(person, { setObj, setOnceObj, unsetVal } = {}) {
        if (!isPlainObject(person.properties)) {
            person.properties = {}
        }

        if (isPlainObject(setOnceObj)) {
            for (const [k, v] of Object.entries(setOnceObj)) {
                if (IGNORED_INTERNAL_PROPS.has(k) || v === undefined || v === null) continue
                if (!(k in person.properties)) {
                    person.properties[k] = v
                }
            }
        }

        if (isPlainObject(setObj)) {
            for (const [k, v] of Object.entries(setObj)) {
                if (IGNORED_INTERNAL_PROPS.has(k) || v === undefined) continue
                if (v === null) {
                    delete person.properties[k]
                } else {
                    person.properties[k] = v
                }
            }
        }

        if (Array.isArray(unsetVal)) {
            for (const k of unsetVal) {
                if (typeof k === 'string') delete person.properties[k]
            }
        } else if (isPlainObject(unsetVal)) {
            for (const k of Object.keys(unsetVal)) {
                delete person.properties[k]
            }
        }
    }

    function mergePersonIntoTarget(bucket, target, source) {
        if (!source || !target || source.id === target.id) return target

        // Union distinct_ids and repoint index
        const mergedIds = new Set([...(target.distinct_ids || []), ...(source.distinct_ids || [])])
        target.distinct_ids = Array.from(mergedIds)
        for (const did of source.distinct_ids || []) {
            bucket.distinctIndex.set(did, target.id)
        }

        // Preserve earliest first_seen_at and latest last_seen_at
        if (source.first_seen_at && (!target.first_seen_at || source.first_seen_at < target.first_seen_at)) {
            target.first_seen_at = source.first_seen_at
        }
        if (source.last_seen_at && (!target.last_seen_at || source.last_seen_at > target.last_seen_at)) {
            target.last_seen_at = source.last_seen_at
            target.last_event_name = source.last_event_name || target.last_event_name
        }

        // Preserve properties from source when missing on target (especially $initial_*)
        const srcProps = isPlainObject(source.properties) ? source.properties : {}
        const tgtProps = isPlainObject(target.properties) ? target.properties : {}
        for (const [k, v] of Object.entries(srcProps)) {
            if (!(k in tgtProps)) {
                tgtProps[k] = v
            }
        }
        target.properties = tgtProps

        target.event_count = Number(target.event_count || 0) + Number(source.event_count || 0)
        target.session_ids = Array.from(new Set([...(target.session_ids || []), ...(source.session_ids || [])]))
        target.is_identified = Boolean(target.is_identified || source.is_identified)
        bucket.people.delete(source.id)
        return target
    }

    function ingestEvent(projectId, processedEvent, rawEvent = {}) {
        if (!processedEvent || processedEvent.person_mode === 'propertyless') return null
        const distinctId = String(processedEvent.distinct_id || '').trim()
        if (!distinctId || isDistinctIdIllegal(distinctId)) return null

        const pid = normalizeProjectId(projectId)
        const bucket = getBucket(pid, true)
        const ts = processedEvent.timestamp || nowIso()
        const person = getOrCreatePerson(bucket, pid, distinctId, ts)

        // Check anonymous -> identified alias merge
        const anonCandidate =
            rawEvent?.properties?.$anon_distinct_id ||
            processedEvent?.properties?.$anon_distinct_id ||
            (processedEvent.event === '$create_alias' ? rawEvent?.properties?.alias : null)
        if (
            (processedEvent.event === '$identify' || processedEvent.event === '$create_alias' || anonCandidate) &&
            typeof anonCandidate === 'string' &&
            anonCandidate.trim() &&
            anonCandidate.trim() !== distinctId &&
            !isDistinctIdIllegal(anonCandidate.trim())
        ) {
            const anonId = anonCandidate.trim()
            const anonPersonId = bucket.distinctIndex.get(anonId)
            if (anonPersonId && anonPersonId !== person.id && bucket.people.has(anonPersonId)) {
                const anonPerson = bucket.people.get(anonPersonId)
                mergePersonIntoTarget(bucket, person, anonPerson)
            } else if (!person.distinct_ids.includes(anonId)) {
                person.distinct_ids.push(anonId)
                bucket.distinctIndex.set(anonId, person.id)
            }
        }

        const props = processedEvent.properties || {}
        const setOnceObj = {
            ...(isPlainObject(rawEvent?.$set_once) ? rawEvent.$set_once : {}),
            ...(isPlainObject(props.$set_once) ? props.$set_once : {}),
        }
        const setObj = {
            ...(isPlainObject(processedEvent.person_properties) ? processedEvent.person_properties : {}),
            ...(isPlainObject(rawEvent?.$set) ? rawEvent.$set : {}),
            ...(isPlainObject(props.$set) ? props.$set : {}),
        }
        if (processedEvent.event === '$identify') {
            for (const key of IDENTIFY_TRAIT_KEYS) {
                if (props[key] !== undefined && !(key in setObj)) {
                    setObj[key] = props[key]
                }
            }
        }
        const unsetVal = rawEvent?.$unset ?? props.$unset

        applyProperties(person, { setObj, setOnceObj, unsetVal })

        person.is_identified = Boolean(
            person.is_identified ||
                processedEvent.event === '$identify' ||
                person.properties.email ||
                (!isSyntheticAnonId(distinctId) && Boolean(person.properties.name))
        )
        person.event_count = Number(person.event_count || 0) + 1
        if (typeof props.$session_id === 'string' && props.$session_id.trim()) {
            const sid = props.$session_id.trim()
            if (!person.session_ids.includes(sid)) {
                person.session_ids.push(sid)
                if (person.session_ids.length > 200) {
                    person.session_ids = person.session_ids.slice(-200)
                }
            }
        }
        if (!person.first_seen_at || ts < person.first_seen_at) {
            person.first_seen_at = ts
        }
        if (!person.last_seen_at || ts >= person.last_seen_at) {
            person.last_seen_at = ts
            person.last_event_name = processedEvent.event || person.last_event_name
        }
        person.updated_at = nowIso()

        return serializePerson(person)
    }

    function listPeople(projectId, { search = '', filter = 'all', limit = 100, offset = 0 } = {}) {
        const bucket = getBucket(projectId, false)
        if (!bucket) {
            return {
                summary: { total: 0, identified: 0, anonymous: 0 },
                people: [],
            }
        }
        const all = Array.from(bucket.people.values()).map(serializePerson)
        const identified = all.filter((p) => p.is_identified).length
        const anonymous = all.length - identified

        const q = String(search || '').trim().toLowerCase()
        const normFilter = String(filter || 'all').toLowerCase()

        const filtered = all
            .filter((p) => {
                if (normFilter === 'identified' && !p.is_identified) return false
                if (normFilter === 'anonymous' && p.is_identified) return false
                if (!q) return true
                const hay = [
                    p.id,
                    p.name,
                    p.email || '',
                    p.primary_distinct_id,
                    ...(p.distinct_ids || []),
                    String(p.properties?.company || ''),
                    String(p.properties?.plan || ''),
                ]
                    .join(' ')
                    .toLowerCase()
                return hay.includes(q)
            })
            .sort((a, b) => String(b.last_seen_at || '').localeCompare(String(a.last_seen_at || '')))

        const safeOffset = Math.max(0, Number(offset) || 0)
        const safeLimit = Math.max(1, Math.min(500, Number(limit) || 100))

        return {
            summary: {
                total: all.length,
                identified,
                anonymous,
                filtered: filtered.length,
            },
            people: filtered.slice(safeOffset, safeOffset + safeLimit),
        }
    }

    function getPerson(projectId, idOrDistinctId) {
        const bucket = getBucket(projectId, false)
        if (!bucket) return null
        const raw = String(idOrDistinctId || '').trim()
        if (!raw) return null
        if (bucket.people.has(raw)) {
            return serializePerson(bucket.people.get(raw))
        }
        const indexedId = bucket.distinctIndex.get(raw)
        if (indexedId && bucket.people.has(indexedId)) {
            return serializePerson(bucket.people.get(indexedId))
        }
        return null
    }

    function countPeople(projectId) {
        const bucket = getBucket(projectId, false)
        return bucket ? bucket.people.size : 0
    }

    function upsertPerson(projectId, { distinct_id, properties = {}, is_identified = true } = {}) {
        const distinctId = String(distinct_id || '').trim()
        if (!distinctId || isDistinctIdIllegal(distinctId)) {
            const err = new Error('A valid distinct_id is required')
            err.code = 'BAD_REQUEST'
            throw err
        }
        const pid = normalizeProjectId(projectId)
        const bucket = getBucket(pid, true)
        const ts = nowIso()
        const person = getOrCreatePerson(bucket, pid, distinctId, ts)
        if (isPlainObject(properties)) {
            applyProperties(person, { setObj: properties })
        }
        if (typeof is_identified === 'boolean') {
            person.is_identified = Boolean(person.is_identified || is_identified)
        }
        person.updated_at = ts
        return serializePerson(person)
    }

    function updatePersonProperties(projectId, idOrDistinctId, { set = {}, unset = [], name, email, is_identified } = {}) {
        const bucket = getBucket(projectId, false)
        if (!bucket) {
            const err = new Error(`Person not found: ${idOrDistinctId}`)
            err.code = 'NOT_FOUND'
            throw err
        }
        const raw = String(idOrDistinctId || '').trim()
        const resolvedId = bucket.people.has(raw) ? raw : bucket.distinctIndex.get(raw)
        const person = resolvedId ? bucket.people.get(resolvedId) : null
        if (!person) {
            const err = new Error(`Person not found: ${idOrDistinctId}`)
            err.code = 'NOT_FOUND'
            throw err
        }

        const setObj = isPlainObject(set) ? { ...set } : {}
        if (name !== undefined) setObj.name = name
        if (email !== undefined) setObj.email = email
        applyProperties(person, { setObj, unsetVal: unset })
        if (typeof is_identified === 'boolean') {
            person.is_identified = is_identified
        } else if (person.properties.email) {
            person.is_identified = true
        }
        person.updated_at = nowIso()
        return serializePerson(person)
    }

    function deletePerson(projectId, idOrDistinctId) {
        const bucket = getBucket(projectId, false)
        if (!bucket) {
            const err = new Error(`Person not found: ${idOrDistinctId}`)
            err.code = 'NOT_FOUND'
            throw err
        }
        const raw = String(idOrDistinctId || '').trim()
        const resolvedId = bucket.people.has(raw) ? raw : bucket.distinctIndex.get(raw)
        const person = resolvedId ? bucket.people.get(resolvedId) : null
        if (!person) {
            const err = new Error(`Person not found: ${idOrDistinctId}`)
            err.code = 'NOT_FOUND'
            throw err
        }
        for (const did of person.distinct_ids || []) {
            if (bucket.distinctIndex.get(did) === person.id) {
                bucket.distinctIndex.delete(did)
            }
        }
        bucket.people.delete(person.id)
        return { deleted: true, id: person.id }
    }

    function resetProject(projectId) {
        const key = normalizeProjectId(projectId)
        buckets.delete(key)
    }

    function exportState() {
        const projects = {}
        for (const [pid, bucket] of buckets.entries()) {
            projects[pid] = Array.from(bucket.people.values()).map(serializePerson)
        }
        return {
            version: 1,
            exported_at: nowIso(),
            projects,
        }
    }

    function importState(snapshot) {
        if (!snapshot || typeof snapshot !== 'object' || !isPlainObject(snapshot.projects)) {
            return false
        }
        buckets.clear()
        for (const [pid, list] of Object.entries(snapshot.projects)) {
            if (!Array.isArray(list)) continue
            const bucket = getBucket(pid, true)
            for (const p of list) {
                if (!p || !p.id || !p.primary_distinct_id) continue
                const person = {
                    ...p,
                    project_id: normalizeProjectId(pid),
                    distinct_ids: Array.isArray(p.distinct_ids) && p.distinct_ids.length > 0
                        ? [...p.distinct_ids]
                        : [p.primary_distinct_id],
                    properties: isPlainObject(p.properties) ? { ...p.properties } : {},
                    session_ids: Array.isArray(p.session_ids) ? [...p.session_ids] : [],
                }
                bucket.people.set(person.id, person)
                for (const did of person.distinct_ids) {
                    bucket.distinctIndex.set(String(did), person.id)
                }
            }
        }
        return true
    }

    if (initialState && typeof initialState === 'object') {
        importState(initialState)
    }

    return {
        ingestEvent,
        listPeople,
        getPerson,
        countPeople,
        upsertPerson,
        updatePersonProperties,
        deletePerson,
        resetProject,
        exportState,
        importState,
    }
}
