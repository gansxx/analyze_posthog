import { apiFetch } from '@/lib/auth'

export class SandboxReplayRecorder {
  scrollContainer: HTMLElement | null
  sandboxRoot: HTMLElement | null
  onFlushed?: (data: any) => void

  sessionId = ''
  windowId = ''
  distinctId = ''
  currentUrl = 'https://demo.cloudnote.app/'

  buffer: Array<Record<string, any>> = []
  flushTimer: ReturnType<typeof setTimeout> | null = null
  mutationDebounceTimer: ReturnType<typeof setTimeout> | null = null
  lastMouseMoveTs = 0
  isFlushing = false
  observer: MutationObserver | null = null
  cleanupFns: Array<() => void> = []

  constructor(opts: {
    scrollContainer: HTMLElement | null
    sandboxRoot: HTMLElement | null
    onFlushed?: (data: any) => void
  }) {
    this.scrollContainer = opts.scrollContainer
    this.sandboxRoot = opts.sandboxRoot
    this.onFlushed = opts.onFlushed
    this._bindListeners()
  }

  destroy() {
    if (this.flushTimer) clearTimeout(this.flushTimer)
    if (this.mutationDebounceTimer) clearTimeout(this.mutationDebounceTimer)
    this.observer?.disconnect()
    this.cleanupFns.forEach((fn) => fn())
    this.cleanupFns = []
  }

  _collectInputValues() {
    const values: Record<string, any> = {}
    if (!this.sandboxRoot) return values
    this.sandboxRoot.querySelectorAll('input, select, textarea').forEach((el, idx) => {
      const inputEl = el as HTMLInputElement
      const key = inputEl.id || inputEl.getAttribute('name') || `idx_${idx}`
      values[key] = inputEl.type === 'checkbox' ? Boolean(inputEl.checked) : inputEl.value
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
      html: this.sandboxRoot?.innerHTML || '',
      scrollTop: Math.round(this.scrollContainer?.scrollTop || 0),
      inputValues: this._collectInputValues(),
    }
  }

  _pushEvent(rrwebEvent: Record<string, any>) {
    this.buffer.push({ timestamp: Date.now(), ...rrwebEvent })
    if (this.buffer.length >= 25) {
      void this.flush()
    } else if (!this.flushTimer) {
      this.flushTimer = setTimeout(() => {
        this.flushTimer = null
        void this.flush()
      }, 900)
    }
  }

  startSession(opts: { sessionId: string; windowId: string; distinctId: string; currentUrl: string }) {
    this.sessionId = opts.sessionId
    this.windowId = opts.windowId
    this.distinctId = opts.distinctId
    this.currentUrl = opts.currentUrl
    this.buffer = []
    const vp = this._getViewport()
    this._pushEvent({ type: 4, data: { href: this.currentUrl, width: vp.width, height: vp.height } })
    this._pushEvent({ type: 2, data: { ...this._captureDomState() } })
  }

  recordNavigation(nextUrl: string) {
    this.currentUrl = nextUrl
    const vp = this._getViewport()
    this._pushEvent({ type: 5, data: { tag: '$pageview', payload: { href: nextUrl } } })
    this._pushEvent({ type: 4, data: { href: nextUrl, width: vp.width, height: vp.height } })
    this._pushEvent({ type: 2, data: { ...this._captureDomState() } })
  }

  emitConsoleLog(level: string, message: string) {
    this._pushEvent({
      type: 6,
      data: { plugin: 'rrweb/console@1', payload: { level, payload: [message] } },
    })
    void this.flush()
  }

  async flush() {
    if (this.isFlushing || this.buffer.length === 0 || !this.sessionId) return null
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
      const res = await apiFetch('/api/replay/capture', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const data = await res.json().catch(() => null)
      if (res.ok && data && this.onFlushed) this.onFlushed(data)
      return data
    } finally {
      this.isFlushing = false
      if (this.buffer.length > 0) void this.flush()
    }
  }

  _relativePoint(clientX: number, clientY: number) {
    if (!this.scrollContainer) return { x: 0, y: 0 }
    const rect = this.scrollContainer.getBoundingClientRect()
    return {
      x: Math.max(0, Math.round(clientX - rect.left)),
      y: Math.max(0, Math.round(clientY - rect.top)),
    }
  }

  _bindListeners() {
    if (!this.scrollContainer || !this.sandboxRoot) return
    const sc = this.scrollContainer
    const sr = this.sandboxRoot

    const onMove = (e: MouseEvent) => {
      const now = Date.now()
      if (now - this.lastMouseMoveTs < 70) return
      this.lastMouseMoveTs = now
      const pt = this._relativePoint(e.clientX, e.clientY)
      this._pushEvent({ type: 3, data: { source: 1, positions: [{ x: pt.x, y: pt.y, id: 1, timeOffset: 0 }] } })
    }
    const onClick = (e: MouseEvent) => {
      const pt = this._relativePoint(e.clientX, e.clientY)
      this._pushEvent({ type: 3, data: { source: 2, type: 2, id: 1, x: pt.x, y: pt.y } })
    }
    const onScroll = () => {
      this._pushEvent({ type: 3, data: { source: 3, id: 1, x: 0, y: Math.round(sc.scrollTop) } })
    }
    const onInput = (e: Event) => {
      const target = e.target as HTMLInputElement | null
      if (!target) return
      const inputKey = target.id || target.getAttribute('name') || 'field'
      const val = target.type === 'checkbox' ? String(target.checked) : String(target.value ?? '')
      this._pushEvent({
        type: 3,
        data: { source: 5, inputKey, text: val, isChecked: target.type === 'checkbox' ? Boolean(target.checked) : undefined },
      })
    }

    sc.addEventListener('mousemove', onMove)
    sr.addEventListener('click', onClick)
    sc.addEventListener('scroll', onScroll)
    sr.addEventListener('input', onInput)
    sr.addEventListener('change', onInput)

    this.cleanupFns.push(() => {
      sc.removeEventListener('mousemove', onMove)
      sr.removeEventListener('click', onClick)
      sc.removeEventListener('scroll', onScroll)
      sr.removeEventListener('input', onInput)
      sr.removeEventListener('change', onInput)
    })

    this.observer = new MutationObserver(() => {
      if (this.mutationDebounceTimer) clearTimeout(this.mutationDebounceTimer)
      this.mutationDebounceTimer = setTimeout(() => {
        this.mutationDebounceTimer = null
        this._pushEvent({ type: 3, data: { source: 0, ...this._captureDomState() } })
      }, 160)
    })
    this.observer.observe(sr, { childList: true, subtree: true, characterData: true })
  }
}
