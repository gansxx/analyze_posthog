import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { RefreshCw, Search } from 'lucide-react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { ScrollArea } from '@/components/ui/scroll-area'
import { apiFetch } from '@/lib/auth'
import { cn } from '@/lib/utils'
import type { StateSnapshot } from '@/types/analytics'

export function ActivityPage() {
  const [data, setData] = useState<StateSnapshot>({
    records: [],
    heatmapEvents: [],
    sessions: [],
    recordings: [],
  })
  const [query, setQuery] = useState('')
  const [selectedRecordId, setSelectedRecordId] = useState<string | null>(null)
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  const fetchState = useCallback(async () => {
    setLoading(true)
    try {
      const res = await apiFetch('/api/state')
      if (!res.ok) return
      const json = (await res.json()) as StateSnapshot
      setData(json)
      setSelectedRecordId((prev) => {
        if (prev && json.records.some((r) => r.id === prev)) return prev
        return json.records[json.records.length - 1]?.id || null
      })
      setSelectedSessionId((prev) => {
        if (prev && json.sessions.some((s) => s.session_id === prev)) return prev
        return json.sessions[0]?.session_id || null
      })
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void fetchState()
  }, [fetchState])

  const filteredRecords = useMemo(() => {
    const q = query.trim().toLowerCase()
    const reversed = [...data.records].reverse()
    if (!q) return reversed
    return reversed.filter((r) => {
      const name = String(r.result?.event?.event || r.rawEvent?.event || '').toLowerCase()
      const path = String(r.result?.event?.properties?.$pathname || '').toLowerCase()
      const did = String(r.result?.event?.distinct_id || r.rawEvent?.distinct_id || '').toLowerCase()
      return name.includes(q) || path.includes(q) || did.includes(q)
    })
  }, [data.records, query])

  const selectedRecord = data.records.find((r) => r.id === selectedRecordId) || null
  const selectedSession = data.sessions.find((s) => s.session_id === selectedSessionId) || data.sessions[0] || null
  const meta = selectedRecord?.result?.meta
  const parsedElements = selectedRecord?.result?.parsedElements || []

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-lg font-bold tracking-tight">Activity</h1>
          <p className="text-xs text-muted-foreground">
            Live Events 事件流清洗对比 · Stateless Sessions v3 聚合 · DOM Elements Chain 解析
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => void fetchState()} disabled={loading} className="h-8 text-xs">
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          刷新数据
        </Button>
      </div>

      <Tabs defaultValue="events">
        <TabsList>
          <TabsTrigger value="events">Live Events ({data.records.length})</TabsTrigger>
          <TabsTrigger value="sessions">Sessions v3 ({data.sessions.length})</TabsTrigger>
          <TabsTrigger value="elements">Elements Chain</TabsTrigger>
        </TabsList>

        <TabsContent value="events">
          <div className="grid grid-cols-1 lg:grid-cols-[280px_1fr] gap-4 items-start">
            <Card className="overflow-hidden">
              <CardHeader className="p-3 pb-2 border-b border-border space-y-2">
                <CardTitle className="text-xs">已捕获事件时间线</CardTitle>
                <div className="relative">
                  <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <Input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="过滤事件 / 路径 / 用户..."
                    className="h-7 pl-8 text-xs"
                  />
                </div>
              </CardHeader>
              <ScrollArea className="h-[520px]">
                <div className="p-2 space-y-1">
                  {filteredRecords.length === 0 ? (
                    <div className="text-center text-xs text-muted-foreground py-8">暂无事件</div>
                  ) : (
                    filteredRecords.map((rec) => {
                      const active = rec.id === selectedRecordId
                      const evtName = rec.result?.event?.event || rec.rawEvent?.event || 'unknown'
                      const path = rec.result?.event?.properties?.$pathname || ''
                      const timeStr = (rec.result?.event?.timestamp || rec.receivedAt || '').slice(11, 19)
                      return (
                        <button
                          key={rec.id}
                          type="button"
                          onClick={() => setSelectedRecordId(rec.id)}
                          className={cn(
                            'w-full text-left rounded-md border px-2.5 py-2 transition-colors',
                            active ? 'bg-blue-50/70 border-primary/50' : 'bg-card border-border hover:bg-muted/50'
                          )}
                        >
                          <div className="font-mono text-[11px] font-semibold text-foreground truncate">{evtName}</div>
                          <div className="flex items-center justify-between text-[10px] text-muted-foreground mt-0.5">
                            <span>{timeStr}</span>
                            <span className="font-mono truncate max-w-[140px]">{path}</span>
                          </div>
                        </button>
                      )
                    })
                  )}
                </div>
              </ScrollArea>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-xs">Raw vs Processed 清洗对比</CardTitle>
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
                      {selectedRecord.result?.channelClassification?.channelType && (
                        <Badge variant="success">渠道: {selectedRecord.result.channelClassification.channelType}</Badge>
                      )}
                    </>
                  )}
                </div>
              </CardHeader>
              <CardContent>
                <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-semibold text-muted-foreground">原始 Capture Payload</div>
                    <pre className="rounded-md border border-border bg-[#f9f9f6] p-3 text-[11px] font-mono overflow-auto max-h-[450px]">
                      {selectedRecord ? JSON.stringify(selectedRecord.rawEvent, null, 2) : '{}'}
                    </pre>
                  </div>
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-semibold text-muted-foreground">提取后的 ProcessedEvent</div>
                    <pre className="rounded-md border border-border bg-[#f9f9f6] p-3 text-[11px] font-mono overflow-auto max-h-[450px]">
                      {selectedRecord
                        ? JSON.stringify(selectedRecord.result?.event || selectedRecord.result, null, 2)
                        : '{}'}
                    </pre>
                  </div>
                </div>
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
                  {data.sessions.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={6} className="text-center text-muted-foreground py-8">
                        暂无会话数据
                      </TableCell>
                    </TableRow>
                  ) : (
                    data.sessions.map((s) => (
                      <TableRow
                        key={s.session_id}
                        onClick={() => setSelectedSessionId(s.session_id)}
                        className={cn(
                          'cursor-pointer',
                          s.session_id === selectedSession?.session_id && 'bg-blue-50/60'
                        )}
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
                当前选中事件（在 Live Events 标签切换）：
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
                    '(此事件不包含 DOM 元素链 — 请在 Live Events 中选择 $autocapture 或 $rageclick 事件)'}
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
