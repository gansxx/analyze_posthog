import React, { useCallback, useEffect, useState } from 'react'
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip as RechartsTooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { ArrowRight, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { apiFetch } from '@/lib/auth'
import type { ProductAnalyticsData } from '@/types/analytics'

const SERIES_COLORS = ['#1D4AFF', '#16A34A', '#F54E00', '#7C3AED', '#0891B2']

interface FunnelDraftStep {
  event: string
  pathname: string
}

interface TrendDraftSeries {
  id: string
  event: string
  math: 'total' | 'dau' | 'avg_per_user'
}

export function ProductAnalyticsPage() {
  const [data, setData] = useState<ProductAnalyticsData | null>(null)
  const [loading, setLoading] = useState(false)

  // Query builder states
  const [trendSeries, setTrendSeries] = useState<TrendDraftSeries[]>([
    { id: 's1', event: '$pageview', math: 'total' },
    { id: 's2', event: '$autocapture', math: 'total' },
    { id: 's3', event: 'signup_completed', math: 'dau' },
  ])
  const [breakdownBy, setBreakdownBy] = useState('NONE')
  const [funnelSteps, setFunnelSteps] = useState<FunnelDraftStep[]>([
    { event: '$pageview', pathname: '/' },
    { event: '$pageview', pathname: '/pricing,/signup' },
    { event: 'signup_completed', pathname: '' },
  ])
  const [retentionEvent, setRetentionEvent] = useState('ALL')

  const runQuery = useCallback(async () => {
    setLoading(true)
    try {
      const res = await apiFetch('/api/product-analytics/query', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          trends: {
            series: trendSeries.map((s) => ({
              id: s.id,
              event: s.event,
              math: s.math,
              label: `${s.event} (${s.math})`,
            })),
            breakdownBy: breakdownBy === 'NONE' ? '' : breakdownBy,
          },
          funnels: {
            steps: funnelSteps.map((s, idx) => ({
              event: s.event,
              pathname: s.pathname,
              label: `Step ${idx + 1}: ${s.event}${s.pathname ? ` (${s.pathname})` : ''}`,
            })),
          },
          retention: {
            targetEvent: retentionEvent,
            periods: 6,
          },
        }),
      })
      if (!res.ok) return
      const json = await res.json()
      if (json?.data) setData(json.data as ProductAnalyticsData)
    } finally {
      setLoading(false)
    }
  }, [trendSeries, breakdownBy, funnelSteps, retentionEvent])

  useEffect(() => {
    void runQuery()
  }, [runQuery])

  const eventOptions = Array.from(
    new Set([
      'ALL',
      '$pageview',
      '$autocapture',
      '$rageclick',
      'signup_completed',
      '$survey_sent',
      ...(data?.availableEvents || []).map((e) => e.event),
    ])
  )

  const retentionCellBg = (pct: number) => {
    if (pct >= 70) return 'bg-blue-600 text-white'
    if (pct >= 45) return 'bg-blue-400/80 text-white'
    if (pct >= 25) return 'bg-blue-200 text-blue-950'
    if (pct > 0) return 'bg-blue-50 text-blue-900'
    return 'bg-stone-50 text-stone-400'
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-lg font-bold tracking-tight">Product analytics</h1>
          <p className="text-xs text-muted-foreground">
            对齐 PostHog Insights：Trends 趋势、Funnels 漏斗、Retention 留存、Lifecycle 生命周期、Paths 用户路径（按当前项目严格隔离）
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => void runQuery()} disabled={loading} className="h-8 text-xs">
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          运行查询
        </Button>
      </div>

      {/* KPI overview strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Card>
          <CardContent className="p-3.5">
            <div className="text-[11px] text-muted-foreground">项目总事件数</div>
            <div className="text-2xl font-bold tabular-nums mt-0.5">{data?.summary.totalEvents ?? 0}</div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3.5">
            <div className="text-[11px] text-muted-foreground">活跃用户 (Unique Actors)</div>
            <div className="text-2xl font-bold tabular-nums mt-0.5">{data?.summary.uniqueActors ?? 0}</div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3.5">
            <div className="text-[11px] text-muted-foreground">会话总数</div>
            <div className="text-2xl font-bold tabular-nums mt-0.5">{data?.summary.totalSessions ?? 0}</div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3.5">
            <div className="text-[11px] text-muted-foreground">漏斗总转化率</div>
            <div className="text-2xl font-bold tabular-nums mt-0.5 text-primary">
              {data?.funnels.overallConversionPct ?? 0}%
            </div>
          </CardContent>
        </Card>
      </div>

      <Tabs defaultValue="trends">
        <TabsList className="flex-wrap h-auto">
          <TabsTrigger value="trends">Trends 趋势</TabsTrigger>
          <TabsTrigger value="funnels">Funnels 漏斗</TabsTrigger>
          <TabsTrigger value="retention">Retention 留存</TabsTrigger>
          <TabsTrigger value="lifecycle">Lifecycle & Stickiness</TabsTrigger>
          <TabsTrigger value="paths">Paths 用户路径</TabsTrigger>
        </TabsList>

        {/* Trends */}
        <TabsContent value="trends" className="space-y-4">
          <Card>
            <CardHeader className="pb-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <CardTitle className="text-sm">多事件趋势查询构建器</CardTitle>
                  <CardDescription>支持 Total / Unique Users (DAU) / Avg per User 与属性分组 Breakdown</CardDescription>
                </div>
                <div className="flex items-center gap-2">
                  <Label className="text-[11px] text-muted-foreground">Breakdown</Label>
                  <Select value={breakdownBy} onValueChange={setBreakdownBy}>
                    <SelectTrigger className="w-[150px] h-7 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="NONE">不分组</SelectItem>
                      {(data?.availableProperties || ['$channel_type', '$browser', '$os', '$device_type', '$pathname']).map((prop) => (
                        <SelectItem key={prop} value={prop}>
                          {prop}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-7 text-xs"
                    disabled={trendSeries.length >= 5}
                    onClick={() =>
                      setTrendSeries((prev) => [
                        ...prev,
                        { id: `s${Date.now().toString(36)}`, event: '$pageview', math: 'total' },
                      ])
                    }
                  >
                    <Plus className="h-3 w-3" />
                    添加序列
                  </Button>
                </div>
              </div>
              <div className="flex flex-wrap gap-2 pt-2">
                {trendSeries.map((s, idx) => (
                  <div key={s.id} className="flex items-center gap-1.5 rounded-md border border-border bg-stone-50 px-2 py-1">
                    <span
                      className="h-2.5 w-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: SERIES_COLORS[idx % SERIES_COLORS.length] }}
                    />
                    <Select
                      value={s.event}
                      onValueChange={(val) =>
                        setTrendSeries((prev) => prev.map((item) => (item.id === s.id ? { ...item, event: val } : item)))
                      }
                    >
                      <SelectTrigger className="h-6 w-[145px] text-[11px] bg-white">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {eventOptions.map((ev) => (
                          <SelectItem key={ev} value={ev}>
                            {ev}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Select
                      value={s.math}
                      onValueChange={(val: 'total' | 'dau' | 'avg_per_user') =>
                        setTrendSeries((prev) => prev.map((item) => (item.id === s.id ? { ...item, math: val } : item)))
                      }
                    >
                      <SelectTrigger className="h-6 w-[110px] text-[11px] bg-white">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="total">Total count</SelectItem>
                        <SelectItem value="dau">Unique users</SelectItem>
                        <SelectItem value="avg_per_user">Avg / user</SelectItem>
                      </SelectContent>
                    </Select>
                    {trendSeries.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setTrendSeries((prev) => prev.filter((item) => item.id !== s.id))}
                        className="text-muted-foreground hover:text-destructive"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="h-[290px] w-full">
                {data?.trends.buckets?.length ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={data.trends.buckets}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e7e7df" />
                      <XAxis dataKey="label" tick={{ fontSize: 11 }} />
                      <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                      <RechartsTooltip />
                      <Legend wrapperStyle={{ fontSize: 11 }} />
                      {(data.trends.seriesSummary || []).map((s, idx) => (
                        <Line
                          key={s.id}
                          type="monotone"
                          dataKey={s.id}
                          name={s.label}
                          stroke={SERIES_COLORS[idx % SERIES_COLORS.length]}
                          strokeWidth={2}
                          dot={{ r: 3 }}
                          activeDot={{ r: 5 }}
                        />
                      ))}
                    </LineChart>
                  </ResponsiveContainer>
                ) : (
                  <div className="h-full flex items-center justify-center text-xs text-muted-foreground border border-dashed rounded-md">
                    暂无事件趋势数据，请在「测试与杂项」写入种子数据或通过 SDK 上报事件
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                {(data?.trends.seriesSummary || []).map((s, idx) => (
                  <div key={s.id} className="rounded-md border border-border bg-[#f9f9f6] p-2.5 flex items-center justify-between">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-[11px] font-medium truncate">
                        <span
                          className="h-2 w-2 rounded-full shrink-0"
                          style={{ backgroundColor: SERIES_COLORS[idx % SERIES_COLORS.length] }}
                        />
                        {s.event}
                      </div>
                      <div className="text-[10px] text-muted-foreground">
                        {s.totalEvents} total · {s.uniqueUsers} users
                      </div>
                    </div>
                    <div className="text-lg font-bold tabular-nums">{s.value}</div>
                  </div>
                ))}
              </div>

              {breakdownBy !== 'NONE' && (data?.trends.breakdownRows?.length || 0) > 0 && (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{breakdownBy}</TableHead>
                      <TableHead className="text-right">Events</TableHead>
                      <TableHead className="text-right">Unique Users</TableHead>
                      <TableHead className="text-right">Share</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data?.trends.breakdownRows.map((row) => (
                      <TableRow key={row.value}>
                        <TableCell className="font-mono text-xs">{row.value}</TableCell>
                        <TableCell className="text-right tabular-nums">{row.count}</TableCell>
                        <TableCell className="text-right tabular-nums">{row.uniqueUsers}</TableCell>
                        <TableCell className="text-right tabular-nums">{row.sharePct}%</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Funnels */}
        <TabsContent value="funnels" className="space-y-4">
          <Card>
            <CardHeader>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <CardTitle className="text-sm">转化漏斗分析 (Funnels)</CardTitle>
                  <CardDescription>严格按用户时间序列匹配步骤（可选填 Pathname 过滤，多个路径用逗号分隔）</CardDescription>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 text-xs"
                  disabled={funnelSteps.length >= 6}
                  onClick={() => setFunnelSteps((prev) => [...prev, { event: '$autocapture', pathname: '' }])}
                >
                  <Plus className="h-3 w-3" />
                  添加步骤
                </Button>
              </div>
              <div className="space-y-1.5 pt-2">
                {funnelSteps.map((step, idx) => (
                  <div key={idx} className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-stone-50 px-2.5 py-1.5">
                    <Badge variant="outline" className="font-mono text-[10px]">#{idx + 1}</Badge>
                    <Select
                      value={step.event}
                      onValueChange={(val) =>
                        setFunnelSteps((prev) => prev.map((it, i) => (i === idx ? { ...it, event: val } : it)))
                      }
                    >
                      <SelectTrigger className="h-7 w-[170px] text-xs bg-white">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {eventOptions.map((ev) => (
                          <SelectItem key={ev} value={ev}>
                            {ev}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Input
                      value={step.pathname}
                      onChange={(e) =>
                        setFunnelSteps((prev) => prev.map((it, i) => (i === idx ? { ...it, pathname: e.target.value } : it)))
                      }
                      placeholder="Pathname 可选，如 /pricing,/signup"
                      className="h-7 text-xs bg-white max-w-[240px]"
                    />
                    {funnelSteps.length > 2 && (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7 text-muted-foreground hover:text-destructive ml-auto"
                        onClick={() => setFunnelSteps((prev) => prev.filter((_, i) => i !== idx))}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    )}
                  </div>
                ))}
              </div>
            </CardHeader>
            <CardContent className="space-y-3">
              {(data?.funnels.steps || []).map((st) => (
                <div key={st.step} className="space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="font-medium">
                      <span className="font-mono text-muted-foreground mr-1.5">Step {st.step}</span>
                      {st.label}
                    </div>
                    <div className="flex items-center gap-3 tabular-nums">
                      <span className="font-semibold">{st.users} users</span>
                      <Badge variant="info">{st.conversionFromStartPct}% from start</Badge>
                      {st.step > 1 && (
                        <>
                          <Badge variant={st.dropoffPct > 50 ? 'warning' : 'secondary'}>
                            流失 {st.dropoffUsers} ({st.dropoffPct}%)
                          </Badge>
                          {st.avgTimeToConvertSec !== null && (
                            <span className="text-[11px] text-muted-foreground">
                              平均耗时 {st.avgTimeToConvertSec}s
                            </span>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                  <div className="h-7 w-full rounded-md bg-stone-100 overflow-hidden">
                    <div
                      className="h-full bg-primary transition-all duration-300 flex items-center px-2 text-[11px] font-medium text-white tabular-nums"
                      style={{ width: `${Math.max(st.users > 0 ? 6 : 0, st.conversionFromStartPct)}%` }}
                    >
                      {st.conversionFromStartPct > 12 ? `${st.conversionFromStartPct}%` : ''}
                    </div>
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Retention */}
        <TabsContent value="retention" className="space-y-4">
          <Card>
            <CardHeader>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <CardTitle className="text-sm">留存队列矩阵 (Retention Cohorts)</CardTitle>
                  <CardDescription>
                    自动按数据跨度分桶（当前粒度：<span className="font-mono">{data?.retention.periodUnit || '1m'}</span>）
                  </CardDescription>
                </div>
                <Select value={retentionEvent} onValueChange={setRetentionEvent}>
                  <SelectTrigger className="w-[170px] h-7 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {eventOptions.map((ev) => (
                      <SelectItem key={ev} value={ev}>
                        目标事件: {ev}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </CardHeader>
            <CardContent>
              {data?.retention.cohorts?.length ? (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Cohort</TableHead>
                        <TableHead className="text-right">Size</TableHead>
                        {Array.from({ length: data.retention.periodCount }).map((_, idx) => (
                          <TableHead key={idx} className="text-center">
                            P{idx}
                          </TableHead>
                        ))}
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {data.retention.cohorts.map((row) => (
                        <TableRow key={row.cohortStartIso}>
                          <TableCell className="font-mono text-xs font-medium">{row.label}</TableCell>
                          <TableCell className="text-right tabular-nums">{row.size}</TableCell>
                          {row.periods.map((cell) => (
                            <TableCell key={cell.period} className="p-1">
                              <div className={`rounded px-2 py-1.5 text-center text-[11px] font-medium tabular-nums ${retentionCellBg(cell.pct)}`}>
                                {cell.pct}%
                                <div className="text-[9px] opacity-80">{cell.count}</div>
                              </div>
                            </TableCell>
                          ))}
                        </TableRow>
                      ))}
                      <TableRow className="bg-stone-50 font-semibold">
                        <TableCell className="text-xs">平均留存</TableCell>
                        <TableCell className="text-right tabular-nums">
                          {data.retention.cohorts.reduce((s, r) => s + r.size, 0)}
                        </TableCell>
                        {data.retention.averageRetention.map((cell) => (
                          <TableCell key={cell.period} className="text-center text-xs tabular-nums">
                            {cell.pct}%
                          </TableCell>
                        ))}
                      </TableRow>
                    </TableBody>
                  </Table>
                </div>
              ) : (
                <div className="text-center text-xs text-muted-foreground py-10 border border-dashed rounded-md">
                  暂无留存队列数据
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Lifecycle & Stickiness */}
        <TabsContent value="lifecycle" className="space-y-4">
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            <Card>
              <CardHeader>
                <CardTitle className="text-sm">Lifecycle 用户生命周期</CardTitle>
                <CardDescription>New / Returning / Resurrecting / Dormant（负轴）四态分布</CardDescription>
              </CardHeader>
              <CardContent className="h-[280px]">
                {data?.lifecycle?.length ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={data.lifecycle} stackOffset="sign">
                      <CartesianGrid strokeDasharray="3 3" stroke="#e7e7df" />
                      <XAxis dataKey="label" tick={{ fontSize: 11 }} />
                      <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                      <RechartsTooltip />
                      <Legend wrapperStyle={{ fontSize: 11 }} />
                      <ReferenceLine y={0} stroke="#1D1F27" strokeOpacity={0.3} />
                      <Bar dataKey="new" name="New" stackId="a" fill="#1D4AFF" />
                      <Bar dataKey="returning" name="Returning" stackId="a" fill="#16A34A" />
                      <Bar dataKey="resurrecting" name="Resurrecting" stackId="a" fill="#F59E0B" />
                      <Bar dataKey="dormant" name="Dormant" stackId="a" fill="#DC2626" />
                    </BarChart>
                  </ResponsiveContainer>
                ) : (
                  <div className="h-full flex items-center justify-center text-xs text-muted-foreground border border-dashed rounded-md">
                    暂无生命周期数据
                  </div>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-sm">Stickiness 粘性分布</CardTitle>
                <CardDescription>用户在多少个独立时间周期内产生过活跃行为</CardDescription>
              </CardHeader>
              <CardContent className="h-[280px]">
                {data?.stickiness?.length ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={data.stickiness}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e7e7df" />
                      <XAxis dataKey="bucket" tick={{ fontSize: 11 }} />
                      <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                      <RechartsTooltip />
                      <Bar dataKey="users" name="Users" fill="#1D4AFF" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                ) : (
                  <div className="h-full flex items-center justify-center text-xs text-muted-foreground border border-dashed rounded-md">
                    暂无粘性分布数据
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        {/* Paths */}
        <TabsContent value="paths" className="space-y-4">
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            <Card>
              <CardHeader>
                <CardTitle className="text-sm">Top 行为跳转边 (Transitions)</CardTitle>
                <CardDescription>按会话顺序聚合相邻页面 / 关键事件流转</CardDescription>
              </CardHeader>
              <CardContent>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Step</TableHead>
                      <TableHead>Source → Target</TableHead>
                      <TableHead className="text-right">Count</TableHead>
                      <TableHead className="text-right">Share</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {!data?.paths.transitions?.length ? (
                      <TableRow>
                        <TableCell colSpan={4} className="text-center text-muted-foreground py-8">
                          暂无路径跳转数据
                        </TableCell>
                      </TableRow>
                    ) : (
                      data.paths.transitions.map((edge, idx) => (
                        <TableRow key={idx}>
                          <TableCell className="font-mono text-[11px] text-muted-foreground">#{edge.stepIndex}</TableCell>
                          <TableCell className="font-mono text-xs">
                            <span className="inline-flex items-center gap-1.5 flex-wrap">
                              <span className="rounded bg-stone-100 px-1.5 py-0.5">{edge.source}</span>
                              <ArrowRight className="h-3 w-3 text-muted-foreground" />
                              <span className="rounded bg-blue-50 text-primary px-1.5 py-0.5">{edge.target}</span>
                            </span>
                          </TableCell>
                          <TableCell className="text-right tabular-nums">{edge.count}</TableCell>
                          <TableCell className="text-right tabular-nums">{edge.sharePct}%</TableCell>
                        </TableRow>
                      ))
                    )}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-sm">高频完整路径 (Top Sequences)</CardTitle>
                <CardDescription>会话前 4 步去重后的典型行为序列与转化数</CardDescription>
              </CardHeader>
              <CardContent className="space-y-2">
                {!data?.paths.topSequences?.length ? (
                  <div className="text-center text-xs text-muted-foreground py-8 border border-dashed rounded-md">
                    暂无完整路径数据
                  </div>
                ) : (
                  data.paths.topSequences.map((seq, idx) => (
                    <div key={idx} className="rounded-md border border-border bg-[#f9f9f6] p-2.5 flex items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1 font-mono text-[11px]">
                        {seq.sequence.map((tok, i) => (
                          <React.Fragment key={`${tok}-${i}`}>
                            {i > 0 && <ArrowRight className="h-3 w-3 text-muted-foreground" />}
                            <span className="rounded border border-border bg-white px-1.5 py-0.5">{tok}</span>
                          </React.Fragment>
                        ))}
                      </div>
                      <div className="flex items-center gap-2 shrink-0 text-[11px] tabular-nums">
                        <Badge variant="outline">{seq.count} 会话</Badge>
                        {seq.converted > 0 && <Badge variant="success">{seq.converted} 转化</Badge>}
                      </div>
                    </div>
                  ))
                )}
              </CardContent>
            </Card>
          </div>
        </TabsContent>
      </Tabs>
    </div>
  )
}
