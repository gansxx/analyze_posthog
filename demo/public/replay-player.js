/**
 * Visual Session Replay player for decompressed PostHog JSONL blocks (`[windowId, rrwebEvent]`).
 * Supports play/pause, playback speed (1x/2x/4x), PostHog inactivity-segment skipping,
 * interactive scrubber, animated virtual cursor + click ripples, and synced console logs.
 */

export class SessionReplayPlayer {
    constructor({
        iframeEl,
        cursorEl,
        rippleLayerEl,
        scrubberEl,
        timeLabelEl,
        urlLabelEl,
        playBtnEl,
        speedSelectEl,
        skipInactivityEl,
        consoleListEl,
    }) {
        this.iframeEl = iframeEl
        this.cursorEl = cursorEl
        this.rippleLayerEl = rippleLayerEl
        this.scrubberEl = scrubberEl
        this.timeLabelEl = timeLabelEl
        this.urlLabelEl = urlLabelEl
        this.playBtnEl = playBtnEl
        this.speedSelectEl = speedSelectEl
        this.skipInactivityEl = skipInactivityEl
        this.consoleListEl = consoleListEl

        this.metadata = null
        /** @type {Array<[string, Record<string, any>]>} */
        this.events = []
        this.consoleLogs = []

        this.startTs = 0
        this.endTs = 0
        this.durationMs = 0
        this.currentOffsetMs = 0
        this.appliedIndex = -1

        this.metaViewport = { width: 480, height: 520 }
        this.isPlaying = false
        this.speed = 1
        this.skipInactivity = true
        this.lastFrameTime = null
        this.rafId = null
        this.frameReady = false

        this._initIframeShell()
        this._bindControls()
    }

    _initIframeShell() {
        this.frameReady = false
        this.iframeEl.srcdoc = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<link rel="stylesheet" href="/styles.css" />
<style>
  html, body { height: 100%; overflow: hidden; background: #f8fafc; color: #0f172a; margin: 0; }
  #replay-scroll { height: 100%; overflow-y: auto; padding: 14px; pointer-events: none; }
</style>
</head>
<body>
  <div id="replay-scroll" class="sandbox-scroll-area">
    <div id="replay-dom-root" class="sandbox-app">
      <div style="color:#64748b;font-size:12px;text-align:center;padding:32px;">加载录屏块后点击播放...</div>
    </div>
  </div>
</body>
</html>`
        this.iframeEl.addEventListener('load', () => {
            this.frameReady = true
            if (this.events.length > 0 && this.appliedIndex < 0) {
                const firstFull = this.events.find(([, evt]) => evt.type === 2 && evt.data)
                if (firstFull) {
                    this._applyEvent(firstFull[1], false)
                }
                this.seekToOffset(0)
            }
        })
    }

    _bindControls() {
        this.playBtnEl.addEventListener('click', () => {
            if (this.isPlaying) {
                this.pause()
            } else {
                this.play()
            }
        })

        this.speedSelectEl.addEventListener('change', (e) => {
            this.speed = Number(e.target.value) || 1
        })

        this.skipInactivityEl.addEventListener('change', (e) => {
            this.skipInactivity = Boolean(e.target.checked)
        })

        this.scrubberEl.addEventListener('input', (e) => {
            const pct = Number(e.target.value) || 0
            this.seekToOffset((pct / 1000) * this.durationMs)
        })
    }

    loadRecording({ metadata, events, consoleLogs }) {
        this.pause()
        this.metadata = metadata
        this.events = events || []
        this.consoleLogs = consoleLogs || []
        this.appliedIndex = -1

        if (this.events.length === 0) {
            this.startTs = 0
            this.endTs = 0
            this.durationMs = 0
            this.currentOffsetMs = 0
            this.cursorEl.style.opacity = '0'
            const root = this.iframeEl.contentDocument?.getElementById('replay-dom-root')
            if (root) {
                root.innerHTML = '<div style="color:#64748b;font-size:12px;text-align:center;padding:32px;">加载录屏块后点击播放...</div>'
            }
            this._updateUiClock()
            this._renderConsoleLogs(Infinity)
            return
        }

        this.startTs = Number(this.events[0][1].timestamp) || 0
        this.endTs = Number(this.events[this.events.length - 1][1].timestamp) || this.startTs
        this.durationMs = Math.max(100, this.endTs - this.startTs)
        this.currentOffsetMs = 0
        this.cursorEl.style.opacity = '0'

        if (this.frameReady) {
            const firstFull = this.events.find(([, evt]) => evt.type === 2 && evt.data)
            if (firstFull) {
                this._applyEvent(firstFull[1], false)
            }
            this.seekToOffset(0)
        }
        this._renderConsoleLogs(this.startTs)
    }

    play() {
        if (this.events.length === 0) return
        if (this.currentOffsetMs >= this.durationMs) {
            this.seekToOffset(0)
        }
        this.isPlaying = true
        this.playBtnEl.textContent = '⏸ 暂停'
        this.lastFrameTime = performance.now()
        const tick = (now) => {
            if (!this.isPlaying) return
            const dt = (now - this.lastFrameTime) * this.speed
            this.lastFrameTime = now

            let nextOffset = this.currentOffsetMs + dt
            if (this.skipInactivity && this.metadata?.segments?.length) {
                const absTs = this.startTs + nextOffset
                const seg = this.metadata.segments.find(
                    (s) => absTs >= s.startTimestamp && absTs <= s.endTimestamp
                )
                if (seg && !seg.isActive && seg.durationMs > 800) {
                    // Jump straight to the next active segment
                    const nextActive = this.metadata.segments.find(
                        (s) => s.isActive && s.startTimestamp > absTs
                    )
                    if (nextActive) {
                        nextOffset = nextActive.startTimestamp - this.startTs
                    }
                }
            }

            if (nextOffset >= this.durationMs) {
                this.seekToOffset(this.durationMs)
                this.pause()
                return
            }

            this.seekToOffset(nextOffset)
            this.rafId = requestAnimationFrame(tick)
        }
        this.rafId = requestAnimationFrame(tick)
    }

    pause() {
        this.isPlaying = false
        this.playBtnEl.textContent = '▶ 播放'
        if (this.rafId) {
            cancelAnimationFrame(this.rafId)
            this.rafId = null
        }
    }

    seekToOffset(offsetMs) {
        const clamped = Math.max(0, Math.min(this.durationMs, offsetMs))
        const targetAbsTs = this.startTs + clamped

        // If seeking backwards, replay cleanly from the nearest preceding FullSnapshot
        if (clamped < this.currentOffsetMs || this.appliedIndex < 0) {
            this.appliedIndex = -1
            let startIdx = 0
            for (let i = 0; i < this.events.length; i++) {
                const evt = this.events[i][1]
                if (Number(evt.timestamp) > targetAbsTs) break
                if (evt.type === 2) {
                    startIdx = i
                }
            }
            for (let i = 0; i <= startIdx && i < this.events.length; i++) {
                const evt = this.events[i][1]
                if (Number(evt.timestamp) <= targetAbsTs) {
                    this._applyEvent(evt, false)
                    this.appliedIndex = i
                }
            }
        }

        while (this.appliedIndex + 1 < this.events.length) {
            const nextEvt = this.events[this.appliedIndex + 1][1]
            if (Number(nextEvt.timestamp) > targetAbsTs) break
            const emitFx = this.isPlaying
            this._applyEvent(nextEvt, emitFx)
            this.appliedIndex += 1
        }

        this.currentOffsetMs = clamped
        this._updateUiClock()
        this._renderConsoleLogs(targetAbsTs)
    }

    _applyDomState(data) {
        const doc = this.iframeEl.contentDocument
        if (!doc) return
        const root = doc.getElementById('replay-dom-root')
        const scrollEl = doc.getElementById('replay-scroll')
        if (root && typeof data.html === 'string') {
            root.innerHTML = data.html
        }
        if (root && data.inputValues && typeof data.inputValues === 'object') {
            const inputs = root.querySelectorAll('input, select, textarea')
            inputs.forEach((el, idx) => {
                const key = el.id || el.getAttribute('name') || `idx_${idx}`
                if (key in data.inputValues) {
                    if (el.type === 'checkbox') {
                        el.checked = Boolean(data.inputValues[key])
                    } else {
                        el.value = String(data.inputValues[key])
                    }
                }
            })
        }
        if (scrollEl && typeof data.scrollTop === 'number') {
            scrollEl.scrollTop = data.scrollTop
        }
    }

    _moveCursor(x, y) {
        const stageRect = this.iframeEl.getBoundingClientRect()
        if (!stageRect.width || !stageRect.height) return
        const scaledX = (x / Math.max(1, this.metaViewport.width)) * stageRect.width
        const scaledY = (y / Math.max(1, this.metaViewport.height)) * stageRect.height
        this.cursorEl.style.opacity = '1'
        this.cursorEl.style.transform = `translate(${Math.round(scaledX)}px, ${Math.round(scaledY)}px)`
        return { scaledX, scaledY }
    }

    _spawnRipple(x, y) {
        const pos = this._moveCursor(x, y)
        if (!pos) return
        const ring = document.createElement('span')
        ring.className = 'replay-click-ripple'
        ring.style.left = `${Math.round(pos.scaledX)}px`
        ring.style.top = `${Math.round(pos.scaledY)}px`
        this.rippleLayerEl.appendChild(ring)
        setTimeout(() => ring.remove(), 550)
    }

    _applyEvent(evt, emitFx) {
        if (evt.type === 4 && evt.data) {
            if (evt.data.width && evt.data.height) {
                this.metaViewport = { width: evt.data.width, height: evt.data.height }
            }
            if (evt.data.href) {
                this.urlLabelEl.textContent = evt.data.href
            }
        } else if (evt.type === 2 && evt.data) {
            this._applyDomState(evt.data)
        } else if (evt.type === 5 && evt.data?.payload?.href) {
            this.urlLabelEl.textContent = evt.data.payload.href
        } else if (evt.type === 3 && evt.data) {
            const d = evt.data
            if (d.source === 0) {
                this._applyDomState(d)
            } else if (d.source === 1 && Array.isArray(d.positions) && d.positions.length > 0) {
                const pos = d.positions[d.positions.length - 1]
                this._moveCursor(pos.x, pos.y)
            } else if (d.source === 2 && typeof d.x === 'number' && typeof d.y === 'number') {
                if (emitFx) {
                    this._spawnRipple(d.x, d.y)
                } else {
                    this._moveCursor(d.x, d.y)
                }
            } else if (d.source === 3 && typeof d.y === 'number') {
                const scrollEl = this.iframeEl.contentDocument?.getElementById('replay-scroll')
                if (scrollEl) scrollEl.scrollTop = d.y
            } else if (d.source === 5 && d.inputKey) {
                const root = this.iframeEl.contentDocument?.getElementById('replay-dom-root')
                if (root) {
                    const target =
                        root.querySelector(`#${CSS.escape(d.inputKey)}`) ||
                        root.querySelector(`[name="${CSS.escape(d.inputKey)}"]`)
                    if (target) {
                        if (target.type === 'checkbox') {
                            target.checked = Boolean(d.isChecked)
                        } else {
                            target.value = d.text ?? ''
                        }
                    }
                }
            }
        }
    }

    _updateUiClock() {
        const curSec = (this.currentOffsetMs / 1000).toFixed(1)
        const totSec = (this.durationMs / 1000).toFixed(1)
        this.timeLabelEl.textContent = `${curSec}s / ${totSec}s`
        this.scrubberEl.value = this.durationMs > 0 ? Math.round((this.currentOffsetMs / this.durationMs) * 1000) : 0
    }

    _renderConsoleLogs(currentAbsTs) {
        if (!this.consoleListEl) return
        this.consoleListEl.innerHTML = ''
        for (const log of this.consoleLogs) {
            const li = document.createElement('li')
            const reached = log.timestampMs <= currentAbsTs
            li.className = `console-log-item level-${log.level} ${reached ? 'reached' : 'upcoming'}`
            li.textContent = `[${log.level.toUpperCase()}] ${log.message}`
            this.consoleListEl.appendChild(li)
        }
    }
}
