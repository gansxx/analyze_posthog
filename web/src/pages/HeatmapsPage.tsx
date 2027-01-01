import React, { useCallback, useEffect, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { apiFetch } from '@/lib/auth'
import type { HeatmapAnalyticsData } from '@/types/analytics'

export function HeatmapsPage() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const [data, setData] = useState<HeatmapAnalyticsData | null>(null)
  const [pathnameFilter, setPathnameFilter] = useState('ALL')
  const [typeFilter, setTypeFilter] = useState('ALL')
  const [deviceFilter, setDeviceFilter] = useState('ALL')
  const [loading, setLoading] = useState(false)

  const fetchHeatmaps = useCallback(async () => {
    setLoading(true)
    try {
      const qs = new URLSearchParams({
        pathname: pathnameFilter,
        type: typeFilter,
        device: deviceFilter,
      })
      const res = await apiFetch(`/api/heatmaps?${qs.toString()}`)
      if (!res.ok) return
      const json = await res.json()
      if (json?.data) setData(json.data as HeatmapAnalyticsData)
    } finally {
      setLoading(false)
    }
  }, [pathnameFilter, typeFilter, deviceFilter])

  useEffect(() => {
    void fetchHeatmaps()
  }, [fetchHeatmaps])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    ctx.fillStyle = '#fafaf7'
    ctx.fillRect(0, 0, canvas.width, canvas.height)

    // Light 16px grid lines (SCALE_FACTOR = 16)
    ctx.strokeStyle = '#ecece6'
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

    const points = data?.points || []
    for (const h of points) {
      const normX = h.viewport_width > 0 ? (h.x / h.viewport_width) * canvas.width : h.x * 8
      const normY = h.viewport_height > 0 ? (h.y / Math.max(h.viewport_height, h.y + 4)) * canvas.height : h.y * 8
      const cx = Math.min(canvas.width - 14, Math.max(14, normX))
      const cy = Math.min(canvas.height - 14, Math.max(14, normY))

      if (h.type === 'scrolldepth') {
        ctx.strokeStyle = 'rgba(22, 163, 74, 0.78)'
        ctx.lineWidth = 2
        ctx.beginPath()
        ctx.moveTo(0, cy)
        ctx.lineTo(canvas.width, cy)
        ctx.stroke()
        continue
      }

      // Thermal radial gradient glow
      const radius = h.type === 'rageclick' ? 38 : 30
      const grad = ctx.createRadialGradient(cx, cy, 2, cx, cy, radius)
      if (h.type === 'rageclick') {
        grad.addColorStop(0, 'rgba(220, 38, 38, 0.85)')
        grad.addColorStop(0.45, 'rgba(245, 78, 0, 0.45)')
        grad.addColorStop(1, 'rgba(245, 78, 0, 0)')
      } else {
        grad.addColorStop(0, 'rgba(29, 74, 255, 0.78)')
        grad.addColorStop(0.45, 'rgba(56, 189, 248, 0.35)')
        grad.addColorStop(1, 'rgba(56, 189, 248, 0)')
      }
      ctx.fillStyle = grad
      ctx.beginPath()
      ctx.arc(cx, cy, radius, 0, Math.PI * 2)
      ctx.fill()

      // Center pin
      ctx.fillStyle = h.type === 'rageclick' ? '#DC2626' : '#1D4AFF'
      ctx.beginPath()
      ctx.arc(cx, cy, 3.5, 0, Math.PI * 2)
      ctx.fill()
    }
  }, [data])

  const summary = data?.summary

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-lg font-bold tracking-tight">Heatmaps</h1>
          <p className="text-xs text-muted-foreground">
            对齐 PostHog Heatmaps (Analytics)：按 URL / 设备筛选、16px 网格热力密度图、滚动深度分布与 Clickmap 元素排行
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Select value={pathnameFilter} onValueChange={setPathnameFilter}>
            <SelectTrigger className="w-[155px] h-8 text-xs">
              <SelectValue placeholder="页面路径" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="ALL">全部页面</SelectItem>
              {(data?.availablePaths || []).map((p) => (
                <SelectItem key={p} value={p}>
                  {p}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={typeFilter} onValueChange={setTypeFilter}>
            <SelectTrigger className="w-[140px] h-8 text-xs">
              <SelectValue placeholder="类型筛选" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="ALL">全部类型</SelectItem>
              <SelectItem value="click">click</SelectItem>
              <SelectItem value="rageclick">rageclick</SelectItem>
              <SelectItem value="scrolldepth">scrolldepth</SelectItem>
            </SelectContent>
          </Select>
          <Select value={deviceFilter} onValueChange={setDeviceFilter}>
            <SelectTrigger className="w-[130px] h-8 text-xs">
              <SelectValue placeholder="设备类型" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="ALL">全部设备</SelectItem>
              <SelectItem value="Desktop">Desktop</SelectItem>
              <SelectItem value="Mobile">Mobile</SelectItem>
            </SelectContent>
          </Select>
          <Button variant="outline" size="sm" onClick={() => void fetchHeatmaps()} disabled={loading} className="h-8 text-xs">
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            刷新
          </Button>
        </div>
      </div>

      {/* KPI cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Card>
          <CardContent className="p-3.5">
            <div className="text-[11px] text-muted-foreground">Total Coordinates</div>
            <div className="text-2xl font-bold tabular-nums mt-0.5">{summary?.totalPoints ?? 0}</div>
            <div className="text-[10px] text-muted-foreground">{summary?.hotspotCount ?? 0} 个聚合热点格</div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3.5">
            <div className="text-[11px] text-muted-foreground">Clicks</div>
            <div className="text-2xl font-bold tabular-nums mt-0.5 text-primary">{summary?.clickCount ?? 0}</div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3.5">
            <div className="text-[11px] text-muted-foreground">Rage Clicks</div>
            <div className="text-2xl font-bold tabular-nums mt-0.5 text-red-600">{summary?.rageclickCount ?? 0}</div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3.5">
            <div className="text-[11px] text-muted-foreground">Scroll Samples / PVs</div>
            <div className="text-2xl font-bold tabular-nums mt-0.5 text-emerald-700">
              {summary?.scrollSampleCount ?? 0}
              <span className="text-xs text-muted-foreground font-normal ml-1">/ {summary?.pageviewCount ?? 0}</span>
            </div>
          </CardContent>
        </Card>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-[580px_1fr] gap-4 items-start">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">Thermal Density Canvas (SCALE_FACTOR = 16)</CardTitle>
            <CardDescription className="flex flex-wrap items-center gap-3 pt-1">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full bg-primary/80" />
                click
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full bg-red-600/85" />
                rageclick
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-0.5 w-4 bg-emerald-600" />
                scrolldepth
              </span>
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="rounded-md border border-border overflow-hidden bg-[#fafaf7]">
              <canvas ref={canvasRef} width={540} height={340} className="w-full h-auto block" />
            </div>

            {/* Scroll depth curve */}
            <div className="space-y-1.5">
              <div className="text-xs font-semibold">滚动阅读深度触达率 (Scroll Depth Reach)</div>
              <div className="grid grid-cols-4 gap-2">
                {(data?.scrollDepthBands || []).map((band) => (
                  <div key={band.depthPct} className="rounded-md border border-border bg-[#f9f9f6] p-2 space-y-1">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-mono font-medium">{band.depthPct}%</span>
                      <span className="tabular-nums text-muted-foreground">{band.reachPct}%</span>
                    </div>
                    <div className="h-1.5 rounded-full bg-stone-200 overflow-hidden">
                      <div className="h-full bg-emerald-600" style={{ width: `${Math.min(100, band.reachPct)}%` }} />
                    </div>
                    <div className="text-[10px] text-muted-foreground tabular-nums">{band.count} 样本</div>
                  </div>
                ))}
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">交互明细与元素点击排行</CardTitle>
            <CardDescription>Clickmap 统计自 $autocapture / $rageclick 的 DOM elements_chain</CardDescription>
          </CardHeader>
          <CardContent>
            <Tabs defaultValue="clickmap">
              <TabsList>
                <TabsTrigger value="clickmap">Clickmap 元素 ({data?.topElements.length ?? 0})</TabsTrigger>
                <TabsTrigger value="buckets">热点网格 ({data?.buckets.length ?? 0})</TabsTrigger>
                <TabsTrigger value="raw">原始坐标 ({data?.points.length ?? 0})</TabsTrigger>
              </TabsList>

              <TabsContent value="clickmap">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>DOM Element</TableHead>
                      <TableHead>Text</TableHead>
                      <TableHead className="text-right">Clicks</TableHead>
                      <TableHead className="text-right">Rage</TableHead>
                      <TableHead className="text-right">Share</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {!data?.topElements?.length ? (
                      <TableRow>
                        <TableCell colSpan={5} className="text-center text-muted-foreground py-8">
                          暂无可解析的 Clickmap 元素数据
                        </TableCell>
                      </TableRow>
                    ) : (
                      data.topElements.map((el, idx) => (
                        <TableRow key={`${el.selector}-${idx}`}>
                          <TableCell className="font-mono text-[11px] font-medium text-primary">
                            &lt;{el.selector}&gt;
                          </TableCell>
                          <TableCell className="text-xs max-w-[160px] truncate">{el.text || '-'}</TableCell>
                          <TableCell className="text-right tabular-nums">{el.clicks}</TableCell>
                          <TableCell className="text-right tabular-nums">
                            {el.rageclicks > 0 ? <Badge variant="destructive">{el.rageclicks}</Badge> : 0}
                          </TableCell>
                          <TableCell className="text-right tabular-nums">{el.sharePct}%</TableCell>
                        </TableRow>
                      ))
                    )}
                  </TableBody>
                </Table>
              </TabsContent>

              <TabsContent value="buckets">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Grid (x, y)</TableHead>
                      <TableHead className="text-right">Total</TableHead>
                      <TableHead className="text-right">Clicks</TableHead>
                      <TableHead className="text-right">Rage</TableHead>
                      <TableHead className="text-right">Intensity</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {!data?.buckets?.length ? (
                      <TableRow>
                        <TableCell colSpan={5} className="text-center text-muted-foreground py-8">
                          暂无热点网格数据
                        </TableCell>
                      </TableRow>
                    ) : (
                      data.buckets.slice(0, 30).map((b) => (
                        <TableRow key={`${b.x}:${b.y}`}>
                          <TableCell className="font-mono text-[11px]">({b.x}, {b.y})</TableCell>
                          <TableCell className="text-right tabular-nums font-medium">{b.count}</TableCell>
                          <TableCell className="text-right tabular-nums">{b.clicks}</TableCell>
                          <TableCell className="text-right tabular-nums">{b.rageclicks}</TableCell>
                          <TableCell className="text-right tabular-nums">{Math.round(b.intensity * 100)}%</TableCell>
                        </TableRow>
                      ))
                    )}
                  </TableBody>
                </Table>
              </TabsContent>

              <TabsContent value="raw">
                <div className="max-h-[360px] overflow-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>type</TableHead>
                        <TableHead>(x, y)</TableHead>
                        <TableHead>viewport</TableHead>
                        <TableHead>url path</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {!data?.points?.length ? (
                        <TableRow>
                          <TableCell colSpan={4} className="text-center text-muted-foreground py-8">
                            暂无热力图坐标数据
                          </TableCell>
                        </TableRow>
                      ) : (
                        data.points.map((h, idx) => {
                          let path = h.current_url
                          try {
                            path = new URL(h.current_url).pathname
                          } catch {
                            // keep raw
                          }
                          return (
                            <TableRow key={`${h.type}-${h.x}-${h.y}-${idx}`}>
                              <TableCell>
                                <Badge
                                  variant={
                                    h.type === 'rageclick'
                                      ? 'destructive'
                                      : h.type === 'scrolldepth'
                                        ? 'success'
                                        : 'info'
                                  }
                                >
                                  {h.type}
                                </Badge>
                              </TableCell>
                              <TableCell className="font-mono text-[11px]">
                                ({h.x}, {h.y})
                              </TableCell>
                              <TableCell className="font-mono text-[11px] text-muted-foreground">
                                {h.viewport_width}×{h.viewport_height}
                              </TableCell>
                              <TableCell className="font-mono text-[11px] truncate max-w-[160px]">{path}</TableCell>
                            </TableRow>
                          )
                        })
                      )}
                    </TableBody>
                  </Table>
                </div>
              </TabsContent>
            </Tabs>
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
