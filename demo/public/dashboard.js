import { SessionReplayPlayer } from './replay-player.js'

const CHANNEL_COLORS = [
    '#38bdf8',
    '#34d399',
    '#818cf8',
    '#fbbf24',
    '#f472b6',
    '#fb7185',
    '#a78bfa',
    '#2dd4bf',
]

const channelFilterEl = document.getElementById('dash-channel-filter')
const autoRefreshEl = document.getElementById('dash-auto-refresh')

let selectedReplaySessionId = null
let loadedReplayKey = null
let latestRecordings = []

const dashReplayPlayer = new SessionReplayPlayer({
    iframeEl: document.getElementById('dash-replay-frame'),
    cursorEl: document.getElementById('dash-replay-cursor'),
    rippleLayerEl: document.getElementById('dash-replay-ripple-layer'),
    scrubberEl: document.getElementById('dash-replay-scrubber'),
    timeLabelEl: document.getElementById('dash-replay-time'),
    urlLabelEl: document.getElementById('dash-replay-url'),
    playBtnEl: document.getElementById('btn-dash-replay-play'),
    speedSelectEl: document.getElementById('dash-replay-speed'),
    skipInactivityEl: document.getElementById('dash-replay-skip-inactive'),
    consoleListEl: document.getElementById('dash-replay-console-list'),
})

function escapeHtml(str) {
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
}

async function fetchDashboard() {
    const channel = channelFilterEl.value || 'ALL'
    const qs = channel !== 'ALL' ? `?channel=${encodeURIComponent(channel)}` : ''
    const res = await fetch(`/api/dashboard${qs}`)
    if (!res.ok) return
    const data = await res.json()
    if (data?.metrics) {
        await renderDashboard(data.metrics)
    }
}

async function renderDashboard(m) {
    // Sync channel dropdown options while preserving current selection
    const currentSel = channelFilterEl.value || 'ALL'
    channelFilterEl.innerHTML = '<option value="ALL">全部渠道 (All)</option>'
    for (const ch of m.availableChannels || []) {
        const opt = document.createElement('option')
        opt.value = ch
        opt.textContent = ch
        if (ch === currentSel) opt.selected = true
        channelFilterEl.appendChild(opt)
    }

    const emptyBanner = document.getElementById('dash-empty-banner')
    emptyBanner.style.display = m.overview.totalEvents === 0 && currentSel === 'ALL' ? 'flex' : 'none'

    // Row 1 KPIs
    const ov = m.overview
    document.getElementById('d-kpi-uv').textContent = String(ov.uniqueVisitors)
    document.getElementById('d-kpi-conv').textContent = `转化注册: ${ov.conversionCount}`
    document.getElementById('d-kpi-pv').textContent = String(ov.totalPageviews)
    document.getElementById('d-kpi-events').textContent = `总事件: ${ov.totalEvents}`
    document.getElementById('d-kpi-sessions').textContent = String(ov.totalSessions)
    document.getElementById('d-kpi-auto').textContent = `交互点击: ${ov.autocaptureCount} · Rage: ${ov.rageclickCount}`
    document.getElementById('d-kpi-bounce').textContent = ov.bounceRate === null ? '-' : `${ov.bounceRate}%`
    document.getElementById('d-kpi-duration').textContent = `${ov.avgSessionDurationSec}s`
    document.getElementById('d-kpi-heatmaps').textContent = `热力图坐标: ${ov.heatmapPointCount}`
    document.getElementById('d-kpi-replays').textContent = String(m.replaySummary.recordingCount)
    document.getElementById('d-kpi-brotli').textContent =
        `Brotli 平均省: ${Math.round((m.replaySummary.avgCompressionRatio || 0) * 100)}%`

    renderTrendSvg(m.timeline)
    renderChannelDonutAndBars(m.channels)
    renderFunnel(m.funnel)
    renderTopPages(m.topPages)
    renderEventBreakdown(m.eventBreakdown)
    renderDevices(m.devices)
    renderVitalsAndReplay(m.webVitals, m.replaySummary)

    latestRecordings = m.recordings || []
    await syncReplaySection(latestRecordings)
}

async function syncReplaySection(recordings) {
    document.getElementById('dash-replay-list-count').textContent = String(recordings.length)

    if (recordings.length === 0) {
        selectedReplaySessionId = null
        loadedReplayKey = null
        renderReplayList([])
        clearReplayPlayerUi()
        return
    }

    const stillExists = recordings.some((r) => r.session_id === selectedReplaySessionId)
    if (!stillExists) {
        selectedReplaySessionId = recordings[0].session_id
    }

    renderReplayList(recordings)

    const currentMeta = recordings.find((r) => r.session_id === selectedReplaySessionId)
    const nextKey = currentMeta ? `${currentMeta.session_id}:${currentMeta.event_count}` : null

    if (nextKey && loadedReplayKey !== nextKey && !dashReplayPlayer.isPlaying) {
        await loadReplayBySessionId(selectedReplaySessionId)
    }
}

function renderReplayList(recordings) {
    const listEl = document.getElementById('dash-replay-list')
    if (!recordings || recordings.length === 0) {
        listEl.innerHTML = '<li class="chart-empty">暂无匹配的 Session Replay 录屏</li>'
        return
    }

    listEl.innerHTML = ''
    for (const r of recordings) {
        const li = document.createElement('li')
        li.className = `replay-list-card ${r.session_id === selectedReplaySessionId ? 'active' : ''}`
        li.dataset.sessionId = r.session_id

        let firstPath = '/'
        if (r.first_url) {
            try {
                firstPath = new URL(r.first_url).pathname || '/'
            } catch {
                firstPath = r.first_url
            }
        }
        const errPill =
            r.console_error_count > 0
                ? `<span class="badge badge-danger-soft">${r.console_error_count} err</span>`
                : r.console_warn_count > 0
                  ? `<span class="badge badge-warn">${r.console_warn_count} warn</span>`
                  : ''

        li.innerHTML = `
            <div class="replay-card-top">
                <span class="replay-card-sid">${escapeHtml(r.session_id.slice(0, 14))}...</span>
                <span class="badge badge-info">${escapeHtml(r.channel_type || 'Unknown')}</span>
            </div>
            <div class="replay-card-mid">
                <span>${escapeHtml(r.distinct_id || 'anonymous')}</span>
                <span>${escapeHtml(firstPath)}</span>
            </div>
            <div class="replay-card-bot">
                <span>${r.event_count} 快照 · ${r.active_milliseconds}ms</span>
                <span>${r.click_count} click · ${r.keypress_count} input</span>
                ${errPill}
            </div>
        `
        li.addEventListener('click', async () => {
            selectedReplaySessionId = r.session_id
            renderReplayList(latestRecordings)
            await loadReplayBySessionId(r.session_id)
        })
        listEl.appendChild(li)
    }
}

function clearReplayPlayerUi() {
    document.getElementById('dash-replay-compression').textContent = 'Brotli: -'
    document.getElementById('dash-replay-active-ms').textContent = '0ms'
    document.getElementById('dash-replay-clicks').textContent = '0'
    document.getElementById('dash-replay-inputs').textContent = '0'
    document.getElementById('dash-replay-mouse').textContent = '0'
    document.getElementById('dash-replay-console-counts').textContent = '0/0/0'
    document.getElementById('dash-replay-jsonl-sample').textContent = ''
    dashReplayPlayer.loadRecording({ metadata: null, events: [], consoleLogs: [] })
}

async function loadReplayBySessionId(sessionId) {
    if (!sessionId) {
        clearReplayPlayerUi()
        return
    }
    const res = await fetch(`/api/replay/recordings/${encodeURIComponent(sessionId)}`)
    if (!res.ok) return
    const data = await res.json()
    const m = data.metadata
    loadedReplayKey = `${m.session_id}:${m.event_count}`
    const ratioPct = Math.round((m.compression_ratio || 0) * 100)

    document.getElementById('dash-replay-compression').textContent =
        `Brotli: ${m.uncompressed_bytes}B → ${m.compressed_bytes}B (省 ${ratioPct}%)`
    document.getElementById('dash-replay-active-ms').textContent = `${m.active_milliseconds}ms`
    document.getElementById('dash-replay-clicks').textContent = String(m.click_count)
    document.getElementById('dash-replay-inputs').textContent = String(m.keypress_count)
    document.getElementById('dash-replay-mouse').textContent = String(m.mouse_activity_count)
    document.getElementById('dash-replay-console-counts').textContent =
        `${m.console_log_count}/${m.console_warn_count}/${m.console_error_count}`
    document.getElementById('dash-replay-jsonl-sample').textContent = data.jsonlSample || '(empty)'
    dashReplayPlayer.loadRecording(data)
}

function renderTrendSvg(timeline) {
    const wrap = document.getElementById('dash-trend-wrap')
    if (!timeline || timeline.length === 0) {
        wrap.innerHTML = '<div class="chart-empty">暂无时间序列数据</div>'
        return
    }

    const W = 560
    const H = 210
    const padL = 36
    const padR = 16
    const padT = 16
    const padB = 28
    const plotW = W - padL - padR
    const plotH = H - padT - padB

    const maxVal = Math.max(2, ...timeline.map((d) => d.totalEvents))
    const points = timeline.length === 1 ? [timeline[0], timeline[0]] : timeline

    const xAt = (i) => padL + (i / Math.max(1, points.length - 1)) * plotW
    const yAt = (v) => padT + plotH - (v / maxVal) * plotH

    const totalCoords = points.map((d, i) => [xAt(i), yAt(d.totalEvents)])
    const pvCoords = points.map((d, i) => [xAt(i), yAt(d.pageviews)])

    const linePath = (coords) =>
        coords.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ')
    const areaPath = (coords) =>
        `${linePath(coords)} L${coords[coords.length - 1][0].toFixed(1)},${(padT + plotH).toFixed(1)} L${coords[0][0].toFixed(1)},${(padT + plotH).toFixed(1)} Z`

    const gridLines = [0, 0.25, 0.5, 0.75, 1]
        .map((ratio) => {
            const y = padT + plotH * (1 - ratio)
            const val = Math.round(maxVal * ratio)
            return `
                <line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="#334155" stroke-dasharray="3,3" stroke-width="1" />
                <text x="${padL - 6}" y="${(y + 3).toFixed(1)}" fill="#94a3b8" font-size="10" text-anchor="end">${val}</text>
            `
        })
        .join('')

    const labelStep = Math.max(1, Math.ceil(points.length / 6))
    const xLabels = points
        .map((d, i) => {
            if (i % labelStep !== 0 && i !== points.length - 1) return ''
            return `<text x="${xAt(i).toFixed(1)}" y="${H - 8}" fill="#94a3b8" font-size="10" text-anchor="middle">${escapeHtml(d.label)}</text>`
        })
        .join('')

    const dots = points
        .map(
            (d, i) => `
            <circle cx="${xAt(i).toFixed(1)}" cy="${yAt(d.totalEvents).toFixed(1)}" r="3" fill="#38bdf8">
                <title>${escapeHtml(d.label)} — Events: ${d.totalEvents}, PV: ${d.pageviews}</title>
            </circle>
            <circle cx="${xAt(i).toFixed(1)}" cy="${yAt(d.pageviews).toFixed(1)}" r="3" fill="#34d399">
                <title>${escapeHtml(d.label)} — PV: ${d.pageviews}</title>
            </circle>
        `
        )
        .join('')

    wrap.innerHTML = `
        <svg viewBox="0 0 ${W} ${H}" class="trend-svg" role="img" aria-label="Traffic Trend Chart">
            <defs>
                <linearGradient id="gradTotal" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.35" />
                    <stop offset="100%" stop-color="#38bdf8" stop-opacity="0.02" />
                </linearGradient>
                <linearGradient id="gradPv" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stop-color="#34d399" stop-opacity="0.32" />
                    <stop offset="100%" stop-color="#34d399" stop-opacity="0.02" />
                </linearGradient>
            </defs>
            ${gridLines}
            ${xLabels}
            <path d="${areaPath(totalCoords)}" fill="url(#gradTotal)" />
            <path d="${areaPath(pvCoords)}" fill="url(#gradPv)" />
            <path d="${linePath(totalCoords)}" fill="none" stroke="#38bdf8" stroke-width="2.2" />
            <path d="${linePath(pvCoords)}" fill="none" stroke="#34d399" stroke-width="2" />
            ${dots}
        </svg>
    `
}

function renderChannelDonutAndBars(channels) {
    const donutWrap = document.getElementById('dash-donut-wrap')
    const barsWrap = document.getElementById('dash-channel-bars')
    document.getElementById('dash-channel-total').textContent = `${channels.length} 个渠道`

    if (!channels || channels.length === 0) {
        donutWrap.innerHTML = '<div class="chart-empty">暂无数据</div>'
        barsWrap.innerHTML = ''
        return
    }

    const total = channels.reduce((acc, c) => acc + c.sessions, 0) || 1
    const R = 54
    const C = 2 * Math.PI * R
    let offset = 0

    const segments = channels
        .map((c, idx) => {
            const len = (c.sessions / total) * C
            const color = CHANNEL_COLORS[idx % CHANNEL_COLORS.length]
            const seg = `<circle cx="70" cy="70" r="${R}" fill="transparent" stroke="${color}" stroke-width="18" stroke-dasharray="${len.toFixed(2)} ${C.toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 70 70)"><title>${escapeHtml(c.channelType)}: ${c.sessions} sessions (${c.sharePct}%)</title></circle>`
            offset += len
            return seg
        })
        .join('')

    donutWrap.innerHTML = `
        <svg viewBox="0 0 140 140" class="donut-svg" role="img" aria-label="Channel Attribution Donut">
            <circle cx="70" cy="70" r="${R}" fill="transparent" stroke="#1e293b" stroke-width="18" />
            ${segments}
            <text x="70" y="67" text-anchor="middle" fill="#f1f5f9" font-size="16" font-weight="700">${total}</text>
            <text x="70" y="83" text-anchor="middle" fill="#94a3b8" font-size="10">Sessions</text>
        </svg>
    `

    barsWrap.innerHTML = channels
        .map((c, idx) => {
            const color = CHANNEL_COLORS[idx % CHANNEL_COLORS.length]
            const bounceLabel = c.bounceRate === null ? '-' : `跳出 ${c.bounceRate}%`
            return `
                <div class="bar-row">
                    <div class="bar-row-head">
                        <span><i class="swatch" style="background:${color};"></i>${escapeHtml(c.channelType)}</span>
                        <span class="bar-row-meta">${c.sessions} 会话 (${c.sharePct}%) · ${bounceLabel}</span>
                    </div>
                    <div class="bar-track">
                        <div class="bar-fill" style="width:${c.sharePct}%;background:${color};"></div>
                    </div>
                </div>
            `
        })
        .join('')
}

function renderFunnel(funnel) {
    const list = document.getElementById('dash-funnel-list')
    list.innerHTML = (funnel || [])
        .map(
            (f) => `
            <div class="funnel-step">
                <div class="funnel-step-head">
                    <span><strong>Step ${f.step}.</strong> ${escapeHtml(f.label)}</span>
                    <span class="bar-row-meta">${f.users} 用户 · 总转化 ${f.conversionFromStartPct}% (较上步 ${f.conversionFromPrevPct}%)</span>
                </div>
                <div class="bar-track funnel-track">
                    <div class="bar-fill" style="width:${f.conversionFromStartPct}%;background:linear-gradient(90deg, #2563eb, #38bdf8);"></div>
                </div>
            </div>
        `
        )
        .join('')
}

function renderTopPages(topPages) {
    const tbody = document.getElementById('dash-pages-tbody')
    if (!topPages || topPages.length === 0) {
        tbody.innerHTML = '<tr><td colspan="5" style="color:#94a3b8;text-align:center;">暂无页面浏览数据</td></tr>'
        return
    }
    const maxViews = Math.max(1, ...topPages.map((p) => p.views))
    tbody.innerHTML = topPages
        .map((p) => {
            const pct = Math.round((p.views / maxViews) * 100)
            return `
                <tr>
                    <td>
                        <div class="page-cell-path">${escapeHtml(p.pathname)}</div>
                        <div class="bar-track" style="height:4px;margin-top:3px;">
                            <div class="bar-fill" style="width:${pct}%;background:#38bdf8;"></div>
                        </div>
                    </td>
                    <td><strong>${p.views}</strong></td>
                    <td>${p.uniqueVisitors}</td>
                    <td>${p.entries}</td>
                    <td>${p.exits}</td>
                </tr>
            `
        })
        .join('')
}

function renderEventBreakdown(eventBreakdown) {
    const wrap = document.getElementById('dash-events-bars')
    if (!eventBreakdown || eventBreakdown.length === 0) {
        wrap.innerHTML = '<div class="chart-empty">暂无事件</div>'
        return
    }
    wrap.innerHTML = eventBreakdown
        .map(
            (e, idx) => `
            <div class="bar-row">
                <div class="bar-row-head">
                    <span style="font-family:ui-monospace,monospace;">${escapeHtml(e.event)}</span>
                    <span class="bar-row-meta">${e.count} (${e.sharePct}%)</span>
                </div>
                <div class="bar-track">
                    <div class="bar-fill" style="width:${e.sharePct}%;background:${CHANNEL_COLORS[idx % CHANNEL_COLORS.length]};"></div>
                </div>
            </div>
        `
        )
        .join('')
}

function renderDevices(devices) {
    const wrap = document.getElementById('dash-devices-wrap')
    const renderGroup = (title, items) => {
        if (!items || items.length === 0) {
            return `<div class="device-group"><h4>${title}</h4><span class="kpi-sub">暂无</span></div>`
        }
        return `
            <div class="device-group">
                <h4>${title}</h4>
                <div class="pill-list">
                    ${items
                        .map((i) => `<span class="device-pill">${escapeHtml(i.name)} <strong>${i.count}</strong></span>`)
                        .join('')}
                </div>
            </div>
        `
    }
    wrap.innerHTML =
        renderGroup('浏览器 (Browser)', devices?.browsers) +
        renderGroup('操作系统 (OS)', devices?.os) +
        renderGroup('设备类型 (Device)', devices?.deviceTypes)
}

function renderVitalsAndReplay(vitals, replay) {
    document.getElementById('dash-vitals-samples').textContent = `${vitals?.sampleCount || 0} 样本`
    const vitalsGrid = document.getElementById('dash-vitals-grid')
    const keys = ['LCP', 'FCP', 'INP', 'CLS']
    vitalsGrid.innerHTML = keys
        .map((k) => {
            const item = vitals?.[k] || { avg: null, unit: '', rating: 'unknown' }
            const valText = item.avg === null ? '-' : `${item.avg}${item.unit}`
            return `
                <div class="vital-box rating-${item.rating}">
                    <span class="vital-name">${k}</span>
                    <strong class="vital-val">${valText}</strong>
                    <span class="vital-rating">${item.rating}</span>
                </div>
            `
        })
        .join('')

    const replayBox = document.getElementById('dash-replay-health')
    const savedPct = Math.round((replay?.avgCompressionRatio || 0) * 100)
    replayBox.innerHTML = `
        <div class="replay-health-title">Session Replay 压缩与行为统计</div>
        <div class="replay-health-grid">
            <span>录屏会话: <strong>${replay?.recordingCount || 0}</strong></span>
            <span>活跃总时长: <strong>${replay?.totalActiveMs || 0}ms</strong></span>
            <span>点击/输入: <strong>${replay?.totalClicks || 0} / ${replay?.totalInputs || 0}</strong></span>
            <span>Console Err/Warn: <strong>${replay?.consoleErrors || 0} / ${replay?.consoleWarns || 0}</strong></span>
            <span>原始 → Brotli: <strong>${replay?.totalUncompressedBytes || 0}B → ${replay?.totalCompressedBytes || 0}B (省 ${savedPct}%)</strong></span>
        </div>
    `
}

async function seedDemoData() {
    const res = await fetch('/api/demo/seed', { method: 'POST' })
    if (res.ok) {
        loadedReplayKey = null
        await fetchDashboard()
    }
}

document.getElementById('btn-dash-seed').addEventListener('click', seedDemoData)
document.getElementById('btn-dash-seed-inline').addEventListener('click', seedDemoData)
document.getElementById('btn-dash-refresh').addEventListener('click', fetchDashboard)
channelFilterEl.addEventListener('change', async () => {
    loadedReplayKey = null
    await fetchDashboard()
})

document.getElementById('btn-dash-replay-reload').addEventListener('click', async () => {
    if (selectedReplaySessionId) {
        await loadReplayBySessionId(selectedReplaySessionId)
    }
})

document.getElementById('dash-kpi-replay-card').addEventListener('click', () => {
    document.getElementById('dash-replay-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
})

document.getElementById('btn-dash-reset').addEventListener('click', async () => {
    await fetch('/api/reset', { method: 'POST' })
    channelFilterEl.value = 'ALL'
    selectedReplaySessionId = null
    loadedReplayKey = null
    await fetchDashboard()
})

let refreshTimer = setInterval(() => {
    if (autoRefreshEl.checked) {
        void fetchDashboard()
    }
}, 3000)

autoRefreshEl.addEventListener('change', () => {
    if (autoRefreshEl.checked) {
        void fetchDashboard()
    }
})

window.addEventListener('beforeunload', () => {
    if (refreshTimer) clearInterval(refreshTimer)
})

void fetchDashboard()
