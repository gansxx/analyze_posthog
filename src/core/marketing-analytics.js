/**
 * Stateless PostHog Marketing Analytics engine.
 *
 * Upstream PostHog references:
 * - products/marketing_analytics/backend/
 * - MarketingAnalyticsBaseColumns: Campaign, Source, Platform, Impressions, Clicks,
 *   CTR, Cost, CPC, Conversions, CPA, Revenue, ROAS
 * - Multi-touch attribution models: first_touch, last_touch, linear
 */

function round1(n) {
    return Math.round(n * 10) / 10
}

function round2(n) {
    return Math.round(n * 100) / 100
}

function inferPlatform({ source, medium, channelType, hasGclid, hasFbclid, hasMsclkid, hasLiFatId, hasTtclid }) {
    const src = String(source || '').toLowerCase()
    const med = String(medium || '').toLowerCase()
    if (hasGclid || src.includes('google') && (med === 'cpc' || med === 'ppc' || channelType === 'Paid Search')) {
        return 'Google Ads'
    }
    if (hasFbclid || src.includes('facebook') || src.includes('meta') || src.includes('instagram')) {
        return 'Meta Ads'
    }
    if (hasMsclkid || src.includes('bing') || src.includes('microsoft')) {
        return 'Microsoft Ads'
    }
    if (hasLiFatId || src.includes('linkedin')) {
        return 'LinkedIn Ads'
    }
    if (hasTtclid || src.includes('tiktok')) {
        return 'TikTok Ads'
    }
    if (med === 'email' || channelType === 'Email') {
        return 'Email'
    }
    if (channelType === 'AI' || src.includes('chatgpt') || src.includes('claude')) {
        return 'AI Search'
    }
    if (channelType === 'Organic Search' || src.includes('google')) {
        return 'Organic Search'
    }
    if (channelType === 'Referral') {
        return 'Referral'
    }
    return channelType || 'Direct'
}

function normalizeCampaignKey(raw) {
    return String(raw || '').trim().toLowerCase()
}

function isDirectTouch(touch) {
    return (
        (!touch.source || touch.source === '$direct' || touch.source === 'direct') &&
        (!touch.campaign || touch.campaign === '(direct)') &&
        touch.channelType === 'Direct'
    )
}

function extractSessionTouch(session, sessionEvents) {
    const first = sessionEvents[0] || {}
    const props = first.properties || {}
    const channelType = session.$channel_type || props.$channel_type || 'Direct'
    const rawSource =
        props.utm_source ||
        session.utm_source ||
        (props.gclid ? 'google' : '') ||
        (props.fbclid ? 'meta' : '') ||
        (props.$referring_domain && props.$referring_domain !== '$direct' ? props.$referring_domain : '$direct')
    const rawMedium =
        props.utm_medium ||
        session.utm_medium ||
        (props.gclid ? 'cpc' : props.fbclid ? 'paid_social' : channelType === 'Email' ? 'email' : '')
    const rawCampaign =
        props.utm_campaign ||
        session.utm_campaign ||
        (channelType === 'Direct' ? '(direct)' : `${channelType.toLowerCase().replace(/\s+/g, '_')}_untagged`)

    const platform = inferPlatform({
        source: rawSource,
        medium: rawMedium,
        channelType,
        hasGclid: Boolean(props.gclid || props.gad_source),
        hasFbclid: Boolean(props.fbclid || props.igshid),
        hasMsclkid: Boolean(props.msclkid),
        hasLiFatId: Boolean(props.li_fat_id),
        hasTtclid: Boolean(props.ttclid),
    })

    const landingPage = session.$entry_pathname || props.$pathname || '/'
    const startTs = Date.parse(session.$start_timestamp || first.timestamp || '') || 0

    return {
        sessionId: session.session_id,
        distinctId: first.distinct_id || session.distinct_id || '',
        timestampMs: startTs,
        campaign: String(rawCampaign).trim(),
        source: String(rawSource || '$direct').trim(),
        medium: String(rawMedium || '(none)').trim(),
        channelType,
        platform,
        landingPage,
    }
}

/**
 * Computes PostHog Marketing Analytics combining captured session/event attribution
 * with per-project ad spend rows.
 *
 * @param {{
 *   events?: Array<Record<string, any>>,
 *   sessions?: Array<Record<string, any>>,
 *   people?: Array<Record<string, any>>,
 *   campaignCosts?: Array<Record<string, any>>,
 * }} data
 * @param {{
 *   goalEvent?: string,
 *   attributionModel?: 'first_touch' | 'last_touch' | 'linear',
 *   defaultConversionValue?: number,
 * }} [options]
 */
export function computeMarketingAnalytics(
    { events = [], sessions = [], campaignCosts = [] } = {},
    options = {}
) {
    const goalEvent = String(options.goalEvent || 'signup_completed').trim() || 'signup_completed'
    const attributionModel = ['first_touch', 'last_touch', 'linear'].includes(options.attributionModel)
        ? options.attributionModel
        : 'last_touch'
    const defaultConversionValue = Number(options.defaultConversionValue ?? 99) || 99

    // Discover available goal events
    const evtFreq = new Map()
    for (const evt of events || []) {
        if (!evt?.event) continue
        if (evt.event === '$web_vitals' || evt.event === '$identify') continue
        evtFreq.set(evt.event, (evtFreq.get(evt.event) || 0) + 1)
    }
    const availableGoalEvents = Array.from(
        new Set(['signup_completed', ...Array.from(evtFreq.keys())])
    )

    // Group events by session_id
    /** @type {Map<string, Array<Record<string, any>>>} */
    const eventsBySession = new Map()
    for (const evt of events || []) {
        const sid = evt?.properties?.$session_id
        if (!sid) continue
        if (!eventsBySession.has(sid)) eventsBySession.set(sid, [])
        eventsBySession.get(sid).push(evt)
    }
    for (const list of eventsBySession.values()) {
        list.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp))
    }

    // Build chronological touchpoints per user
    /** @type {Map<string, Array<Record<string, any>>>} */
    const touchesByUser = new Map()
    const allTouches = []
    for (const session of sessions || []) {
        const sEvents = eventsBySession.get(session.session_id) || []
        const touch = extractSessionTouch(session, sEvents)
        allTouches.push(touch)
        if (touch.distinctId) {
            if (!touchesByUser.has(touch.distinctId)) touchesByUser.set(touch.distinctId, [])
            touchesByUser.get(touch.distinctId).push(touch)
        }
    }
    for (const list of touchesByUser.values()) {
        list.sort((a, b) => a.timestampMs - b.timestampMs)
    }

    // Initialize campaign aggregation map seeded with configured cost rows
    /** @type {Map<string, Record<string, any>>} */
    const campaignMap = new Map()
    function ensureCampaign(key, meta = {}) {
        const normKey = normalizeCampaignKey(key) || '(direct)'
        if (!campaignMap.has(normKey)) {
            campaignMap.set(normKey, {
                id: meta.id || null,
                campaign: meta.campaign || key || '(direct)',
                source: meta.source || '$direct',
                medium: meta.medium || '(none)',
                platform: meta.platform || 'Direct',
                channelType: meta.channelType || 'Direct',
                impressions: 0,
                clicks: 0,
                sessions: 0,
                visitors: new Set(),
                cost: 0,
                conversions: 0,
                revenue: 0,
                isCostConfigured: false,
            })
        }
        return campaignMap.get(normKey)
    }

    for (const c of campaignCosts || []) {
        if (!c || !c.campaign) continue
        const row = ensureCampaign(c.campaign, {
            id: c.id,
            campaign: c.campaign,
            source: c.source || c.utm_source || '',
            medium: c.medium || c.utm_medium || '',
            platform: c.platform || 'Paid Ads',
            channelType: c.channelType || (c.medium === 'email' ? 'Email' : 'Paid Search'),
        })
        row.id = c.id || row.id
        row.cost += Number(c.cost || 0)
        row.impressions += Number(c.impressions || 0)
        row.clicks += Number(c.clicks || 0)
        if (c.source) row.source = c.source
        if (c.medium) row.medium = c.medium
        if (c.platform) row.platform = c.platform
        if (c.channelType) row.channelType = c.channelType
        row.isCostConfigured = true
    }

    // Tally sessions & landing pages
    /** @type {Map<string, { pathname: string, sessions: number, visitors: Set<string>, conversions: number }>} */
    const landingMap = new Map()
    for (const t of allTouches) {
        const cRow = ensureCampaign(t.campaign, t)
        cRow.sessions += 1
        if (t.distinctId) cRow.visitors.add(t.distinctId)
        if (!cRow.isCostConfigured && cRow.clicks === 0) {
            cRow.source = t.source
            cRow.medium = t.medium
            cRow.platform = t.platform
            cRow.channelType = t.channelType
        }

        const lpKey = t.landingPage || '/'
        if (!landingMap.has(lpKey)) {
            landingMap.set(lpKey, { pathname: lpKey, sessions: 0, visitors: new Set(), conversions: 0 })
        }
        const lp = landingMap.get(lpKey)
        lp.sessions += 1
        if (t.distinctId) lp.visitors.add(t.distinctId)
    }

    // Attribute goal conversions under all 3 models for side-by-side comparison
    /** @type {Map<string, { channelType: string, sessions: number, firstTouchConversions: number, lastTouchConversions: number, linearConversions: number, revenue: number }>} */
    const channelCompMap = new Map()
    function ensureChannelComp(ch) {
        const key = ch || 'Direct'
        if (!channelCompMap.has(key)) {
            channelCompMap.set(key, {
                channelType: key,
                sessions: 0,
                firstTouchConversions: 0,
                lastTouchConversions: 0,
                linearConversions: 0,
                revenue: 0,
            })
        }
        return channelCompMap.get(key)
    }
    for (const t of allTouches) {
        ensureChannelComp(t.channelType).sessions += 1
    }

    const conversionEvents = (events || []).filter((e) => e?.event === goalEvent)
    for (const evt of conversionEvents) {
        const convTs = Date.parse(evt.timestamp) || Infinity
        const uid = evt.distinct_id
        const rawVal = Number(evt.properties?.revenue ?? evt.properties?.value)
        const value = Number.isFinite(rawVal) && rawVal > 0 ? rawVal : defaultConversionValue

        const userTouches = (touchesByUser.get(uid) || []).filter((t) => t.timestampMs <= convTs)
        const fallbackTouch = {
            campaign: evt.properties?.utm_campaign || '(direct)',
            source: evt.properties?.utm_source || '$direct',
            medium: evt.properties?.utm_medium || '(none)',
            channelType: evt.properties?.$channel_type || 'Direct',
            platform: 'Direct',
            landingPage: evt.properties?.$pathname || '/',
        }
        const touches = userTouches.length > 0 ? userTouches : [fallbackTouch]

        const firstTouch = touches[0]
        const nonDirectTouches = touches.filter((t) => !isDirectTouch(t))
        const lastTouch = nonDirectTouches.length > 0 ? nonDirectTouches[nonDirectTouches.length - 1] : touches[touches.length - 1]
        const linearWeight = 1 / touches.length

        ensureChannelComp(firstTouch.channelType).firstTouchConversions += 1
        ensureChannelComp(lastTouch.channelType).lastTouchConversions += 1
        for (const lt of touches) {
            ensureChannelComp(lt.channelType).linearConversions += linearWeight
        }

        const credits =
            attributionModel === 'first_touch'
                ? [{ touch: firstTouch, weight: 1 }]
                : attributionModel === 'last_touch'
                  ? [{ touch: lastTouch, weight: 1 }]
                  : touches.map((touch) => ({ touch, weight: linearWeight }))

        for (const { touch, weight } of credits) {
            const cRow = ensureCampaign(touch.campaign, touch)
            cRow.conversions += weight
            cRow.revenue += value * weight
            ensureChannelComp(touch.channelType).revenue += value * weight
            const lp = landingMap.get(touch.landingPage || '/')
            if (lp) lp.conversions += weight
        }
    }

    const campaigns = Array.from(campaignMap.values())
        .map((c) => {
            const effectiveClicks = c.clicks > 0 ? c.clicks : c.sessions
            const visitorsCount = c.visitors.size
            const ctrPct = c.impressions > 0 ? round2((effectiveClicks / c.impressions) * 100) : null
            const cpc = c.cost > 0 && effectiveClicks > 0 ? round2(c.cost / effectiveClicks) : null
            const conv = round2(c.conversions)
            const revenue = round2(c.revenue)
            const cpa = c.cost > 0 && c.conversions > 0 ? round2(c.cost / c.conversions) : null
            const roas = c.cost > 0 ? round2(c.revenue / c.cost) : null
            const conversionRatePct = c.sessions > 0 ? round1((c.conversions / c.sessions) * 100) : 0
            return {
                id: c.id,
                campaign: c.campaign,
                source: c.source,
                medium: c.medium,
                platform: c.platform,
                channelType: c.channelType,
                impressions: c.impressions,
                clicks: effectiveClicks,
                sessions: c.sessions,
                visitors: visitorsCount,
                ctrPct,
                cost: round2(c.cost),
                cpc,
                conversions: conv,
                conversionRatePct,
                cpa,
                revenue,
                roas,
                isCostConfigured: c.isCostConfigured,
            }
        })
        .sort((a, b) => b.cost - a.cost || b.conversions - a.conversions || b.sessions - a.sessions)

    const totalSpend = round2(campaigns.reduce((s, c) => s + c.cost, 0))
    const totalImpressions = campaigns.reduce((s, c) => s + c.impressions, 0)
    const totalClicks = campaigns.reduce((s, c) => s + c.clicks, 0)
    const attributedSessions = allTouches.length
    const attributedConversions = round2(campaigns.reduce((s, c) => s + c.conversions, 0))
    const totalRevenue = round2(campaigns.reduce((s, c) => s + c.revenue, 0))

    const overview = {
        totalSpend,
        totalImpressions,
        totalClicks,
        attributedSessions,
        ctrPct: totalImpressions > 0 ? round2((totalClicks / totalImpressions) * 100) : null,
        avgCpc: totalSpend > 0 && totalClicks > 0 ? round2(totalSpend / totalClicks) : null,
        attributedConversions,
        conversionRatePct: attributedSessions > 0 ? round1((attributedConversions / attributedSessions) * 100) : 0,
        totalRevenue,
        cpa: totalSpend > 0 && attributedConversions > 0 ? round2(totalSpend / attributedConversions) : null,
        roas: totalSpend > 0 ? round2(totalRevenue / totalSpend) : null,
    }

    const channelComparison = Array.from(channelCompMap.values())
        .map((r) => ({
            ...r,
            firstTouchConversions: round2(r.firstTouchConversions),
            lastTouchConversions: round2(r.lastTouchConversions),
            linearConversions: round2(r.linearConversions),
            revenue: round2(r.revenue),
        }))
        .sort((a, b) => b.sessions - a.sessions)

    const landingPages = Array.from(landingMap.values())
        .map((lp) => ({
            pathname: lp.pathname,
            sessions: lp.sessions,
            visitors: lp.visitors.size,
            conversions: round2(lp.conversions),
            conversionRatePct: lp.sessions > 0 ? round1((lp.conversions / lp.sessions) * 100) : 0,
        }))
        .sort((a, b) => b.sessions - a.sessions)
        .slice(0, 12)

    return {
        goalEvent,
        attributionModel,
        defaultConversionValue,
        availableGoalEvents,
        overview,
        campaigns,
        channelComparison,
        landingPages,
    }
}
