/**
 * Analyze PostHog Stateless SDK (Zero-Dependency ESM)
 *
 * Supports:
 *   - Web Analytics capture ($pageview, $autocapture, $identify, $web_vitals, custom events)
 *   - Multi-project routing via `projectId`
 *   - Survey fetching, submission, and lightweight PostHog-style popover widget
 *   - Server-to-Server (S2S) proxy helper for Cloudflare Workers / Node.js
 */

function randomId(prefix = 'id') {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) {
        return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`
    }
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
}

export function createAnalyticsClient(options = {}) {
    const endpoint = String(options.endpoint || '').trim().replace(/\/+$/, '')
    const appId = String(options.appId || 'default-app').trim()
    const projectId = options.projectId !== undefined && options.projectId !== null ? String(options.projectId).trim() : ''
    const projectToken = options.projectToken ? String(options.projectToken).trim() : ''
    const apiKey = options.apiKey ? String(options.apiKey).trim() : ''
    const fetchImpl = options.fetch || (typeof fetch !== 'undefined' ? fetch.bind(globalThis) : null)

    if (!endpoint) {
        throw new Error('createAnalyticsClient: `endpoint` is required (your backend proxy or service URL)')
    }
    if (!fetchImpl) {
        throw new Error('createAnalyticsClient: global `fetch` is unavailable')
    }

    let distinctId = String(options.distinctId || '').trim() || loadOrCreateDistinctId()
    let sessionId = randomId('sess')
    let activeWidgetEl = null

    function loadOrCreateDistinctId() {
        const key = `ph_stateless_did_${appId}`
        try {
            if (typeof localStorage !== 'undefined') {
                const existing = localStorage.getItem(key)
                if (existing) return existing
                const created = randomId('anon')
                localStorage.setItem(key, created)
                return created
            }
        } catch {
            // ignore storage errors
        }
        return randomId('anon')
    }

    function buildHeaders() {
        const headers = {
            'Content-Type': 'application/json',
        }
        if (projectId) {
            headers['X-Project-Id'] = projectId
        }
        if (apiKey) {
            headers['X-API-Key'] = apiKey
        }
        return headers
    }

    async function capture(event, properties = {}, extra = {}) {
        const currentUrl =
            properties.$current_url || (typeof window !== 'undefined' ? window.location.href : undefined)
        const referrer =
            properties.$referrer !== undefined
                ? properties.$referrer
                : typeof document !== 'undefined'
                  ? document.referrer
                  : ''

        const payload = {
            ...(projectId ? { project_id: projectId } : {}),
            batch: [
                {
                    event,
                    distinct_id: extra.distinct_id || distinctId,
                    timestamp: new Date().toISOString(),
                    ...(extra.$set ? { $set: extra.$set } : {}),
                    ...(extra.$set_once ? { $set_once: extra.$set_once } : {}),
                    properties: {
                        $session_id: sessionId,
                        $current_url: currentUrl,
                        $referrer: referrer,
                        $lib: 'posthog-stateless-sdk',
                        $app_id: appId,
                        ...(projectToken ? { $project_token: projectToken } : {}),
                        ...properties,
                    },
                },
            ],
        }

        const res = await fetchImpl(`${endpoint}/api/capture`, {
            method: 'POST',
            headers: buildHeaders(),
            body: JSON.stringify(payload),
        })
        if (!res.ok) {
            throw new Error(`capture failed (${res.status}): ${await res.text().catch(() => '')}`)
        }
        return res.json()
    }

    function pageview(extraProps = {}) {
        return capture('$pageview', extraProps)
    }

    function identify(userId, traits = {}) {
        const prev = distinctId
        distinctId = String(userId)
        return capture(
            '$identify',
            { $anon_distinct_id: prev },
            { distinct_id: distinctId, $set: traits }
        )
    }

    function captureWebVitals(metrics = {}) {
        return capture('$web_vitals', {
            ...(typeof metrics.lcp === 'number' ? { $web_vitals_LCP_value: metrics.lcp } : {}),
            ...(typeof metrics.fcp === 'number' ? { $web_vitals_FCP_value: metrics.fcp } : {}),
            ...(typeof metrics.inp === 'number' ? { $web_vitals_INP_value: metrics.inp } : {}),
            ...(typeof metrics.cls === 'number' ? { $web_vitals_CLS_value: metrics.cls } : {}),
        })
    }

    function startAutoTracking() {
        if (typeof window === 'undefined' || typeof document === 'undefined') {
            return () => {}
        }
        void pageview()
        const onClick = (e) => {
            const target = e.target instanceof Element ? e.target.closest('button, a, [data-ph-track]') : null
            if (!target) return
            void capture('$autocapture', {
                $event_type: 'click',
                $elements: [
                    {
                        tag_name: target.tagName.toLowerCase(),
                        $el_text: (target.textContent || '').trim().slice(0, 120),
                        ...(target.id ? { attr__id: target.id } : {}),
                        ...(typeof target.className === 'string' && target.className.trim()
                            ? { attr__class: target.className.trim() }
                            : {}),
                    },
                ],
            })
        }
        document.addEventListener('click', onClick, true)
        return () => document.removeEventListener('click', onClick, true)
    }

    async function getActiveSurveys(overrideAppId = appId) {
        const qs = new URLSearchParams({ app_id: overrideAppId })
        const res = await fetchImpl(`${endpoint}/api/surveys/active?${qs.toString()}`, {
            method: 'GET',
            headers: apiKey ? { 'X-API-Key': apiKey } : undefined,
        })
        if (!res.ok) {
            throw new Error(`getActiveSurveys failed (${res.status})`)
        }
        const data = await res.json()
        return data.surveys || []
    }

    async function submitSurveyResponse(input = {}) {
        const res = await fetchImpl(`${endpoint}/api/surveys/responses`, {
            method: 'POST',
            headers: buildHeaders(),
            body: JSON.stringify({
                app_id: input.app_id || appId,
                survey_id: input.survey_id,
                title: input.title,
                summary: input.summary,
                priority: input.priority,
                tags: input.tags,
                responses: input.responses || [],
                distinct_id: input.distinct_id || distinctId,
                current_url: typeof window !== 'undefined' ? window.location.href : undefined,
                metadata: input.metadata || {},
            }),
        })
        if (!res.ok) {
            throw new Error(`submitSurveyResponse failed (${res.status}): ${await res.text().catch(() => '')}`)
        }
        return res.json()
    }

    async function mountSurveyWidget(widgetOpts = {}) {
        if (typeof document === 'undefined') {
            throw new Error('mountSurveyWidget can only run in a browser environment')
        }
        const surveys = widgetOpts.survey
            ? [widgetOpts.survey]
            : await getActiveSurveys(widgetOpts.appId || appId)
        const survey = surveys[0]
        if (!survey) return null

        if (activeWidgetEl) {
            activeWidgetEl.remove()
            activeWidgetEl = null
        }

        const wrap = document.createElement('div')
        wrap.style.cssText =
            'position:fixed;right:20px;bottom:20px;z-index:2147483000;width:340px;max-width:calc(100vw - 32px);background:#fff;border:1px solid #dfdfd8;border-radius:12px;box-shadow:0 16px 40px rgba(29,31,39,0.16);padding:16px;font-family:system-ui,-apple-system,sans-serif;color:#1d1f27;'

        const header = document.createElement('div')
        header.style.cssText = 'display:flex;justify-content:space-between;align-items:flex-start;gap:8px;margin-bottom:10px;'
        const titleBox = document.createElement('div')
        const h = document.createElement('div')
        h.textContent = survey.name
        h.style.cssText = 'font-size:13px;font-weight:700;'
        const sub = document.createElement('div')
        sub.textContent = survey.description || '您的反馈将进入需求仓库'
        sub.style.cssText = 'font-size:11px;color:#606575;margin-top:2px;'
        titleBox.append(h, sub)
        const closeBtn = document.createElement('button')
        closeBtn.type = 'button'
        closeBtn.textContent = '×'
        closeBtn.style.cssText = 'border:none;background:transparent;font-size:18px;line-height:1;cursor:pointer;color:#606575;'
        closeBtn.onclick = () => {
            wrap.remove()
            activeWidgetEl = null
        }
        header.append(titleBox, closeBtn)

        const form = document.createElement('form')
        form.style.cssText = 'display:flex;flex-direction:column;gap:8px;'
        const fieldRefs = []

        for (const q of survey.questions || []) {
            const label = document.createElement('label')
            label.style.cssText = 'display:flex;flex-direction:column;gap:4px;font-size:11px;font-weight:600;'
            label.textContent = q.question

            let input
            if (q.type === 'single_choice' && Array.isArray(q.choices)) {
                input = document.createElement('select')
                input.style.cssText = 'border:1px solid #d4d4cc;border-radius:6px;padding:6px 8px;font-size:12px;background:#fff;'
                for (const c of q.choices) {
                    const opt = document.createElement('option')
                    opt.value = c
                    opt.textContent = c
                    input.appendChild(opt)
                }
            } else {
                input = document.createElement('textarea')
                input.rows = 2
                input.required = Boolean(q.required)
                input.style.cssText = 'border:1px solid #d4d4cc;border-radius:6px;padding:6px 8px;font-size:12px;resize:vertical;'
            }
            label.appendChild(input)
            form.appendChild(label)
            fieldRefs.push({ question: q, input })
        }

        const submitBtn = document.createElement('button')
        submitBtn.type = 'submit'
        submitBtn.textContent = widgetOpts.submitLabel || '提交反馈'
        submitBtn.style.cssText =
            'margin-top:4px;background:#1d4aff;color:#fff;border:none;border-radius:6px;padding:8px 12px;font-size:12px;font-weight:600;cursor:pointer;'
        form.appendChild(submitBtn)

        const statusNote = document.createElement('div')
        statusNote.style.cssText = 'font-size:11px;color:#16a34a;display:none;'
        form.appendChild(statusNote)

        form.onsubmit = async (ev) => {
            ev.preventDefault()
            submitBtn.disabled = true
            submitBtn.textContent = '提交中...'
            try {
                const responses = fieldRefs.map(({ question, input }) => ({
                    question_id: question.id,
                    question: question.question,
                    answer: input.value,
                }))
                const result = await submitSurveyResponse({
                    survey_id: survey.id,
                    app_id: survey.app_id,
                    responses,
                })
                statusNote.style.display = 'block'
                statusNote.textContent = `提交成功！需求编号：${result.demand?.id || ''}`
                if (typeof widgetOpts.onSubmitted === 'function') {
                    widgetOpts.onSubmitted(result)
                }
                setTimeout(() => {
                    wrap.remove()
                    activeWidgetEl = null
                }, 1500)
            } catch (err) {
                statusNote.style.display = 'block'
                statusNote.style.color = '#dc2626'
                statusNote.textContent = `提交失败: ${err instanceof Error ? err.message : String(err)}`
                submitBtn.disabled = false
                submitBtn.textContent = widgetOpts.submitLabel || '提交反馈'
            }
        }

        wrap.append(header, form)
        document.body.appendChild(wrap)
        activeWidgetEl = wrap
        return wrap
    }

    return {
        getDistinctId: () => distinctId,
        getSessionId: () => sessionId,
        getProjectId: () => projectId,
        capture,
        pageview,
        identify,
        captureWebVitals,
        startAutoTracking,
        getActiveSurveys,
        submitSurveyResponse,
        mountSurveyWidget,
    }
}

/**
 * Server-to-Server (S2S) proxy helper for Cloudflare Workers / Node / Express.
 * Keeps `INGEST_API_KEY` server-side while forwarding browser events & survey responses.
 */
export function createServerProxyHandler(config = {}) {
    const targetBaseUrl = String(config.targetBaseUrl || '').trim().replace(/\/+$/, '')
    const apiKey = String(config.apiKey || '').trim()
    const defaultProjectId = config.projectId !== undefined && config.projectId !== null ? String(config.projectId).trim() : ''

    return async function forwardRequest(request, routePath) {
        const method = request.method || 'GET'
        const incomingUrl = new URL(request.url)
        const targetUrl = new URL(`${targetBaseUrl}${routePath}`)
        incomingUrl.searchParams.forEach((v, k) => targetUrl.searchParams.set(k, v))

        const resolvedProjectId = request.headers.get('x-project-id')?.trim() || defaultProjectId
        if (resolvedProjectId && !targetUrl.searchParams.has('project_id')) {
            targetUrl.searchParams.set('project_id', resolvedProjectId)
        }

        const headers = new Headers({
            'X-API-Key': apiKey,
        })
        if (resolvedProjectId) {
            headers.set('X-Project-Id', resolvedProjectId)
        }
        const body = method === 'GET' || method === 'HEAD' ? undefined : await request.text()
        if (body) headers.set('Content-Type', 'application/json')

        const upstream = await fetch(targetUrl.toString(), { method, headers, body })
        return new Response(await upstream.text(), {
            status: upstream.status,
            headers: {
                'Content-Type': upstream.headers.get('content-type') || 'application/json',
            },
        })
    }
}
