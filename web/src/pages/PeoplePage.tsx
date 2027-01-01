import React, { useCallback, useEffect, useState } from 'react'
import { PlaySquare, Plus, RefreshCw, Search, Trash2, UserCheck, UserPlus, Users } from 'lucide-react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { ScrollArea } from '@/components/ui/scroll-area'
import { apiFetch } from '@/lib/auth'
import { cn } from '@/lib/utils'
import type { PersonDetailResponse, PersonRecord } from '@/types/analytics'

interface PeoplePageProps {
  initialSearch?: string
  onNavigate?: (path: string) => void
}

export function PeoplePage({ initialSearch = '', onNavigate }: PeoplePageProps) {
  const initialDistinctId = (() => {
    try {
      const qs = new URLSearchParams(initialSearch.startsWith('?') ? initialSearch : `?${initialSearch}`)
      return qs.get('distinct_id') || ''
    } catch {
      return ''
    }
  })()

  const [people, setPeople] = useState<PersonRecord[]>([])
  const [summary, setSummary] = useState({ total: 0, identified: 0, anonymous: 0 })
  const [search, setSearch] = useState(initialDistinctId)
  const [filter, setFilter] = useState<'all' | 'identified' | 'anonymous'>('all')
  const [selectedId, setSelectedId] = useState<string | null>(initialDistinctId || null)
  const [detail, setDetail] = useState<PersonDetailResponse | null>(null)
  const [loading, setLoading] = useState(false)

  // Manual create person form
  const [showCreate, setShowCreate] = useState(false)
  const [newDistinctId, setNewDistinctId] = useState('')
  const [newName, setNewName] = useState('')
  const [newEmail, setNewEmail] = useState('')
  const [newPlan, setNewPlan] = useState('pro')

  // Inline property editor
  const [propKey, setPropKey] = useState('')
  const [propVal, setPropVal] = useState('')

  const loadPeople = useCallback(async () => {
    setLoading(true)
    try {
      const qs = new URLSearchParams({ filter })
      if (search.trim()) qs.set('search', search.trim())
      const res = await apiFetch(`/api/people?${qs.toString()}`)
      if (!res.ok) return
      const json = await res.json()
      const list: PersonRecord[] = json.people || []
      setPeople(list)
      setSummary(json.summary || { total: list.length, identified: 0, anonymous: 0 })
      setSelectedId((prev) => {
        if (prev && list.some((p) => p.id === prev || p.distinct_ids.includes(prev))) return prev
        return list[0]?.id || null
      })
    } finally {
      setLoading(false)
    }
  }, [filter, search])

  const loadDetail = useCallback(async (id: string | null) => {
    if (!id) {
      setDetail(null)
      return
    }
    const res = await apiFetch(`/api/people/${encodeURIComponent(id)}`)
    if (!res.ok) {
      setDetail(null)
      return
    }
    const json = (await res.json()) as PersonDetailResponse
    setDetail(json)
  }, [])

  useEffect(() => {
    void loadPeople()
  }, [loadPeople])

  useEffect(() => {
    void loadDetail(selectedId)
  }, [selectedId, loadDetail])

  const handleCreatePerson = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!newDistinctId.trim()) return
    const res = await apiFetch('/api/people', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        distinct_id: newDistinctId.trim(),
        is_identified: true,
        properties: {
          ...(newName.trim() ? { name: newName.trim() } : {}),
          ...(newEmail.trim() ? { email: newEmail.trim() } : {}),
          ...(newPlan.trim() ? { plan: newPlan.trim() } : {}),
        },
      }),
    })
    if (res.ok) {
      const data = await res.json()
      setNewDistinctId('')
      setNewName('')
      setNewEmail('')
      setShowCreate(false)
      setSelectedId(data.person?.id || null)
      await loadPeople()
    }
  }

  const handleAddProperty = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!detail?.person?.id || !propKey.trim()) return
    const res = await apiFetch(`/api/people/${encodeURIComponent(detail.person.id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        set: { [propKey.trim()]: propVal },
      }),
    })
    if (res.ok) {
      setPropKey('')
      setPropVal('')
      await Promise.all([loadDetail(detail.person.id), loadPeople()])
    }
  }

  const handleUnsetProperty = async (key: string) => {
    if (!detail?.person?.id) return
    const res = await apiFetch(`/api/people/${encodeURIComponent(detail.person.id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ unset: [key] }),
    })
    if (res.ok) {
      await Promise.all([loadDetail(detail.person.id), loadPeople()])
    }
  }

  const handleDeletePerson = async (id: string) => {
    const res = await apiFetch(`/api/people/${encodeURIComponent(id)}`, { method: 'DELETE' })
    if (res.ok) {
      setSelectedId(null)
      setDetail(null)
      await loadPeople()
    }
  }

  const activePerson = detail?.person
  const propEntries = Object.entries(activePerson?.properties || {}).sort(([a], [b]) => a.localeCompare(b))

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-lg font-bold tracking-tight">People</h1>
          <p className="text-xs text-muted-foreground">
            对齐 PostHog Persons & Profiles：$identify 匿名合并、$set / $set_once ($initial_*) 属性维护、事件时间线与会话回放关联（按项目严格隔离）
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => setShowCreate((v) => !v)}>
            <UserPlus className="h-3.5 w-3.5" />
            新建 / 识别用户
          </Button>
          <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => void loadPeople()} disabled={loading}>
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            刷新
          </Button>
        </div>
      </div>

      {showCreate && (
        <Card className="border-primary/40 bg-blue-50/20">
          <CardHeader className="pb-2">
            <CardTitle className="text-xs">手动创建或更新用户档案</CardTitle>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleCreatePerson} className="grid grid-cols-1 sm:grid-cols-5 gap-2 items-end">
              <div className="space-y-1">
                <Label className="text-[11px]">distinct_id *</Label>
                <Input value={newDistinctId} onChange={(e) => setNewDistinctId(e.target.value)} placeholder="user_42" className="h-8 text-xs bg-white" required />
              </div>
              <div className="space-y-1">
                <Label className="text-[11px]">姓名</Label>
                <Input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Alice Chen" className="h-8 text-xs bg-white" />
              </div>
              <div className="space-y-1">
                <Label className="text-[11px]">邮箱</Label>
                <Input value={newEmail} onChange={(e) => setNewEmail(e.target.value)} placeholder="alice@acme.io" className="h-8 text-xs bg-white" />
              </div>
              <div className="space-y-1">
                <Label className="text-[11px]">Plan</Label>
                <Input value={newPlan} onChange={(e) => setNewPlan(e.target.value)} placeholder="pro" className="h-8 text-xs bg-white" />
              </div>
              <Button type="submit" size="sm" className="h-8 text-xs">
                <Plus className="h-3.5 w-3.5" />
                保存用户
              </Button>
            </form>
          </CardContent>
        </Card>
      )}

      {/* Summary KPIs */}
      <div className="grid grid-cols-3 gap-3">
        <Card>
          <CardContent className="p-3.5 flex items-center justify-between">
            <div>
              <div className="text-[11px] text-muted-foreground">Total People</div>
              <div className="text-2xl font-bold tabular-nums">{summary.total}</div>
            </div>
            <Users className="h-5 w-5 text-muted-foreground opacity-60" />
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3.5 flex items-center justify-between">
            <div>
              <div className="text-[11px] text-muted-foreground">Identified</div>
              <div className="text-2xl font-bold tabular-nums text-emerald-700">{summary.identified}</div>
            </div>
            <UserCheck className="h-5 w-5 text-emerald-600 opacity-70" />
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3.5 flex items-center justify-between">
            <div>
              <div className="text-[11px] text-muted-foreground">Anonymous</div>
              <div className="text-2xl font-bold tabular-nums text-amber-700">{summary.anonymous}</div>
            </div>
            <Badge variant="outline">anon</Badge>
          </CardContent>
        </Card>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-[430px_1fr] gap-4 items-start">
        <Card className="overflow-hidden">
          <CardHeader className="p-3 pb-2 border-b border-border space-y-2">
            <div className="relative">
              <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜索姓名 / 邮箱 / distinct_id / 公司..."
                className="h-7 pl-8 text-xs"
              />
            </div>
            <div className="flex gap-1">
              {(['all', 'identified', 'anonymous'] as const).map((tab) => (
                <Button
                  key={tab}
                  type="button"
                  size="sm"
                  variant={filter === tab ? 'default' : 'outline'}
                  className="h-6 px-2.5 text-[11px] flex-1"
                  onClick={() => setFilter(tab)}
                >
                  {tab === 'all' ? '全部' : tab === 'identified' ? '已识别' : '匿名'}
                </Button>
              ))}
            </div>
          </CardHeader>
          <ScrollArea className="h-[520px]">
            <div className="p-2 space-y-1">
              {people.length === 0 ? (
                <div className="text-center text-xs text-muted-foreground py-12">暂无用户档案</div>
              ) : (
                people.map((p) => {
                  const active = activePerson?.id === p.id || selectedId === p.id
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => setSelectedId(p.id)}
                      className={cn(
                        'w-full text-left rounded-md border px-3 py-2 transition-colors space-y-0.5',
                        active ? 'bg-blue-50/70 border-primary/50' : 'bg-card border-border hover:bg-muted/50'
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold truncate">{p.name}</span>
                        <Badge variant={p.is_identified ? 'success' : 'secondary'} className="text-[9px] shrink-0">
                          {p.is_identified ? 'Identified' : 'Anon'}
                        </Badge>
                      </div>
                      <div className="text-[10px] text-muted-foreground font-mono truncate">
                        {p.email || p.primary_distinct_id}
                      </div>
                      <div className="flex items-center justify-between text-[10px] text-muted-foreground tabular-nums pt-0.5">
                        <span>{p.event_count} events · {p.session_count} sessions</span>
                        <span>{String(p.last_seen_at || '').slice(11, 19)}</span>
                      </div>
                    </button>
                  )
                })
              )}
            </div>
          </ScrollArea>
        </Card>

        <Card>
          {!activePerson ? (
            <CardContent className="py-16 text-center text-xs text-muted-foreground">
              请从左侧选择一个用户查看详细档案、属性与行为时间线
            </CardContent>
          ) : (
            <>
              <CardHeader className="pb-3 border-b border-border">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <CardTitle className="text-base">{activePerson.name}</CardTitle>
                      <Badge variant={activePerson.is_identified ? 'success' : 'secondary'}>
                        {activePerson.is_identified ? 'Identified' : 'Anonymous'}
                      </Badge>
                    </div>
                    <CardDescription className="font-mono text-[11px]">
                      Person UUID: {activePerson.id}
                    </CardDescription>
                    <div className="flex flex-wrap gap-1 pt-1">
                      {activePerson.distinct_ids.map((did) => (
                        <Badge key={did} variant="outline" className="font-mono text-[10px]">
                          {did}
                        </Badge>
                      ))}
                    </div>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-7 text-xs text-destructive hover:text-destructive"
                    onClick={() => void handleDeletePerson(activePerson.id)}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    删除档案
                  </Button>
                </div>
              </CardHeader>
              <CardContent className="pt-4">
                <Tabs defaultValue="properties">
                  <TabsList>
                    <TabsTrigger value="properties">Properties ({propEntries.length})</TabsTrigger>
                    <TabsTrigger value="events">Events Timeline ({detail?.events.length ?? 0})</TabsTrigger>
                    <TabsTrigger value="replays">Session Replays ({detail?.recordings.length ?? 0})</TabsTrigger>
                  </TabsList>

                  <TabsContent value="properties" className="space-y-3">
                    <form onSubmit={handleAddProperty} className="flex flex-wrap gap-2 items-center rounded-md border border-border bg-stone-50 p-2">
                      <Input
                        value={propKey}
                        onChange={(e) => setPropKey(e.target.value)}
                        placeholder="属性 key，如 lifecycle_stage"
                        className="h-7 text-xs font-mono bg-white flex-1 min-w-[140px]"
                      />
                      <Input
                        value={propVal}
                        onChange={(e) => setPropVal(e.target.value)}
                        placeholder="属性值 value"
                        className="h-7 text-xs bg-white flex-1 min-w-[140px]"
                      />
                      <Button type="submit" size="sm" className="h-7 text-xs">
                        <Plus className="h-3 w-3" />
                        设置属性
                      </Button>
                    </form>

                    <div className="max-h-[380px] overflow-auto">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>Key</TableHead>
                            <TableHead>Value</TableHead>
                            <TableHead className="w-[44px]" />
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {propEntries.length === 0 ? (
                            <TableRow>
                              <TableCell colSpan={3} className="text-center text-muted-foreground py-8">
                                暂无用户属性
                              </TableCell>
                            </TableRow>
                          ) : (
                            propEntries.map(([k, v]) => (
                              <TableRow key={k}>
                                <TableCell className="font-mono text-[11px] font-medium">
                                  {k}
                                  {k.startsWith('$initial_') && (
                                    <Badge variant="outline" className="ml-1.5 text-[9px] py-0 h-4">
                                      set_once
                                    </Badge>
                                  )}
                                </TableCell>
                                <TableCell className="font-mono text-[11px] break-all">
                                  {typeof v === 'object' ? JSON.stringify(v) : String(v)}
                                </TableCell>
                                <TableCell>
                                  <Button
                                    variant="ghost"
                                    size="icon"
                                    className="h-6 w-6 text-muted-foreground hover:text-destructive"
                                    onClick={() => void handleUnsetProperty(k)}
                                    title={`移除属性 ${k}`}
                                  >
                                    <Trash2 className="h-3 w-3" />
                                  </Button>
                                </TableCell>
                              </TableRow>
                            ))
                          )}
                        </TableBody>
                      </Table>
                    </div>
                  </TabsContent>

                  <TabsContent value="events">
                    <div className="max-h-[420px] overflow-auto">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>Event</TableHead>
                            <TableHead>Path</TableHead>
                            <TableHead>Time</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {!detail?.events?.length ? (
                            <TableRow>
                              <TableCell colSpan={3} className="text-center text-muted-foreground py-8">
                                暂无关联事件
                              </TableCell>
                            </TableRow>
                          ) : (
                            detail.events.map((rec) => (
                              <TableRow key={rec.id}>
                                <TableCell className="font-mono text-[11px] font-medium">
                                  {rec.result?.event?.event || rec.rawEvent?.event}
                                </TableCell>
                                <TableCell className="font-mono text-[11px] text-muted-foreground">
                                  {rec.result?.event?.properties?.$pathname || '-'}
                                </TableCell>
                                <TableCell className="font-mono text-[11px] text-muted-foreground tabular-nums">
                                  {String(rec.result?.event?.timestamp || rec.receivedAt || '').slice(11, 19)}
                                </TableCell>
                              </TableRow>
                            ))
                          )}
                        </TableBody>
                      </Table>
                    </div>
                  </TabsContent>

                  <TabsContent value="replays" className="space-y-2">
                    {!detail?.recordings?.length ? (
                      <div className="text-center text-xs text-muted-foreground py-8 border border-dashed rounded-md">
                        此用户暂无关联的 Session Replay 录屏
                      </div>
                    ) : (
                      detail.recordings.map((r) => (
                        <div key={r.session_id} className="rounded-md border border-border p-3 flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="font-mono text-xs font-medium truncate">{r.session_id}</div>
                            <div className="text-[11px] text-muted-foreground tabular-nums">
                              {r.event_count} events · 活跃 {Math.round((r.active_milliseconds || 0) / 1000)}s · 点击 {r.click_count}
                            </div>
                          </div>
                          <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => onNavigate?.('/replay')}>
                            <PlaySquare className="h-3.5 w-3.5" />
                            前往回放
                          </Button>
                        </div>
                      ))
                    )}
                  </TabsContent>
                </Tabs>
              </CardContent>
            </>
          )}
        </Card>
      </div>
    </div>
  )
}
