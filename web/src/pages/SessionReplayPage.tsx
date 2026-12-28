import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { RefreshCw, Search, PlaySquare } from 'lucide-react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ScrollArea } from '@/components/ui/scroll-area'
import { ReplayPlayerStage } from '@/components/ReplayPlayerStage'
import { apiFetch } from '@/lib/auth'
import { cn } from '@/lib/utils'
import type { ReplayDetail, ReplayMetadata } from '@/types/analytics'

export function SessionReplayPage() {
  const [recordings, setRecordings] = useState<ReplayMetadata[]>([])
  const [availableChannels, setAvailableChannels] = useState<string[]>([])
  const [channel, setChannel] = useState('ALL')
  const [query, setQuery] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [detail, setDetail] = useState<ReplayDetail | null>(null)
  const [loadingList, setLoadingList] = useState(false)
  const [loadingDetail, setLoadingDetail] = useState(false)
  const [isPlaying, setIsPlaying] = useState(false)

  const fetchList = useCallback(async (ch = channel) => {
    setLoadingList(true)
    try {
      const qs = ch !== 'ALL' ? `?channel=${encodeURIComponent(ch)}` : ''
      const res = await apiFetch(`/api/dashboard${qs}`)
      if (!res.ok) return
      const data = await res.json()
      const list: ReplayMetadata[] = data?.metrics?.recordings || []
      setRecordings(list)
      setAvailableChannels(data?.metrics?.availableChannels || [])
      setSelectedId((prev) => {
        if (prev && list.some((r) => r.session_id === prev)) return prev
        return list[0]?.session_id || null
      })
    } finally {
      setLoadingList(false)
    }
  }, [channel])

  const loadDetail = useCallback(async (sessionId: string | null) => {
    if (!sessionId) {
      setDetail(null)
      return
    }
    setLoadingDetail(true)
    try {
      const res = await apiFetch(`/api/replay/recordings/${encodeURIComponent(sessionId)}`)
      if (!res.ok) return
      const data = (await res.json()) as ReplayDetail
      setDetail(data)
    } finally {
      setLoadingDetail(false)
    }
  }, [])

  useEffect(() => {
    void fetchList(channel)
  }, [channel, fetchList])

  useEffect(() => {
    if (selectedId && !isPlaying) {
      void loadDetail(selectedId)
    } else if (!selectedId) {
      setDetail(null)
    }
  }, [selectedId, loadDetail, isPlaying])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return recordings
    return recordings.filter(
      (r) =>
        r.session_id.toLowerCase().includes(q) ||
        (r.distinct_id || '').toLowerCase().includes(q) ||
        (r.first_url || '').toLowerCase().includes(q) ||
        (r.channel_type || '').toLowerCase().includes(q)
    )
  }, [recordings, query])

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-lg font-bold tracking-tight">Session replay</h1>
          <p className="text-xs text-muted-foreground">Brotli 分块压缩存储 · rrweb 快照回放与 Console 日志同步</p>
        </div>
        <div className="flex items-center gap-2">
          <Select value={channel} onValueChange={setChannel}>
            <SelectTrigger className="w-[155px] h-8 text-xs">
              <SelectValue placeholder="全部渠道" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="ALL">全部渠道 (All)</SelectItem>
              {availableChannels.map((ch) => (
                <SelectItem key={ch} value={ch}>
                  {ch}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button variant="outline" size="sm" onClick={() => void fetchList(channel)} disabled={loadingList} className="h-8 text-xs">
            <RefreshCw className={`h-3.5 w-3.5 ${loadingList ? 'animate-spin' : ''}`} />
            刷新列表
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[310px_1fr] gap-4 items-start">
        {/* Left recordings list */}
        <Card className="overflow-hidden">
          <CardHeader className="p-3 pb-2 space-y-2 border-b border-border">
            <div className="flex items-center justify-between">
              <CardTitle className="text-xs font-semibold flex items-center gap-1.5">
                <PlaySquare className="h-3.5 w-3.5 text-primary" />
                已录制会话 ({filtered.length})
              </CardTitle>
            </div>
            <div className="relative">
              <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="筛选 ID / 用户 / URL..."
                className="h-7 pl-8 text-xs"
              />
            </div>
          </CardHeader>
          <ScrollArea className="h-[540px]">
            <div className="p-2 space-y-1.5">
              {filtered.length === 0 ? (
                <div className="text-center text-xs text-muted-foreground py-10 px-3">
                  暂无匹配的录屏会话。可前往「测试与杂项」注入演示数据。
                </div>
              ) : (
                filtered.map((r) => {
                  const active = r.session_id === selectedId
                  let path = '/'
                  if (r.first_url) {
                    try {
                      path = new URL(r.first_url).pathname || '/'
                    } catch {
                      path = r.first_url
                    }
                  }
                  return (
                    <button
                      key={r.session_id}
                      type="button"
                      onClick={() => setSelectedId(r.session_id)}
                      className={cn(
                        'w-full text-left rounded-md border p-2.5 transition-colors space-y-1.5',
                        active
                          ? 'bg-blue-50/70 border-primary/50 shadow-sm'
                          : 'bg-card border-border hover:bg-muted/50'
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-[11px] font-semibold text-foreground truncate">
                          {r.session_id.slice(0, 14)}...
                        </span>
                        <Badge variant="info" className="text-[10px] px-1.5 py-0 h-4">
                          {r.channel_type || 'Unknown'}
                        </Badge>
                      </div>
                      <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                        <span className="truncate">{r.distinct_id || 'anonymous'}</span>
                        <span className="font-mono truncate max-w-[110px]">{path}</span>
                      </div>
                      <div className="flex items-center justify-between gap-1 text-[10px] text-muted-foreground">
                        <span>
                          {r.event_count} 快照 · {r.active_milliseconds}ms
                        </span>
                        <div className="flex items-center gap-1">
                          {r.console_error_count > 0 && (
                            <Badge variant="destructive" className="text-[9px] px-1 py-0 h-4">
                              {r.console_error_count} err
                            </Badge>
                          )}
                          {r.console_error_count === 0 && r.console_warn_count > 0 && (
                            <Badge variant="warning" className="text-[9px] px-1 py-0 h-4">
                              {r.console_warn_count} warn
                            </Badge>
                          )}
                        </div>
                      </div>
                    </button>
                  )
                })
              )}
            </div>
          </ScrollArea>
        </Card>

        {/* Right player stage */}
        <Card>
          <CardContent className="p-4">
            <ReplayPlayerStage
              detail={detail}
              loading={loadingDetail}
              onReload={() => void loadDetail(selectedId)}
              onPlayingChange={setIsPlaying}
            />
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
