/**
 * Lightweight browser-side Session Replay recorder modeled on posthog-js + rrweb.
 * Observes ONLY `#sandbox-scroll-area` / `#sandbox-app` and streams `$snapshot` events
 * to `POST /api/replay/capture`.
 */

export class SandboxReplayRecorder {
    constructor({ scrollContainer, sandboxRoot, onFlushed }) {
        this.scrollContainer = scrollContainer
        this.sandboxRoot = sandboxRoot
        this.onFlushed = onFlushed

        this.sessionId = ''
        this.windowId = ''
        this.distinctId = ''
        this.currentUrl = 'https://demo.cloudnote.app/'

        /** @type {Array<Record<string, any>>} */
        this.buffer = []
        this.flushTimer = null
        this.mutationDebounceTimer = null
        this.lastMouseMoveTs = 0
        this.isFlushing = false

        this._bindListeners()
    }

    _collectInputValues() {
        const values = {}
        const inputs = this.sandboxRoot.querySelectorAll('input, select, textarea')
        inputs.forEach((el, idx) => {
            const key = el.id || el.getAttribute('name') || `idx_${idx}`
            values[key] = el.type === 'checkbox' ? Boolean(el.checked) : el.value
        })
        return values
    }

    _getViewport() {
        return {
            width: Math.max(320, Math.round(this.scrollContainer?.clientWidth || 480)),
            height: Math.max(240, Math.round(this.scrollContainer?.clientHeight || 520)),
        }
    }

    _captureDomState() {
        return {
            html: this.sandboxRoot.innerHTML,
            scrollTop: Math.round(this.scrollContainer?.scrollTop || 0),
            inputValues: this._collectInputValues(),
        }
    }

    _pushEvent(rrwebEvent) {
        this.buffer.push({
            timestamp: Date.now(),
            ...rrwebEvent,
        })
        if (this.buffer.length >= 25) {
            void this.flush()
        } else if (!this.flushTimer) {
            this.flushTimer = setTimeout(() => {
                this.flushTimer = null
                void this.flush()
            }, 850)
        }
    }

    startSession({ sessionId, windowId, distinctId, currentUrl }) {
        this.sessionId = sessionId
        this.windowId = windowId
        this.distinctId = distinctId
        this.currentUrl = currentUrl
        this.buffer = []

        const vp = this._getViewport()
        this._pushEvent({
            type: 4, // Meta
            data: {
                href: this.currentUrl,
                width: vp.width,
                height: vp.height,
            },
        })
        this._pushEvent({
            type: 2, // FullSnapshot
            data: {
                ...this._captureDomState(),
            },
        })
    }

    recordNavigation(nextUrl) {
        this.currentUrl = nextUrl
        const vp = this._getViewport()
        this._pushEvent({
            type: 5, // Custom
            data: {
                tag: '$pageview',
                payload: { href: nextUrl },
            },
        })
        this._pushEvent({
            type: 4, // Meta
            data: {
                href: nextUrl,
                width: vp.width,
                height: vp.height,
            },
        })
        this._pushEvent({
            type: 2, // FullSnapshot
            data: {
                ...this._captureDomState(),
            },
        })
    }

    emitConsoleLog(level, message) {
        this._pushEvent({
            type: 6, // Plugin
            data: {
                plugin: 'rrweb/console@1',
                payload: {
                    level,
                    payload: [message],
                },
            },
        })
        void this.flush()
    }

    async flush() {
        if (this.isFlushing || this.buffer.length === 0 || !this.sessionId) {
            return null
        }
        if (this.flushTimer) {
            clearTimeout(this.flushTimer)
            this.flushTimer = null
        }

        const eventsToSend = this.buffer.splice(0, this.buffer.length)
        this.isFlushing = true
        try {
            const payload = {
                batch: [
                    {
                        event: '$snapshot',
                        distinct_id: this.distinctId,
                        timestamp: new Date().toISOString(),
                        properties: {
                            $session_id: this.sessionId,
                            $window_id: this.windowId,
                            $snapshot_source: 'web',
                            $lib: 'posthog-js-sandbox',
                            $snapshot_data: eventsToSend,
                        },
                    },
                ],
            }
            const res = await fetch('/api/replay/capture', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
            })
            const data = await res.json()
            if (this.onFlushed) {
                this.onFlushed(data)
            }
            return data
        } finally {
            this.isFlushing = false
            if (this.buffer.length > 0) {
                void this.flush()
            }
        }
    }

    _relativePoint(clientX, clientY) {
        const rect = this.scrollContainer.getBoundingClientRect()
        return {
            x: Math.max(0, Math.round(clientX - rect.left)),
            y: Math.max(0, Math.round(clientY - rect.top)),
        }
    }

    _bindListeners() {
        this.scrollContainer.addEventListener('mousemove', (e) => {
            const now = Date.now()
            if (now - this.lastMouseMoveTs < 65) return
            this.lastMouseMoveTs = now
            const pt = this._relativePoint(e.clientX, e.clientY)
            this._pushEvent({
                type: 3, // IncrementalSnapshot
                data: {
                    source: 1, // MouseMove
                    positions: [{ x: pt.x, y: pt.y, id: 1, timeOffset: 0 }],
                },
            })
        })

        this.sandboxRoot.addEventListener('click', (e) => {
            const pt = this._relativePoint(e.clientX, e.clientY)
            this._pushEvent({
                type: 3,
                data: {
                    source: 2, // MouseInteraction
                    type: 2, // Click
                    id: 1,
                    x: pt.x,
                    y: pt.y,
                },
            })
        })

        this.scrollContainer.addEventListener('scroll', () => {
            this._pushEvent({
                type: 3,
                data: {
                    source: 3, // Scroll
                    id: 1,
                    x: 0,
                    y: Math.round(this.scrollContainer.scrollTop),
                },
            })
        })

        this.sandboxRoot.addEventListener('input', (e) => {
            const target = e.target
            if (!(target instanceof Element)) return
            const inputKey = target.id || target.getAttribute('name') || 'field'
            const val = target.type === 'checkbox' ? String(target.checked) : String(target.value ?? '')
            this._pushEvent({
                type: 3,
                data: {
                    source: 5, // Input
                    inputKey,
                    text: val,
                    isChecked: target.type === 'checkbox' ? Boolean(target.checked) : undefined,
                },
            })
        })

        this.sandboxRoot.addEventListener('change', (e) => {
            const target = e.target
            if (!(target instanceof HTMLSelectElement)) return
            const inputKey = target.id || target.getAttribute('name') || 'select'
            this._pushEvent({
                type: 3,
                data: {
                    source: 5, // Input
                    inputKey,
                    text: String(target.value ?? ''),
                },
            })
        })

        const observer = new MutationObserver(() => {
            if (this.mutationDebounceTimer) {
                clearTimeout(this.mutationDebounceTimer)
            }
            this.mutationDebounceTimer = setTimeout(() => {
                this.mutationDebounceTimer = null
                this._pushEvent({
                    type: 3,
                    data: {
                        source: 0, // Mutation
                        ...this._captureDomState(),
                    },
                })
            }, 140)
        })
        observer.observe(this.sandboxRoot, {
            childList: true,
            subtree: true,
            characterData: true,
        })
    }
}
