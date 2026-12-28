import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Pause, Play, RefreshCw, Terminal, FileJson, Network, Code2 } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Label } from '@/components/ui/label'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Alert, AlertDescription } from '@/components/ui/alert'
import type { ReplayConsoleLog, ReplayDetail } from '@/types/analytics'

interface ReplayPlayerStageProps {
  detail: ReplayDetail | null
  loading?: boolean
  onReload?: () => void
  onPlayingChange?: (playing: boolean) => void
}

const IFRAME_SRCDOC = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<link rel="stylesheet" href="/replay-frame.css" />
<style>
  html, body { height: 100%; overflow: hidden; background: #f8f8f5; color: #1d1f27; margin: 0; }
  #replay-scroll { height: 100%; overflow-y: auto; padding: 14px; pointer-events: none; }
</style>
</head>
<body>
  <div id="replay-scroll" class="sandbox-scroll-area">
    <div id="replay-dom-root" class="sandbox-app">
      <div style="color:#606575;font-size:12px;text-align:center;padding:36px;">选择左侧会话录屏后点击播放...</div>
    </div>
  </div>
</body>
</html>`

export function ReplayPlayerStage({ detail, loading = false, onReload, onPlayingChange }: ReplayPlayerStageProps) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const cursorRef = useRef<HTMLDivElement | null>(null)
  const rippleLayerRef = useRef<HTMLDivElement | null>(null)

  const [frameReady, setFrameReady] = useState(false)
  const [isPlaying, setIsPlaying] = useState(false)
  const [speed, setSpeed] = useState(1)
  const [skipInactivity, setSkipInactivity] = useState(true)
  const [currentOffsetMs, setCurrentOffsetMs] = useState(0)
  const [durationMs, setDurationMs] = useState(0)
  const [currentUrl, setCurrentUrl] = useState('https://demo.cloudnote.app/')
  const [reachedLogs, setReachedLogs] = useState<Array<ReplayConsoleLog & { reached: boolean }>>([])

  const startTsRef = useRef(0)
  const appliedIndexRef = useRef(-1)
  const currentOffsetRef = useRef(0)
  const metaViewportRef = useRef({ width: 480, height: 520 })
  const isPlayingRef = useRef(false)
  const speedRef = useRef(1)
  const skipInactivityRef = useRef(true)
  const lastFrameTimeRef = useRef<number | null>(null)
  const rafRef = useRef<number | null>(null)
  const detailRef = useRef<ReplayDetail | null>(null)

  detailRef.current = detail
  speedRef.current = speed
  skipInactivityRef.current = skipInactivity

  const setPlayingState = useCallback(
    (next: boolean) => {
      isPlayingRef.current = next
      setIsPlaying(next)
      onPlayingChange?.(next)
    },
    [onPlayingChange]
  )

  const pause = useCallback(() => {
    setPlayingState(false)
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
  }, [setPlayingState])

  const applyDomState = useCallback((data: Record<string, any>) => {
    const doc = iframeRef.current?.contentDocument
    if (!doc) return
    const root = doc.getElementById('replay-dom-root')
    const scrollEl = doc.getElementById('replay-scroll')
    if (root && typeof data.html === 'string') {
      root.innerHTML = data.html
    }
    if (root && data.inputValues && typeof data.inputValues === 'object') {
      const inputs = root.querySelectorAll('input, select, textarea')
      inputs.forEach((el, idx) => {
        const inputEl = el as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
        const key = inputEl.id || inputEl.getAttribute('name') || `idx_${idx}`
        if (key in data.inputValues) {
          if ((inputEl as HTMLInputElement).type === 'checkbox') {
            ;(inputEl as HTMLInputElement).checked = Boolean(data.inputValues[key])
          } else {
            inputEl.value = String(data.inputValues[key])
          }
        }
      })
    }
    if (scrollEl && typeof data.scrollTop === 'number') {
      scrollEl.scrollTop = data.scrollTop
    }
  }, [])

  const moveCursor = useCallback((x: number, y: number) => {
    const iframe = iframeRef.current
    const cursor = cursorRef.current
    if (!iframe || !cursor) return null
    const rect = iframe.getBoundingClientRect()
    if (!rect.width || !rect.height) return null
    const scaledX = (x / Math.max(1, metaViewportRef.current.width)) * rect.width
    const scaledY = (y / Math.max(1, metaViewportRef.current.height)) * rect.height
    cursor.style.opacity = '1'
    cursor.style.transform = `translate(${Math.round(scaledX)}px, ${Math.round(scaledY)}px)`
    return { scaledX, scaledY }
  }, [])

  const spawnRipple = useCallback(
    (x: number, y: number) => {
      const pos = moveCursor(x, y)
      const layer = rippleLayerRef.current
      if (!pos || !layer) return
      const ring = document.createElement('span')
      ring.className = 'replay-click-ripple'
      ring.style.left = `${Math.round(pos.scaledX)}px`
      ring.style.top = `${Math.round(pos.scaledY)}px`
      layer.appendChild(ring)
      setTimeout(() => ring.remove(), 560)
    },
    [moveCursor]
  )

  const applyEvent = useCallback(
    (evt: Record<string, any>, emitFx: boolean) => {
      if (evt.type === 4 && evt.data) {
        if (evt.data.width && evt.data.height) {
          metaViewportRef.current = { width: evt.data.width, height: evt.data.height }
        }
        if (evt.data.href) setCurrentUrl(String(evt.data.href))
      } else if (evt.type === 2 && evt.data) {
        applyDomState(evt.data)
      } else if (evt.type === 5 && evt.data?.payload?.href) {
        setCurrentUrl(String(evt.data.payload.href))
      } else if (evt.type === 3 && evt.data) {
        const d = evt.data
        if (d.source === 0) {
          applyDomState(d)
        } else if (d.source === 1 && Array.isArray(d.positions) && d.positions.length > 0) {
          const pos = d.positions[d.positions.length - 1]
          moveCursor(pos.x, pos.y)
        } else if (d.source === 2 && typeof d.x === 'number' && typeof d.y === 'number') {
          if (emitFx) spawnRipple(d.x, d.y)
          else moveCursor(d.x, d.y)
        } else if (d.source === 3 && typeof d.y === 'number') {
          const scrollEl = iframeRef.current?.contentDocument?.getElementById('replay-scroll')
          if (scrollEl) scrollEl.scrollTop = d.y
        } else if (d.source === 5 && d.inputKey) {
          const root = iframeRef.current?.contentDocument?.getElementById('replay-dom-root')
          if (root) {
            const safeKey = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(d.inputKey) : d.inputKey
            const target = (root.querySelector(`#${safeKey}`) ||
              root.querySelector(`[name="${safeKey}"]`)) as HTMLInputElement | null
            if (target) {
              if (target.type === 'checkbox') target.checked = Boolean(d.isChecked)
              else target.value = d.text ?? ''
            }
          }
        }
      }
    },
    [applyDomState, moveCursor, spawnRipple]
  )

  const syncConsoleLogs = useCallback((absTs: number) => {
    const logs = detailRef.current?.consoleLogs || []
    setReachedLogs(logs.map((l) => ({ ...l, reached: l.timestampMs <= absTs })))
  }, [])

  const seekToOffset = useCallback(
    (offsetMs: number) => {
      const current = detailRef.current
      const events = current?.events || []
      const clamped = Math.max(0, Math.min(durationMs || 0, offsetMs))
      const targetAbsTs = startTsRef.current + clamped

      if (clamped < currentOffsetRef.current || appliedIndexRef.current < 0) {
        appliedIndexRef.current = -1
        let startIdx = 0
        for (let i = 0; i < events.length; i += 1) {
          const evt = events[i][1]
          if (Number(evt.timestamp) > targetAbsTs) break
          if (evt.type === 2) startIdx = i
        }
        for (let i = 0; i <= startIdx && i < events.length; i += 1) {
          const evt = events[i][1]
          if (Number(evt.timestamp) <= targetAbsTs) {
            applyEvent(evt, false)
            appliedIndexRef.current = i
          }
        }
      }

      while (appliedIndexRef.current + 1 < events.length) {
        const nextEvt = events[appliedIndexRef.current + 1][1]
        if (Number(nextEvt.timestamp) > targetAbsTs) break
        applyEvent(nextEvt, isPlayingRef.current)
        appliedIndexRef.current += 1
      }

      currentOffsetRef.current = clamped
      setCurrentOffsetMs(clamped)
      syncConsoleLogs(targetAbsTs)
    },
    [applyEvent, durationMs, syncConsoleLogs]
  )

  useEffect(() => {
    pause()
    appliedIndexRef.current = -1
    currentOffsetRef.current = 0
    if (cursorRef.current) cursorRef.current.style.opacity = '0'

    const events = detail?.events || []
    if (!detail || events.length === 0) {
      startTsRef.current = 0
      setDurationMs(0)
      setCurrentOffsetMs(0)
      setReachedLogs([])
      const root = iframeRef.current?.contentDocument?.getElementById('replay-dom-root')
      if (root) {
        root.innerHTML =
          '<div style="color:#606575;font-size:12px;text-align:center;padding:36px;">暂无可播放的录屏快照。可前往「测试与杂项」注入演示数据。</div>'
      }
      return
    }

    const start = Number(events[0][1].timestamp) || 0
    const end = Number(events[events.length - 1][1].timestamp) || start
    const dur = Math.max(100, end - start)
    startTsRef.current = start
    setDurationMs(dur)
    setCurrentOffsetMs(0)
    if (detail.metadata?.first_url) setCurrentUrl(detail.metadata.first_url)
    setReachedLogs((detail.consoleLogs || []).map((l) => ({ ...l, reached: l.timestampMs <= start })))

    if (frameReady) {
      const firstFull = events.find(([, evt]) => evt.type === 2 && evt.data)
      if (firstFull) applyEvent(firstFull[1], false)
      // Seek to 0 once duration state is ready
      appliedIndexRef.current = -1
      const firstMeta = events.find(([, evt]) => evt.type === 4 && evt.data)
      if (firstMeta) applyEvent(firstMeta[1], false)
    }
  }, [detail, frameReady, pause, applyEvent])

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current)
    }
  }, [])

  const play = () => {
    const events = detailRef.current?.events || []
    if (events.length === 0) return
    if (currentOffsetRef.current >= durationMs) {
      seekToOffset(0)
    }
    setPlayingState(true)
    lastFrameTimeRef.current = performance.now()
    const tick = (now: number) => {
      if (!isPlayingRef.current) return
      const dt = (now - (lastFrameTimeRef.current || now)) * speedRef.current
      lastFrameTimeRef.current = now

      let nextOffset = currentOffsetRef.current + dt
      const segments = detailRef.current?.metadata?.segments
      if (skipInactivityRef.current && segments?.length) {
        const absTs = startTsRef.current + nextOffset
        const seg = segments.find((s) => absTs >= s.startTimestamp && absTs <= s.endTimestamp)
        if (seg && !seg.isActive && seg.durationMs > 800) {
          const nextActive = segments.find((s) => s.isActive && s.startTimestamp > absTs)
          if (nextActive) {
            nextOffset = nextActive.startTimestamp - startTsRef.current
          }
        }
      }

      if (nextOffset >= durationMs) {
        seekToOffset(durationMs)
        pause()
        return
      }

      seekToOffset(nextOffset)
      rafRef.current = requestAnimationFrame(tick)
    }
    rafRef.current = requestAnimationFrame(tick)
  }

  const m = detail?.metadata
  const ratioPct = m ? Math.round((m.compression_ratio || 0) * 100) : 0

  return (
    <div className="flex flex-col gap-3">
      {/* KPI pills row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          <Badge variant="secondary">活跃时长: {m?.active_milliseconds ?? 0}ms</Badge>
          <Badge variant="secondary">点击: {m?.click_count ?? 0}</Badge>
          <Badge variant="secondary">输入: {m?.keypress_count ?? 0}</Badge>
          <Badge variant="secondary">鼠标轨迹: {m?.mouse_activity_count ?? 0}</Badge>
          <Badge variant="secondary">
            Console (I/W/E): {m?.console_log_count ?? 0}/{m?.console_warn_count ?? 0}/{m?.console_error_count ?? 0}
          </Badge>
          <Badge variant="success">
            Brotli: {m ? `${m.uncompressed_bytes}B → ${m.compressed_bytes}B (省 ${ratioPct}%)` : '-'}
          </Badge>
        </div>
        {onReload && (
          <Button variant="outline" size="sm" onClick={onReload} disabled={loading} className="h-7 text-xs">
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            刷新并解压当前块
          </Button>
        )}
      </div>

      {/* Stage frame */}
      <div className="rounded-lg border border-border overflow-hidden bg-card">
        <div className="flex items-center gap-2 px-3 py-1.5 bg-muted/60 border-b border-border">
          <div className="flex items-center gap-1">
            <span className="h-2 w-2 rounded-full bg-red-400" />
            <span className="h-2 w-2 rounded-full bg-amber-400" />
            <span className="h-2 w-2 rounded-full bg-emerald-400" />
          </div>
          <span className="text-[11px] font-mono text-muted-foreground truncate flex-1 bg-white border border-border rounded px-2 py-0.5">
            {currentUrl}
          </span>
        </div>

        <div className="relative h-[320px] w-full bg-[#f8f8f5] overflow-hidden">
          <iframe
            ref={iframeRef}
            title="Session Replay Stage"
            sandbox="allow-same-origin"
            srcDoc={IFRAME_SRCDOC}
            onLoad={() => setFrameReady(true)}
            className="w-full h-full border-0 block"
          />
          <div ref={rippleLayerRef} className="absolute inset-0 pointer-events-none overflow-hidden" />
          <div ref={cursorRef} className="replay-cursor" aria-hidden="true" />
        </div>

        {/* Transport controls */}
        <div className="flex flex-wrap items-center gap-2.5 px-3 py-2 bg-muted/40 border-t border-border">
          <Button
            size="sm"
            onClick={() => (isPlaying ? pause() : play())}
            disabled={!detail || detail.events.length === 0}
            className="h-7 px-2.5 text-xs"
          >
            {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
            {isPlaying ? '暂停' : '播放'}
          </Button>

          <input
            type="range"
            min={0}
            max={1000}
            value={durationMs > 0 ? Math.round((currentOffsetMs / durationMs) * 1000) : 0}
            onChange={(e) => seekToOffset((Number(e.target.value) / 1000) * durationMs)}
            className="flex-1 min-w-[140px] accent-primary cursor-pointer"
          />

          <span className="text-[11px] font-mono text-muted-foreground tabular-nums">
            {(currentOffsetMs / 1000).toFixed(1)}s / {(durationMs / 1000).toFixed(1)}s
          </span>

          <select
            value={speed}
            onChange={(e) => setSpeed(Number(e.target.value) || 1)}
            className="h-7 rounded border border-input bg-card px-1.5 text-xs"
            title="播放倍速"
          >
            <option value={1}>1x</option>
            <option value={2}>2x</option>
            <option value={4}>4x</option>
          </select>

          <div className="flex items-center gap-1.5">
            <Switch id="skip-inactive-sw" checked={skipInactivity} onCheckedChange={setSkipInactivity} />
            <Label htmlFor="skip-inactive-sw" className="text-[11px] font-normal cursor-pointer">
              跳过静默(&gt;5s)
            </Label>
          </div>
        </div>
      </div>

      {/* Bottom PostHog inspector tabs */}
      <Tabs defaultValue="console" className="w-full">
        <TabsList className="w-full justify-start overflow-x-auto">
          <TabsTrigger value="console">
            <Terminal className="h-3.5 w-3.5" />
            Console ({reachedLogs.length})
          </TabsTrigger>
          <TabsTrigger value="jsonl">
            <FileJson className="h-3.5 w-3.5" />
            JSONL 分块
          </TabsTrigger>
          <TabsTrigger value="network">
            <Network className="h-3.5 w-3.5" />
            Network
            <Badge variant="unimplemented" className="text-[9px] px-1 py-0 h-3.5">
              未加入
            </Badge>
          </TabsTrigger>
          <TabsTrigger value="dom">
            <Code2 className="h-3.5 w-3.5" />
            DOM Inspector
            <Badge variant="unimplemented" className="text-[9px] px-1 py-0 h-3.5">
              未加入
            </Badge>
          </TabsTrigger>
        </TabsList>

        <TabsContent value="console">
          <div className="rounded-lg border border-border bg-card p-2.5 max-h-[180px] overflow-y-auto space-y-1 font-mono text-[11px]">
            {reachedLogs.length === 0 ? (
              <div className="text-muted-foreground py-3 text-center">暂无 rrweb/console@1 日志</div>
            ) : (
              reachedLogs.map((log, idx) => (
                <div
                  key={`${log.timestampMs}-${idx}`}
                  className={`px-2 py-1 rounded border ${
                    log.level === 'error'
                      ? 'bg-red-50 border-red-200 text-red-700'
                      : log.level === 'warn'
                        ? 'bg-amber-50 border-amber-200 text-amber-800'
                        : 'bg-muted/50 border-border text-foreground'
                  } ${log.reached ? 'opacity-100' : 'opacity-45'}`}
                >
                  <span className="font-semibold uppercase mr-1.5">[{log.level}]</span>
                  {log.message}
                </div>
              ))
            )}
          </div>
        </TabsContent>

        <TabsContent value="jsonl">
          <pre className="rounded-lg border border-border bg-[#f9f9f6] p-3 text-[11px] font-mono text-foreground max-h-[180px] overflow-auto whitespace-pre-wrap break-all">
            {detail?.jsonlSample || '(empty)'}
          </pre>
        </TabsContent>

        <TabsContent value="network">
          <Alert variant="default" className="bg-stone-50 border-dashed">
            <AlertDescription className="flex items-center gap-2 text-muted-foreground">
              <Badge variant="unimplemented">未加入</Badge>
              网络请求瀑布流 (HTTP 状态码、请求头、Payload 耗时时间轴) 尚未接入当前无状态回放引擎。
            </AlertDescription>
          </Alert>
        </TabsContent>

        <TabsContent value="dom">
          <Alert variant="default" className="bg-stone-50 border-dashed">
            <AlertDescription className="flex items-center gap-2 text-muted-foreground">
              <Badge variant="unimplemented">未加入</Badge>
              实时 DOM 节点树检视与元素样式快照 Diff 功能尚未加入。
            </AlertDescription>
          </Alert>
        </TabsContent>
      </Tabs>
    </div>
  )
}
