import { SandboxCollector } from './collector.js'
import { SessionReplayPlayer } from './replay-player.js'
import { SandboxReplayRecorder } from './replay-recorder.js'

const TRAFFIC_PRESETS = {
    direct: {
        query: '',
        referrer: '$direct',
    },
    google_cpc: {
        query: '?utm_source=google&utm_medium=cpc&utm_campaign=cloudnote_search_q4&gclid=EAIaIQobChMI_demo_123&gad_source=1',
        referrer: 'https://www.google.com/',
    },
    chatgpt_ai: {
        query: '?utm_source=chatgpt.com',
        referrer: 'https://chat.openai.com/',
    },
    social_fbclid: {
        query: '?fbclid=IwAR3_demo_fb_token_999&utm_campaign=winter_launch',
        referrer: 'https://m.facebook.com/',
    },
    email_newsletter: {
        query: '?utm_source=weekly_digest&utm_medium=email&utm_campaign=product_update',
        referrer: '$direct',
    },
    organic_search: {
        query: '',
        referrer: 'https://www.google.com/search?q=cloudnote',
    },
}

const VIEWS = {
    '/': () => `
        <div id="hero-section" class="hero-box">
            <h3 class="hero-title">随时随地记录灵感的轻量化云笔记</h3>
            <p class="hero-desc">点击任意按钮、链接或导航标签，右侧将实时展示 PostHog 无状态引擎的完整数据提取过程。</p>
            <div class="hero-actions">
                <button id="cta-get-started" class="btn btn-primary" data-ph-action="hero-cta" data-route-go="/signup">
                    免费开始使用
                </button>
                <button id="cta-view-pricing" class="btn btn-secondary" data-route-go="/pricing">
                    查看定价方案
                </button>
            </div>
        </div>
    `,
    '/pricing': () => `
        <h3 class="hero-title">灵活透明的团队定价</h3>
        <p class="hero-desc">点击不同套餐卡片会生成包含完整 DOM 类名与 data 属性的 <code>elements_chain</code>。</p>
        <div class="pricing-grid">
            <div class="pricing-card">
                <h4>Starter 免费版</h4>
                <div class="pricing-price">¥0 / 月</div>
                <button class="btn btn-secondary choose-plan-btn" data-plan="starter">选择 Starter</button>
            </div>
            <div class="pricing-card">
                <h4>Pro 专业版</h4>
                <div class="pricing-price">¥99 / 月</div>
                <button class="btn btn-primary choose-plan-btn" data-plan="pro">升级 Pro 方案</button>
            </div>
        </div>
    `,
    '/docs': () => `
        <h3 class="hero-title">CloudNote API & 无状态埋点文档</h3>
        <p class="hero-desc">在文档页停留并向下滚动，切换路由时观察 <code>$pageleave</code> 携带的 <code>scrolldepth</code> 热力图事件。</p>
        <button id="btn-copy-snippet" class="btn btn-primary" type="button">复制 SDK 初始化代码</button>
    `,
    '/signup': () => `
        <h3 class="hero-title">创建 CloudNote 账号</h3>
        <form id="demo-signup-form" class="signup-form">
            <label>
                工作邮箱
                <input id="signup-email" name="email" type="email" value="alice@cloudnote.app" required />
            </label>
            <label>
                订阅方案
                <select id="signup-plan" name="plan">
                    <option value="pro">Pro 专业版</option>
                    <option value="starter">Starter 免费版</option>
                </select>
            </label>
            <button id="btn-submit-signup" class="btn btn-primary" type="submit">提交注册并触发自定义转化事件</button>
        </form>
    `,
}

const state = {
    records: [],
    heatmapEvents: [],
    sessions: [],
    recordings: [],
    selectedRecordId: null,
    selectedSessionId: null,
    selectedReplaySessionId: null,
    activeTab: 'events',
    currentRoute: '/',
    currentPresetKey: 'direct',
}

const scrollArea = document.getElementById('sandbox-scroll-area')
const sandboxApp = document.getElementById('sandbox-app')
const sandboxView = document.getElementById('sandbox-view')
const virtualUrlBar = document.getElementById('virtual-url-bar')
const virtualReferrerTag = document.getElementById('virtual-referrer-tag')
const scrollMeter = document.getElementById('scroll-meter')

function buildVirtualUrl(route, presetKey) {
    const preset = TRAFFIC_PRESETS[presetKey] || TRAFFIC_PRESETS.direct
    return `https://demo.cloudnote.app${route}${route === '/' ? preset.query : ''}`
}

function updateChrome(url, referrer) {
    virtualUrlBar.textContent = url
    virtualReferrerTag.textContent = `ref: ${referrer === '$direct' ? '$direct' : new URL(referrer).hostname}`
}

function renderSandboxView(route) {
    state.currentRoute = route
    const templateFn = VIEWS[route] || VIEWS['/']
    sandboxView.innerHTML = templateFn()
    document.querySelectorAll('.nav-link').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.route === route)
    })
}

function applyBackendState(data) {
    if (Array.isArray(data.records)) {
        state.records = data.records
    }
    if (Array.isArray(data.heatmapEvents)) {
        state.heatmapEvents = data.heatmapEvents
    }
    if (Array.isArray(data.sessions)) {
        state.sessions = data.sessions
    }
    if (Array.isArray(data.recordings)) {
        state.recordings = data.recordings
    }

    if (state.records.length > 0) {
        const exists = state.records.some((r) => r.id === state.selectedRecordId)
        if (!exists) {
            state.selectedRecordId = state.records[state.records.length - 1].id
        }
    } else {
        state.selectedRecordId = null
    }

    if (state.sessions.length > 0) {
        const sExists = state.sessions.some((s) => s.session_id === state.selectedSessionId)
        if (!sExists) {
            state.selectedSessionId = state.sessions[0].session_id
        }
    } else {
        state.selectedSessionId = null
    }

    if (state.recordings.length > 0) {
        const rExists = state.recordings.some((r) => r.session_id === state.selectedReplaySessionId)
        if (!rExists) {
            state.selectedReplaySessionId = state.recordings[0].session_id
        }
    } else {
        state.selectedReplaySessionId = null
    }

    renderInspector()
}

const collector = new SandboxCollector({
    scrollContainer: scrollArea,
    sandboxRoot: sandboxApp,
    onBatchSent: applyBackendState,
})

const replayRecorder = new SandboxReplayRecorder({
    scrollContainer: scrollArea,
    sandboxRoot: sandboxApp,
    onFlushed: applyBackendState,
})

const replayPlayer = new SessionReplayPlayer({
    iframeEl: document.getElementById('replay-stage-frame'),
    cursorEl: document.getElementById('replay-cursor'),
    rippleLayerEl: document.getElementById('replay-ripple-layer'),
    scrubberEl: document.getElementById('replay-scrubber'),
    timeLabelEl: document.getElementById('replay-time-label'),
    urlLabelEl: document.getElementById('replay-url-label'),
    playBtnEl: document.getElementById('btn-replay-play'),
    speedSelectEl: document.getElementById('replay-speed'),
    skipInactivityEl: document.getElementById('replay-skip-inactive'),
    consoleListEl: document.getElementById('replay-console-list'),
})

async function loadSelectedReplayRecording() {
    const sid = state.selectedReplaySessionId
    if (!sid) {
        document.getElementById('replay-compression-badge').textContent = 'Brotli: -'
        document.getElementById('replay-active-ms').textContent = '0ms'
        document.getElementById('replay-clicks').textContent = '0'
        document.getElementById('replay-inputs').textContent = '0'
        document.getElementById('replay-mouse').textContent = '0'
        document.getElementById('replay-console-counts').textContent = '0/0/0'
        document.getElementById('replay-jsonl-sample').textContent = ''
        replayPlayer.loadRecording({ metadata: null, events: [], consoleLogs: [] })
        return
    }
    await replayRecorder.flush()
    const res = await fetch(`/api/replay/recordings/${encodeURIComponent(sid)}`)
    if (!res.ok) return
    const data = await res.json()
    const m = data.metadata
    const ratioPct = Math.round((m.compression_ratio || 0) * 100)
    document.getElementById('replay-compression-badge').textContent =
        `Brotli: ${m.uncompressed_bytes}B → ${m.compressed_bytes}B (省 ${ratioPct}%)`
    document.getElementById('replay-active-ms').textContent = `${m.active_milliseconds}ms`
    document.getElementById('replay-clicks').textContent = String(m.click_count)
    document.getElementById('replay-inputs').textContent = String(m.keypress_count)
    document.getElementById('replay-mouse').textContent = String(m.mouse_activity_count)
    document.getElementById('replay-console-counts').textContent =
        `${m.console_log_count}/${m.console_warn_count}/${m.console_error_count}`
    document.getElementById('replay-jsonl-sample').textContent = data.jsonlSample || '(empty)'
    replayPlayer.loadRecording(data)
}

function renderReplaySelector() {
    const select = document.getElementById('replay-session-select')
    select.innerHTML = ''
    for (const rec of state.recordings) {
        const opt = document.createElement('option')
        opt.value = rec.session_id
        opt.textContent = `${rec.session_id.slice(0, 12)}... (${rec.event_count} 条快照 · ${rec.active_milliseconds}ms)`
        opt.selected = rec.session_id === state.selectedReplaySessionId
        select.appendChild(opt)
    }
}

function renderInspector() {
    const statusBadge = document.getElementById('capture-status')
    statusBadge.textContent = `已无状态处理 ${state.records.length} 条事件`

    const activeSession =
        state.sessions.find((s) => s.session_id === collector.sessionId) || state.sessions[0] || null

    document.getElementById('kpi-channel').textContent = activeSession ? activeSession.$channel_type : '-'
    document.getElementById('kpi-channel-rule').textContent = activeSession
        ? `规则: ${activeSession.$channel_type_rule}`
        : '等待事件'
    document.getElementById('kpi-bounce').textContent =
        activeSession && activeSession.$is_bounce !== null
            ? activeSession.$is_bounce
                ? 'TRUE (跳出)'
                : 'FALSE (非跳出)'
            : '-'
    document.getElementById('kpi-counts').textContent = activeSession
        ? `${activeSession.$pageview_count} PV / ${activeSession.$autocapture_count} Auto`
        : '0 / 0'
    document.getElementById('kpi-urls').textContent = activeSession
        ? `${activeSession.$num_uniq_urls} 个唯一 URL`
        : '0 个页面'
    document.getElementById('kpi-duration').textContent = activeSession
        ? `${activeSession.$session_duration}s`
        : '0s'
    document.getElementById('kpi-session-id').textContent = `session: ${collector.sessionId.slice(0, 13)}...`

    renderEventTimeline()
    renderSelectedEventDetail()
    renderHeatmap()
    renderSessions()
    renderReplaySelector()
}

function renderEventTimeline() {
    const list = document.getElementById('event-timeline')
    list.innerHTML = ''
    const reversed = [...state.records].reverse()
    for (const rec of reversed) {
        const li = document.createElement('li')
        li.className = `event-item ${rec.id === state.selectedRecordId ? 'active' : ''}`
        const evtName = rec.result?.event?.event || rec.rawEvent?.event || 'unknown'
        const path = rec.result?.event?.properties?.$pathname || ''
        const timeStr = (rec.result?.event?.timestamp || rec.receivedAt || '').slice(11, 19)
        li.innerHTML = `
            <span class="event-item-name">${escapeHtml(evtName)}</span>
            <span class="event-item-sub">${escapeHtml(timeStr)} ${escapeHtml(path)}</span>
        `
        li.addEventListener('click', () => {
            state.selectedRecordId = rec.id
            renderInspector()
        })
        list.appendChild(li)
    }
}

function renderSelectedEventDetail() {
    const rec = state.records.find((r) => r.id === state.selectedRecordId)
    const badgesEl = document.getElementById('event-meta-badges')
    const rawPre = document.getElementById('raw-json')
    const procPre = document.getElementById('processed-json')
    const chainRaw = document.getElementById('elements-chain-raw')
    const chainVisual = document.getElementById('elements-visual-list')

    if (!rec) {
        badgesEl.innerHTML = ''
        rawPre.textContent = '{}'
        procPre.textContent = '{}'
        chainRaw.textContent = '暂无选中事件'
        chainVisual.innerHTML = ''
        return
    }

    const meta = rec.result?.meta || {}
    const badges = []
    badges.push(`<span class="badge badge-info">ts: ${escapeHtml(meta.timestampSource || '-')}</span>`)
    if (meta.clockSkewMs !== null && meta.clockSkewMs !== undefined) {
        badges.push(`<span class="badge badge-warn">时钟偏差校准: ${meta.clockSkewMs}ms</span>`)
    }
    if (meta.strippedBloatKeys?.length) {
        badges.push(`<span class="badge badge-warn">已剥离 Bloat: ${escapeHtml(meta.strippedBloatKeys.join(', '))}</span>`)
    }
    if (rec.result?.channelClassification) {
        badges.push(`<span class="badge badge-ok">渠道: ${escapeHtml(rec.result.channelClassification.channelType)}</span>`)
    }
    badgesEl.innerHTML = badges.join('')

    rawPre.textContent = JSON.stringify(rec.rawEvent, null, 2)
    procPre.textContent = JSON.stringify(rec.result.event || rec.result, null, 2)

    const chain = rec.result?.event?.elements_chain || ''
    const parsed = rec.result?.parsedElements || []
    chainRaw.textContent = chain || '(此事件不包含 DOM 元素链 — 请选择 $autocapture 或 $rageclick 事件)'
    chainVisual.innerHTML = ''
    parsed.forEach((el) => {
        const card = document.createElement('div')
        card.className = 'element-pill-card'
        const cls = el.attr_class?.length ? `.${el.attr_class.join('.')}` : ''
        const idPart = el.attr_id ? `#${el.attr_id}` : ''
        card.innerHTML = `
            <div class="element-pill-head">
                <span class="element-order">#${el.order ?? 0}</span>
                <strong>&lt;${escapeHtml(el.tag_name || 'unknown')}${escapeHtml(idPart)}${escapeHtml(cls)}&gt;</strong>
            </div>
            <div style="color:#94a3b8;font-size:11px;">
                ${el.text ? `text="${escapeHtml(el.text)}" · ` : ''}
                nth-child=${el.nth_child ?? 0}, nth-of-type=${el.nth_of_type ?? 0}
                ${el.href ? ` · href="${escapeHtml(el.href)}"` : ''}
            </div>
        `
        chainVisual.appendChild(card)
    })
}

function renderHeatmap() {
    const canvas = document.getElementById('heatmap-canvas')
    const ctx = canvas.getContext('2d')
    ctx.clearRect(0, 0, canvas.width, canvas.height)

    ctx.strokeStyle = 'rgba(51, 65, 85, 0.45)'
    ctx.lineWidth = 1
    for (let x = 0; x <= canvas.width; x += 16) {
        ctx.beginPath()
        ctx.moveTo(x, 0)
        ctx.lineTo(x, canvas.height)
        ctx.stroke()
    }
    for (let y = 0; y <= canvas.height; y += 16) {
        ctx.beginPath()
        ctx.moveTo(0, y)
        ctx.lineTo(canvas.width, y)
        ctx.stroke()
    }

    const tbody = document.getElementById('heatmap-tbody')
    tbody.innerHTML = ''

    for (const h of state.heatmapEvents) {
        const tr = document.createElement('tr')
        let path = h.current_url
        try {
            path = new URL(h.current_url).pathname
        } catch {
            // keep raw
        }
        tr.innerHTML = `
            <td>${escapeHtml(h.type)}</td>
            <td>(${h.x}, ${h.y})</td>
            <td>${h.viewport_width}×${h.viewport_height}</td>
            <td>${escapeHtml(path)}</td>
        `
        tbody.appendChild(tr)

        const normX = h.viewport_width > 0 ? (h.x / h.viewport_width) * canvas.width : h.x * 8
        const normY = h.viewport_height > 0 ? (h.y / Math.max(h.viewport_height, h.y + 4)) * canvas.height : h.y * 8

        ctx.beginPath()
        if (h.type === 'scrolldepth') {
            ctx.strokeStyle = '#34d399'
            ctx.lineWidth = 2
            ctx.moveTo(0, Math.min(canvas.height - 4, normY))
            ctx.lineTo(canvas.width, Math.min(canvas.height - 4, normY))
            ctx.stroke()
        } else {
            ctx.fillStyle = h.type === 'rageclick' ? 'rgba(248, 113, 113, 0.85)' : 'rgba(56, 189, 248, 0.78)'
            ctx.arc(Math.min(canvas.width - 8, Math.max(8, normX)), Math.min(canvas.height - 8, Math.max(8, normY)), 9, 0, Math.PI * 2)
            ctx.fill()
        }
    }
}

function renderSessions() {
    const tbody = document.getElementById('sessions-tbody')
    tbody.innerHTML = ''
    for (const s of state.sessions) {
        const tr = document.createElement('tr')
        tr.className = 'clickable'
        tr.innerHTML = `
            <td>${escapeHtml(s.session_id.slice(0, 12))}...</td>
            <td>${escapeHtml(s.$channel_type)}</td>
            <td>${s.$is_bounce === null ? 'null' : String(s.$is_bounce)}</td>
            <td>${s.$pageview_count} / ${s.$autocapture_count}</td>
            <td>${s.$session_duration}s</td>
            <td>${escapeHtml(s.$entry_pathname || '/')} → ${escapeHtml(s.$end_pathname || '/')}</td>
        `
        tr.addEventListener('click', () => {
            state.selectedSessionId = s.session_id
            renderSessions()
        })
        tbody.appendChild(tr)
    }

    const active = state.sessions.find((s) => s.session_id === state.selectedSessionId) || state.sessions[0]
    document.getElementById('session-json').textContent = active ? JSON.stringify(active, null, 2) : '{}'
}

function escapeHtml(str) {
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
}

// Navigation helper
async function navigateTo(route) {
    renderSandboxView(route)
    scrollArea.scrollTop = 0
    const nextUrl = buildVirtualUrl(route, state.currentPresetKey)
    updateChrome(nextUrl, collector.referrer)
    replayRecorder.recordNavigation(nextUrl)
    await collector.capturePageview(nextUrl, collector.referrer, { emitLeave: true })
}

// Event bindings
document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
        const tab = btn.dataset.tab
        state.activeTab = tab
        document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b === btn))
        document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${tab}`))
        if (tab === 'replay') {
            await loadSelectedReplayRecording()
        }
    })
})

document.getElementById('replay-session-select').addEventListener('change', async (e) => {
    state.selectedReplaySessionId = e.target.value
    await loadSelectedReplayRecording()
})

document.getElementById('btn-replay-reload').addEventListener('click', async () => {
    await loadSelectedReplayRecording()
})

scrollArea.addEventListener('scroll', () => {
    const depth = collector.updateScrollDepth()
    scrollMeter.textContent = `滚动深度: ${depth}px`
})

sandboxApp.addEventListener('click', async (e) => {
    const target = e.target
    if (!(target instanceof Element)) return

    await collector.captureDomInteraction(e, 'click')

    const routeBtn = target.closest('[data-route], [data-route-go]')
    if (routeBtn) {
        const route = routeBtn.getAttribute('data-route') || routeBtn.getAttribute('data-route-go')
        if (route && route !== state.currentRoute) {
            await navigateTo(route)
        }
        return
    }

    const planBtn = target.closest('.choose-plan-btn')
    if (planBtn) {
        await collector.captureCustomEvent('plan_selected', { plan: planBtn.dataset.plan })
        return
    }

    if (target.id === 'btn-copy-snippet') {
        target.textContent = '已复制初始化代码 ✓'
        await collector.captureCustomEvent('docs_snippet_copied', { language: 'javascript' })
    }
})

sandboxApp.addEventListener('submit', async (e) => {
    e.preventDefault()
    await collector.captureDomInteraction(e, 'submit')
    const emailInput = document.getElementById('signup-email')
    const planSelect = document.getElementById('signup-plan')
    await collector.captureCustomEvent('signup_completed', {
        plan: planSelect?.value || 'pro',
        email_domain: (emailInput?.value || '').split('@')[1] || 'unknown',
    })
})

document.getElementById('btn-identify').addEventListener('click', async () => {
    await collector.identifyUser('user_alice_42', {
        email: 'alice@cloudnote.app',
        plan: 'pro',
        company: 'CloudNote Demo',
    })
    replayRecorder.distinctId = collector.distinctId
})

document.getElementById('btn-web-vitals').addEventListener('click', async () => {
    await collector.captureWebVitals()
})

document.getElementById('btn-console-logs').addEventListener('click', () => {
    replayRecorder.emitConsoleLog('info', '[CloudNote] User checked replay console stream')
    replayRecorder.emitConsoleLog('warn', '[CloudNote] Rate-limit header approaching 80%')
    replayRecorder.emitConsoleLog('error', '[CloudNote] Simulated API timeout on /v1/sync')
})

document.getElementById('ext-docs-link').addEventListener('click', (e) => {
    e.preventDefault()
})

document.getElementById('traffic-preset').addEventListener('change', async (e) => {
    state.currentPresetKey = e.target.value
    const preset = TRAFFIC_PRESETS[state.currentPresetKey]
    await replayRecorder.flush()
    collector.resetSession({ newDistinctId: false })
    renderSandboxView('/')
    const nextUrl = buildVirtualUrl('/', state.currentPresetKey)
    updateChrome(nextUrl, preset.referrer)
    replayRecorder.startSession({
        sessionId: collector.sessionId,
        windowId: collector.windowId,
        distinctId: collector.distinctId,
        currentUrl: nextUrl,
    })
    await collector.capturePageview(nextUrl, preset.referrer, { emitLeave: false })
    await replayRecorder.flush()
})

document.getElementById('toggle-skew').addEventListener('change', (e) => {
    collector.simulateClockSkew = e.target.checked
})

document.getElementById('toggle-bloat').addEventListener('change', (e) => {
    collector.injectBloat = e.target.checked
})

document.getElementById('toggle-anon-ip').addEventListener('change', (e) => {
    collector.anonymizeIps = e.target.checked
})

document.getElementById('btn-new-session').addEventListener('click', async () => {
    const preset = TRAFFIC_PRESETS[state.currentPresetKey]
    await replayRecorder.flush()
    collector.resetSession({ newDistinctId: false })
    renderSandboxView('/')
    const nextUrl = buildVirtualUrl('/', state.currentPresetKey)
    updateChrome(nextUrl, preset.referrer)
    replayRecorder.startSession({
        sessionId: collector.sessionId,
        windowId: collector.windowId,
        distinctId: collector.distinctId,
        currentUrl: nextUrl,
    })
    await collector.capturePageview(nextUrl, preset.referrer, { emitLeave: false })
    await replayRecorder.flush()
})

document.getElementById('btn-reset').addEventListener('click', async () => {
    const res = await fetch('/api/reset', { method: 'POST' })
    const data = await res.json()
    applyBackendState(data)
    await loadSelectedReplayRecording()
})

// Boot initial view, start replay recording & emit initial $pageview
;(async function init() {
    renderSandboxView('/')
    const preset = TRAFFIC_PRESETS[state.currentPresetKey]
    const initialUrl = buildVirtualUrl('/', state.currentPresetKey)
    updateChrome(initialUrl, preset.referrer)
    replayRecorder.startSession({
        sessionId: collector.sessionId,
        windowId: collector.windowId,
        distinctId: collector.distinctId,
        currentUrl: initialUrl,
    })
    await collector.capturePageview(initialUrl, preset.referrer, { emitLeave: false })
    await replayRecorder.flush()
    await refreshCloudStatus()
})()

async function refreshCloudStatus() {
    try {
        const res = await fetch('/api/cloud/status')
        if (!res.ok) return
        const data = await res.json()
        renderCloudStatus(data)
    } catch {
        // ignore
    }
}

function renderCloudStatus(data) {
    const cfg = data.config || {}
    const rt = data.runtime || {}
    const setVal = (id, val) => {
        const el = document.getElementById(id)
        if (el) el.value = val ?? ''
    }
    const setChk = (id, val) => {
        const el = document.getElementById(id)
        if (el) el.checked = Boolean(val)
    }
    setChk('cfg-cloud-enabled', cfg.enabled)
    setChk('cfg-cloud-autoflush', cfg.autoFlush)
    setVal('cfg-project-id', cfg.projectId)
    setVal('cfg-region', cfg.region)
    setVal('cfg-gcs-bucket', cfg.gcsBucket)
    setVal('cfg-gcs-events-prefix', cfg.gcsEventsPrefix)
    setVal('cfg-gcs-replay-prefix', cfg.gcsReplayPrefix)
    setVal('cfg-bq-dataset', cfg.bqDataset)
    setVal('cfg-bq-table', cfg.bqTable)
    setVal('cfg-batch-size', cfg.flushBatchSize)
    setVal('cfg-flush-interval', cfg.flushIntervalMs)

    const authEl = document.getElementById('cloud-auth-badge')
    const pendEl = document.getElementById('cloud-pending-badge')
    const flushEl = document.getElementById('cloud-flush-badge')
    if (authEl) authEl.textContent = `鉴权: ${rt.authSource || 'uninitialized'}`
    if (pendEl) pendEl.textContent = `待刷盘事件: ${rt.pendingEventCount ?? 0} | 录屏: ${rt.dirtyReplayCount ?? 0}`
    if (flushEl) {
        flushEl.textContent = rt.lastFlushAt
            ? `上次 Flush: ${rt.lastFlushAt.slice(11, 19)} (累计 ${rt.totalFlushedEvents ?? 0} 条)`
            : '上次 Flush: -'
    }
}

function renderCloudSteps(steps, rawPayload) {
    const list = document.getElementById('cloud-test-steps')
    const rawPre = document.getElementById('cloud-raw-output')
    if (list && Array.isArray(steps)) {
        list.innerHTML = ''
        for (const s of steps) {
            const li = document.createElement('li')
            li.className = `cloud-step-item ${s.status || ''}`
            li.innerHTML = `<span><strong>${escapeHtml(s.step)}</strong> — ${escapeHtml(s.detail || '')}</span><span>${s.latencyMs ?? 0} ms</span>`
            list.appendChild(li)
        }
    }
    if (rawPre && rawPayload !== undefined) {
        rawPre.textContent = JSON.stringify(rawPayload, null, 2)
    }
}

document.getElementById('cloud-config-form')?.addEventListener('submit', async (e) => {
    e.preventDefault()
    const payload = {
        enabled: document.getElementById('cfg-cloud-enabled').checked,
        autoFlush: document.getElementById('cfg-cloud-autoflush').checked,
        projectId: document.getElementById('cfg-project-id').value,
        region: document.getElementById('cfg-region').value,
        gcsBucket: document.getElementById('cfg-gcs-bucket').value,
        gcsEventsPrefix: document.getElementById('cfg-gcs-events-prefix').value,
        gcsReplayPrefix: document.getElementById('cfg-gcs-replay-prefix').value,
        bqDataset: document.getElementById('cfg-bq-dataset').value,
        bqTable: document.getElementById('cfg-bq-table').value,
        flushBatchSize: Number(document.getElementById('cfg-batch-size').value),
        flushIntervalMs: Number(document.getElementById('cfg-flush-interval').value),
    }
    const res = await fetch('/api/cloud/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
    })
    const data = await res.json()
    renderCloudStatus(data)
    renderCloudSteps(
        [{ step: '动态配置已更新', status: 'ok', latencyMs: 0, detail: `enabled=${data.config?.enabled}, bucket=${data.config?.gcsBucket}` }],
        data
    )
})

document.getElementById('btn-cloud-test')?.addEventListener('click', async () => {
    renderCloudSteps([{ step: '正在执行云端全链路测试...', status: '', latencyMs: 0, detail: 'Auth → GCS → BigQuery Batch Load → SQL' }], {})
    const res = await fetch('/api/cloud/test', { method: 'POST' })
    const data = await res.json()
    renderCloudStatus(data)
    renderCloudSteps(data.steps || [], data)
})

document.getElementById('btn-cloud-flush')?.addEventListener('click', async () => {
    const res = await fetch('/api/cloud/flush', { method: 'POST' })
    const data = await res.json()
    renderCloudStatus(data)
    renderCloudSteps(
        [{ step: '手动 Flush 到 GCS', status: data.ok ? 'ok' : 'error', latencyMs: 0, detail: JSON.stringify(data.flushResult || data.error) }],
        data
    )
})

document.getElementById('btn-cloud-bq-load')?.addEventListener('click', async () => {
    const res = await fetch('/api/cloud/bq-load', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ wait: true }),
    })
    const data = await res.json()
    renderCloudStatus(data)
    renderCloudSteps(
        [{ step: 'BigQuery 免费 Batch Load', status: data.ok ? 'ok' : 'error', latencyMs: 0, detail: JSON.stringify(data.loadResult || data.error) }],
        data
    )
})
