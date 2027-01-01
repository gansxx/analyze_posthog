import test from 'node:test'
import assert from 'node:assert/strict'

import { createRelayHandler } from '../aliyun-fc-relay/index.js'

const UPSTREAM = 'https://posthog-web-analytics-154630058653.us-central1.run.app'

function makeFetchRecorder(responder) {
    const calls = []
    const fetchImpl = async (url, init = {}) => {
        calls.push({ url, init })
        return responder(url, init, calls.length)
    }
    return { fetchImpl, calls }
}

test('GET /health and /api/health respond locally without calling upstream', async () => {
    const { fetchImpl, calls } = makeFetchRecorder(() => new Response('should not run'))
    const handler = createRelayHandler({ fetchImpl, env: { UPSTREAM_BASE_URL: UPSTREAM } })

    for (const path of ['/health', '/api/health']) {
        const res = await handler({
            rawPath: path,
            requestContext: { http: { method: 'GET', path } },
        })
        assert.equal(res.statusCode, 200)
        assert.equal(res.isBase64Encoded, false)
        assert.equal(res.headers['x-relay-region'], 'cn-hongkong')
        const body = JSON.parse(res.body)
        assert.equal(body.ok, true)
        assert.equal(body.service, 'posthog-hk-relay')
        assert.equal(body.region, 'cn-hongkong')
        assert.equal(body.upstream, UPSTREAM)
    }
    assert.equal(calls.length, 0)
})

test('OPTIONS /api/capture returns 204 CORS preflight and rejects disallowed origins', async () => {
    const { fetchImpl, calls } = makeFetchRecorder(() => new Response('unused'))

    const openHandler = createRelayHandler({
        fetchImpl,
        env: { UPSTREAM_BASE_URL: UPSTREAM, ALLOWED_ORIGINS: '*' },
    })
    const openRes = await openHandler({
        rawPath: '/api/capture',
        headers: { Origin: 'https://example.com' },
        requestContext: { http: { method: 'OPTIONS', path: '/api/capture' } },
    })
    assert.equal(openRes.statusCode, 204)
    assert.equal(openRes.headers['access-control-allow-origin'], '*')
    assert.match(openRes.headers['access-control-allow-headers'], /X-API-Key/i)
    assert.equal(openRes.body, '')

    const restrictedHandler = createRelayHandler({
        fetchImpl,
        env: {
            UPSTREAM_BASE_URL: UPSTREAM,
            ALLOWED_ORIGINS: 'https://allowed.example.com,https://app.example.com',
        },
    })
    const okRes = await restrictedHandler({
        rawPath: '/api/capture',
        headers: { origin: 'https://allowed.example.com' },
        requestContext: { http: { method: 'OPTIONS', path: '/api/capture' } },
    })
    assert.equal(okRes.statusCode, 204)
    assert.equal(okRes.headers['access-control-allow-origin'], 'https://allowed.example.com')

    const deniedRes = await restrictedHandler({
        rawPath: '/api/capture',
        headers: { Origin: 'https://evil.example.com' },
        requestContext: { http: { method: 'OPTIONS', path: '/api/capture' } },
    })
    assert.equal(deniedRes.statusCode, 403)
    assert.equal(calls.length, 0)
})

test('POST /api/capture forwards headers, base64 body, client IP, and strips browser Origin/Host', async () => {
    const { fetchImpl, calls } = makeFetchRecorder(() => {
        return new Response(JSON.stringify({ ok: true, captured: 1 }), {
            status: 200,
            headers: {
                'content-type': 'application/json; charset=utf-8',
                'content-encoding': 'gzip',
                'content-length': '999',
                'access-control-allow-origin': 'https://old.example.com',
            },
        })
    })

    const handler = createRelayHandler({ fetchImpl, env: { UPSTREAM_BASE_URL: UPSTREAM } })
    const rawPayload = JSON.stringify({ event: 'page_view', project_id: '42' })

    const res = await handler(
        JSON.stringify({
            rawPath: '/api/capture',
            rawQueryString: 'project_id=42',
            isBase64Encoded: true,
            body: Buffer.from(rawPayload, 'utf8').toString('base64'),
            headers: {
                Host: 'posthog-hk-relay.cn-hongkong.fcapp.run',
                Origin: 'https://client.example.com',
                'Content-Type': 'application/json',
                'Accept-Encoding': 'gzip, br',
                'X-API-Key': 'phk_test_key_placeholder',
                'X-Project-Id': '42',
                Authorization: 'Bearer test-jwt',
            },
            requestContext: {
                http: {
                    method: 'POST',
                    path: '/api/capture',
                    sourceIp: '203.0.113.9',
                },
            },
        })
    )

    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, `${UPSTREAM}/api/capture?project_id=42`)
    assert.equal(calls[0].init.method, 'POST')
    assert.equal(calls[0].init.headers['x-api-key'], 'phk_test_key_placeholder')
    assert.equal(calls[0].init.headers['x-project-id'], '42')
    assert.equal(calls[0].init.headers['authorization'], 'Bearer test-jwt')
    assert.equal(calls[0].init.headers['x-forwarded-for'], '203.0.113.9')
    assert.equal(calls[0].init.headers['origin'], undefined)
    assert.equal(calls[0].init.headers['host'], undefined)
    assert.equal(calls[0].init.headers['accept-encoding'], undefined)
    assert.equal(Buffer.from(calls[0].init.body).toString('utf8'), rawPayload)

    assert.equal(res.statusCode, 200)
    assert.equal(res.isBase64Encoded, false)
    assert.equal(res.headers['x-relay-service'], 'posthog-hk-relay')
    assert.equal(res.headers['x-relay-region'], 'cn-hongkong')
    assert.equal(res.headers['access-control-allow-origin'], '*')
    assert.equal(res.headers['content-encoding'], undefined)
    assert.equal(res.headers['content-length'], undefined)
    assert.deepEqual(JSON.parse(res.body), { ok: true, captured: 1 })
})

test('forwards all allowed data, survey, SDK, and MCP routes cleanly', async () => {
    const { fetchImpl, calls } = makeFetchRecorder((url) => {
        if (url.includes('/sdk/')) {
            return new Response('export const ok = true;', {
                status: 200,
                headers: { 'content-type': 'application/javascript; charset=utf-8' },
            })
        }
        return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
        })
    })
    const handler = createRelayHandler({ fetchImpl, env: { UPSTREAM_BASE_URL: UPSTREAM } })

    const cases = [
        { method: 'POST', rawPath: '/api/replay/capture', body: '{}' },
        { method: 'GET', rawPath: '/api/surveys/active', rawQueryString: 'app_id=demo' },
        { method: 'POST', rawPath: '/api/surveys/responses', body: '{}' },
        { method: 'GET', rawPath: '/sdk/posthog-stateless-sdk.js' },
        { method: 'POST', rawPath: '/mcp/analytics', body: '{}' },
        { method: 'POST', rawPath: '/mcp', body: '{}' },
    ]

    for (const c of cases) {
        const res = await handler({
            rawPath: c.rawPath,
            rawQueryString: c.rawQueryString || '',
            body: c.body,
            requestContext: { http: { method: c.method, path: c.rawPath } },
        })
        assert.equal(res.statusCode, 200, `expected 200 for ${c.method} ${c.rawPath}`)
        assert.equal(res.headers['x-relay-region'], 'cn-hongkong')
    }

    assert.equal(calls.length, cases.length)
    assert.equal(calls[1].url, `${UPSTREAM}/api/surveys/active?app_id=demo`)
    assert.equal(calls[3].url, `${UPSTREAM}/sdk/posthog-stateless-sdk.js`)
    assert.equal(calls[4].url, `${UPSTREAM}/mcp/analytics`)
})

test('blocks disallowed routes and traversal attempts without hitting upstream', async () => {
    const { fetchImpl, calls } = makeFetchRecorder(() => new Response('should not run'))
    const handler = createRelayHandler({ fetchImpl, env: { UPSTREAM_BASE_URL: UPSTREAM } })

    for (const path of ['/dashboard', '/api/dashboard', '/api/projects', '/api/state', '/']) {
        const res = await handler({
            rawPath: path,
            requestContext: { http: { method: 'GET', path } },
        })
        assert.equal(res.statusCode, 403, `expected 403 for ${path}`)
    }

    for (const path of ['/../api/capture', '/sdk/../api/projects', '/api/%2e%2e/state']) {
        const res = await handler({
            rawPath: path,
            requestContext: { http: { method: 'GET', path } },
        })
        assert.equal(res.statusCode, 400, `expected 400 for ${path}`)
    }

    assert.equal(calls.length, 0)
})

test('returns 504 on upstream timeout and 502 on upstream network error', async () => {
    const timeoutErr = new Error('timed out')
    timeoutErr.name = 'TimeoutError'
    const timeoutHandler = createRelayHandler({
        env: { UPSTREAM_BASE_URL: UPSTREAM },
        fetchImpl: async () => {
            throw timeoutErr
        },
    })
    const timeoutRes = await timeoutHandler({
        rawPath: '/api/capture',
        body: '{}',
        requestContext: { http: { method: 'POST', path: '/api/capture' } },
    })
    assert.equal(timeoutRes.statusCode, 504)
    assert.equal(JSON.parse(timeoutRes.body).error, 'Upstream timeout')

    const netHandler = createRelayHandler({
        env: { UPSTREAM_BASE_URL: UPSTREAM },
        fetchImpl: async () => {
            throw new TypeError('fetch failed')
        },
    })
    const netRes = await netHandler({
        rawPath: '/api/capture',
        body: '{}',
        requestContext: { http: { method: 'POST', path: '/api/capture' } },
    })
    assert.equal(netRes.statusCode, 502)
    assert.equal(JSON.parse(netRes.body).error, 'Upstream request failed')
})
