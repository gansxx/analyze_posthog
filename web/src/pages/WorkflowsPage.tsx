import React, { useCallback, useEffect, useState } from 'react'
import {
  ArrowDown,
  GitBranch,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Save,
  Sparkles,
  Trash2,
} from 'lucide-react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { apiFetch } from '@/lib/auth'
import { cn } from '@/lib/utils'
import type {
  WorkflowAction,
  WorkflowActionType,
  WorkflowRecord,
  WorkflowRunRecord,
  WorkflowStatus,
  WorkflowTemplate,
  WorkflowTriggerType,
} from '@/types/analytics'

const ACTION_TYPE_META: Record<WorkflowActionType, { label: string; badge: string }> = {
  conditional_branch: { label: '条件分支 (conditional_branch)', badge: 'warning' },
  delay: { label: '延迟等待 (delay)', badge: 'secondary' },
  set_person_property: { label: '更新用户属性 (set_person_property)', badge: 'info' },
  http_webhook: { label: '发送 Webhook (http_webhook)', badge: 'default' },
  create_survey_demand: { label: '创建需求单 (create_survey_demand)', badge: 'success' },
  capture_event: { label: '发送衍生事件 (capture_event)', badge: 'info' },
}

interface WorkflowsPageProps {
  onNavigate?: (path: string) => void
}

export function WorkflowsPage({ onNavigate }: WorkflowsPageProps) {
  const [workflows, setWorkflows] = useState<WorkflowRecord[]>([])
  const [templates, setTemplates] = useState<WorkflowTemplate[]>([])
  const [runs, setRuns] = useState<WorkflowRunRecord[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [feedback, setFeedback] = useState<string | null>(null)

  // Editable draft state for selected workflow
  const [draftName, setDraftName] = useState('')
  const [draftDesc, setDraftDesc] = useState('')
  const [draftStatus, setDraftStatus] = useState<WorkflowStatus>('draft')
  const [draftTriggerType, setDraftTriggerType] = useState<WorkflowTriggerType>('event')
  const [draftTriggerEvent, setDraftTriggerEvent] = useState('signup_completed')
  const [draftFilterField, setDraftFilterField] = useState('')
  const [draftFilterOp, setDraftFilterOp] = useState('equals')
  const [draftFilterVal, setDraftFilterVal] = useState('')
  const [draftActions, setDraftActions] = useState<WorkflowAction[]>([])
  const [saving, setSaving] = useState(false)

  // Test runner state
  const [testDistinctId, setTestDistinctId] = useState('seed_user_1')
  const [testPropsJson, setTestPropsJson] = useState('{"plan": "pro", "$pathname": "/pricing"}')
  const [lastTestRun, setLastTestRun] = useState<WorkflowRunRecord | null>(null)
  const [testing, setTesting] = useState(false)

  const syncDraft = (wf: WorkflowRecord | null) => {
    if (!wf) {
      setDraftName('')
      setDraftDesc('')
      setDraftStatus('draft')
      setDraftTriggerType('event')
      setDraftTriggerEvent('signup_completed')
      setDraftFilterField('')
      setDraftFilterOp('equals')
      setDraftFilterVal('')
      setDraftActions([])
      return
    }
    setDraftName(wf.name)
    setDraftDesc(wf.description || '')
    setDraftStatus(wf.status)
    setDraftTriggerType(wf.trigger?.type || 'event')
    setDraftTriggerEvent(wf.trigger?.event_name || 'signup_completed')
    const firstFilter = wf.trigger?.filters?.[0]
    setDraftFilterField(firstFilter?.field || '')
    setDraftFilterOp(firstFilter?.operator || 'equals')
    setDraftFilterVal(firstFilter?.value || '')
    setDraftActions(wf.actions ? JSON.parse(JSON.stringify(wf.actions)) : [])
  }

  const loadAll = useCallback(async () => {
    setLoading(true)
    try {
      const res = await apiFetch('/api/workflows')
      if (!res.ok) return
      const json = await res.json()
      const list: WorkflowRecord[] = json.workflows || []
      setWorkflows(list)
      setTemplates(json.templates || [])
      setRuns(json.runs || [])
      setSelectedId((prev) => {
        const nextId = prev && list.some((w) => w.id === prev) ? prev : list[0]?.id || null
        const target = list.find((w) => w.id === nextId) || null
        syncDraft(target)
        return nextId
      })
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadAll()
  }, [loadAll])

  const selectedWorkflow = workflows.find((w) => w.id === selectedId) || null

  const handleSelectWorkflow = (wf: WorkflowRecord) => {
    setSelectedId(wf.id)
    syncDraft(wf)
    setLastTestRun(null)
    setFeedback(null)
  }

  const handleCreateBlank = async () => {
    const res = await apiFetch('/api/workflows', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '新建自动化流程',
        description: '基于 HogFlow 事件触发的自定义自动化步骤',
        status: 'draft',
        trigger: { type: 'event', event_name: 'signup_completed', filters: [] },
        actions: [
          {
            id: `act_${Date.now()}`,
            type: 'set_person_property',
            name: '写入用户标签',
            config: { properties: { automated: true } },
          },
        ],
      }),
    })
    if (res.ok) {
      const json = await res.json()
      setSelectedId(json.workflow?.id || null)
      setFeedback('已创建空白 Workflow（默认草稿状态）')
      await loadAll()
    }
  }

  const handleCreateFromTemplate = async (tpl: WorkflowTemplate) => {
    const res = await apiFetch('/api/workflows', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        template_id: tpl.template_id,
        status: 'active',
      }),
    })
    if (res.ok) {
      const json = await res.json()
      setSelectedId(json.workflow?.id || null)
      setFeedback(`已从模板创建并启用「${tpl.name}」`)
      await loadAll()
    }
  }

  const handleSave = async () => {
    if (!selectedWorkflow || !draftName.trim()) return
    setSaving(true)
    setFeedback(null)
    try {
      const filters = draftFilterField.trim()
        ? [{ field: draftFilterField.trim(), operator: draftFilterOp, value: draftFilterVal }]
        : []
      const res = await apiFetch(`/api/workflows/${encodeURIComponent(selectedWorkflow.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: draftName.trim(),
          description: draftDesc.trim(),
          status: draftStatus,
          trigger: {
            type: draftTriggerType,
            event_name: draftTriggerEvent.trim() || 'signup_completed',
            filters,
          },
          actions: draftActions,
        }),
      })
      if (res.ok) {
        setFeedback('工作流配置已保存')
        await loadAll()
      }
    } finally {
      setSaving(false)
    }
  }

  const handleToggleStatus = async (wf: WorkflowRecord) => {
    const nextStatus: WorkflowStatus = wf.status === 'active' ? 'draft' : 'active'
    const res = await apiFetch(`/api/workflows/${encodeURIComponent(wf.id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: nextStatus }),
    })
    if (res.ok) await loadAll()
  }

  const handleDelete = async (wfId: string) => {
    const res = await apiFetch(`/api/workflows/${encodeURIComponent(wfId)}`, { method: 'DELETE' })
    if (res.ok) {
      setSelectedId(null)
      setLastTestRun(null)
      await loadAll()
    }
  }

  const handleRunTest = async () => {
    if (!selectedWorkflow) return
    setTesting(true)
    setFeedback(null)
    try {
      let parsedProps = {}
      try {
        parsedProps = JSON.parse(testPropsJson || '{}')
      } catch {
        setFeedback('测试属性 JSON 格式无效')
        setTesting(false)
        return
      }
      const res = await apiFetch(`/api/workflows/${encodeURIComponent(selectedWorkflow.id)}/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sample_event: {
            event: draftTriggerEvent,
            distinct_id: testDistinctId.trim() || 'test_user_1',
            properties: parsedProps,
          },
        }),
      })
      if (res.ok) {
        const json = await res.json()
        setLastTestRun(json.run as WorkflowRunRecord)
        await loadAll()
      }
    } finally {
      setTesting(false)
    }
  }

  const addAction = (type: WorkflowActionType) => {
    const id = `act_${Date.now().toString(36)}`
    const defaultConfigs: Record<WorkflowActionType, Record<string, any>> = {
      conditional_branch: { field: 'plan', operator: 'equals', value: 'pro' },
      delay: { duration_seconds: 5 },
      set_person_property: { properties: { lifecycle_stage: 'engaged' } },
      http_webhook: { url: 'https://hooks.example.com/notify', method: 'POST', dry_run: true },
      create_survey_demand: { title: '自动捕获：{{event.event}}', priority: 'medium', tags: ['auto-workflow'] },
      capture_event: { event_name: 'workflow_triggered', properties: {} },
    }
    setDraftActions((prev) => [
      ...prev,
      {
        id,
        type,
        name: ACTION_TYPE_META[type].label.split(' ')[0],
        config: defaultConfigs[type],
      },
    ])
  }

  const updateActionConfig = (id: string, key: string, value: any) => {
    setDraftActions((prev) =>
      prev.map((a) => (a.id === id ? { ...a, config: { ...a.config, [key]: value } } : a))
    )
  }

  const statusBadge = (status: string) => {
    if (status === 'active' || status === 'succeeded' || status === 'ok') return <Badge variant="success">{status}</Badge>
    if (status === 'filtered') return <Badge variant="warning">{status}</Badge>
    if (status === 'failed' || status === 'error') return <Badge variant="destructive">{status}</Badge>
    return <Badge variant="secondary">{status}</Badge>
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-lg font-bold tracking-tight">Workflows</h1>
          <p className="text-xs text-muted-foreground">
            对齐 PostHog Automate / HogFlow：事件触发条件 → 多步可视化动作编排 → 模板一键创建 → 实测执行日志（按项目严格隔离）
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button size="sm" className="h-8 text-xs" onClick={() => void handleCreateBlank()}>
            <Plus className="h-3.5 w-3.5" />
            新建 Workflow
          </Button>
          <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => void loadAll()} disabled={loading}>
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            刷新
          </Button>
        </div>
      </div>

      {feedback && (
        <Alert className="py-2 bg-blue-50/70 border-primary/30">
          <AlertDescription className="text-xs">{feedback}</AlertDescription>
        </Alert>
      )}

      <Tabs defaultValue="builder">
        <TabsList>
          <TabsTrigger value="builder">流程编排 ({workflows.length})</TabsTrigger>
          <TabsTrigger value="templates">模板库 ({templates.length})</TabsTrigger>
          <TabsTrigger value="runs">运行日志 ({runs.length})</TabsTrigger>
        </TabsList>

        {/* Builder */}
        <TabsContent value="builder">
          <div className="grid grid-cols-1 xl:grid-cols-[310px_1fr] gap-4 items-start">
            <Card>
              <CardHeader className="p-3 pb-2 border-b border-border">
                <CardTitle className="text-xs">当前项目 Workflows</CardTitle>
              </CardHeader>
              <div className="p-2 space-y-1.5">
                {workflows.length === 0 ? (
                  <div className="text-center text-xs text-muted-foreground py-8 space-y-2">
                    <div>暂无自动化流程</div>
                    <div className="text-[10px]">可点击上方「新建 Workflow」或从「模板库」一键创建</div>
                  </div>
                ) : (
                  workflows.map((wf) => (
                    <div
                      key={wf.id}
                      onClick={() => handleSelectWorkflow(wf)}
                      className={cn(
                        'rounded-md border p-2.5 cursor-pointer transition-colors space-y-1',
                        selectedId === wf.id ? 'bg-blue-50/70 border-primary/50' : 'bg-card border-border hover:bg-muted/40'
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold truncate">{wf.name}</span>
                        {statusBadge(wf.status)}
                      </div>
                      <div className="font-mono text-[10px] text-muted-foreground truncate">
                        on: {wf.trigger.event_name} · {wf.actions.length} steps
                      </div>
                      <div className="flex items-center justify-between text-[10px] text-muted-foreground tabular-nums pt-0.5">
                        <span>{wf.stats.total_runs} runs ({wf.stats.succeeded_runs} ok)</span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            void handleToggleStatus(wf)
                          }}
                          className="inline-flex items-center gap-0.5 text-primary hover:underline"
                        >
                          {wf.status === 'active' ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
                          {wf.status === 'active' ? '暂停' : '启用'}
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </Card>

            <div className="space-y-4">
              {!selectedWorkflow ? (
                <Card>
                  <CardContent className="py-12 text-center text-xs text-muted-foreground">
                    请选择或创建一个 Workflow 以编辑触发器与动作步骤
                  </CardContent>
                </Card>
              ) : (
                <>
                  <Card>
                    <CardHeader className="pb-3 border-b border-border">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex-1 min-w-[200px] space-y-1">
                          <Input value={draftName} onChange={(e) => setDraftName(e.target.value)} className="h-8 text-sm font-semibold" />
                          <Input value={draftDesc} onChange={(e) => setDraftDesc(e.target.value)} placeholder="工作流描述..." className="h-7 text-xs" />
                        </div>
                        <div className="flex items-center gap-2">
                          <Select value={draftStatus} onValueChange={(v) => setDraftStatus(v as WorkflowStatus)}>
                            <SelectTrigger className="w-[110px] h-8 text-xs">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="active">active</SelectItem>
                              <SelectItem value="draft">draft</SelectItem>
                              <SelectItem value="archived">archived</SelectItem>
                            </SelectContent>
                          </Select>
                          <Button size="sm" className="h-8 text-xs" onClick={() => void handleSave()} disabled={saving}>
                            <Save className="h-3.5 w-3.5" />
                            保存
                          </Button>
                          <Button
                            variant="outline"
                            size="icon"
                            className="h-8 w-8 text-destructive"
                            onClick={() => void handleDelete(selectedWorkflow.id)}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      </div>
                    </CardHeader>

                    <CardContent className="pt-4 space-y-3">
                      {/* Trigger Node */}
                      <div className="rounded-lg border-2 border-primary/40 bg-blue-50/30 p-3 space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-primary">
                            <GitBranch className="h-3.5 w-3.5" />
                            1. Trigger 触发器
                          </span>
                          <Badge variant="info">HogFlow Entry</Badge>
                        </div>
                        <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                          <Select value={draftTriggerType} onValueChange={(v) => setDraftTriggerType(v as WorkflowTriggerType)}>
                            <SelectTrigger className="h-7 text-xs bg-white">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="event">event (事件触发)</SelectItem>
                              <SelectItem value="survey_response">survey_response (问卷提交)</SelectItem>
                              <SelectItem value="manual">manual (手动触发)</SelectItem>
                            </SelectContent>
                          </Select>
                          <Input
                            value={draftTriggerEvent}
                            onChange={(e) => setDraftTriggerEvent(e.target.value)}
                            placeholder="事件名，如 signup_completed / $rageclick"
                            className="h-7 text-xs font-mono bg-white md:col-span-2"
                          />
                        </div>
                        <div className="grid grid-cols-1 md:grid-cols-3 gap-2 pt-1">
                          <Input value={draftFilterField} onChange={(e) => setDraftFilterField(e.target.value)} placeholder="可选过滤字段 (如 plan / $pathname)" className="h-7 text-xs font-mono bg-white" />
                          <Select value={draftFilterOp} onValueChange={setDraftFilterOp}>
                            <SelectTrigger className="h-7 text-xs bg-white">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="equals">equals</SelectItem>
                              <SelectItem value="not_equals">not_equals</SelectItem>
                              <SelectItem value="contains">contains</SelectItem>
                              <SelectItem value="exists">exists</SelectItem>
                            </SelectContent>
                          </Select>
                          <Input value={draftFilterVal} onChange={(e) => setDraftFilterVal(e.target.value)} placeholder="匹配值 (如 pro / /pricing)" className="h-7 text-xs bg-white" />
                        </div>
                      </div>

                      {/* Action Nodes */}
                      {draftActions.map((act, idx) => (
                        <React.Fragment key={act.id}>
                          <div className="flex justify-center">
                            <ArrowDown className="h-4 w-4 text-muted-foreground" />
                          </div>
                          <div className="rounded-lg border border-border bg-white p-3 space-y-2 shadow-[0_1px_2px_rgba(29,31,39,0.03)]">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2">
                                <Badge variant="outline" className="font-mono text-[10px]">Step {idx + 2}</Badge>
                                <Input
                                  value={act.name}
                                  onChange={(e) =>
                                    setDraftActions((prev) =>
                                      prev.map((a) => (a.id === act.id ? { ...a, name: e.target.value } : a))
                                    )
                                  }
                                  className="h-7 text-xs font-semibold w-[210px]"
                                />
                                <Badge variant="secondary" className="text-[10px]">{act.type}</Badge>
                              </div>
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-6 w-6 text-muted-foreground hover:text-destructive"
                                onClick={() => setDraftActions((prev) => prev.filter((a) => a.id !== act.id))}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </Button>
                            </div>

                            {act.type === 'set_person_property' && (
                              <Input
                                value={JSON.stringify(act.config.properties || {})}
                                onChange={(e) => {
                                  try {
                                    updateActionConfig(act.id, 'properties', JSON.parse(e.target.value))
                                  } catch {
                                    // ignore incomplete JSON while typing
                                  }
                                }}
                                placeholder='{"lifecycle_stage": "pro_activated"}'
                                className="h-7 text-xs font-mono"
                              />
                            )}
                            {act.type === 'delay' && (
                              <div className="flex items-center gap-2">
                                <Label className="text-[11px]">延迟秒数</Label>
                                <Input
                                  type="number"
                                  value={String(act.config.duration_seconds ?? 5)}
                                  onChange={(e) => updateActionConfig(act.id, 'duration_seconds', Number(e.target.value) || 0)}
                                  className="h-7 w-[110px] text-xs"
                                />
                              </div>
                            )}
                            {act.type === 'http_webhook' && (
                              <div className="grid grid-cols-1 md:grid-cols-[1fr_110px_110px] gap-2">
                                <Input
                                  value={String(act.config.url || '')}
                                  onChange={(e) => updateActionConfig(act.id, 'url', e.target.value)}
                                  placeholder="https://hooks.example.com/..."
                                  className="h-7 text-xs font-mono"
                                />
                                <Select
                                  value={String(act.config.method || 'POST')}
                                  onValueChange={(v) => updateActionConfig(act.id, 'method', v)}
                                >
                                  <SelectTrigger className="h-7 text-xs"><SelectValue /></SelectTrigger>
                                  <SelectContent>
                                    <SelectItem value="POST">POST</SelectItem>
                                    <SelectItem value="PUT">PUT</SelectItem>
                                    <SelectItem value="GET">GET</SelectItem>
                                  </SelectContent>
                                </Select>
                                <Button
                                  type="button"
                                  variant={act.config.dry_run !== false ? 'secondary' : 'outline'}
                                  size="sm"
                                  className="h-7 text-[11px]"
                                  onClick={() => updateActionConfig(act.id, 'dry_run', act.config.dry_run === false)}
                                >
                                  {act.config.dry_run !== false ? 'Dry Run' : 'Live 发送'}
                                </Button>
                              </div>
                            )}
                            {act.type === 'create_survey_demand' && (
                              <div className="grid grid-cols-1 md:grid-cols-[1fr_120px] gap-2">
                                <Input
                                  value={String(act.config.title || '')}
                                  onChange={(e) => updateActionConfig(act.id, 'title', e.target.value)}
                                  placeholder="需求单标题（支持 {{event.properties.$pathname}}）"
                                  className="h-7 text-xs"
                                />
                                <Select
                                  value={String(act.config.priority || 'medium')}
                                  onValueChange={(v) => updateActionConfig(act.id, 'priority', v)}
                                >
                                  <SelectTrigger className="h-7 text-xs"><SelectValue /></SelectTrigger>
                                  <SelectContent>
                                    <SelectItem value="low">low</SelectItem>
                                    <SelectItem value="medium">medium</SelectItem>
                                    <SelectItem value="high">high</SelectItem>
                                    <SelectItem value="critical">critical</SelectItem>
                                  </SelectContent>
                                </Select>
                              </div>
                            )}
                            {act.type === 'capture_event' && (
                              <Input
                                value={String(act.config.event_name || '')}
                                onChange={(e) => updateActionConfig(act.id, 'event_name', e.target.value)}
                                placeholder="衍生事件名，如 workflow_onboarding_completed"
                                className="h-7 text-xs font-mono"
                              />
                            )}
                            {act.type === 'conditional_branch' && (
                              <div className="grid grid-cols-3 gap-2">
                                <Input
                                  value={String(act.config.field || '')}
                                  onChange={(e) => updateActionConfig(act.id, 'field', e.target.value)}
                                  placeholder="field"
                                  className="h-7 text-xs font-mono"
                                />
                                <Select
                                  value={String(act.config.operator || 'equals')}
                                  onValueChange={(v) => updateActionConfig(act.id, 'operator', v)}
                                >
                                  <SelectTrigger className="h-7 text-xs"><SelectValue /></SelectTrigger>
                                  <SelectContent>
                                    <SelectItem value="equals">equals</SelectItem>
                                    <SelectItem value="contains">contains</SelectItem>
                                    <SelectItem value="exists">exists</SelectItem>
                                  </SelectContent>
                                </Select>
                                <Input
                                  value={String(act.config.value || '')}
                                  onChange={(e) => updateActionConfig(act.id, 'value', e.target.value)}
                                  placeholder="value"
                                  className="h-7 text-xs"
                                />
                              </div>
                            )}
                          </div>
                        </React.Fragment>
                      ))}

                      {/* Add Action Bar */}
                      <div className="pt-2 flex flex-wrap gap-1.5 border-t border-dashed border-border">
                        <span className="text-[11px] text-muted-foreground self-center mr-1">添加动作：</span>
                        {(Object.keys(ACTION_TYPE_META) as WorkflowActionType[]).map((type) => (
                          <Button key={type} type="button" variant="outline" size="sm" className="h-7 text-[11px]" onClick={() => addAction(type)}>
                            <Plus className="h-3 w-3" />
                            {ACTION_TYPE_META[type].label.split(' ')[0]}
                          </Button>
                        ))}
                      </div>
                    </CardContent>
                  </Card>

                  {/* Test runner */}
                  <Card>
                    <CardHeader className="pb-2">
                      <CardTitle className="text-xs">一键测试运行 (Test Workflow)</CardTitle>
                      <CardDescription>使用模拟事件验证过滤条件与每一步执行轨迹（草稿状态也可测试）</CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-3">
                      <div className="grid grid-cols-1 md:grid-cols-[180px_1fr_auto] gap-2">
                        <Input value={testDistinctId} onChange={(e) => setTestDistinctId(e.target.value)} placeholder="distinct_id" className="h-8 text-xs font-mono" />
                        <Input value={testPropsJson} onChange={(e) => setTestPropsJson(e.target.value)} placeholder='{"plan":"pro"}' className="h-8 text-xs font-mono" />
                        <Button size="sm" className="h-8 text-xs" onClick={() => void handleRunTest()} disabled={testing}>
                          <Play className="h-3.5 w-3.5" />
                          运行测试
                        </Button>
                      </div>
                      {lastTestRun && (
                        <div className="rounded-md border border-border bg-[#f9f9f6] p-3 space-y-2">
                          <div className="flex items-center justify-between text-xs">
                            <span className="font-mono font-semibold">Run {lastTestRun.id}</span>
                            {statusBadge(lastTestRun.status)}
                          </div>
                          <div className="space-y-1">
                            {lastTestRun.steps.map((s) => (
                              <div key={s.step_id} className="flex items-start justify-between gap-2 text-[11px] border-t border-border/60 pt-1">
                                <div className="min-w-0">
                                  <span className="font-medium">{s.name}</span>
                                  <span className="text-muted-foreground ml-1.5 break-all">{s.detail}</span>
                                </div>
                                {statusBadge(s.status)}
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </CardContent>
                  </Card>
                </>
              )}
            </div>
          </div>
        </TabsContent>

        {/* Templates */}
        <TabsContent value="templates">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {templates.map((tpl) => (
              <Card key={tpl.template_id} className="flex flex-col">
                <CardHeader>
                  <div className="flex items-center justify-between gap-2">
                    <Badge variant="outline">{tpl.category}</Badge>
                    <Sparkles className="h-4 w-4 text-primary" />
                  </div>
                  <CardTitle className="text-sm pt-1">{tpl.name}</CardTitle>
                  <CardDescription>{tpl.description}</CardDescription>
                </CardHeader>
                <CardContent className="mt-auto space-y-3">
                  <div className="rounded-md bg-stone-50 border border-border p-2 text-[11px] font-mono space-y-1">
                    <div>Trigger: {tpl.trigger.event_name}</div>
                    <div>Steps: {tpl.actions.map((a) => a.type).join(' → ')}</div>
                  </div>
                  <Button size="sm" className="w-full h-8 text-xs" onClick={() => void handleCreateFromTemplate(tpl)}>
                    使用此模板并启用
                  </Button>
                </CardContent>
              </Card>
            ))}
          </div>
        </TabsContent>

        {/* Runs */}
        <TabsContent value="runs">
          <Card>
            <CardHeader>
              <div className="flex items-center justify-between">
                <div>
                  <CardTitle className="text-sm">执行历史日志 (Workflow Runs)</CardTitle>
                  <CardDescription>仅显示当前项目下的实时触发与测试运行记录</CardDescription>
                </div>
                {onNavigate && (
                  <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => onNavigate('/surveys')}>
                    查看 Surveys 需求库
                  </Button>
                )}
              </div>
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Workflow</TableHead>
                    <TableHead>Trigger</TableHead>
                    <TableHead>Person</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Steps</TableHead>
                    <TableHead className="text-right">Time</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {runs.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={6} className="text-center text-muted-foreground py-8">
                        暂无运行记录
                      </TableCell>
                    </TableRow>
                  ) : (
                    runs.map((r) => (
                      <TableRow key={r.id}>
                        <TableCell className="text-xs font-medium">
                          {r.workflow_name}
                          {r.is_test && <Badge variant="outline" className="ml-1.5 text-[9px]">test</Badge>}
                        </TableCell>
                        <TableCell className="font-mono text-[11px]">{r.trigger_event}</TableCell>
                        <TableCell className="font-mono text-[11px]">{r.distinct_id}</TableCell>
                        <TableCell>{statusBadge(r.status)}</TableCell>
                        <TableCell className="text-[11px] text-muted-foreground">
                          {r.steps.map((s) => `${s.type}:${s.status}`).join(', ')}
                        </TableCell>
                        <TableCell className="text-right font-mono text-[11px] text-muted-foreground tabular-nums">
                          {String(r.finished_at || '').slice(11, 19)}
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  )
}
