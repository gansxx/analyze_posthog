/**
 * Lightweight browser-side tracker modeled on posthog-js for the visual sandbox.
 * Captures $pageview, $pageleave, $autocapture, $rageclick, $web_vitals, $identify,
 * DOM $elements ancestor chains, $heatmap_data coordinates, and scroll depth.
 */

export function generateUuidV4() {
    if (crypto.randomUUID) {
        return crypto.randomUUID()
    }
    const bytes = new Uint8Array(16)
    crypto.getRandomValues(bytes)
    bytes[6] = (bytes[6] & 0x0f) | 0x40
    bytes[8] = (bytes[8] & 0x3f) | 0x80
    return formatUuid(bytes)
}

export function generateUuidV7(nowMs = Date.now()) {
    const bytes = new Uint8Array(16)
    crypto.getRandomValues(bytes)
    const tsBig = BigInt(Math.max(0, Math.floor(nowMs)))
    bytes[0] = Number((tsBig >> 40n) & 0xffn)
    bytes[1] = Number((tsBig >> 32n) & 0xffn)
    bytes[2] = Number((tsBig >> 24n) & 0xffn)
    bytes[3] = Number((tsBig >> 16n) & 0xffn)
    bytes[4] = Number((tsBig >> 8n) & 0xffn)
    bytes[5] = Number(tsBig & 0xffn)
    bytes[6] = (bytes[6] & 0x0f) | 0x70
    bytes[8] = (bytes[8] & 0x3f) | 0x80
    return formatUuid(bytes)
}

function formatUuid(bytes) {
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

function detectBrowserInfo() {
    const ua = navigator.userAgent || ''
    let browser = 'Unknown'
    let browserVersion = '0'
    if (/Edg\/([\d.]+)/.test(ua)) {
        browser = 'Microsoft Edge'
        browserVersion = RegExp.$1
    } else if (/Chrome\/([\d.]+)/.test(ua)) {
        browser = 'Chrome'
        browserVersion = RegExp.$1
    } else if (/Firefox\/([\d.]+)/.test(ua)) {
        browser = 'Firefox'
        browserVersion = RegExp.$1
    } else if (/Safari\/([\d.]+)/.test(ua)) {
        browser = 'Safari'
        browserVersion = RegExp.$1
    }

    let os = 'Unknown'
    if (ua.includes('Windows')) os = 'Windows'
    else if (ua.includes('Mac OS X')) os = 'Mac OS X'
    else if (ua.includes('Linux')) os = 'Linux'
    else if (ua.includes('Android')) os = 'Android'
    else if (/iPhone|iPad/.test(ua)) os = 'iOS'

    const deviceType = /Mobile|Android|iPhone/.test(ua) ? 'Mobile' : /iPad|Tablet/.test(ua) ? 'Tablet' : 'Desktop'
    return { browser, browserVersion, os, deviceType, rawUserAgent: ua }
}

function getNthIndexes(node) {
    const parent = node.parentElement
    if (!parent) {
        return { nth_child: 1, nth_of_type: 1 }
    }
    let nthChild = 0
    let nthOfType = 0
    for (const child of parent.children) {
        nthChild += 1
        if (child.tagName === node.tagName) {
            nthOfType += 1
        }
        if (child === node) {
            break
        }
    }
    return { nth_child: nthChild, nth_of_type: nthOfType }
}

/**
 * Builds PostHog `$elements` array from target node up to `boundaryNode`.
 */
export function buildElementsFromNode(target, boundaryNode) {
    const elements = []
    let current = target instanceof Element ? target : null
    while (current && current !== boundaryNode && elements.length < 15) {
        const tag = current.tagName.toLowerCase()
        const { nth_child, nth_of_type } = getNthIndexes(current)
        const elObj = {
            tag_name: tag,
            nth_child,
            nth_of_type,
        }
        const text = (current.textContent || '').trim().replace(/\s+/g, ' ')
        if (text && elements.length === 0) {
            elObj.$el_text = text.slice(0, 400)
        }
        if (current.id) {
            elObj.attr__id = current.id
        }
        if (typeof current.className === 'string' && current.className.trim()) {
            elObj.attr__class = current.className.trim()
        }
        const href = current.getAttribute('href')
        if (href) {
            elObj.attr__href = href
        }
        for (const attr of current.attributes) {
            if (attr.name === 'id' || attr.name === 'class' || attr.name === 'href') {
                continue
            }
            if (attr.name.startsWith('data-') || attr.name === 'type' || attr.name === 'name' || attr.name === 'role') {
                elObj[`attr__${attr.name}`] = attr.value
            }
        }
        elements.push(elObj)
        current = current.parentElement
    }
    return elements
}

export class SandboxCollector {
    constructor({ onBatchSent, scrollContainer, sandboxRoot }) {
        this.onBatchSent = onBatchSent
        this.scrollContainer = scrollContainer
        this.sandboxRoot = sandboxRoot

        this.distinctId = `anon_${generateUuidV4().slice(0, 12)}`
        this.anonDistinctId = this.distinctId
        this.sessionId = generateUuidV7()
        this.windowId = generateUuidV7()
        this.pageviewId = generateUuidV4()

        this.currentUrl = 'https://demo.cloudnote.app/'
        this.currentPathname = '/'
        this.referrer = '$direct'
        this.maxScrollPx = 0

        this.simulateClockSkew = false
        this.injectBloat = false
        this.anonymizeIps = false

        /** @type {Record<string, Array<{ x: number, y: number, target_fixed: boolean, type: string }>>} */
        this.pendingHeatmap = {}
        /** @type {Array<{ t: number, x: number, y: number }>} */
        this.recentClicks = []
    }

    resetSession({ newDistinctId = false } = {}) {
        if (newDistinctId) {
            this.distinctId = `anon_${generateUuidV4().slice(0, 12)}`
            this.anonDistinctId = this.distinctId
        }
        this.sessionId = generateUuidV7()
        this.windowId = generateUuidV7()
        this.pageviewId = generateUuidV4()
        this.maxScrollPx = 0
        this.pendingHeatmap = {}
        this.recentClicks = []
    }

    updateScrollDepth() {
        if (!this.scrollContainer) return 0
        const depth = Math.round(this.scrollContainer.scrollTop + this.scrollContainer.clientHeight)
        if (depth > this.maxScrollPx) {
            this.maxScrollPx = depth
        }
        return this.maxScrollPx
    }

    getViewport() {
        const w = this.scrollContainer?.clientWidth || window.innerWidth
        const h = this.scrollContainer?.clientHeight || window.innerHeight
        return { width: Math.round(w), height: Math.round(h) }
    }

    buildBaseProperties() {
        const env = detectBrowserInfo()
        const vp = this.getViewport()
        const props = {
            $current_url: this.currentUrl,
            $referrer: this.referrer === '$direct' ? '' : this.referrer,
            $referring_domain: this.referrer === '$direct' ? '$direct' : new URL(this.referrer).hostname,
            $session_id: this.sessionId,
            $window_id: this.windowId,
            $pageview_id: this.pageviewId,
            $browser: env.browser,
            $browser_version: env.browserVersion,
            $os: env.os,
            $device_type: env.deviceType,
            $raw_user_agent: env.rawUserAgent,
            $viewport_width: vp.width,
            $viewport_height: vp.height,
            $screen_width: window.screen?.width || vp.width,
            $screen_height: window.screen?.height || vp.height,
            $lib: 'posthog-js-sandbox',
        }
        if (this.injectBloat) {
            props.ph_product_tours = { cachedTours: [{ id: 'tour-demo', steps: 12 }] }
        }
        return props
    }

    async sendEvents(events) {
        const nowMs = Date.now()
        const skewOffsetMs = this.simulateClockSkew ? 12500 : 0
        const sentAt = new Date(nowMs + skewOffsetMs).toISOString()

        const enriched = events.map((evt) => ({
            uuid: evt.uuid || generateUuidV4(),
            event: evt.event,
            distinct_id: evt.distinct_id || this.distinctId,
            timestamp: evt.timestamp || new Date(nowMs + skewOffsetMs).toISOString(),
            ...(evt.$set ? { $set: evt.$set } : {}),
            ...(evt.$set_once ? { $set_once: evt.$set_once } : {}),
            properties: {
                ...this.buildBaseProperties(),
                ...(evt.properties || {}),
            },
        }))

        const res = await fetch('/api/capture', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                batch: enriched,
                sent_at: sentAt,
                anonymize_ips: this.anonymizeIps,
            }),
        })
        const data = await res.json()
        if (this.onBatchSent) {
            this.onBatchSent(data)
        }
        return data
    }

    async capturePageview(nextUrl, referrer = this.referrer, { emitLeave = false } = {}) {
        const batch = []
        if (emitLeave) {
            const prevPath = this.currentPathname
            const prevMaxScroll = this.updateScrollDepth()
            const heatmapSnapshot = this.pendingHeatmap
            this.pendingHeatmap = {}

            batch.push({
                event: '$pageleave',
                properties: {
                    $current_url: nextUrl,
                    $prev_pageview_pathname: prevPath,
                    $prev_pageview_max_scroll: prevMaxScroll,
                    ...(Object.keys(heatmapSnapshot).length > 0 ? { $heatmap_data: heatmapSnapshot } : {}),
                },
            })
        }

        const parsed = new URL(nextUrl)
        this.currentUrl = nextUrl
        this.currentPathname = parsed.pathname
        this.referrer = referrer || '$direct'
        this.pageviewId = generateUuidV4()
        this.maxScrollPx = this.scrollContainer?.clientHeight || 0

        batch.push({
            event: '$pageview',
            properties: {
                $current_url: this.currentUrl,
                $referrer: this.referrer === '$direct' ? '' : this.referrer,
                $referring_domain: this.referrer === '$direct' ? '$direct' : new URL(this.referrer).hostname,
            },
        })

        return this.sendEvents(batch)
    }

    recordHeatmapPoint(x, y, type, targetFixed = false) {
        if (!this.pendingHeatmap[this.currentUrl]) {
            this.pendingHeatmap[this.currentUrl] = []
        }
        this.pendingHeatmap[this.currentUrl].push({
            x: Math.round(x),
            y: Math.round(y),
            target_fixed: Boolean(targetFixed),
            type,
        })
    }

    async captureDomInteraction(domEvent, eventType) {
        const target = domEvent.target
        if (!(target instanceof Element)) return
        const elements = buildElementsFromNode(target, this.sandboxRoot)
        if (elements.length === 0) return

        const anchor = target.closest('a[href]')
        const href = anchor?.getAttribute('href') || ''
        const isExternal = href.startsWith('http') && !href.includes('demo.cloudnote.app')

        const extraProps = {
            $event_type: eventType,
            $elements: elements,
            ...(isExternal ? { $external_click_url: href } : {}),
        }

        const batch = []

        if (eventType === 'click' && this.scrollContainer) {
            const rect = this.scrollContainer.getBoundingClientRect()
            const relX = Math.max(0, domEvent.clientX - rect.left)
            const relY = Math.max(0, domEvent.clientY - rect.top + this.scrollContainer.scrollTop)
            const style = window.getComputedStyle(target)
            const isFixed = style.position === 'fixed' || style.position === 'sticky'

            this.recordHeatmapPoint(relX, relY, 'click', isFixed)

            // Attach current click coordinate immediately in $heatmap_data so inspector updates live
            extraProps.$heatmap_data = {
                [this.currentUrl]: [
                    { x: Math.round(relX), y: Math.round(relY), target_fixed: isFixed, type: 'click' },
                ],
            }

            // Rageclick check: 3 clicks within 1000ms and 30px radius
            const now = Date.now()
            this.recentClicks = this.recentClicks.filter((c) => now - c.t <= 1000)
            this.recentClicks.push({ t: now, x: domEvent.clientX, y: domEvent.clientY })
            const nearby = this.recentClicks.filter(
                (c) => Math.hypot(c.x - domEvent.clientX, c.y - domEvent.clientY) <= 30
            )
            if (nearby.length >= 3) {
                this.recentClicks = []
                batch.push({
                    event: '$rageclick',
                    properties: {
                        $elements: elements,
                        $heatmap_data: {
                            [this.currentUrl]: [
                                { x: Math.round(relX), y: Math.round(relY), target_fixed: isFixed, type: 'rageclick' },
                            ],
                        },
                    },
                })
            }
        }

        batch.unshift({
            event: '$autocapture',
            properties: extraProps,
        })

        return this.sendEvents(batch)
    }

    async identifyUser(userId, traits = {}) {
        const previousAnon = this.distinctId
        this.distinctId = userId
        return this.sendEvents([
            {
                event: '$identify',
                distinct_id: userId,
                $set: { ...traits },
                properties: {
                    $anon_distinct_id: previousAnon,
                },
            },
        ])
    }

    async captureWebVitals() {
        return this.sendEvents([
            {
                event: '$web_vitals',
                properties: {
                    $web_vitals_LCP_value: Number((850 + Math.random() * 600).toFixed(1)),
                    $web_vitals_CLS_value: Number((Math.random() * 0.08).toFixed(4)),
                    $web_vitals_INP_value: Math.round(35 + Math.random() * 60),
                    $web_vitals_FCP_value: Number((420 + Math.random() * 250).toFixed(1)),
                },
            },
        ])
    }

    async captureCustomEvent(name, props = {}) {
        return this.sendEvents([{ event: name, properties: props }])
    }
}
