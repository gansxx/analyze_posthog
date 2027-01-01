import React, { useCallback, useEffect, useState } from 'react'
import { Download, RefreshCw, Search, User } from 'lucide-react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { ScrollArea } from '@/components/ui/scroll-area'
import { apiFetch } from '@/lib/auth'
import { cn } from '@/lib/utils'
import type { CapturedRecord, SessionSummary, StateSnapshot } from '@/types/analytics'

interface EventRow extends CapturedRecord {
  channel_type?: string
}

interface ActivityPageProps {
  onNavigate?: (path: string) => void
}

export function ActivityPage({ onNavigate }: ActivityPageProps) {
  const [events, setEvents] = useState<EventRow[]>([])
  const [totalEvents, setTotalEvents] = useState(0)
  const [availableEvents, setAvailableEvents] = useState<string[]>([])
  const [availablePaths, setAvailablePaths] = useState<string[]>([])
  const [availableChannels, setAvailableChannels] = useState<string[]>([])
  const [sessions, setSessions] = useState<SessionSummary[]>([])

  // Filters
  const [eventFilter, setEventFilter] = useState('ALL')
  const [channelFilter, setChannelFilter] = useState('ALL')
  const [pathFilter, setPathFilter] = useState('ALL')
  const [search, setSearch] = useState('')
  const [propKey, setPropKey] = useState('')
  const [propVal, setPropVal] = useState('')

  const [selectedRecordId, setSelectedRecordId] = useState<string | null>(null)
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  const fetchAll = useCallback(async () => {
    setLoading(true)
    try {
      const qs = new URLSearchParams()
      if (eventFilter !== 'ALL') qs.set('event', eventFilter)
      if (channelFilter !== 'ALL') qs.set('channel', channelFilter)
      if (pathFilter !== 'ALL') qs.set('pathname', pathFilter)
      if (search.trim()) qs.set('search', search.trim())
      if (propKey.trim()) qs.set('prop_key', propKey.trim())
      if (propVal.trim()) qs.set('prop_val', propVal.trim())

      const [evRes, stateRes] = await Promise.all([
        apiFetch(`/api/events?${qs.toString()}`),
        apiFetch('/api/state'),
      ])
      if (evRes.ok) {
        const json = await evRes.json()
        const list: EventRow[] = json.events || []
        setEvents(list)
        setTotalEvents(Number(json.total || list.length))
        setAvailableEvents(json.availableEvents || [])
        setAvailablePaths(json.availablePaths || [])
        setAvailableChannels(json.availableChannels || [])
        setSelectedRecordId((prev) => {
          if (prev && list.some((r) => r.id === prev)) return prev
          return list[0]?.id || null
        })
      }
      if (stateRes.ok) {
        const stateJson = (await stateRes.json()) as StateSnapshot
        setSessions(stateJson.sessions || [])
        setSelectedSessionId((prev) => {
          if (prev && stateJson.sessions.some((s) => s.session_id === prev)) return prev
          return stateJson.sessions[0]?.session_id || null
        })
      }
    } finally {
      setLoading(false)
    }
  }, [eventFilter, channelFilter, pathFilter, search, propKey, propVal])

  useEffect(() => {
    void fetchAll()
  }, [fetchAll])

  const selectedRecord = events.find((r) => r.id === selectedRecordId) || events[0] || null
  const selectedSession = sessions.find((s) => s.session_id === selectedSessionId) || sessions[0] || null
  const meta = selectedRecord?.result?.meta
  const parsedElements = selectedRecord?.result?.parsedElements || []

  const handleExportJson = () => {
    const blob = new Blob([JSON.stringify(events.map((r) => r.result?.event || r.rawEvent), null, 2)], {
      type: 'application/json',
    })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `posthog-events-${new Date().toISOString().slice(0, 10)}.json`
    a.click()
    URL.revokeObjectURL(url)
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-lg font-bold tracking-tight">Events</h1>
          <p className="text-xs text-muted-foreground">
            对齐 PostHog Events Explorer：多维事件筛选 · JSON 导出 · Person 档案跳转 · Raw vs Processed 清洗对比 · Sessions v3
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={handleExportJson} disabled={events.length === 0} className="h-8 text-xs">
            <Download className="h-3.5 w-3.5" />
            导出 JSON
          </Button>
          <Button variant="outline" size="sm" onClick={() => void fetchAll()} disabled={loading} className="h-8 text-xs">
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            刷新数据
          </Button>
        </div>
      </div>

      {/* Filter toolbar */}
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card p-2.5">
        <div className="relative flex-1 min-w-[180px]">
          <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索事件名 / distinct_id / 路径 / 属性 JSON..."
            className="h-7 pl-8 text-xs"
          />
        </div>
        <Select value={eventFilter} onValueChange={setEventFilter}>
          <SelectTrigger className="w-[155px] h-7 text-xs">
            <SelectValue placeholder="全部事件" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="ALL">全部事件 ({totalEvents})</SelectItem>
            {availableEvents.map((ev) => (
              <SelectItem key={ev} value={ev}>
                {ev}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={channelFilter} onValueChange={setChannelFilter}>
          <SelectTrigger className="w-[140px] h-7 text-xs">
            <SelectValue placeholder="全部渠道" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="ALL">全部渠道</SelectItem>
            {availableChannels.map((ch) => (
              <SelectItem key={ch} value={ch}>
                {ch}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={pathFilter} onValueChange={setPathFilter}>
          <SelectTrigger className="w-[130px] h-7 text-xs">
            <SelectValue placeholder="全部路径" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="ALL">全部路径</SelectItem>
            {availablePaths.map((p) => (
              <SelectItem key={p} value={p}>
                {p}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="flex items-center gap-1">
          <Input
            value={propKey}
            onChange={(e) => setPropKey(e.target.value)}
            placeholder="属性 key"
            className="h-7 w-[105px] text-xs font-mono"
          />
          <span className="text-xs text-muted-foreground">=</span>
          <Input
            value={propVal}
            onChange={(e) => setPropVal(e.target.value)}
            placeholder="value"
            className="h-7 w-[100px] text-xs font-mono"
          />
        </div>
      </div>

      <Tabs defaultValue="events">
        <TabsList>
          <TabsTrigger value="events">Events Explorer ({events.length})</TabsTrigger>
          <TabsTrigger value="sessions">Sessions v3 ({sessions.length})</TabsTrigger>
          <TabsTrigger value="elements">Elements Chain</TabsTrigger>
        </TabsList>

        <TabsContent value="events">
          <div className="grid grid-cols-1 xl:grid-cols-[1.15fr_1fr] gap-4 items-start">
            <Card className="overflow-hidden">
              <CardHeader className="p-3 pb-2 border-b border-border flex-row items-center justify-between">
                <CardTitle className="text-xs">事件流列表</CardTitle>
                <span className="text-[10px] text-muted-foreground tabular-nums">
                  显示 {events.length} / 总计 {totalEvents}
                </span>
              </CardHeader>
              <ScrollArea className="h-[540px]">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Event</TableHead>
                      <TableHead>Person</TableHead>
                      <TableHead>Path</TableHead>
                      <TableHead>Channel</TableHead>
                      <TableHead className="text-right">Time</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {events.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={5} className="text-center text-muted-foreground py-10">
                          无匹配事件
                        </TableCell>
                      </TableRow>
                    ) : (
                      events.map((rec) => {
                        const active = rec.id === selectedRecord?.id
                        const evt = rec.result?.event || rec.rawEvent || {}
                        const did = String(evt.distinct_id || '-')
                        const path = String(evt.properties?.$pathname || '-')
                        const timeStr = String(evt.timestamp || rec.receivedAt || '').slice(11, 19)
                        return (
                          <TableRow
                            key={rec.id}
                            onClick={() => setSelectedRecordId(rec.id)}
                            className={cn('cursor-pointer', active && 'bg-blue-50/70')}
                          >
                            <TableCell className="font-mono text-[11px] font-semibold">
                              {evt.event || 'unknown'}
                            </TableCell>
                            <TableCell>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  onNavigate?.(`/people?distinct_id=${encodeURIComponent(did)}`)
                                }}
                                className="inline-flex items-center gap-1 font-mono text-[11px] text-primary hover:underline max-w-[130px] truncate"
                                title={`查看用户档案: ${did}`}
                              >
                                <User className="h-3 w-3 shrink-0" />
                                <span className="truncate">{did}</span>
                              </button>
                            </TableCell>
                            <TableCell className="font-mono text-[11px] text-muted-foreground max-w-[120px] truncate">
                              {path}
                            </TableCell>
                            <TableCell>
                              {rec.channel_type ? (
                                <Badge variant="outline" className="text-[10px]">
                                  {rec.channel_type}
                                </Badge>
                              ) : (
                                '-'
                              )}
                            </TableCell>
                            <TableCell className="text-right font-mono text-[11px] text-muted-foreground tabular-nums">
                              {timeStr}
                            </TableCell>
                          </TableRow>
                        )
                      })
                    )}
                  </TableBody>
                </Table>
              </ScrollArea>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <CardTitle className="text-xs">事件详情与清洗对比</CardTitle>
                  {selectedRecord?.result?.event?.distinct_id && (
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-6 text-[10px]"
                      onClick={() =>
                        onNavigate?.(
                          `/people?distinct_id=${encodeURIComponent(String(selectedRecord.result?.event?.distinct_id))}`
                        )
                      }
                    >
                      <User className="h-3 w-3" />
                      打开用户档案
                    </Button>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {selectedRecord && (
                    <>
                      <Badge variant="info">ts: {meta?.timestampSource || '-'}</Badge>
                      {meta?.clockSkewMs !== null && meta?.clockSkewMs !== undefined && (
                        <Badge variant="warning">时钟偏差校准: {meta.clockSkewMs}ms</Badge>
                      )}
                      {meta?.strippedBloatKeys?.length ? (
                        <Badge variant="warning">已剥离 Bloat: {meta.strippedBloatKeys.join(', ')}</Badge>
                      ) : null}
                      {selectedRecord.channel_type && (
                        <Badge variant="success">渠道: {selectedRecord.channel_type}</Badge>
                      )}
                    </>
                  )}
                </div>
              </CardHeader>
              <CardContent>
                <Tabs defaultValue="processed">
                  <TabsList className="h-7">
                    <TabsTrigger value="processed" className="text-[11px] h-6">Processed Event</TabsTrigger>
                    <TabsTrigger value="raw" className="text-[11px] h-6">Raw Payload</TabsTrigger>
                    <TabsTrigger value="person" className="text-[11px] h-6">Person $set/$set_once</TabsTrigger>
                  </TabsList>
                  <TabsContent value="processed">
                    <pre className="rounded-md border border-border bg-[#f9f9f6] p-3 text-[11px] font-mono overflow-auto max-h-[430px]">
                      {selectedRecord
                        ? JSON.stringify(selectedRecord.result?.event || selectedRecord.result, null, 2)
                        : '{}'}
                    </pre>
                  </TabsContent>
                  <TabsContent value="raw">
                    <pre className="rounded-md border border-border bg-[#f9f9f6] p-3 text-[11px] font-mono overflow-auto max-h-[430px]">
                      {selectedRecord ? JSON.stringify(selectedRecord.rawEvent, null, 2) : '{}'}
                    </pre>
                  </TabsContent>
                  <TabsContent value="person">
                    <pre className="rounded-md border border-border bg-[#f9f9f6] p-3 text-[11px] font-mono overflow-auto max-h-[430px]">
                      {selectedRecord
                        ? JSON.stringify(
                            {
                              person_id: selectedRecord.result?.event?.person_id,
                              person_mode: selectedRecord.result?.event?.person_mode,
                              $set: selectedRecord.result?.event?.properties?.$set || {},
                              $set_once: selectedRecord.result?.event?.properties?.$set_once || {},
                            },
                            null,
                            2
                          )
                        : '{}'}
                    </pre>
                  </TabsContent>
                </Tabs>
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        <TabsContent value="sessions">
          <Card>
            <CardHeader>
              <CardTitle>聚合会话列表（Stateless Sessions v3）</CardTitle>
              <CardDescription>点击任意会话行查看完整聚合字段</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Session ID</TableHead>
                    <TableHead>Channel</TableHead>
                    <TableHead>Bounce</TableHead>
                    <TableHead>PV / Auto</TableHead>
                    <TableHead>Duration</TableHead>
                    <TableHead>Entry → Exit</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {sessions.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={6} className="text-center text-muted-foreground py-8">
                        暂无会话数据
                      </TableCell>
                    </TableRow>
                  ) : (
                    sessions.map((s) => (
                      <TableRow
                        key={s.session_id}
                        onClick={() => setSelectedSessionId(s.session_id)}
                        className={cn('cursor-pointer', s.session_id === selectedSession?.session_id && 'bg-blue-50/60')}
                      >
                        <TableCell className="font-mono text-[11px] font-medium">
                          {s.session_id.slice(0, 14)}...
                        </TableCell>
                        <TableCell>
                          <Badge variant="info">{s.$channel_type}</Badge>
                        </TableCell>
                        <TableCell>
                          {s.$is_bounce === true ? (
                            <Badge variant="warning">TRUE</Badge>
                          ) : s.$is_bounce === false ? (
                            <Badge variant="success">FALSE</Badge>
                          ) : (
                            <span className="text-muted-foreground">null</span>
                          )}
                        </TableCell>
                        <TableCell className="tabular-nums">
                          {s.$pageview_count} / {s.$autocapture_count}
                        </TableCell>
                        <TableCell className="tabular-nums">{s.$session_duration}s</TableCell>
                        <TableCell className="font-mono text-[11px] text-muted-foreground">
                          {s.$entry_pathname || '/'} → {s.$end_pathname || '/'}
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>

              <div className="space-y-1.5">
                <div className="text-xs font-semibold text-foreground">当前选中会话完整结构</div>
                <pre className="rounded-md border border-border bg-[#f9f9f6] p-3 text-[11px] font-mono overflow-auto max-h-[300px]">
                  {selectedSession ? JSON.stringify(selectedSession, null, 2) : '{}'}
                </pre>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="elements">
          <Card>
            <CardHeader>
              <CardTitle>DOM Elements Chain</CardTitle>
              <CardDescription>
                当前选中事件（在 Events Explorer 标签切换）：
                <span className="font-mono ml-1 text-foreground">
                  {selectedRecord?.result?.event?.event || '未选择'}
                </span>
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-1.5">
                <div className="text-xs font-semibold">序列化 elements_chain 字符串</div>
                <pre className="rounded-md border border-border bg-[#f9f9f6] p-3 text-[11px] font-mono whitespace-pre-wrap break-all">
                  {selectedRecord?.result?.event?.elements_chain ||
                    '(此事件不包含 DOM 元素链 — 请在 Events Explorer 中选择 $autocapture 或 $rageclick 事件)'}
                </pre>
              </div>

              <div className="space-y-2">
                <div className="text-xs font-semibold">层级结构解析（Target → Ancestors）</div>
                {parsedElements.length === 0 ? (
                  <div className="text-xs text-muted-foreground py-4 border border-dashed rounded-md text-center">
                    暂无可解析的元素链层级
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                    {parsedElements.map((el, idx) => {
                      const cls = el.attr_class?.length ? `.${el.attr_class.join('.')}` : ''
                      const idPart = el.attr_id ? `#${el.attr_id}` : ''
                      return (
                        <div key={idx} className="rounded-md border border-border bg-card p-3 space-y-1">
                          <div className="flex items-center gap-2">
                            <Badge variant="outline" className="font-mono text-[10px]">
                              #{el.order ?? idx}
                            </Badge>
                            <span className="font-mono text-xs font-semibold text-primary break-all">
                              &lt;{el.tag_name || 'unknown'}
                              {idPart}
                              {cls}&gt;
                            </span>
                          </div>
                          <div className="text-[11px] text-muted-foreground">
                            {el.text ? `text="${el.text}" · ` : ''}
                            nth-child={el.nth_child ?? 0}, nth-of-type={el.nth_of_type ?? 0}
                            {el.href ? ` · href="${el.href}"` : ''}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  )
}
