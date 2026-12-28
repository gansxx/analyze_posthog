import React, { useCallback, useEffect, useState } from 'react'
import {
  Area,
  AreaChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip as RechartsTooltip,
  XAxis,
  YAxis,
} from 'recharts'
import {
  Calendar,
  DollarSign,
  Globe2,
  Megaphone,
  PlaySquare,
  RefreshCw,
  Sparkles,
  Target,
  Users,
  Wrench,
} from 'lucide-react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { apiFetch } from '@/lib/auth'
import type { DashboardMetrics } from '@/types/analytics'

const CHART_COLORS = ['#1D4AFF', '#16A34A', '#F54E00', '#F59E0B', '#7C3AED', '#0891B2', '#DB2777', '#65A30D']

interface WebAnalyticsPageProps {
  onNavigate: (path: string) => void
}

export function WebAnalyticsPage({ onNavigate }: WebAnalyticsPageProps) {
  const [metrics, setMetrics] = useState<DashboardMetrics | null>(null)
  const [channel, setChannel] = useState('ALL')
  const [autoRefresh, setAutoRefresh] = useState(true)
  const [loading, setLoading] = useState(false)
  const [seeding, setSeeding] = useState(false)

  const fetchDashboard = useCallback(async (activeChannel = channel) => {
    setLoading(true)
    try {
      const qs = activeChannel !== 'ALL' ? `?channel=${encodeURIComponent(activeChannel)}` : ''
      const res = await apiFetch(`/api/dashboard${qs}`)
      if (!res.ok) return
      const data = await res.json()
      if (data?.metrics) setMetrics(data.metrics)
    } finally {
      setLoading(false)
    }
  }, [channel])

  useEffect(() => {
    void fetchDashboard(channel)
  }, [channel, fetchDashboard])

  useEffect(() => {
    if (!autoRefresh) return
    const timer = setInterval(() => {
      void fetchDashboard(channel)
    }, 3000)
    return () => clearInterval(timer)
  }, [autoRefresh, channel, fetchDashboard])

  const handleQuickSeed = async () => {
    setSeeding(true)
    try {
      const res = await apiFetch('/api/demo/seed', { method: 'POST' })
      if (res.ok) await fetchDashboard(channel)
    } finally {
      setSeeding(false)
    }
  }

  const ov = metrics?.overview
  const maxPageViews = Math.max(1, ...(metrics?.topPages || []).map((p) => p.views))
  const totalChannelSessions = (metrics?.channels || []).reduce((acc, c) => acc + c.sessions, 0)
  const avgSavedPct = Math.round((metrics?.replaySummary?.avgCompressionRatio || 0) * 100)

  const ratingBadge = (rating: string) => {
    if (rating === 'good') return <Badge variant="success">Good</Badge>
    if (rating === 'needs-improvement') return <Badge variant="warning">Needs Work</Badge>
    if (rating === 'poor') return <Badge variant="destructive">Poor</Badge>
    return <Badge variant="secondary">暂无</Badge>
  }

  return (
    <div className="space-y-4">
      {/* Page Title & PostHog-style filter bar */}
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 className="text-lg font-bold tracking-tight text-foreground">Web analytics</h1>
            <p className="text-xs text-muted-foreground">
              无状态核心实时聚合 · UV / PV / 渠道归因 / 转化漏斗 / Core Web Vitals
            </p>
          </div>
          <div className="flex items-center gap-2">
            <div className="flex items-center gap-1.5 rounded-md border border-border bg-card px-2.5 h-8">
              <Switch id="wa-auto-refresh" checked={autoRefresh} onCheckedChange={setAutoRefresh} />
              <Label htmlFor="wa-auto-refresh" className="text-[11px] font-normal cursor-pointer">
                自动刷新 (3s)
              </Label>
            </div>
            <Button variant="outline" size="sm" onClick={() => void fetchDashboard(channel)} disabled={loading} className="h-8 text-xs">
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              刷新
            </Button>
          </div>
        </div>

        {/* Filter chips bar */}
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card p-2">
          <div className="flex items-center gap-1.5">
            <span className="text-[11px] font-medium text-muted-foreground pl-1">渠道</span>
            <Select value={channel} onValueChange={setChannel}>
              <SelectTrigger className="w-[170px] h-7 text-xs">
                <SelectValue placeholder="全部渠道 (All)" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">全部渠道 (All)</SelectItem>
                {(metrics?.availableChannels || []).map((ch) => (
                  <SelectItem key={ch} value={ch}>
                    {ch}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="h-4 w-[1px] bg-border mx-1 hidden sm:block" />

          <div className="inline-flex items-center gap-1.5 rounded-md border border-dashed border-stone-300 bg-stone-50 px-2.5 h-7 text-[11px] text-stone-500">
            <Calendar className="h-3 w-3" />
            <span>时间范围: 实时内存</span>
            <Badge variant="unimplemented" className="text-[9px] px-1 py-0 h-4">
              历史区间 未加入
            </Badge>
          </div>

          <div className="inline-flex items-center gap-1.5 rounded-md border border-dashed border-stone-300 bg-stone-50 px-2.5 h-7 text-[11px] text-stone-500">
            <span>对比周期</span>
            <Badge variant="unimplemented" className="text-[9px] px-1 py-0 h-4">
              未加入
            </Badge>
          </div>

          <div className="inline-flex items-center gap-1.5 rounded-md border border-dashed border-stone-300 bg-stone-50 px-2.5 h-7 text-[11px] text-stone-500">
            <Users className="h-3 w-3" />
            <span>Cohort 筛选</span>
            <Badge variant="unimplemented" className="text-[9px] px-1 py-0 h-4">
              未加入
            </Badge>
          </div>
        </div>
      </div>

      {/* Empty data banner */}
      {ov && ov.totalEvents === 0 && channel === 'ALL' && (
        <Alert variant="info" className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <AlertDescription className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-primary shrink-0" />
            <span>
              当前内存暂无采集数据。可立即注入 8 组多渠道演示会话，或前往「测试与杂项」通过交互沙盒实时产生事件。
            </span>
          </AlertDescription>
          <div className="flex items-center gap-2 shrink-0">
            <Button size="sm" onClick={() => void handleQuickSeed()} disabled={seeding} className="h-7 text-xs">
              {seeding ? '注入中...' : '注入演示数据'}
            </Button>
            <Button variant="outline" size="sm" onClick={() => onNavigate('/testing')} className="h-7 text-xs bg-white">
              <Wrench className="h-3.5 w-3.5" />
              前往测试与杂项
            </Button>
          </div>
        </Alert>
      )}

      {/* Row 1: 6 KPI Summary Cards */}
      <section className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
        <Card>
          <CardHeader className="p-3.5 pb-1">
            <CardDescription className="text-[11px] font-medium">Visitors (独立访客 UV)</CardDescription>
          </CardHeader>
          <CardContent className="p-3.5 pt-0">
            <div className="text-2xl font-bold tabular-nums">{ov?.uniqueVisitors ?? 0}</div>
            <div className="text-[11px] text-muted-foreground mt-0.5">转化注册: {ov?.conversionCount ?? 0}</div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="p-3.5 pb-1">
            <CardDescription className="text-[11px] font-medium">Pageviews (页面浏览 PV)</CardDescription>
          </CardHeader>
          <CardContent className="p-3.5 pt-0">
            <div className="text-2xl font-bold tabular-nums">{ov?.totalPageviews ?? 0}</div>
            <div className="text-[11px] text-muted-foreground mt-0.5">总事件: {ov?.totalEvents ?? 0}</div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="p-3.5 pb-1">
            <CardDescription className="text-[11px] font-medium">Sessions (会话数)</CardDescription>
          </CardHeader>
          <CardContent className="p-3.5 pt-0">
            <div className="text-2xl font-bold tabular-nums">{ov?.totalSessions ?? 0}</div>
            <div className="text-[11px] text-muted-foreground mt-0.5">
              点击: {ov?.autocaptureCount ?? 0} · Rage: {ov?.rageclickCount ?? 0}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="p-3.5 pb-1">
            <CardDescription className="text-[11px] font-medium">Bounce rate (跳出率)</CardDescription>
          </CardHeader>
          <CardContent className="p-3.5 pt-0">
            <div className="text-2xl font-bold tabular-nums">
              {ov?.bounceRate === null || ov?.bounceRate === undefined ? '-' : `${ov.bounceRate}%`}
            </div>
            <div className="text-[11px] text-muted-foreground mt-0.5">PV=1 且 无交互 &lt;10s</div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="p-3.5 pb-1">
            <CardDescription className="text-[11px] font-medium">Session duration (平均时长)</CardDescription>
          </CardHeader>
          <CardContent className="p-3.5 pt-0">
            <div className="text-2xl font-bold tabular-nums">{ov?.avgSessionDurationSec ?? 0}s</div>
            <div className="text-[11px] text-muted-foreground mt-0.5">热力坐标: {ov?.heatmapPointCount ?? 0}</div>
          </CardContent>
        </Card>

        <Card
          onClick={() => onNavigate('/replay')}
          className="cursor-pointer transition-colors hover:border-primary/50 hover:bg-blue-50/30"
          title="点击跳转至 Session Replay 回放页"
        >
          <CardHeader className="p-3.5 pb-1 flex flex-row items-center justify-between space-y-0">
            <CardDescription className="text-[11px] font-medium">Session replays</CardDescription>
            <PlaySquare className="h-3.5 w-3.5 text-primary" />
          </CardHeader>
          <CardContent className="p-3.5 pt-0">
            <div className="text-2xl font-bold tabular-nums text-primary">
              {metrics?.replaySummary?.recordingCount ?? 0}
            </div>
            <div className="text-[11px] text-muted-foreground mt-0.5">Brotli 平均省: {avgSavedPct}%</div>
          </CardContent>
        </Card>
      </section>

      {/* Row 2: Main Traffic Trend AreaChart */}
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 pb-2">
          <div>
            <CardTitle>流量趋势（Events &amp; Pageviews 时间序列）</CardTitle>
            <CardDescription>按采集时间分桶的实时事件总量与页面浏览量</CardDescription>
          </div>
          <div className="flex items-center gap-3 text-[11px] text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm bg-[#1D4AFF]" />
              Total Events
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm bg-[#16A34A]" />
              Pageviews
            </span>
          </div>
        </CardHeader>
        <CardContent className="pt-2">
          {(metrics?.timeline || []).length === 0 ? (
            <div className="h-[220px] flex items-center justify-center text-xs text-muted-foreground border border-dashed border-border rounded-md bg-muted/20">
              暂无时间序列数据
            </div>
          ) : (
            <div className="h-[240px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={metrics?.timeline} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
                  <defs>
                    <linearGradient id="phGradEvents" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#1D4AFF" stopOpacity={0.22} />
                      <stop offset="95%" stopColor="#1D4AFF" stopOpacity={0.01} />
                    </linearGradient>
                    <linearGradient id="phGradPv" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#16A34A" stopOpacity={0.2} />
                      <stop offset="95%" stopColor="#16A34A" stopOpacity={0.01} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E5E5DE" vertical={false} />
                  <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#606575' }} tickLine={false} axisLine={{ stroke: '#DFDFD8' }} />
                  <YAxis tick={{ fontSize: 11, fill: '#606575' }} tickLine={false} axisLine={false} allowDecimals={false} />
                  <RechartsTooltip
                    contentStyle={{
                      backgroundColor: '#ffffff',
                      border: '1px solid #DFDFD8',
                      borderRadius: '8px',
                      fontSize: '12px',
                      boxShadow: '0 4px 12px rgba(29,31,39,0.08)',
                    }}
                  />
                  <Area type="monotone" dataKey="totalEvents" name="Total Events" stroke="#1D4AFF" strokeWidth={2} fill="url(#phGradEvents)" />
                  <Area type="monotone" dataKey="pageviews" name="Pageviews" stroke="#16A34A" strokeWidth={2} fill="url(#phGradPv)" />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Row 3: Top Pages + Channels Donut */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0">
            <div>
              <CardTitle>Paths / 热门页面排行</CardTitle>
              <CardDescription>PV / UV / Entry / Exit</CardDescription>
            </div>
            <Badge variant="secondary">{metrics?.topPages?.length ?? 0} 路径</Badge>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>路径 ($pathname)</TableHead>
                  <TableHead className="text-right">PV</TableHead>
                  <TableHead className="text-right">UV</TableHead>
                  <TableHead className="text-right">Entry</TableHead>
                  <TableHead className="text-right">Exit</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(metrics?.topPages || []).length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={5} className="text-center text-muted-foreground py-8">
                      暂无页面浏览数据
                    </TableCell>
                  </TableRow>
                ) : (
                  (metrics?.topPages || []).map((p) => {
                    const pct = Math.round((p.views / maxPageViews) * 100)
                    return (
                      <TableRow key={p.pathname}>
                        <TableCell>
                          <div className="font-mono text-[11px] font-medium text-foreground">{p.pathname}</div>
                          <div className="h-1.5 w-full rounded-full bg-muted mt-1 overflow-hidden">
                            <div className="h-full rounded-full bg-primary/80" style={{ width: `${pct}%` }} />
                          </div>
                        </TableCell>
                        <TableCell className="text-right font-semibold tabular-nums">{p.views}</TableCell>
                        <TableCell className="text-right tabular-nums text-muted-foreground">{p.uniqueVisitors}</TableCell>
                        <TableCell className="text-right tabular-nums text-muted-foreground">{p.entries}</TableCell>
                        <TableCell className="text-right tabular-nums text-muted-foreground">{p.exits}</TableCell>
                      </TableRow>
                    )
                  })
                )}
              </TableBody>
            </Table>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0">
            <div>
              <CardTitle>Channels / 流量渠道归因</CardTitle>
              <CardDescription>基于 PostHog 官方渠道定义 ($channel_type)</CardDescription>
            </div>
            <Badge variant="secondary">{metrics?.channels?.length ?? 0} 个渠道</Badge>
          </CardHeader>
          <CardContent>
            {(metrics?.channels || []).length === 0 ? (
              <div className="h-[190px] flex items-center justify-center text-xs text-muted-foreground border border-dashed border-border rounded-md bg-muted/20">
                暂无渠道数据
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-[150px_1fr] gap-4 items-center">
                <div className="relative h-[150px] w-[150px] mx-auto">
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie
                        data={metrics?.channels}
                        dataKey="sessions"
                        nameKey="channelType"
                        innerRadius={44}
                        outerRadius={66}
                        paddingAngle={2}
                      >
                        {(metrics?.channels || []).map((entry, idx) => (
                          <Cell key={entry.channelType} fill={CHART_COLORS[idx % CHART_COLORS.length]} />
                        ))}
                      </Pie>
                      <RechartsTooltip
                        contentStyle={{
                          backgroundColor: '#fff',
                          border: '1px solid #DFDFD8',
                          borderRadius: '6px',
                          fontSize: '11px',
                        }}
                      />
                    </PieChart>
                  </ResponsiveContainer>
                  <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                    <span className="text-lg font-bold leading-none">{totalChannelSessions}</span>
                    <span className="text-[10px] text-muted-foreground">Sessions</span>
                  </div>
                </div>

                <div className="space-y-2.5">
                  {(metrics?.channels || []).map((c, idx) => {
                    const color = CHART_COLORS[idx % CHART_COLORS.length]
                    return (
                      <div key={c.channelType} className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="inline-flex items-center gap-1.5 font-medium">
                            <span className="h-2.5 w-2.5 rounded-sm shrink-0" style={{ backgroundColor: color }} />
                            {c.channelType}
                          </span>
                          <span className="text-[11px] text-muted-foreground tabular-nums">
                            {c.sessions} ({c.sharePct}%) · 跳出 {c.bounceRate === null ? '-' : `${c.bounceRate}%`}
                          </span>
                        </div>
                        <div className="h-1.5 w-full rounded-full bg-muted overflow-hidden">
                          <div className="h-full rounded-full" style={{ width: `${c.sharePct}%`, backgroundColor: color }} />
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      </section>

      {/* Row 4: Conversion Funnel + Devices/Browsers/OS/Geo */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0">
            <div>
              <CardTitle>核心转化漏斗</CardTitle>
              <CardDescription>首页 → 定价/注册 → 完成注册 (按 distinct_id 去重)</CardDescription>
            </div>
            <Badge variant="outline">3 Steps</Badge>
          </CardHeader>
          <CardContent className="space-y-3">
            {(metrics?.funnel || []).map((f) => (
              <div key={f.step} className="space-y-1.5 rounded-md border border-border/80 bg-muted/25 p-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-medium">
                    <span className="text-primary font-bold mr-1">Step {f.step}.</span>
                    {f.label}
                  </span>
                  <span className="text-[11px] text-muted-foreground tabular-nums">
                    <strong className="text-foreground">{f.users}</strong> 用户 · 总转化{' '}
                    <strong className="text-primary">{f.conversionFromStartPct}%</strong> (较上步 {f.conversionFromPrevPct}%)
                  </span>
                </div>
                <div className="h-2.5 w-full rounded-full bg-secondary overflow-hidden">
                  <div
                    className="h-full rounded-full transition-all"
                    style={{
                      width: `${Math.max(0, Math.min(100, f.conversionFromStartPct))}%`,
                      background: 'linear-gradient(90deg, #1D4AFF, #4F75FF)',
                    }}
                  />
                </div>
              </div>
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>终端与地区分布</CardTitle>
            <CardDescription>Browser / OS / Device Type 实时聚合</CardDescription>
          </CardHeader>
          <CardContent>
            <Tabs defaultValue="browsers">
              <TabsList className="w-full justify-start flex-wrap h-auto">
                <TabsTrigger value="browsers">Browsers</TabsTrigger>
                <TabsTrigger value="os">OS</TabsTrigger>
                <TabsTrigger value="devices">Devices</TabsTrigger>
                <TabsTrigger value="geo">
                  Geography
                  <Badge variant="unimplemented" className="text-[9px] px-1 py-0 h-3.5">
                    未加入
                  </Badge>
                </TabsTrigger>
              </TabsList>

              {(['browsers', 'os', 'devices'] as const).map((tabKey) => {
                const list =
                  tabKey === 'browsers'
                    ? metrics?.devices?.browsers || []
                    : tabKey === 'os'
                      ? metrics?.devices?.os || []
                      : metrics?.devices?.deviceTypes || []
                return (
                  <TabsContent key={tabKey} value={tabKey}>
                    {list.length === 0 ? (
                      <div className="text-xs text-muted-foreground text-center py-6 border border-dashed rounded-md">
                        暂无数据
                      </div>
                    ) : (
                      <div className="flex flex-wrap gap-2 pt-1">
                        {list.map((item) => (
                          <div
                            key={item.name}
                            className="inline-flex items-center gap-2 rounded-md border border-border bg-muted/40 px-3 py-1.5 text-xs"
                          >
                            <span className="font-medium">{item.name}</span>
                            <Badge variant="secondary" className="tabular-nums font-semibold">
                              {item.count}
                            </Badge>
                          </div>
                        ))}
                      </div>
                    )}
                  </TabsContent>
                )
              })}

              <TabsContent value="geo">
                <div className="rounded-md border border-dashed border-stone-300 bg-stone-50 p-4 text-center space-y-1.5">
                  <div className="flex items-center justify-center gap-2">
                    <Globe2 className="h-4 w-4 text-stone-500" />
                    <span className="text-xs font-medium text-stone-700">世界地图与国家/城市 GeoIP 分布</span>
                    <Badge variant="unimplemented">未加入</Badge>
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    无状态内存核心未内置 GeoIP2 数据库解析，后续接入 Cloudflare/GCP 请求头地理字段后可启用。
                  </p>
                </div>
              </TabsContent>
            </Tabs>
          </CardContent>
        </Card>
      </section>

      {/* Row 5: Event Breakdown + Core Web Vitals & Replay Health */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card>
          <CardHeader>
            <CardTitle>事件类型分布</CardTitle>
            <CardDescription>各事件占比统计</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2.5">
            {(metrics?.eventBreakdown || []).length === 0 ? (
              <div className="text-xs text-muted-foreground text-center py-6 border border-dashed rounded-md">
                暂无事件
              </div>
            ) : (
              (metrics?.eventBreakdown || []).map((e, idx) => {
                const color = CHART_COLORS[idx % CHART_COLORS.length]
                return (
                  <div key={e.event} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-mono text-[11px] font-medium">{e.event}</span>
                      <span className="text-[11px] text-muted-foreground tabular-nums">
                        {e.count} ({e.sharePct}%)
                      </span>
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-muted overflow-hidden">
                      <div className="h-full rounded-full" style={{ width: `${e.sharePct}%`, backgroundColor: color }} />
                    </div>
                  </div>
                )
              })
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0">
            <div>
              <CardTitle>Core Web Vitals &amp; 录屏健康度</CardTitle>
              <CardDescription>LCP / FCP / INP / CLS 与 Brotli 压缩概览</CardDescription>
            </div>
            <Badge variant="outline">{metrics?.webVitals?.sampleCount ?? 0} 样本</Badge>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {(['LCP', 'FCP', 'INP', 'CLS'] as const).map((k) => {
                const item = metrics?.webVitals?.[k]
                const valText = item?.avg === null || item?.avg === undefined ? '-' : `${item.avg}${item.unit}`
                return (
                  <div key={k} className="rounded-md border border-border bg-muted/25 p-2.5 flex flex-col gap-1">
                    <span className="text-[10px] font-semibold text-muted-foreground uppercase">{k}</span>
                    <span className="text-base font-bold tabular-nums">{valText}</span>
                    <div>{ratingBadge(item?.rating || 'unknown')}</div>
                  </div>
                )
              })}
            </div>

            <div className="rounded-md border border-border bg-stone-50/70 p-3 text-xs space-y-1.5">
              <div className="font-semibold text-foreground">Session Replay 压缩与行为统计</div>
              <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
                <span>
                  录屏会话: <strong className="text-foreground">{metrics?.replaySummary?.recordingCount ?? 0}</strong>
                </span>
                <span>
                  活跃总时长: <strong className="text-foreground">{metrics?.replaySummary?.totalActiveMs ?? 0}ms</strong>
                </span>
                <span>
                  点击 / 输入:{' '}
                  <strong className="text-foreground">
                    {metrics?.replaySummary?.totalClicks ?? 0} / {metrics?.replaySummary?.totalInputs ?? 0}
                  </strong>
                </span>
                <span>
                  Console Err / Warn:{' '}
                  <strong className="text-foreground">
                    {metrics?.replaySummary?.consoleErrors ?? 0} / {metrics?.replaySummary?.consoleWarns ?? 0}
                  </strong>
                </span>
                <span className="col-span-2">
                  原始 → Brotli:{' '}
                  <strong className="text-foreground font-mono">
                    {metrics?.replaySummary?.totalUncompressedBytes ?? 0}B →{' '}
                    {metrics?.replaySummary?.totalCompressedBytes ?? 0}B (省 {avgSavedPct}%)
                  </strong>
                </span>
              </div>
            </div>
          </CardContent>
        </Card>
      </section>

      {/* Row 6: Unimplemented PostHog Web Analytics Modules */}
      <section className="space-y-2">
        <div className="flex items-center gap-2">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            更多 PostHog Web Analytics 模块
          </h2>
          <Badge variant="unimplemented">未加入</Badge>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {[
            {
              icon: Globe2,
              title: 'World Map 地理分布',
              desc: '按国家、地区、城市展示访客与跳出率热力世界地图。',
            },
            {
              icon: Target,
              title: 'Goals & Revenue 收入归因',
              desc: '结合自定义转化目标、MRR/订单金额与渠道 ROAS 计算。',
            },
            {
              icon: Megaphone,
              title: 'Marketing Ad Spend 广告花费',
              desc: '对接 Google Ads / Meta Ads 成本数据对比获客效率。',
            },
          ].map((mod) => {
            const Icon = mod.icon
            return (
              <Card key={mod.title} className="border-dashed bg-stone-50/60">
                <CardContent className="p-3.5 flex items-start gap-3">
                  <div className="rounded-md bg-white border border-border p-2 text-stone-400 shrink-0">
                    <Icon className="h-4 w-4" />
                  </div>
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-xs font-semibold text-stone-700">{mod.title}</span>
                      <Badge variant="unimplemented" className="text-[9px] px-1.5 py-0 h-4">
                        未加入
                      </Badge>
                    </div>
                    <p className="text-[11px] text-muted-foreground leading-relaxed">{mod.desc}</p>
                  </div>
                </CardContent>
              </Card>
            )
          })}
        </div>
      </section>
    </div>
  )
}
