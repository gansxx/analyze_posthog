import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { apiFetch } from '@/lib/auth'
import type { HeatmapPoint } from '@/types/analytics'

export function HeatmapsPage() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const [points, setPoints] = useState<HeatmapPoint[]>([])
  const [typeFilter, setTypeFilter] = useState('ALL')
  const [loading, setLoading] = useState(false)

  const fetchHeatmaps = useCallback(async () => {
    setLoading(true)
    try {
      const res = await apiFetch('/api/state')
      if (!res.ok) return
      const data = await res.json()
      setPoints(data.heatmapEvents || [])
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void fetchHeatmaps()
  }, [fetchHeatmaps])

  const filtered = useMemo(() => {
    if (typeFilter === 'ALL') return points
    return points.filter((p) => p.type === typeFilter)
  }, [points, typeFilter])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    ctx.fillStyle = '#ffffff'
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

    for (const h of filtered) {
      const normX = h.viewport_width > 0 ? (h.x / h.viewport_width) * canvas.width : h.x * 8
      const normY = h.viewport_height > 0 ? (h.y / Math.max(h.viewport_height, h.y + 4)) * canvas.height : h.y * 8

      ctx.beginPath()
      if (h.type === 'scrolldepth') {
        ctx.strokeStyle = '#16A34A'
        ctx.lineWidth = 2
        const yPos = Math.min(canvas.height - 4, Math.max(4, normY))
        ctx.moveTo(0, yPos)
        ctx.lineTo(canvas.width, yPos)
        ctx.stroke()
      } else {
        ctx.fillStyle = h.type === 'rageclick' ? 'rgba(220, 38, 38, 0.72)' : 'rgba(29, 74, 255, 0.58)'
        ctx.arc(
          Math.min(canvas.width - 10, Math.max(10, normX)),
          Math.min(canvas.height - 10, Math.max(10, normY)),
          10,
          0,
          Math.PI * 2
        )
        ctx.fill()
      }
    }
  }, [filtered])

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-lg font-bold tracking-tight">Heatmaps</h1>
          <p className="text-xs text-muted-foreground">16px 网格分桶点击热力图与页面阅读深度分布 (SCALE_FACTOR = 16)</p>
        </div>
        <div className="flex items-center gap-2">
          <Select value={typeFilter} onValueChange={setTypeFilter}>
            <SelectTrigger className="w-[150px] h-8 text-xs">
              <SelectValue placeholder="类型筛选" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="ALL">全部类型 ({points.length})</SelectItem>
              <SelectItem value="click">click</SelectItem>
              <SelectItem value="rageclick">rageclick</SelectItem>
              <SelectItem value="scrolldepth">scrolldepth</SelectItem>
            </SelectContent>
          </Select>
          <Button variant="outline" size="sm" onClick={() => void fetchHeatmaps()} disabled={loading} className="h-8 text-xs">
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            刷新
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-[580px_1fr] gap-4 items-start">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle>点击 / Rage Click / 滚动深度可视化</CardTitle>
            <CardDescription className="flex flex-wrap items-center gap-3 pt-1">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full bg-primary/70" />
                click
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full bg-red-600/80" />
                rageclick
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-0.5 w-4 bg-emerald-600" />
                scrolldepth
              </span>
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="rounded-md border border-border overflow-hidden bg-white">
              <canvas ref={canvasRef} width={540} height={340} className="w-full h-auto block" />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>HeatmapEvent 列表 ({filtered.length})</CardTitle>
            <CardDescription>缩放后坐标与视口记录</CardDescription>
          </CardHeader>
          <CardContent>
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
                  {filtered.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={4} className="text-center text-muted-foreground py-8">
                        暂无热力图坐标数据
                      </TableCell>
                    </TableRow>
                  ) : (
                    filtered.map((h, idx) => {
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
                          <TableCell className="font-mono text-[11px] truncate max-w-[180px]">{path}</TableCell>
                        </TableRow>
                      )
                    })
                  )}
                </TableBody>
              </Table>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
