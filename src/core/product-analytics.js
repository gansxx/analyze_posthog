/**
 * Stateless PostHog Product Analytics engine.
 *
 * Upstream PostHog references:
 * - products/product_analytics/
 * - Insights: Trends, Funnels, Retention, Lifecycle, Stickiness, User Paths
 */

function round1(n) {
    return Math.round(n * 10) / 10
}

function chooseBucketStepMs(minMs, maxMs, desiredMaxBuckets = 24) {
    const span = Math.max(0, maxMs - minMs)
    if (span <= 10 * 60 * 1000) return 60 * 1000 // 1m
    if (span <= 2 * 3600 * 1000) return 5 * 60 * 1000 // 5m
    if (span <= 48 * 3600 * 1000) return 3600 * 1000 // 1h
    const dayMs = 24 * 3600 * 1000
    if (span / dayMs <= desiredMaxBuckets) return dayMs
    return Math.ceil(span / desiredMaxBuckets / dayMs) * dayMs
}

function formatBucketLabel(ms, stepMs) {
    const d = new Date(ms)
    const mm = String(d.getMonth() + 1).padStart(2, '0')
    const dd = String(d.getDate()).padStart(2, '0')
    const hh = String(d.getHours()).padStart(2, '0')
    const min = String(d.getMinutes()).padStart(2, '0')
    if (stepMs >= 24 * 3600 * 1000) return `${mm}-${dd}`
    return `${hh}:${min}`
}

function eventPathname(evt) {
    if (evt?.properties?.$pathname) return String(evt.properties.$pathname)
    const url = evt?.properties?.$current_url
    if (typeof url === 'string' && url) {
        try {
            return new URL(url).pathname || '/'
        } catch {
            return url.startsWith('/') ? url.split('?')[0] : '/'
        }
    }
    return '/'
}

function getPropertyValue(evt, key, sessionChannelMap) {
    if (!key || key === 'NONE') return ''
    if (key === '$channel_type') {
        const sid = evt?.properties?.$session_id
        return String(
            evt?.properties?.$channel_type ||
                (sid && sessionChannelMap.get(sid)) ||
                'Unknown'
        )
    }
    if (key === '$pathname') return eventPathname(evt)
    const val = evt?.properties?.[key] ?? evt?.person_properties?.[key]
    return val === undefined || val === null || val === '' ? '(none)' : String(val)
}

function computeTrends(events, sessionChannelMap, trendsQuery = {}) {
    const defaultSeries = [
        { id: 's1', event: '$pageview', math: 'total', label: '$pageview (Total)' },
        { id: 's2', event: '$autocapture', math: 'total', label: '$autocapture (Total)' },
        { id: 's3', event: 'signup_completed', math: 'dau', label: 'signup_completed (Unique)' },
    ]
    const series = Array.isArray(trendsQuery.series) && trendsQuery.series.length > 0
        ? trendsQuery.series.map((s, idx) => ({
              id: s.id || `s${idx + 1}`,
              event: String(s.event || 'ALL'),
              math: ['total', 'dau', 'avg_per_user'].includes(s.math) ? s.math : 'total',
              label: s.label || `${s.event || 'ALL'} (${s.math || 'total'})`,
          }))
        : defaultSeries

    const breakdownBy = trendsQuery.breakdownBy && trendsQuery.breakdownBy !== 'NONE'
        ? String(trendsQuery.breakdownBy)
        : ''

    const timestamps = events
        .map((e) => Date.parse(e.timestamp))
        .filter((t) => Number.isFinite(t))

    if (timestamps.length === 0) {
        return {
            series,
            breakdownBy,
            stepMs: 60_000,
            buckets: [],
            seriesSummary: series.map((s) => ({ ...s, value: 0, totalEvents: 0, uniqueUsers: 0 })),
            breakdownRows: [],
        }
    }

    const minMs = Math.min(...timestamps)
    const maxMs = Math.max(...timestamps)
    const stepMs = chooseBucketStepMs(minMs, maxMs, 24)
    const startBucket = Math.floor(minMs / stepMs) * stepMs
    const endBucket = Math.floor(maxMs / stepMs) * stepMs

    /** @type {Map<number, Record<string, any>>} */
    const bucketMap = new Map()
    for (let b = startBucket; b <= endBucket; b += stepMs) {
        bucketMap.set(b, {
            label: formatBucketLabel(b, stepMs),
            bucketIso: new Date(b).toISOString(),
            _sets: new Map(),
            _counts: new Map(),
        })
        if (bucketMap.size >= 36) break
    }

    const seriesTotals = new Map()
    const seriesUsers = new Map()
    for (const s of series) {
        seriesTotals.set(s.id, 0)
        seriesUsers.set(s.id, new Set())
    }

    /** @type {Map<string, { value: string, count: number, users: Set<string> }>} */
    const breakdownMap = new Map()

    for (const evt of events) {
        const ts = Date.parse(evt.timestamp)
        if (!Number.isFinite(ts)) continue
        const b = Math.floor(ts / stepMs) * stepMs
        if (!bucketMap.has(b)) continue
        const entry = bucketMap.get(b)
        const uid = String(evt.distinct_id || '')

        for (const s of series) {
            if (s.event !== 'ALL' && evt.event !== s.event) continue
            entry._counts.set(s.id, (entry._counts.get(s.id) || 0) + 1)
            if (!entry._sets.has(s.id)) entry._sets.set(s.id, new Set())
            if (uid) {
                entry._sets.get(s.id).add(uid)
                seriesUsers.get(s.id).add(uid)
            }
            seriesTotals.set(s.id, (seriesTotals.get(s.id) || 0) + 1)
        }

        if (breakdownBy) {
            const primaryEvent = series[0]?.event || 'ALL'
            if (primaryEvent === 'ALL' || evt.event === primaryEvent) {
                const bv = getPropertyValue(evt, breakdownBy, sessionChannelMap)
                if (!breakdownMap.has(bv)) {
                    breakdownMap.set(bv, { value: bv, count: 0, users: new Set() })
                }
                const row = breakdownMap.get(bv)
                row.count += 1
                if (uid) row.users.add(uid)
            }
        }
    }

    const buckets = Array.from(bucketMap.entries())
        .sort((a, b) => a[0] - b[0])
        .map(([, b]) => {
            const out = { label: b.label, bucketIso: b.bucketIso }
            for (const s of series) {
                const cnt = b._counts.get(s.id) || 0
                const uniq = b._sets.get(s.id)?.size || 0
                if (s.math === 'dau') out[s.id] = uniq
                else if (s.math === 'avg_per_user') out[s.id] = uniq > 0 ? round1(cnt / uniq) : 0
                else out[s.id] = cnt
            }
            return out
        })

    const seriesSummary = series.map((s) => {
        const totalEvents = seriesTotals.get(s.id) || 0
        const uniqueUsers = seriesUsers.get(s.id)?.size || 0
        const value =
            s.math === 'dau'
                ? uniqueUsers
                : s.math === 'avg_per_user'
                  ? uniqueUsers > 0
                      ? round1(totalEvents / uniqueUsers)
                      : 0
                  : totalEvents
        return { ...s, value, totalEvents, uniqueUsers }
    })

    const totalBreakdown = Array.from(breakdownMap.values()).reduce((sum, r) => sum + r.count, 0)
    const breakdownRows = Array.from(breakdownMap.values())
        .map((r) => ({
            value: r.value,
            count: r.count,
            uniqueUsers: r.users.size,
            sharePct: totalBreakdown > 0 ? round1((r.count / totalBreakdown) * 100) : 0,
        }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 12)

    return { series, breakdownBy, stepMs, buckets, seriesSummary, breakdownRows }
}

function stepMatchesEvent(step, evt) {
    if (!step || !evt) return false
    if (step.event && step.event !== 'ALL' && evt.event !== step.event) return false
    if (step.pathname && String(step.pathname).trim()) {
        const allowed = String(step.pathname)
            .split(',')
            .map((p) => p.trim())
            .filter(Boolean)
        if (allowed.length > 0 && !allowed.includes(eventPathname(evt))) {
            return false
        }
    }
    return true
}

function computeFunnels(events, funnelsQuery = {}) {
    const defaultSteps = [
        { event: '$pageview', pathname: '/', label: '访问首页 (/)' },
        { event: '$pageview', pathname: '/pricing,/signup', label: '定价或注册页 (/pricing, /signup)' },
        { event: 'signup_completed', pathname: '', label: '完成注册 (signup_completed)' },
    ]
    const steps = Array.isArray(funnelsQuery.steps) && funnelsQuery.steps.length >= 2
        ? funnelsQuery.steps.slice(0, 6).map((s, idx) => ({
              event: String(s.event || '$pageview'),
              pathname: s.pathname ? String(s.pathname).trim() : '',
              label:
                  s.label ||
                  `${s.event || '$pageview'}${s.pathname ? ` (${s.pathname})` : ''}` ||
                  `Step ${idx + 1}`,
          }))
        : defaultSteps

    /** @type {Map<string, Array<Record<string, any>>>} */
    const byUser = new Map()
    for (const evt of events) {
        const uid = evt?.distinct_id
        if (!uid) continue
        if (!byUser.has(uid)) byUser.set(uid, [])
        byUser.get(uid).push(evt)
    }
    for (const list of byUser.values()) {
        list.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp))
    }

    const reachedCounts = steps.map(() => 0)
    const stepDurations = steps.map(() => [])

    for (const userEvents of byUser.values()) {
        let lastTs = -Infinity
        let lastStepIdx = -1
        for (let stepIdx = 0; stepIdx < steps.length; stepIdx += 1) {
            const match = userEvents.find((evt) => {
                const ts = Date.parse(evt.timestamp)
                return Number.isFinite(ts) && ts >= lastTs && stepMatchesEvent(steps[stepIdx], evt)
            })
            if (!match) break
            const matchTs = Date.parse(match.timestamp)
            reachedCounts[stepIdx] += 1
            if (lastStepIdx >= 0 && matchTs >= lastTs) {
                stepDurations[stepIdx].push((matchTs - lastTs) / 1000)
            }
            lastTs = matchTs
            lastStepIdx = stepIdx
        }
    }

    const firstCount = reachedCounts[0] || 0
    const results = steps.map((step, idx) => {
        const users = reachedCounts[idx]
        const prevUsers = idx === 0 ? users : reachedCounts[idx - 1]
        const dropoffUsers = idx === 0 ? 0 : Math.max(0, prevUsers - users)
        const durations = stepDurations[idx]
        const avgTimeToConvertSec =
            durations.length > 0
                ? round1(durations.reduce((a, b) => a + b, 0) / durations.length)
                : null
        return {
            step: idx + 1,
            event: step.event,
            pathname: step.pathname,
            label: step.label,
            users,
            dropoffUsers,
            conversionFromStartPct: firstCount > 0 ? round1((users / firstCount) * 100) : 0,
            conversionFromPrevPct: prevUsers > 0 ? round1((users / prevUsers) * 100) : 0,
            dropoffPct: prevUsers > 0 ? round1((dropoffUsers / prevUsers) * 100) : 0,
            avgTimeToConvertSec,
        }
    })

    return {
        steps: results,
        overallConversionPct:
            firstCount > 0 ? round1((reachedCounts[reachedCounts.length - 1] / firstCount) * 100) : 0,
    }
}

function computeRetention(events, retentionQuery = {}) {
    const numPeriods = Math.max(3, Math.min(8, Number(retentionQuery.periods) || 6))
    const targetEvent = retentionQuery.targetEvent && retentionQuery.targetEvent !== 'ALL'
        ? String(retentionQuery.targetEvent)
        : ''

    const timestamps = events
        .map((e) => Date.parse(e.timestamp))
        .filter((t) => Number.isFinite(t))
    if (timestamps.length === 0) {
        return { periodUnit: '1m', periodCount: numPeriods, cohorts: [], averageRetention: [] }
    }

    const minMs = Math.min(...timestamps)
    const maxMs = Math.max(...timestamps)
    const span = Math.max(0, maxMs - minMs)
    let periodMs = 60 * 1000
    let periodUnit = '1m'
    if (span > 48 * 3600 * 1000) {
        periodMs = 24 * 3600 * 1000
        periodUnit = '1d'
    } else if (span > 3 * 3600 * 1000) {
        periodMs = 3600 * 1000
        periodUnit = '1h'
    } else if (span > 20 * 60 * 1000) {
        periodMs = 10 * 60 * 1000
        periodUnit = '10m'
    } else if (span > 5 * 60 * 1000) {
        periodMs = 5 * 60 * 1000
        periodUnit = '5m'
    }

    /** @type {Map<string, Set<number>>} */
    const userBuckets = new Map()
    /** @type {Map<string, number>} */
    const userCohort = new Map()

    for (const evt of events) {
        const uid = evt?.distinct_id
        if (!uid) continue
        if (targetEvent && evt.event !== targetEvent) continue
        const ts = Date.parse(evt.timestamp)
        if (!Number.isFinite(ts)) continue
        const b = Math.floor(ts / periodMs) * periodMs
        if (!userBuckets.has(uid)) userBuckets.set(uid, new Set())
        userBuckets.get(uid).add(b)
        if (!userCohort.has(uid) || b < userCohort.get(uid)) {
            userCohort.set(uid, b)
        }
    }

    /** @type {Map<number, string[]>} */
    const cohortsMap = new Map()
    for (const [uid, cohortStart] of userCohort.entries()) {
        if (!cohortsMap.has(cohortStart)) cohortsMap.set(cohortStart, [])
        cohortsMap.get(cohortStart).push(uid)
    }

    const sortedCohortStarts = Array.from(cohortsMap.keys()).sort((a, b) => a - b).slice(-6)
    const cohorts = sortedCohortStarts.map((cohortStart) => {
        const users = cohortsMap.get(cohortStart) || []
        const size = users.length
        const periods = []
        for (let p = 0; p < numPeriods; p += 1) {
            const targetBucket = cohortStart + p * periodMs
            const count = users.filter((uid) => userBuckets.get(uid)?.has(targetBucket)).length
            periods.push({
                period: p,
                label: `P${p}`,
                count,
                pct: size > 0 ? round1((count / size) * 100) : 0,
            })
        }
        return {
            cohortStartIso: new Date(cohortStart).toISOString(),
            label: formatBucketLabel(cohortStart, periodMs),
            size,
            periods,
        }
    })

    const averageRetention = []
    for (let p = 0; p < numPeriods; p += 1) {
        const totalSize = cohorts.reduce((sum, c) => sum + c.size, 0)
        const totalRetained = cohorts.reduce((sum, c) => sum + (c.periods[p]?.count || 0), 0)
        averageRetention.push({
            period: p,
            label: `P${p}`,
            pct: totalSize > 0 ? round1((totalRetained / totalSize) * 100) : 0,
        })
    }

    return { periodUnit, periodCount: numPeriods, cohorts, averageRetention }
}

function computeLifecycleAndStickiness(events) {
    const timestamps = events
        .map((e) => Date.parse(e.timestamp))
        .filter((t) => Number.isFinite(t))
    if (timestamps.length === 0) {
        return { lifecycle: [], stickiness: [] }
    }

    const minMs = Math.min(...timestamps)
    const maxMs = Math.max(...timestamps)
    const stepMs = chooseBucketStepMs(minMs, maxMs, 16)
    const startBucket = Math.floor(minMs / stepMs) * stepMs
    const endBucket = Math.floor(maxMs / stepMs) * stepMs

    const bucketKeys = []
    for (let b = startBucket; b <= endBucket; b += stepMs) {
        bucketKeys.push(b)
        if (bucketKeys.length >= 20) break
    }

    /** @type {Map<number, Set<string>>} */
    const activeByBucket = new Map(bucketKeys.map((b) => [b, new Set()]))
    /** @type {Map<string, Set<number>>} */
    const bucketsByUser = new Map()

    for (const evt of events) {
        const uid = evt?.distinct_id
        const ts = Date.parse(evt.timestamp)
        if (!uid || !Number.isFinite(ts)) continue
        const b = Math.floor(ts / stepMs) * stepMs
        if (!activeByBucket.has(b)) continue
        activeByBucket.get(b).add(uid)
        if (!bucketsByUser.has(uid)) bucketsByUser.set(uid, new Set())
        bucketsByUser.get(uid).add(b)
    }

    const everSeen = new Set()
    let prevActive = new Set()
    const lifecycle = bucketKeys.map((b) => {
        const curr = activeByBucket.get(b) || new Set()
        let newCount = 0
        let returningCount = 0
        let resurrectingCount = 0
        let dormantCount = 0

        for (const uid of curr) {
            if (!everSeen.has(uid)) newCount += 1
            else if (prevActive.has(uid)) returningCount += 1
            else resurrectingCount += 1
        }
        for (const uid of prevActive) {
            if (!curr.has(uid)) dormantCount += 1
        }
        for (const uid of curr) everSeen.add(uid)
        prevActive = curr

        return {
            label: formatBucketLabel(b, stepMs),
            bucketIso: new Date(b).toISOString(),
            new: newCount,
            returning: returningCount,
            resurrecting: resurrectingCount,
            dormantCount,
            dormant: -dormantCount,
        }
    })

    // Stickiness distribution
    const freqMap = new Map()
    for (const bset of bucketsByUser.values()) {
        const n = Math.min(5, bset.size)
        freqMap.set(n, (freqMap.get(n) || 0) + 1)
    }
    const totalUsers = Math.max(1, bucketsByUser.size)
    const stickiness = [1, 2, 3, 4, 5]
        .filter((n) => freqMap.has(n) || n <= 3)
        .map((n) => {
            const users = freqMap.get(n) || 0
            return {
                bucket: n === 5 ? '5+ 个周期' : `${n} 个周期`,
                intervals: n,
                users,
                sharePct: bucketsByUser.size > 0 ? round1((users / totalUsers) * 100) : 0,
            }
        })

    return { lifecycle, stickiness }
}

function computeUserPaths(events, maxDepth = 4) {
    /** @type {Map<string, Array<Record<string, any>>>} */
    const groups = new Map()
    for (const evt of events) {
        if (!evt) continue
        if (evt.event === '$web_vitals' || evt.event === '$identify') continue
        const key = String(evt?.properties?.$session_id || evt.distinct_id || 'unknown')
        if (!groups.has(key)) groups.set(key, [])
        groups.get(key).push(evt)
    }

    /** @type {Map<string, { stepIndex: number, source: string, target: string, count: number }>} */
    const edgeMap = new Map()
    /** @type {Map<string, { sequence: string[], count: number, converted: number }>} */
    const seqMap = new Map()

    for (const list of groups.values()) {
        list.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp))
        const tokens = []
        let converted = false
        for (const evt of list) {
            if (evt.event === 'signup_completed') converted = true
            const token = evt.event === '$pageview' ? eventPathname(evt) : evt.event
            if (tokens[tokens.length - 1] !== token) {
                tokens.push(token)
            }
            if (tokens.length >= maxDepth) break
        }
        if (tokens.length === 0) continue

        for (let i = 0; i < tokens.length - 1; i += 1) {
            const key = `${i}:${tokens[i]}->${tokens[i + 1]}`
            if (!edgeMap.has(key)) {
                edgeMap.set(key, { stepIndex: i + 1, source: tokens[i], target: tokens[i + 1], count: 0 })
            }
            edgeMap.get(key).count += 1
        }

        const seqKey = tokens.join(' → ')
        if (!seqMap.has(seqKey)) {
            seqMap.set(seqKey, { sequence: tokens, count: 0, converted: 0 })
        }
        const seqEntry = seqMap.get(seqKey)
        seqEntry.count += 1
        if (converted) seqEntry.converted += 1
    }

    const totalEdges = Array.from(edgeMap.values()).reduce((sum, e) => sum + e.count, 0)
    const transitions = Array.from(edgeMap.values())
        .map((e) => ({
            ...e,
            sharePct: totalEdges > 0 ? round1((e.count / totalEdges) * 100) : 0,
        }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 16)

    const topSequences = Array.from(seqMap.values())
        .sort((a, b) => b.count - a.count)
        .slice(0, 10)

    return { transitions, topSequences }
}

/**
 * Computes the complete PostHog Product Analytics suite for a single project.
 *
 * @param {{ events?: Array<Record<string, any>>, sessions?: Array<Record<string, any>>, people?: Array<Record<string, any>> }} data
 * @param {Record<string, any>} [query]
 */
export function computeProductAnalytics({ events = [], sessions = [], people = [] } = {}, query = {}) {
    const sessionChannelMap = new Map()
    for (const s of sessions || []) {
        if (s?.session_id) {
            sessionChannelMap.set(s.session_id, s.$channel_type || 'Unknown')
        }
    }

    const eventFreq = new Map()
    for (const evt of events || []) {
        if (!evt?.event) continue
        eventFreq.set(evt.event, (eventFreq.get(evt.event) || 0) + 1)
    }
    const availableEvents = Array.from(eventFreq.entries())
        .sort((a, b) => b[1] - a[1])
        .map(([event, count]) => ({ event, count }))

    const availableProperties = [
        '$channel_type',
        '$pathname',
        '$browser',
        '$os',
        '$device_type',
        'utm_source',
        'utm_medium',
        'utm_campaign',
        'plan',
    ]

    const trends = computeTrends(events || [], sessionChannelMap, query.trends)
    const funnels = computeFunnels(events || [], query.funnels)
    const retention = computeRetention(events || [], query.retention)
    const { lifecycle, stickiness } = computeLifecycleAndStickiness(events || [])
    const paths = computeUserPaths(events || [])

    return {
        summary: {
            totalEvents: (events || []).length,
            totalSessions: (sessions || []).length,
            totalPeople: (people || []).length,
            uniqueActors: new Set((events || []).map((e) => e?.distinct_id).filter(Boolean)).size,
        },
        availableEvents,
        availableProperties,
        trends,
        funnels,
        retention,
        lifecycle,
        stickiness,
        paths,
    }
}
