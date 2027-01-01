import test from 'node:test'
import assert from 'node:assert/strict'

import {
    ACTIVITY_THRESHOLD_MS,
    MouseInteractions,
    RRWebEventSource,
    RRWebEventType,
    SCALE_FACTOR,
    activeMillisecondsFromSegmentationEvents,
    aggregateSessions,
    buildSessionReplayBlock,
    chainToElements,
    classifyChannelType,
    computeDashboardMetrics,
    computeHeatmapAnalytics,
    computeMarketingAnalytics,
    computeProductAnalytics,
    createPeopleStore,
    createWorkflowStore,
    isSafeWebhookUrl,
    createSegmentsFromSegmentationEvents,
    decideProcessPerson,
    decompressReplayBlock,
    elementsToString,
    extractConsoleLogsFromEvents,
    extractElements,
    extractHeatmapEvents,
    extractUrlAndAttributionParams,
    hrefFrom,
    isClick,
    isDistinctIdIllegal,
    isKeypress,
    isMouseActivity,
    lookupDomainType,
    normalizeSessionId,
    parseEventTimestamp,
    personInitialAndUTMProperties,
    processWebAnalyticsBatch,
    processWebAnalyticsEvent,
    stripBloatProperties,
    toSegmentationEvent,
    uuidFromDistinctId,
    validateEventMetadata,
    validateEventProperties,
} from '../src/index.js'
import { createDemoServer } from '../demo/server.js'

test('timestamp: clock skew adjustment, offset override, and 23h future clamp', () => {
    const now = new Date('2026-12-03T12:00:00.000Z')

    // Client clock is 10s ahead -> corrected timestamp moves back 10s
    const skewRes = parseEventTimestamp({
        timestamp: '2026-12-03T11:00:00.000Z',
        sent_at: '2026-12-03T12:00:10.000Z',
        now,
    })
    assert.equal(skewRes.source, 'sent_at_skew')
    assert.equal(skewRes.clockSkewMs, 10000)
    assert.equal(skewRes.timestamp, '2026-12-03T10:59:50.000Z')

    // Offset overrides timestamp
    const offsetRes = parseEventTimestamp({
        timestamp: '2026-12-03T11:00:00.000Z',
        offset: 5000,
        now,
    })
    assert.equal(offsetRes.source, 'offset')
    assert.equal(offsetRes.timestamp, '2026-12-03T11:59:55.000Z')

    // Future > 23h clamps to now
    const futureRes = parseEventTimestamp({
        timestamp: '2026-12-05T12:00:00.000Z',
        now,
    })
    assert.equal(futureRes.clampedFuture, true)
    assert.equal(futureRes.timestamp, now.toISOString())

    // Unparseable timestamp falls back to now with warning
    const invalidRes = parseEventTimestamp({
        timestamp: 'not-a-valid-date',
        now,
    })
    assert.equal(invalidRes.source, 'now_fallback')
    assert.equal(invalidRes.warnings.length, 1)
})

test('validation: illegal distinct_id, processPerson decision, metadata, and UUIDv5', () => {
    assert.equal(isDistinctIdIllegal('anonymous'), true)
    assert.equal(isDistinctIdIllegal('"NaN"'), true)
    assert.equal(isDistinctIdIllegal('$posthog_cookieless'), true)
    assert.equal(isDistinctIdIllegal('user_12345'), false)

    assert.equal(normalizeSessionId('0193A1B2-C3D4-7E5F-8A9B-0123456789AB'), '0193a1b2-c3d4-7e5f-8a9b-0123456789ab')

    assert.deepEqual(decideProcessPerson({ properties: { $process_person_profile: false } }, {}), {
        processPerson: false,
        reason: 'property',
    })
    assert.deepEqual(
        decideProcessPerson({ properties: { $process_person_profile: true } }, { force_disable_person_processing: true }),
        { processPerson: false, reason: 'header' }
    )

    assert.equal(validateEventMetadata({ event: '$pageview', distinct_id: 'a'.repeat(401) }).ok, false)
    assert.equal(
        validateEventProperties({
            event: '$groupidentify',
            distinct_id: 'u1',
            properties: { $group_key: 'k'.repeat(401), $group_type: 'company' },
        }).ok,
        false
    )

    // Deterministic UUIDv5
    const id1 = uuidFromDistinctId(1, 'user_42')
    const id2 = uuidFromDistinctId(1, 'user_42')
    const id3 = uuidFromDistinctId(2, 'user_42')
    assert.equal(id1, id2)
    assert.notEqual(id1, id3)
    assert.match(id1, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
})

test('elements-chain: extract, serialize, and round-trip parse with escaping & Tailwind colons', () => {
    const rawElements = [
        {
            tag_name: 'button',
            $el_text: 'Say "Hi"; Now',
            attr__id: 'cta-btn',
            attr__class: 'btn hover:bg-blue-500 primary',
            attr__href: 'https://example.com/' + 'a'.repeat(2100),
            nth_child: 2,
            nth_of_type: 1,
            'attr__data-plan': 'pro',
        },
        {
            tag_name: 'div',
            attr__class: 'hero-box',
            nth_child: 1,
            nth_of_type: 1,
        },
    ]

    const extracted = extractElements(rawElements)
    assert.equal(extracted[0].href.length, 2048)

    const chain = elementsToString(extracted)
    assert.ok(chain.includes('button.btn.hover:bg-blue-500.primary:'))
    assert.ok(chain.includes('text="Say \\"Hi\\"; Now"'))

    const parsed = chainToElements(chain)
    assert.equal(parsed.length, 2)
    assert.equal(parsed[0].tag_name, 'button')
    assert.deepEqual(parsed[0].attr_class, ['btn', 'hover:bg-blue-500', 'primary'])
    assert.equal(parsed[0].text, 'Say "Hi"; Now')
    assert.equal(parsed[0].attr_id, 'cta-btn')
    assert.equal(parsed[0].nth_child, 2)
    assert.equal(parsed[0].attributes['attr__data-plan'], 'pro')
})

test('properties: bloat stripping, URL form decoding, and null-safe $set_once $initial_* promotion', () => {
    const { properties: stripped, strippedKeys } = stripBloatProperties({
        ph_product_tours: { big: true },
        keep: 1,
    })
    assert.deepEqual(strippedKeys, ['ph_product_tours'])
    assert.deepEqual(stripped, { keep: 1 })

    const parsedUrl = extractUrlAndAttributionParams(
        'https://demo.app/landing?utm_source=google+ads&ScCid=snap_777&gclid=g_123'
    )
    assert.equal(parsedUrl.utmAndAdParams.utm_source, 'google ads')
    assert.equal(parsedUrl.utmAndAdParams.sccid, 'snap_777')
    assert.equal(parsedUrl.utmAndAdParams.gclid, 'g_123')

    const promoted = personInitialAndUTMProperties({
        $os_name: 'macOS',
        utm_source: 'newsletter',
        gclid: null, // explicit null must land in $set, NEVER in $set_once
    })
    assert.equal(promoted.$set.utm_source, 'newsletter')
    assert.equal(promoted.$set.gclid, null)
    assert.equal(promoted.$set_once.$initial_utm_source, 'newsletter')
    assert.equal(promoted.$set_once.$initial_os, 'macOS')
    assert.equal('$initial_gclid' in promoted.$set_once, false)
    assert.equal('$os_name' in promoted.$set, false)
})

test('heatmap: SCALE_FACTOR=16 scaling and $prev_pageview_max_scroll synthesis', () => {
    const res = extractHeatmapEvents({
        teamId: 1,
        timestamp: '2026-12-03T12:00:00.000Z',
        distinctId: 'user_abc',
        properties: {
            $viewport_width: 1280,
            $viewport_height: 800,
            $session_id: '0193a1b2-c3d4-7e5f-8a9b-0123456789ab',
            $current_url: 'https://demo.app/pricing',
            $prev_pageview_pathname: '/docs',
            $prev_pageview_max_scroll: 1600,
            $heatmap_data: {
                'https://demo.app/pricing': [{ x: 320, y: 160, target_fixed: false, type: 'click' }],
            },
        },
    })
    assert.equal(res.status, 'ok')
    assert.equal(res.heatmapEvents.length, 2)
    assert.equal(res.heatmapEvents[0].scale_factor, SCALE_FACTOR)
    assert.equal(res.heatmapEvents[0].x, 20)
    assert.equal(res.heatmapEvents[0].y, 10)
    assert.equal(res.heatmapEvents[1].type, 'scrolldepth')
    assert.equal(res.heatmapEvents[1].current_url, 'https://demo.app/docs')
    assert.equal(res.heatmapEvents[1].y, 100)
})

test('channel-type: official 1559 definitions classify Direct, Paid Search, AI, Paid Social, Email, Organic Search', () => {
    assert.equal(classifyChannelType({ referringDomain: '$direct' }).channelType, 'Direct')
    assert.equal(
        classifyChannelType({ source: 'google', medium: 'cpc', referringDomain: 'www.google.com', hasGclid: true })
            .channelType,
        'Paid Search'
    )
    assert.equal(
        classifyChannelType({ source: 'chatgpt.com', referringDomain: 'chat.openai.com' }).channelType,
        'AI'
    )
    assert.equal(lookupDomainType('chat.openai.com'), 'AI')
    assert.equal(
        classifyChannelType({ referringDomain: 'm.facebook.com', hasFbclid: true }).channelType,
        'Organic Social'
    )
    assert.equal(
        classifyChannelType({ medium: 'paid_social', referringDomain: 'm.facebook.com', hasFbclid: true }).channelType,
        'Paid Social'
    )
    assert.equal(
        classifyChannelType({ source: 'digest', medium: 'email', referringDomain: '$direct' }).channelType,
        'Email'
    )
    assert.equal(classifyChannelType({ referringDomain: 'www.google.com' }).channelType, 'Organic Search')
})

test('pipeline & session-aggregator: non-mutating processing, bounce rate, and PV-priority entry/exit', () => {
    const rawInput = {
        uuid: '11111111-1111-4111-8111-111111111111',
        event: '$pageview',
        distinct_id: 'u_99',
        timestamp: '2026-12-03T10:00:00.000Z',
        ip: '203.0.113.5',
        properties: {
            $current_url: 'https://demo.cloudnote.app/?utm_source=google&utm_medium=cpc&gclid=gc_1',
            $referrer: 'https://www.google.com/',
            $session_id: '0193A1B2-C3D4-7E5F-8A9B-0123456789AB',
            $viewport_width: 1200,
            $viewport_height: 800,
            ph_product_tours: { huge: true },
        },
    }
    const snapshotBefore = JSON.stringify(rawInput)

    // 1. Single PV < 10s with no autocapture -> $is_bounce === true
    const singleBatch = processWebAnalyticsBatch([rawInput], { anonymizeIps: true, now: '2026-12-03T10:00:02.000Z' })
    assert.equal(JSON.stringify(rawInput), snapshotBefore, 'rawInput must not be mutated')
    assert.equal(singleBatch.events[0].properties.$ip, undefined)
    assert.equal(singleBatch.results[0].meta.strippedBloatKeys[0], 'ph_product_tours')
    assert.equal(singleBatch.sessions[0].$channel_type, 'Paid Search')
    assert.equal(singleBatch.sessions[0].$is_bounce, true)

    // 2. Add autocapture click -> $is_bounce becomes false
    const clickEvt = {
        uuid: '22222222-2222-4222-8222-222222222222',
        event: '$autocapture',
        distinct_id: 'u_99',
        timestamp: '2026-12-03T10:00:03.000Z',
        properties: {
            $current_url: 'https://demo.cloudnote.app/',
            $session_id: '0193a1b2-c3d4-7e5f-8a9b-0123456789ab',
            $elements: [{ tag_name: 'button', $el_text: 'Start', nth_child: 1, nth_of_type: 1 }],
        },
    }
    const twoBatch = processWebAnalyticsBatch([rawInput, clickEvt])
    assert.equal(twoBatch.sessions[0].$is_bounce, false)
    assert.equal(twoBatch.sessions[0].$session_duration, 3)
    assert.ok(twoBatch.events[1].elements_chain.startsWith('button:'))
})

test('demo server HTTP API: capture, state, and reset round-trip', async () => {
    const server = createDemoServer()
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address()
    const baseUrl = `http://127.0.0.1:${addr.port}`

    try {
        const capRes = await fetch(`${baseUrl}/api/capture`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                batch: [
                    {
                        event: '$pageview',
                        distinct_id: 'http_user_1',
                        properties: {
                            $current_url: 'https://demo.cloudnote.app/?utm_source=chatgpt.com',
                            $referrer: 'https://chat.openai.com/',
                            $session_id: '0193a1b2-c3d4-7e5f-8a9b-0123456789cd',
                        },
                    },
                ],
            }),
        })
        assert.equal(capRes.status, 200)
        const capData = await capRes.json()
        assert.equal(capData.ok, true)
        assert.equal(capData.sessions.length, 1)
        assert.equal(capData.sessions[0].$channel_type, 'AI')

        const stateRes = await fetch(`${baseUrl}/api/state`)
        const stateData = await stateRes.json()
        assert.equal(stateData.records.length, 1)

        const resetRes = await fetch(`${baseUrl}/api/reset`, { method: 'POST' })
        const resetData = await resetRes.json()
        assert.equal(resetData.records.length, 0)
    } finally {
        await new Promise((resolve) => server.close(resolve))
    }
})

test('session-replay: rrweb event helpers, segmentation (5s threshold), console logs, and Brotli round-trip', () => {
    const t0 = 1_764_740_000_000
    const metaEvt = { type: RRWebEventType.Meta, timestamp: t0, data: { href: 'https://demo.app/' } }
    const jsonLdEvt = {
        type: RRWebEventType.Custom,
        timestamp: t0 + 100,
        data: { tag: '$json_ld', payload: { href: 'https://ignored.example/' } },
    }
    const clickEvt = {
        type: RRWebEventType.IncrementalSnapshot,
        timestamp: t0 + 1000,
        data: { source: RRWebEventSource.MouseInteraction, type: MouseInteractions.Click, x: 120, y: 240 },
    }
    const inputEvt = {
        type: RRWebEventType.IncrementalSnapshot,
        timestamp: t0 + 3000,
        data: { source: RRWebEventSource.Input, text: 'hello' },
    }
    // > 5000ms gap creates inactive gap, then new active segment
    const lateMoveEvt = {
        type: RRWebEventType.IncrementalSnapshot,
        timestamp: t0 + 3000 + ACTIVITY_THRESHOLD_MS + 2000,
        data: { source: RRWebEventSource.MouseMove, positions: [{ x: 10, y: 20 }] },
    }
    const consoleErrEvt = {
        type: RRWebEventType.Plugin,
        timestamp: t0 + 3200,
        data: { plugin: 'rrweb/console@1', payload: { level: 'error', payload: ['API', { code: 500 }] } },
    }

    assert.equal(hrefFrom(metaEvt), 'https://demo.app/')
    assert.equal(hrefFrom(jsonLdEvt), undefined)
    assert.equal(isClick(clickEvt), true)
    assert.equal(isKeypress(inputEvt), true)
    assert.equal(isMouseActivity(lateMoveEvt), true)

    const segEvents = [metaEvt, clickEvt, inputEvt, lateMoveEvt].map(toSegmentationEvent)
    const segments = createSegmentsFromSegmentationEvents(segEvents)
    assert.equal(segments.filter((s) => s.isActive).length, 2)
    // First active segment: t0+1000 .. t0+3000 = 2000ms; second active segment: single event = 1ms
    assert.equal(activeMillisecondsFromSegmentationEvents(segEvents), 2001)

    const consoleRes = extractConsoleLogsFromEvents([consoleErrEvt], { sessionId: 's1' })
    assert.equal(consoleRes.consoleErrorCount, 1)
    assert.equal(consoleRes.logs[0].message, 'API {"code":500}')

    const block = buildSessionReplayBlock('0193A1B2-C3D4-7E5F-8A9B-0123456789AB', [
        {
            event: '$snapshot',
            distinct_id: 'u_replay_1',
            properties: {
                $session_id: '0193A1B2-C3D4-7E5F-8A9B-0123456789AB',
                $window_id: 'win_1',
                $snapshot_data: [metaEvt, jsonLdEvt, clickEvt, inputEvt, consoleErrEvt, lateMoveEvt],
            },
        },
    ])

    assert.equal(block.metadata.session_id, '0193a1b2-c3d4-7e5f-8a9b-0123456789ab')
    assert.equal(block.metadata.click_count, 1)
    assert.equal(block.metadata.keypress_count, 1)
    assert.equal(block.metadata.mouse_activity_count, 2)
    assert.equal(block.metadata.console_error_count, 1)
    assert.deepEqual(block.metadata.urls, ['https://demo.app/'])
    assert.equal(block.metadata.codec, 'brotli')
    assert.ok(block.metadata.compressed_bytes > 0)

    const restored = decompressReplayBlock(block.blockBuffer)
    assert.equal(restored.length, 6)
    assert.equal(restored[0][0], 'win_1')
    assert.equal(restored[0][1].type, RRWebEventType.Meta)
})

test('demo server HTTP API: replay capture, list recordings, and Brotli decompression round-trip', async () => {
    const server = createDemoServer()
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address()
    const baseUrl = `http://127.0.0.1:${addr.port}`

    try {
        const sid = '0193a1b2-c3d4-7e5f-8a9b-0123456789ef'
        const capRes = await fetch(`${baseUrl}/api/replay/capture`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                batch: [
                    {
                        event: '$snapshot',
                        distinct_id: 'replay_user',
                        properties: {
                            $session_id: sid,
                            $window_id: 'w_1',
                            $snapshot_data: [
                                { type: 4, timestamp: 1764740000000, data: { href: 'https://demo.cloudnote.app/', width: 500, height: 400 } },
                                { type: 2, timestamp: 1764740000100, data: { html: '<button>Go</button>', scrollTop: 0 } },
                                { type: 3, timestamp: 1764740001200, data: { source: 2, type: 2, x: 50, y: 60 } },
                                { type: 6, timestamp: 1764740001500, data: { plugin: 'rrweb/console@1', payload: { level: 'warn', payload: ['hello warn'] } } },
                            ],
                        },
                    },
                ],
            }),
        })
        assert.equal(capRes.status, 200)
        const capData = await capRes.json()
        assert.equal(capData.recordings.length, 1)
        assert.equal(capData.recordings[0].click_count, 1)
        assert.equal(capData.recordings[0].console_warn_count, 1)

        const listRes = await fetch(`${baseUrl}/api/replay/recordings`)
        const listData = await listRes.json()
        assert.equal(listData.recordings.length, 1)

        const detailRes = await fetch(`${baseUrl}/api/replay/recordings/${sid}`)
        assert.equal(detailRes.status, 200)
        const detailData = await detailRes.json()
        assert.equal(detailData.events.length, 4)
        assert.equal(detailData.consoleLogs.length, 1)

        const resetRes = await fetch(`${baseUrl}/api/reset`, { method: 'POST' })
        const resetData = await resetRes.json()
        assert.equal(resetData.recordings.length, 0)
    } finally {
        await new Promise((resolve) => server.close(resolve))
    }
})

test('dashboard-metrics: overview, funnel, web vitals, replay summary, and channel filtering', () => {
    const batch = processWebAnalyticsBatch([
        {
            event: '$pageview',
            distinct_id: 'u1',
            timestamp: '2026-12-03T10:00:00.000Z',
            properties: {
                $current_url: 'https://demo.cloudnote.app/?utm_source=chatgpt.com',
                $referrer: 'https://chat.openai.com/',
                $session_id: '0193a1b2-0001-7000-8000-000000000001',
                $browser: 'Chrome',
                $os: 'macOS',
                $device_type: 'Desktop',
            },
        },
        {
            event: '$pageview',
            distinct_id: 'u1',
            timestamp: '2026-12-03T10:00:05.000Z',
            properties: {
                $current_url: 'https://demo.cloudnote.app/signup',
                $session_id: '0193a1b2-0001-7000-8000-000000000001',
            },
        },
        {
            event: 'signup_completed',
            distinct_id: 'u1',
            timestamp: '2026-12-03T10:00:08.000Z',
            properties: {
                $current_url: 'https://demo.cloudnote.app/signup',
                $session_id: '0193a1b2-0001-7000-8000-000000000001',
            },
        },
        {
            event: '$web_vitals',
            distinct_id: 'u1',
            timestamp: '2026-12-03T10:00:09.000Z',
            properties: {
                $session_id: '0193a1b2-0001-7000-8000-000000000001',
                $web_vitals_LCP_value: 1200,
                $web_vitals_FCP_value: 500,
                $web_vitals_INP_value: 40,
                $web_vitals_CLS_value: 0.02,
            },
        },
        {
            event: '$pageview',
            distinct_id: 'u2',
            timestamp: '2026-12-03T10:01:00.000Z',
            properties: {
                $current_url: 'https://demo.cloudnote.app/',
                $referring_domain: '$direct',
                $session_id: '0193a1b2-0002-7000-8000-000000000002',
                $browser: 'Safari',
                $os: 'iOS',
                $device_type: 'Mobile',
            },
        },
    ])

    const allMetrics = computeDashboardMetrics({
        events: batch.events,
        sessions: batch.sessions,
        heatmapEvents: batch.heatmapEvents,
        recordings: [
            {
                session_id: '0193a1b2-0001-7000-8000-000000000001',
                event_count: 10,
                active_milliseconds: 3500,
                click_count: 2,
                keypress_count: 1,
                console_error_count: 0,
                console_warn_count: 1,
                uncompressed_bytes: 1000,
                compressed_bytes: 200,
                compression_ratio: 0.8,
            },
        ],
    })

    assert.equal(allMetrics.overview.uniqueVisitors, 2)
    assert.equal(allMetrics.overview.totalPageviews, 3)
    assert.equal(allMetrics.overview.totalSessions, 2)
    assert.equal(allMetrics.overview.bounceRate, 50) // 1 of 2 sessions bounced
    assert.equal(allMetrics.funnel[0].users, 2)
    assert.equal(allMetrics.funnel[1].users, 1)
    assert.equal(allMetrics.funnel[2].users, 1)
    assert.equal(allMetrics.webVitals.LCP.rating, 'good')
    assert.equal(allMetrics.replaySummary.recordingCount, 1)
    assert.equal(allMetrics.recordings.length, 1)
    assert.equal(allMetrics.recordings[0].channel_type, 'AI')
    assert.deepEqual(allMetrics.availableChannels, ['AI', 'Direct'])

    const aiOnly = computeDashboardMetrics(
        {
            events: batch.events,
            sessions: batch.sessions,
            recordings: [
                { session_id: '0193a1b2-0001-7000-8000-000000000001', event_count: 10 },
            ],
        },
        { channelFilter: 'AI' }
    )
    assert.equal(aiOnly.overview.totalSessions, 1)
    assert.equal(aiOnly.overview.bounceRate, 0)
    assert.equal(aiOnly.recordings.length, 1)
    assert.deepEqual(aiOnly.availableChannels, ['AI', 'Direct'])
})

test('demo server HTTP API: seed demo data, /api/dashboard filtering, and /dashboard HTML', async () => {
    const server = createDemoServer()
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address()
    const baseUrl = `http://127.0.0.1:${addr.port}`

    try {
        const htmlRes = await fetch(`${baseUrl}/dashboard`)
        assert.equal(htmlRes.status, 200)
        const html = await htmlRes.text()
        assert.ok(html.includes('<title>PostHog Web Analytics Dashboard</title>'))
        assert.ok(html.includes('id="root"'))

        const seedRes = await fetch(`${baseUrl}/api/demo/seed`, { method: 'POST' })
        assert.equal(seedRes.status, 200)
        const seedData = await seedRes.json()
        assert.equal(seedData.ok, true)
        assert.equal(seedData.seededSessions, 8)
        assert.ok(seedData.metrics.overview.totalSessions >= 8)
        assert.equal(seedData.metrics.replaySummary.recordingCount, 3)
        assert.equal(seedData.metrics.recordings.length, 3)

        const dashAiRes = await fetch(`${baseUrl}/api/dashboard?channel=AI`)
        assert.equal(dashAiRes.status, 200)
        const dashAiData = await dashAiRes.json()
        assert.equal(dashAiData.metrics.channelFilter, 'AI')
        assert.equal(dashAiData.metrics.overview.totalSessions, 2)
        assert.equal(dashAiData.metrics.recordings.length, 2)

        const dashPaidRes = await fetch(`${baseUrl}/api/dashboard?channel=${encodeURIComponent('Paid Search')}`)
        assert.equal(dashPaidRes.status, 200)
        const dashPaidData = await dashPaidRes.json()
        assert.equal(dashPaidData.metrics.recordings.length, 1)
        assert.equal(dashPaidData.metrics.recordings[0].distinct_id, 'seed_user_1')
    } finally {
        await new Promise((resolve) => server.close(resolve))
    }
})

test('demo server HTTP API: dynamic GCP cloud config update and status', async () => {
    const server = createDemoServer()
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address()
    const baseUrl = `http://127.0.0.1:${addr.port}`

    try {
        const statusRes = await fetch(`${baseUrl}/api/cloud/status`)
        assert.equal(statusRes.status, 200)
        const initial = await statusRes.json()
        assert.equal(initial.ok, true)
        assert.equal(typeof initial.config.projectId, 'string')

        const updateRes = await fetch(`${baseUrl}/api/cloud/config`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                enabled: true,
                gcsBucket: 'gs://test-bucket-demo/',
                bqDataset: 'custom_ds',
                flushBatchSize: 50,
            }),
        })
        assert.equal(updateRes.status, 200)
        const updated = await updateRes.json()
        assert.equal(updated.config.enabled, true)
        assert.equal(updated.config.gcsBucket, 'test-bucket-demo')
        assert.equal(updated.config.bqDataset, 'custom_ds')
        assert.equal(updated.config.flushBatchSize, 50)

        // Capturing an event while enabled queues it in pendingEventCount
        await fetch(`${baseUrl}/api/capture`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                event: '$pageview',
                distinct_id: 'cloud_cfg_user',
                properties: { $current_url: 'https://demo.cloudnote.app/' },
            }),
        })
        const afterCap = await (await fetch(`${baseUrl}/api/cloud/status`)).json()
        assert.equal(afterCap.runtime.pendingEventCount, 1)
    } finally {
        await new Promise((resolve) => server.close(resolve))
    }
})

test('demo server security: ingest API key, security headers, origin allowlist, rate limiting, and no admin token', async () => {
    const server = createDemoServer({
        ingestApiKey: 'ingest-key-123',
        rateLimitRpm: 10,
        allowedOrigins: ['https://allowed.example.com'],
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address()
    const baseUrl = `http://127.0.0.1:${addr.port}`

    try {
        // 1. Auth status is public & reports no admin-token mode
        const authStatus = await fetch(`${baseUrl}/api/auth/status`)
        assert.equal(authStatus.status, 200)
        assert.equal(authStatus.headers.get('x-content-type-options'), 'nosniff')
        assert.equal(authStatus.headers.get('x-frame-options'), 'SAMEORIGIN')
        const authData = await authStatus.json()
        assert.equal(authData.authRequired, false)
        assert.equal(authData.authMode, 'none')
        assert.equal(authData.ingestKeyRequired, true)

        // 2. Unauthenticated capture returns 401
        const unauthCap = await fetch(`${baseUrl}/api/capture`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ event: '$pageview', distinct_id: 'u1' }),
        })
        assert.equal(unauthCap.status, 401)

        // 3. Disallowed Origin returns 403
        const badOrigin = await fetch(`${baseUrl}/api/capture`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Origin: 'https://evil.example.com',
                'X-API-Key': 'ingest-key-123',
            },
            body: JSON.stringify({ event: '$pageview', distinct_id: 'u1' }),
        })
        assert.equal(badOrigin.status, 403)

        // 4. Valid ingest key succeeds
        const goodCap = await fetch(`${baseUrl}/api/capture`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Origin: 'https://allowed.example.com',
                'X-API-Key': 'ingest-key-123',
            },
            body: JSON.stringify({ event: '$pageview', distinct_id: 'u1' }),
        })
        assert.equal(goodCap.status, 200)

        // 5. Rate limit triggers 429 after 10 requests in 1 min
        let got429 = false
        for (let i = 0; i < 10; i++) {
            const r = await fetch(`${baseUrl}/api/auth/status`)
            if (r.status === 429) {
                got429 = true
                break
            }
        }
        assert.equal(got429, true)
    } finally {
        await new Promise((resolve) => server.close(resolve))
    }
})

test('demo server security: cf-d1-auth Google login mode, allowlist RBAC, JWT validation, and CSP connect-src', async () => {
    const { createHmac } = await import('node:crypto')
    const jwtSecret = 'unit-test-cf-auth-secret-0123456789'
    const issuer = 'cf-d1-auth'
    const cfAuthUrl = 'https://cf-d1-auth.tesssuunmao.workers.dev'

    function signHs256(payload, secret = jwtSecret) {
        const enc = (obj) => Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url')
        const h = enc({ alg: 'HS256', typ: 'JWT' })
        const p = enc(payload)
        const s = createHmac('sha256', secret).update(`${h}.${p}`, 'utf8').digest('base64url')
        return `${h}.${p}.${s}`
    }

    const nowSec = Math.floor(Date.now() / 1000)
    const adminJwt = signHs256({
        sub: 'user-admin',
        email: 'admin@example.com',
        iss: issuer,
        session_id: 'sess-admin',
        iat: nowSec,
        exp: nowSec + 3600,
    })
    const outsiderJwt = signHs256({
        sub: 'user-out',
        email: 'outsider@example.com',
        iss: issuer,
        session_id: 'sess-out',
        iat: nowSec,
        exp: nowSec + 3600,
    })
    const forgedJwt = signHs256(
        {
            sub: 'user-admin',
            email: 'admin@example.com',
            iss: issuer,
            session_id: 'sess-bad',
            iat: nowSec,
            exp: nowSec + 3600,
        },
        'wrong-secret-01234567890123456789'
    )

    const mockFetcher = async (url, init) => {
        if (url.endsWith('/auth/v1/settings')) {
            return new Response(
                JSON.stringify({
                    external: { email: true, google: true },
                    google_oauth_redirect_uri: `${cfAuthUrl}/auth/v1/callback`,
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
            )
        }
        if (url.endsWith('/auth/v1/user')) {
            const auth = init?.headers?.Authorization || ''
            if (auth === `Bearer ${adminJwt}`) {
                return new Response(
                    JSON.stringify({
                        user: {
                            id: 'user-admin',
                            email: 'admin@example.com',
                            email_confirmed_at: '2026-12-01T00:00:00Z',
                            user_metadata: { full_name: 'Admin User', avatar_url: 'https://lh3.googleusercontent.com/a/test' },
                        },
                    }),
                    { status: 200, headers: { 'Content-Type': 'application/json' } }
                )
            }
            if (auth === `Bearer ${outsiderJwt}`) {
                return new Response(
                    JSON.stringify({
                        user: {
                            id: 'user-out',
                            email: 'outsider@example.com',
                            email_confirmed_at: '2026-12-01T00:00:00Z',
                        },
                    }),
                    { status: 200, headers: { 'Content-Type': 'application/json' } }
                )
            }
            return new Response(JSON.stringify({ message: 'revoked' }), { status: 401 })
        }
        return new Response('not found', { status: 404 })
    }

    const server = createDemoServer({
        ingestApiKey: 'ingest-key-123',
        cfAuthUrl,
        cfAuthJwtIssuer: issuer,
        cfAuthJwtSecret: jwtSecret,
        allowedAdminEmails: ['admin@example.com'],
        cfAuthFetcher: mockFetcher,
        rateLimitRpm: 100,
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address()
    const baseUrl = `http://127.0.0.1:${addr.port}`

    try {
        // 1. Auth status advertises cf-d1-auth mode, Google & Email status, and updated CSP
        const statusRes = await fetch(`${baseUrl}/api/auth/status`)
        assert.equal(statusRes.status, 200)
        const csp = statusRes.headers.get('content-security-policy') || ''
        assert.ok(csp.includes(`connect-src 'self' ${cfAuthUrl}`))
        assert.ok(csp.includes('https://*.googleusercontent.com'))
        const statusJson = await statusRes.json()
        assert.equal(statusJson.authMode, 'cf-d1-auth')
        assert.equal(statusJson.googleEnabled, true)
        assert.equal(statusJson.emailEnabled, true)
        assert.equal(statusJson.authenticated, false)

        // 2. Unauth / forged JWT -> 401
        assert.equal((await fetch(`${baseUrl}/api/dashboard`)).status, 401)
        assert.equal(
            (await fetch(`${baseUrl}/api/dashboard`, { headers: { Authorization: `Bearer ${forgedJwt}` } })).status,
            401
        )

        // 3. Valid JWT not in allowlist -> 403
        const outsiderRes = await fetch(`${baseUrl}/api/dashboard`, {
            headers: { Authorization: `Bearer ${outsiderJwt}` },
        })
        assert.equal(outsiderRes.status, 403)
        const outsiderJson = await outsiderRes.json()
        assert.equal(outsiderJson.forbidden, true)

        // 4. Valid allowlisted JWT -> 200
        const adminRes = await fetch(`${baseUrl}/api/dashboard`, {
            headers: { Authorization: `Bearer ${adminJwt}` },
        })
        assert.equal(adminRes.status, 200)

        // 5. Legacy X-Admin-Token is rejected (token login mode removed)
        const legacyRes = await fetch(`${baseUrl}/api/dashboard`, {
            headers: { 'X-Admin-Token': 'legacy-admin-token' },
        })
        assert.equal(legacyRes.status, 401)
    } finally {
        await new Promise((resolve) => server.close(resolve))
    }
})

test('surveys & passive MCP demand repository: lifecycle, conflict lock, owner check, and JSON-RPC tools', async () => {
    const server = createDemoServer({
        ingestApiKey: 'test-mcp-key',
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address()
    const baseUrl = `http://127.0.0.1:${addr.port}`

    async function callMcp(method, params, apiKey = 'test-mcp-key', route = '/mcp/surveys') {
        const res = await fetch(`${baseUrl}${route}`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                ...(apiKey ? { 'X-API-Key': apiKey } : {}),
            },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) }),
        })
        return { status: res.status, body: await res.json() }
    }

    try {
        // 1. /mcp/surveys and /mcp require API key
        const unauthMcp = await callMcp('tools/list', undefined, '')
        assert.equal(unauthMcp.status, 401)
        const unauthHub = await callMcp('tools/list', undefined, '', '/mcp')
        assert.equal(unauthHub.status, 401)

        // 2. initialize + tools/list on /mcp/surveys and /mcp hub
        const initRes = await callMcp('initialize', { protocolVersion: '2025-03-26' })
        assert.equal(initRes.status, 200)
        assert.equal(initRes.body.result.serverInfo.name, 'posthog-survey-demand-mcp')

        const listToolsRes = await callMcp('tools/list')
        assert.equal(listToolsRes.body.result.tools.length, 7)

        const hubInitRes = await callMcp('initialize', { protocolVersion: '2025-03-26' }, 'test-mcp-key', '/mcp')
        assert.equal(hubInitRes.body.result.serverInfo.name, 'posthog-platform-mcp')
        const hubToolsRes = await callMcp('tools/list', undefined, 'test-mcp-key', '/mcp')
        assert.equal(hubToolsRes.body.result.tools.length, 14)

        // 3. Submit survey response via REST (creates pending demand + emits $survey_sent)
        const submitRes = await fetch(`${baseUrl}/api/surveys/responses`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-API-Key': 'test-mcp-key' },
            body: JSON.stringify({
                app_id: 'analyze-posthog',
                title: 'Add CSV export',
                priority: 'high',
                distinct_id: 'survey_tester_1',
                responses: [{ question_id: 'q_title', answer: 'Add CSV export' }],
            }),
        })
        assert.equal(submitRes.status, 201)
        const submitData = await submitRes.json()
        const demandId = submitData.demand.id
        assert.equal(submitData.demand.status, 'pending')
        assert.equal(submitData.demand.github_repo, 'gansxx/analyze_posthog')

        // 4. Passive pull via MCP list_demands
        const pullRes = await callMcp('tools/call', {
            name: 'list_demands',
            arguments: { app_id: 'analyze-posthog', status: 'pending' },
        })
        assert.equal(pullRes.body.result.isError, false)
        assert.equal(pullRes.body.result.structuredContent.demands.length, 1)

        // 5. Claim by Agent A succeeds and returns claim_token
        const claimA = await callMcp('tools/call', {
            name: 'claim_demand',
            arguments: { demand_id: demandId, agent_id: 'agent-alpha', agent_name: 'Agent Alpha' },
        })
        assert.equal(claimA.body.result.isError, false)
        const claimToken = claimA.body.result.structuredContent.demand.claim_token
        assert.ok(claimToken)

        // 6. Claim by Agent B while lease active returns conflict error
        const claimB = await callMcp('tools/call', {
            name: 'claim_demand',
            arguments: { demand_id: demandId, agent_id: 'agent-beta' },
        })
        assert.equal(claimB.body.result.isError, true)
        assert.ok(claimB.body.result.content[0].text.includes('CONFLICT'))

        // 7. Update status by wrong agent fails with FORBIDDEN
        const badUpdate = await callMcp('tools/call', {
            name: 'update_demand_status',
            arguments: { demand_id: demandId, agent_id: 'agent-beta', status: 'completed' },
        })
        assert.equal(badUpdate.body.result.isError, true)
        assert.ok(badUpdate.body.result.content[0].text.includes('FORBIDDEN'))

        // 8. Owner updates status to pr_opened then completed
        const prRes = await callMcp('tools/call', {
            name: 'update_demand_status',
            arguments: {
                demand_id: demandId,
                agent_id: 'agent-alpha',
                claim_token: claimToken,
                status: 'pr_opened',
                pr_url: 'https://github.com/gansxx/analyze_posthog/pull/99',
                pr_number: 99,
            },
        })
        assert.equal(prRes.body.result.isError, false)
        assert.equal(prRes.body.result.structuredContent.demand.status, 'pr_opened')

        const doneRes = await callMcp('tools/call', {
            name: 'update_demand_status',
            arguments: {
                demand_id: demandId,
                agent_id: 'agent-alpha',
                claim_token: claimToken,
                status: 'completed',
                note: 'Merged and deployed',
            },
        })
        assert.equal(doneRes.body.result.isError, false)
        assert.equal(doneRes.body.result.structuredContent.demand.status, 'completed')
        assert.equal(doneRes.body.result.structuredContent.demand.consumer_agent_id, 'agent-alpha')

        // 9. Public /api/surveys/active is readable without API key
        const activeRes = await fetch(`${baseUrl}/api/surveys/active?app_id=analyze-posthog`)
        assert.equal(activeRes.status, 200)
        const activeData = await activeRes.json()
        assert.equal(activeData.surveys.length, 1)

        // 10. Create custom survey bound to another repo
        const createSurv = await fetch(`${baseUrl}/api/surveys`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-API-Key': 'test-mcp-key' },
            body: JSON.stringify({
                name: 'FolioStream Feedback',
                app_id: 'foliostream',
                github_repo: 'gansxx/refer',
            }),
        })
        assert.equal(createSurv.status, 201)
        const appsRes = await callMcp('tools/call', { name: 'list_survey_apps', arguments: {} })
        assert.equal(appsRes.body.result.structuredContent.apps.length, 2)
    } finally {
        await new Promise((resolve) => server.close(resolve))
    }
})

test('multi-project isolation: separate buckets for events, sessions, heatmaps, replays, reset, and CRUD', async () => {
    const server = createDemoServer({
        ingestApiKey: 'proj-test-key',
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address()
    const baseUrl = `http://127.0.0.1:${addr.port}`

    try {
        // 1. Default project '1' exists and cannot be deleted
        const list1 = await (
            await fetch(`${baseUrl}/api/projects`, { headers: { 'X-API-Key': 'proj-test-key' } })
        ).json()
        assert.equal(list1.projects.length, 1)
        assert.equal(list1.projects[0].id, '1')

        const delDefault = await fetch(`${baseUrl}/api/projects/1`, {
            method: 'DELETE',
            headers: { 'X-API-Key': 'proj-test-key' },
        })
        assert.equal(delDefault.status, 400)

        // 2. Create second project
        const createRes = await fetch(`${baseUrl}/api/projects`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-API-Key': 'proj-test-key' },
            body: JSON.stringify({ name: 'FolioStream Staging', app_id: 'foliostream-staging' }),
        })
        assert.equal(createRes.status, 201)
        const proj2 = (await createRes.json()).project
        assert.ok(proj2.id && proj2.id !== '1')

        // 3. Capture 1 event into project '1' and 2 events into proj2
        await fetch(`${baseUrl}/api/capture`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-API-Key': 'proj-test-key', 'X-Project-Id': '1' },
            body: JSON.stringify({
                batch: [
                    {
                        event: '$pageview',
                        distinct_id: 'u_p1',
                        properties: { $current_url: 'https://p1.example.com/', $session_id: '0193a100-aaaa-7000-8000-000000000001' },
                    },
                ],
            }),
        })
        await fetch(`${baseUrl}/api/capture`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-API-Key': 'proj-test-key', 'X-Project-Id': proj2.id },
            body: JSON.stringify({
                batch: [
                    {
                        event: '$pageview',
                        distinct_id: 'u_p2_a',
                        properties: { $current_url: 'https://p2.example.com/', $session_id: '0193a100-bbbb-7000-8000-000000000001' },
                    },
                    {
                        event: '$pageview',
                        distinct_id: 'u_p2_b',
                        properties: { $current_url: 'https://p2.example.com/pricing', $session_id: '0193a100-bbbb-7000-8000-000000000002' },
                    },
                ],
            }),
        })

        // 4. Dashboard metrics are completely isolated
        const d1 = (await (await fetch(`${baseUrl}/api/dashboard?project_id=1`)).json()).metrics
        const d2 = (await (await fetch(`${baseUrl}/api/dashboard?project_id=${proj2.id}`)).json()).metrics
        assert.equal(d1.overview.totalEvents, 1)
        assert.equal(d1.overview.uniqueVisitors, 1)
        assert.equal(d2.overview.totalEvents, 2)
        assert.equal(d2.overview.uniqueVisitors, 2)

        // 5. Resetting proj2 does NOT wipe project '1'
        await fetch(`${baseUrl}/api/reset?project_id=${proj2.id}`, { method: 'POST' })
        const d1After = (await (await fetch(`${baseUrl}/api/dashboard?project_id=1`)).json()).metrics
        const d2After = (await (await fetch(`${baseUrl}/api/dashboard?project_id=${proj2.id}`)).json()).metrics
        assert.equal(d1After.overview.totalEvents, 1)
        assert.equal(d2After.overview.totalEvents, 0)

        // 6. Delete proj2 succeeds
        const del2 = await fetch(`${baseUrl}/api/projects/${proj2.id}`, {
            method: 'DELETE',
            headers: { 'X-API-Key': 'proj-test-key' },
        })
        assert.equal(del2.status, 200)
    } finally {
        await new Promise((resolve) => server.close(resolve))
    }
})

test('multi-route MCP v2: create_project key issuance, privilege separation, key rotation, and PostHog-style filtering', async () => {
    const { createServerProxyHandler } = await import('../sdk/dist/index.js')
    const server = createDemoServer({
        mcpApiKey: 'ctrl-mcp-key',
        ingestApiKey: 'global-ingest-key',
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address()
    const baseUrl = `http://127.0.0.1:${addr.port}`

    async function callMcp(path, method, params, apiKey = 'ctrl-mcp-key', extraHeaders = {}) {
        const res = await fetch(`${baseUrl}${path}`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                ...(apiKey ? { 'X-API-Key': apiKey } : {}),
                ...extraHeaders,
            },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) }),
        })
        return { status: res.status, body: await res.json() }
    }

    try {
        // 1. /mcp/projects advertises posthog-project-mcp and 6 tools
        const initProj = await callMcp('/mcp/projects', 'initialize', { protocolVersion: '2025-03-26' })
        assert.equal(initProj.body.result.serverInfo.name, 'posthog-project-mcp')
        const projTools = await callMcp('/mcp/projects', 'tools/list')
        assert.equal(projTools.body.result.tools.length, 6)
        assert.ok(projTools.body.result.tools.some((t) => t.name === 'create_project'))

        // 2. GET /mcp returns discovery manifest; SSE Accept returns 405
        const discRes = await fetch(`${baseUrl}/mcp`, { headers: { 'X-API-Key': 'ctrl-mcp-key' } })
        assert.equal(discRes.status, 200)
        const discJson = await discRes.json()
        assert.equal(discJson.serverInfo.name, 'posthog-platform-mcp')
        assert.ok(discJson.availableRoutes.includes('/mcp/projects'))
        assert.ok(discJson.availableRoutes.includes('/mcp/surveys'))

        const sseRes = await fetch(`${baseUrl}/mcp`, {
            headers: { 'X-API-Key': 'ctrl-mcp-key', Accept: 'text/event-stream' },
        })
        assert.equal(sseRes.status, 405)

        // 3. create_project issues one-time phk_... key, creates default survey, and omits secrets from snippets & project record
        const createRes = await callMcp('/mcp/projects', 'tools/call', {
            name: 'create_project',
            arguments: {
                name: 'Acme Web App',
                app_id: 'acme-web',
                github_repo: 'gansxx/acme-web',
                description: 'AI-onboarded project',
            },
        })
        assert.equal(createRes.body.result.isError, false)
        const created = createRes.body.result.structuredContent
        const projectId = created.project.id
        const issuedKey = created.credentials.ingest_api_key
        assert.ok(projectId && projectId !== '1')
        assert.ok(issuedKey.startsWith('phk_'))
        assert.ok(created.project.project_token.startsWith('phc_'))
        assert.equal(created.project.api_key_hash, undefined)
        assert.equal(created.project.has_api_key, true)
        assert.equal(created.survey.app_id, 'acme-web')
        assert.equal(created.survey.github_repo, 'gansxx/acme-web')
        assert.ok(!created.integration.frontend_snippet.includes(issuedKey))
        assert.ok(!created.integration.proxy_snippet.includes(issuedKey))

        // 4. list_projects and GET /api/projects never leak plaintext key or hash
        const listMcp = await callMcp('/mcp/projects', 'tools/call', { name: 'list_projects', arguments: {} })
        const listJsonStr = JSON.stringify(listMcp.body.result.structuredContent)
        assert.ok(!listJsonStr.includes(issuedKey))
        assert.ok(!listJsonStr.includes('api_key_hash'))

        const restList = await (await fetch(`${baseUrl}/api/projects`, { headers: { 'X-API-Key': 'ctrl-mcp-key' } })).text()
        assert.ok(!restList.includes(issuedKey))
        assert.ok(!restList.includes('api_key_hash'))

        // 5. Project key auto-routes /api/capture without X-Project-Id
        const capRes = await fetch(`${baseUrl}/api/capture`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-API-Key': issuedKey,
            },
            body: JSON.stringify({
                batch: [
                    {
                        event: '$pageview',
                        distinct_id: 'acme_user_1',
                        properties: { $current_url: 'https://acme.example.com/', $session_id: '0193a200-0001-7000-8000-000000000001' },
                    },
                ],
            }),
        })
        assert.equal(capRes.status, 200)
        const capData = await capRes.json()
        assert.equal(capData.project_id, projectId)

        // Verify via /mcp/analytics get_project_metrics
        const metricsRes = await callMcp('/mcp/analytics', 'tools/call', {
            name: 'get_project_metrics',
            arguments: { project_id: projectId },
        })
        assert.equal(metricsRes.body.result.isError, false)
        assert.equal(metricsRes.body.result.structuredContent.metrics.overview.totalEvents, 1)

        // 6. Mismatched X-Project-Id with project key -> 403
        const crossProjRes = await fetch(`${baseUrl}/api/capture`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-API-Key': issuedKey,
                'X-Project-Id': '1',
            },
            body: JSON.stringify({ event: '$pageview', distinct_id: 'attacker' }),
        })
        assert.equal(crossProjRes.status, 403)

        // 7. Privilege separation: project key cannot access /mcp or /api/projects
        const projKeyOnMcp = await callMcp('/mcp', 'tools/list', undefined, issuedKey)
        assert.equal(projKeyOnMcp.status, 401)
        const projKeyOnProjects = await fetch(`${baseUrl}/api/projects`, {
            headers: { 'X-API-Key': issuedKey },
        })
        assert.equal(projKeyOnProjects.status, 401)

        // 8. SDK createServerProxyHandler without projectId does NOT inject project_id=1
        const proxyHandler = createServerProxyHandler({
            targetBaseUrl: baseUrl,
            apiKey: issuedKey,
        })
        const proxiedRes = await proxyHandler(
            new Request('https://app.example.com/api/analytics-proxy/api/capture', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    batch: [
                        {
                            event: '$pageview',
                            distinct_id: 'acme_user_2',
                            properties: { $current_url: 'https://acme.example.com/pricing', $session_id: '0193a200-0002-7000-8000-000000000002' },
                        },
                    ],
                }),
            }),
            '/api/capture'
        )
        assert.equal(proxiedRes.status, 200)
        const proxiedJson = await proxiedRes.json()
        assert.equal(proxiedJson.project_id, projectId)

        // 9. rotate_project_key invalidates old key and activates new key
        const rotateRes = await callMcp('/mcp/projects', 'tools/call', {
            name: 'rotate_project_key',
            arguments: { project_id: projectId },
        })
        assert.equal(rotateRes.body.result.isError, false)
        const newKey = rotateRes.body.result.structuredContent.credentials.ingest_api_key
        assert.ok(newKey.startsWith('phk_') && newKey !== issuedKey)

        const oldKeyCap = await fetch(`${baseUrl}/api/capture`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-API-Key': issuedKey },
            body: JSON.stringify({ event: '$pageview', distinct_id: 'old_key' }),
        })
        assert.equal(oldKeyCap.status, 401)

        const newKeyCap = await fetch(`${baseUrl}/api/capture`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-API-Key': newKey },
            body: JSON.stringify({ event: '$pageview', distinct_id: 'new_key' }),
        })
        assert.equal(newKeyCap.status, 200)

        // 10. PostHog-style filtering: ?features=workspace, ?features=surveys&readonly=true, X-PostHog-Read-Only, ?tools=
        const wsTools = await callMcp('/mcp?features=workspace', 'tools/list')
        assert.equal(wsTools.body.result.tools.length, 6)

        const roSurveyTools = await callMcp('/mcp?features=surveys&readonly=true', 'tools/list')
        assert.equal(roSurveyTools.body.result.tools.length, 3)
        const blockedClaim = await callMcp('/mcp?features=surveys&readonly=true', 'tools/call', {
            name: 'claim_demand',
            arguments: { demand_id: 'dem_fake', agent_id: 'a1' },
        })
        assert.equal(blockedClaim.body.result.isError, true)
        assert.ok(blockedClaim.body.result.content[0].text.includes('READ_ONLY_MODE'))

        const headerRoCreate = await callMcp(
            '/mcp/projects',
            'tools/call',
            { name: 'create_project', arguments: { name: 'Blocked' } },
            'ctrl-mcp-key',
            { 'X-PostHog-Read-Only': 'true' }
        )
        assert.equal(headerRoCreate.body.result.isError, true)
        assert.ok(headerRoCreate.body.result.content[0].text.includes('READ_ONLY_MODE'))

        const explicitTools = await callMcp('/mcp?tools=create_project,get_project_metrics', 'tools/list')
        assert.deepEqual(
            explicitTools.body.result.tools.map((t) => t.name).sort(),
            ['create_project', 'get_project_metrics']
        )
    } finally {
        await new Promise((resolve) => server.close(resolve))
    }
})

test('people store: $identify alias merge, $set_once immutability, $set overwrite, $unset, and project isolation', () => {
    const store = createPeopleStore()
    store.ingestEvent(
        '1',
        {
            event: '$pageview',
            distinct_id: 'anon_xyz',
            timestamp: '2026-12-10T10:00:00.000Z',
            person_mode: 'full',
            properties: {
                $session_id: 's1',
                $set: { utm_source: 'google' },
                $set_once: { $initial_utm_source: 'google', $initial_pathname: '/' },
            },
        },
        {}
    )
    store.ingestEvent(
        '1',
        {
            event: '$identify',
            distinct_id: 'user_42',
            timestamp: '2026-12-10T10:05:00.000Z',
            person_mode: 'full',
            properties: {
                $session_id: 's1',
                $anon_distinct_id: 'anon_xyz',
                $set: { email: 'alice@acme.io', name: 'Alice', plan: 'pro', temp_flag: 'drop_me' },
                $set_once: { $initial_utm_source: 'direct' },
                $unset: ['temp_flag'],
            },
        },
        { properties: { $anon_distinct_id: 'anon_xyz' } }
    )
    // Same distinct_id in project '2' stays isolated
    store.ingestEvent('2', {
        event: '$pageview',
        distinct_id: 'user_42',
        timestamp: '2026-12-10T10:06:00.000Z',
        person_mode: 'full',
        properties: { $set: { plan: 'free' } },
    })

    const p1List = store.listPeople('1')
    assert.equal(p1List.summary.total, 1)
    assert.equal(p1List.summary.identified, 1)
    const p1 = p1List.people[0]
    assert.deepEqual(p1.distinct_ids.sort(), ['anon_xyz', 'user_42'])
    assert.equal(p1.event_count, 2)
    assert.equal(p1.email, 'alice@acme.io')
    assert.equal(p1.properties.plan, 'pro')
    assert.equal(p1.properties.$initial_utm_source, 'google')
    assert.equal('temp_flag' in p1.properties, false)

    const p2 = store.getPerson('2', 'user_42')
    assert.ok(p2)
    assert.equal(p2.properties.plan, 'free')
    assert.notEqual(p2.id, p1.id)
})

test('product, marketing, and heatmap analytics engines compute accurate metrics and attribution', () => {
    const batch = processWebAnalyticsBatch(
        [
            {
                event: '$pageview',
                distinct_id: 'm1',
                timestamp: '2026-12-10T10:00:00.000Z',
                properties: {
                    $current_url: 'https://demo.app/?utm_source=google&utm_medium=cpc&utm_campaign=search_q4&gclid=gc1',
                    $session_id: '0193b100-0001-7000-8000-000000000001',
                    $viewport_width: 1280,
                    $viewport_height: 800,
                    $heatmap_data: {
                        'https://demo.app/': [{ x: 320, y: 160, target_fixed: false, type: 'click' }],
                    },
                },
            },
            {
                event: '$autocapture',
                distinct_id: 'm1',
                timestamp: '2026-12-10T10:00:10.000Z',
                properties: {
                    $current_url: 'https://demo.app/',
                    $session_id: '0193b100-0001-7000-8000-000000000001',
                    $device_type: 'Desktop',
                    $elements: [{ tag_name: 'button', $el_text: 'Start Free', attr__class: 'btn-primary' }],
                },
            },
            {
                event: '$pageview',
                distinct_id: 'm1',
                timestamp: '2026-12-10T10:01:00.000Z',
                properties: {
                    $current_url: 'https://demo.app/pricing',
                    $session_id: '0193b100-0002-7000-8000-000000000002',
                    $referring_domain: 'chat.openai.com',
                    utm_source: 'chatgpt.com',
                    utm_campaign: 'ai_ref',
                    $viewport_width: 1280,
                    $viewport_height: 800,
                    $prev_pageview_pathname: '/',
                    $prev_pageview_max_scroll: 600,
                },
            },
            {
                event: 'signup_completed',
                distinct_id: 'm1',
                timestamp: '2026-12-10T10:01:30.000Z',
                properties: {
                    $current_url: 'https://demo.app/signup',
                    $session_id: '0193b100-0002-7000-8000-000000000002',
                    plan: 'pro',
                    revenue: 100,
                },
            },
        ],
        { projectId: 'proj_x' }
    )

    // Heatmap analytics tags project_id and parses clickmap
    assert.equal(batch.heatmapEvents[0].project_id, 'proj_x')
    const hm = computeHeatmapAnalytics({ events: batch.events, heatmapEvents: batch.heatmapEvents })
    assert.equal(hm.summary.clickCount, 1)
    assert.equal(hm.summary.scrollSampleCount, 1)
    assert.equal(hm.topElements[0].text, 'Start Free')

    // Product analytics
    const pa = computeProductAnalytics({ events: batch.events, sessions: batch.sessions })
    assert.equal(pa.funnels.overallConversionPct, 100)
    assert.ok(pa.trends.buckets.length > 0)
    assert.ok(pa.retention.cohorts.length > 0)
    assert.ok(pa.lifecycle.length > 0)
    assert.ok(pa.paths.transitions.length > 0)

    // Marketing analytics: first_touch vs last_touch vs linear
    const campaignCosts = [
        { id: 'c1', campaign: 'search_q4', source: 'google', medium: 'cpc', platform: 'Google Ads', channelType: 'Paid Search', cost: 50, impressions: 1000, clicks: 100 },
    ]
    const mktFirst = computeMarketingAnalytics({ events: batch.events, sessions: batch.sessions, campaignCosts }, { attributionModel: 'first_touch' })
    const mktLast = computeMarketingAnalytics({ events: batch.events, sessions: batch.sessions, campaignCosts }, { attributionModel: 'last_touch' })
    const mktLinear = computeMarketingAnalytics({ events: batch.events, sessions: batch.sessions, campaignCosts }, { attributionModel: 'linear' })

    const sFirst = mktFirst.campaigns.find((c) => c.campaign === 'search_q4')
    const sLast = mktLast.campaigns.find((c) => c.campaign === 'search_q4')
    const sLinear = mktLinear.campaigns.find((c) => c.campaign === 'search_q4')
    assert.equal(sFirst.conversions, 1)
    assert.equal(sFirst.roas, 2)
    assert.equal(sFirst.ctrPct, 10)
    assert.equal(sFirst.cpc, 0.5)
    assert.equal(sLast.conversions, 0)
    assert.equal(sLinear.conversions, 0.5)
})

test('workflows engine: SSRF guard and loop prevention', async () => {
    assert.equal(isSafeWebhookUrl('http://127.0.0.1:8080/hook'), false)
    assert.equal(isSafeWebhookUrl('http://169.254.169.254/latest/meta-data'), false)
    assert.equal(isSafeWebhookUrl('https://hooks.example.com/ok'), true)

    const wfStore = createWorkflowStore()
    const wf = wfStore.createWorkflow('1', { template_id: 'tpl_onboarding_pro', status: 'active' })
    assert.ok(wf.id)

    // Events emitted by workflows must NOT re-trigger workflows
    const skipped = await wfStore.evaluateEventForProject('1', {
        event: 'signup_completed',
        distinct_id: 'loop_user',
        properties: { plan: 'pro', $from_workflow_id: wf.id },
    })
    assert.equal(skipped.length, 0)

    // Live SSRF block when dry_run is false
    const badWf = wfStore.createWorkflow('1', {
        name: 'Bad SSRF Webhook',
        status: 'active',
        trigger: { type: 'event', event_name: 'custom_ping', filters: [] },
        actions: [
            { id: 'w1', type: 'http_webhook', name: 'Bad Hook', config: { url: 'http://127.0.0.1:9999/secret', dry_run: false } },
        ],
    })
    const run = await wfStore.testWorkflow('1', badWf.id, { event: 'custom_ping', distinct_id: 'u1' })
    assert.equal(run.status, 'failed')
    assert.equal(run.steps[0].status, 'error')
})

test('full multi-project isolation across product, marketing, events, heatmaps, people, workflows, and surveys', async () => {
    const server = createDemoServer({ ingestApiKey: 'iso-key' })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address()
    const baseUrl = `http://127.0.0.1:${addr.port}`
    const h = (pid) => ({ 'Content-Type': 'application/json', 'X-API-Key': 'iso-key', 'X-Project-Id': pid })

    try {
        // Create Project B
        const projRes = await fetch(`${baseUrl}/api/projects`, {
            method: 'POST',
            headers: h('1'),
            body: JSON.stringify({ name: 'Project Beta', app_id: 'beta-app' }),
        })
        assert.equal(projRes.status, 201)
        const projB = (await projRes.json()).project.id

        // Create active workflow ONLY in Project A ('1')
        const wfRes = await fetch(`${baseUrl}/api/workflows`, {
            method: 'POST',
            headers: h('1'),
            body: JSON.stringify({ template_id: 'tpl_rageclick_demand', status: 'active' }),
        })
        assert.equal(wfRes.status, 201)

        // Create survey ONLY in Project B
        const survBRes = await fetch(`${baseUrl}/api/surveys`, {
            method: 'POST',
            headers: h(projB),
            body: JSON.stringify({ name: 'Beta Survey', app_id: 'beta-app', github_repo: 'gansxx/beta' }),
        })
        assert.equal(survBRes.status, 201)

        // Add campaign spend ONLY in Project A
        await fetch(`${baseUrl}/api/marketing-analytics/campaigns`, {
            method: 'POST',
            headers: h('1'),
            body: JSON.stringify({ campaign: 'alpha_camp', cost: 200, impressions: 5000, clicks: 200 }),
        })

        // Trigger rageclick in Project A -> should execute workflow -> tag person + create demand in Project A
        await fetch(`${baseUrl}/api/capture`, {
            method: 'POST',
            headers: h('1'),
            body: JSON.stringify({
                batch: [
                    {
                        event: '$rageclick',
                        distinct_id: 'shared_user_id',
                        properties: {
                            $current_url: 'https://alpha.example.com/pricing',
                            $session_id: '0193c100-0001-7000-8000-000000000001',
                            $viewport_width: 1280,
                            $viewport_height: 800,
                            $heatmap_data: {
                                'https://alpha.example.com/pricing': [{ x: 200, y: 120, target_fixed: false, type: 'rageclick' }],
                            },
                        },
                    },
                ],
            }),
        })

        // Capture a pageview in Project B with SAME distinct_id
        await fetch(`${baseUrl}/api/capture`, {
            method: 'POST',
            headers: h(projB),
            body: JSON.stringify({
                batch: [
                    {
                        event: '$pageview',
                        distinct_id: 'shared_user_id',
                        properties: { $current_url: 'https://beta.example.com/', $session_id: '0193c200-0001-7000-8000-000000000001' },
                    },
                ],
            }),
        })

        // Verify strict isolation across EVERY module
        const evA = await (await fetch(`${baseUrl}/api/events`, { headers: h('1') })).json()
        const evB = await (await fetch(`${baseUrl}/api/events`, { headers: h(projB) })).json()
        assert.equal(evA.total, 1)
        assert.equal(evB.total, 1)

        const hmA = (await (await fetch(`${baseUrl}/api/heatmaps`, { headers: h('1') })).json()).data
        const hmB = (await (await fetch(`${baseUrl}/api/heatmaps`, { headers: h(projB) })).json()).data
        assert.equal(hmA.summary.rageclickCount, 1)
        assert.equal(hmB.summary.totalPoints, 0)

        const paA = (await (await fetch(`${baseUrl}/api/product-analytics`, { headers: h('1') })).json()).data
        const paB = (await (await fetch(`${baseUrl}/api/product-analytics`, { headers: h(projB) })).json()).data
        assert.equal(paA.summary.totalEvents, 1)
        assert.equal(paB.summary.totalEvents, 1)

        const mktA = (await (await fetch(`${baseUrl}/api/marketing-analytics`, { headers: h('1') })).json()).data
        const mktB = (await (await fetch(`${baseUrl}/api/marketing-analytics`, { headers: h(projB) })).json()).data
        assert.equal(mktA.overview.totalSpend, 200)
        assert.equal(mktB.overview.totalSpend, 0)

        const pA = await (await fetch(`${baseUrl}/api/people/shared_user_id`, { headers: h('1') })).json()
        const pB = await (await fetch(`${baseUrl}/api/people/shared_user_id`, { headers: h(projB) })).json()
        assert.equal(pA.person.properties.ux_friction_flagged, true)
        assert.equal(pB.person.properties.ux_friction_flagged, undefined)

        const wfRunsA = await (await fetch(`${baseUrl}/api/workflows/runs`, { headers: h('1') })).json()
        const wfRunsB = await (await fetch(`${baseUrl}/api/workflows/runs`, { headers: h(projB) })).json()
        assert.equal(wfRunsA.runs.length, 1)
        assert.equal(wfRunsA.runs[0].status, 'succeeded')
        assert.equal(wfRunsB.runs.length, 0)

        const survA = await (await fetch(`${baseUrl}/api/surveys`, { headers: h('1') })).json()
        const survB = await (await fetch(`${baseUrl}/api/surveys`, { headers: h(projB) })).json()
        assert.ok(survA.surveys.every((s) => s.name !== 'Beta Survey'))
        assert.equal(survB.surveys.length, 1)
        assert.equal(survB.surveys[0].name, 'Beta Survey')

        const demA = await (await fetch(`${baseUrl}/api/surveys/demands`, { headers: h('1') })).json()
        const demB = await (await fetch(`${baseUrl}/api/surveys/demands`, { headers: h(projB) })).json()
        assert.equal(demA.demands.length, 1)
        assert.equal(demB.demands.length, 0)

        // Resetting Project B does NOT touch Project A
        await fetch(`${baseUrl}/api/reset`, { method: 'POST', headers: h(projB) })
        const evAAfter = await (await fetch(`${baseUrl}/api/events`, { headers: h('1') })).json()
        const evBAfter = await (await fetch(`${baseUrl}/api/events`, { headers: h(projB) })).json()
        assert.equal(evAAfter.total, 1)
        assert.equal(evBAfter.total, 0)

        // Deleting Project B cleans up Project B surveys/workflows/people without touching Project A
        const delRes = await fetch(`${baseUrl}/api/projects/${projB}`, { method: 'DELETE', headers: h('1') })
        assert.equal(delRes.status, 200)
        const demAAfter = await (await fetch(`${baseUrl}/api/surveys/demands`, { headers: h('1') })).json()
        assert.equal(demAAfter.demands.length, 1)
    } finally {
        await new Promise((resolve) => server.close(resolve))
    }
})
