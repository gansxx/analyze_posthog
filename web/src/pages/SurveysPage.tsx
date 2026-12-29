import React, { useCallback, useEffect, useState } from 'react'
import {
  Bot,
  ClipboardList,
  Copy,
  Check,
  ExternalLink,
  GitPullRequest,
  Plus,
  RefreshCw,
  Server,
  Trash2,
  Wrench,
} from 'lucide-react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { apiFetch } from '@/lib/auth'
import type { DemandRecord, DemandStatus, SurveyAppSummary, SurveyRecord } from '@/types/analytics'

const STATUS_BADGE: Record<DemandStatus, { label: string; variant: 'default' | 'secondary' | 'info' | 'warning' | 'success' | 'destructive' }> = {
  pending: { label: '待消费 (pending)', variant: 'warning' },
  claimed: { label: '已认领 (claimed)', variant: 'info' },
  in_progress: { label: '开发中 (in_progress)', variant: 'info' },
  pr_opened: { label: '已提 PR (pr_opened)', variant: 'default' },
  completed: { label: '已完成 (completed)', variant: 'success' },
  rejected: { label: '已拒绝 (rejected)', variant: 'destructive' },
  failed: { label: '失败 (failed)', variant: 'destructive' },
}

interface SurveysPageProps {
  onNavigate: (path: string) => void
}

export function SurveysPage({ onNavigate }: SurveysPageProps) {
  const [apps, setApps] = useState<SurveyAppSummary[]>([])
  const [surveys, setSurveys] = useState<SurveyRecord[]>([])
  const [demands, setDemands] = useState<DemandRecord[]>([])
  const [appFilter, setAppFilter] = useState('ALL')
  const [statusFilter, setStatusFilter] = useState('all')
  const [loading, setLoading] = useState(false)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const [feedback, setFeedback] = useState<string | null>(null)

  // New survey form state
  const [newName, setNewName] = useState('')
  const [newAppId, setNewAppId] = useState('')
  const [newRepo, setNewRepo] = useState('')
  const [newBranch, setNewBranch] = useState('main')
  const [newDesc, setNewDesc] = useState('')
  const [creating, setCreating] = useState(false)

  const loadAll = useCallback(async () => {
    setLoading(true)
    try {
      const qs = new URLSearchParams()
      if (appFilter !== 'ALL') qs.set('app_id', appFilter)
      if (statusFilter !== 'all') qs.set('status', statusFilter)

      const [surveyRes, demandRes] = await Promise.all([
        apiFetch('/api/surveys'),
        apiFetch(`/api/surveys/demands?${qs.toString()}`),
      ])
      if (surveyRes.ok) {
        const sData = await surveyRes.json()
        setSurveys(sData.surveys || [])
        setApps(sData.apps || [])
      }
      if (demandRes.ok) {
        const dData = await demandRes.json()
        setDemands(dData.demands || [])
      }
    } finally {
      setLoading(false)
    }
  }, [appFilter, statusFilter])

  useEffect(() => {
    void loadAll()
  }, [loadAll])

  const handleCopy = (key: string, text: string) => {
    void navigator.clipboard?.writeText(text)
    setCopiedKey(key)
    setTimeout(() => setCopiedKey(null), 1600)
  }

  const handleCreateSurvey = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!newName.trim() || !newAppId.trim() || !newRepo.trim()) return
    setCreating(true)
    setFeedback(null)
    try {
      const res = await apiFetch('/api/surveys', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: newName.trim(),
          app_id: newAppId.trim(),
          github_repo: newRepo.trim(),
          default_branch: newBranch.trim() || 'main',
          description: newDesc.trim(),
          type: 'popover',
          status: 'active',
          questions: [
            { id: 'q_title', type: 'open', question: '您希望新增或改进的功能是什么？（简要标题）', required: true },
            {
              id: 'q_priority',
              type: 'single_choice',
              question: '优先级',
              choices: ['low', 'medium', 'high', 'critical'],
            },
            { id: 'q_detail', type: 'open', question: '详细场景与验收标准', required: false },
          ],
        }),
      })
      const data = await res.json()
      if (!res.ok) {
        setFeedback(`创建失败: ${data.error || res.status}`)
        return
      }
      setNewName('')
      setNewAppId('')
      setNewRepo('')
      setNewDesc('')
      setFeedback(`已创建问卷「${data.survey.name}」并绑定 ${data.survey.app_id} → ${data.survey.github_repo}`)
      await loadAll()
    } finally {
      setCreating(false)
    }
  }

  const handleDeleteSurvey = async (id: string) => {
    const res = await apiFetch(`/api/surveys/${encodeURIComponent(id)}`, { method: 'DELETE' })
    if (res.ok) {
      setFeedback(`已删除问卷 ${id}`)
      await loadAll()
    }
  }

  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://posthog-web-analytics-154630058653.us-central1.run.app'
  const mcpUrl = `${origin}/mcp/surveys`
  const hubMcpUrl = `${origin}/mcp`
  const projectsMcpUrl = `${origin}/mcp/projects`

  const httpConfigSnippet = JSON.stringify(
    {
      mcpServers: {
        'posthog-survey-demands': {
          url: mcpUrl,
          headers: { 'X-API-Key': '<YOUR_MCP_OR_INGEST_API_KEY>' },
        },
        'posthog-platform': {
          url: hubMcpUrl,
          headers: { 'X-API-Key': '<YOUR_MCP_OR_INGEST_API_KEY>' },
        },
      },
    },
    null,
    2
  )

  const stdioConfigSnippet = JSON.stringify(
    {
      mcpServers: {
        'posthog-survey-demands-stdio': {
          command: 'node',
          args: ['mcp/posthog-mcp-server.js', '--route=surveys'],
          env: {
            POSTHOG_BASE_URL: origin,
            POSTHOG_API_KEY: '<YOUR_MCP_OR_INGEST_API_KEY>',
          },
        },
      },
    },
    null,
    2
  )

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-lg font-bold tracking-tight">Surveys &amp; Demand Repository</h1>
          <p className="text-xs text-muted-foreground">
            按 app_id 绑定 GitHub 仓库的被动式需求仓库 · 外部 Agent 通过 MCP 自主拉取、认领、提 PR 并回写完成状态
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => onNavigate('/testing')} className="h-8 text-xs">
            <Wrench className="h-3.5 w-3.5" />
            打开测试 Demo
          </Button>
          <Button variant="outline" size="sm" onClick={() => void loadAll()} disabled={loading} className="h-8 text-xs">
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            刷新
          </Button>
        </div>
      </div>

      {/* App Overview KPI Cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Card>
          <CardHeader className="p-3.5 pb-1">
            <CardDescription className="text-[11px]">绑定应用数 (app_id)</CardDescription>
          </CardHeader>
          <CardContent className="p-3.5 pt-0 text-2xl font-bold tabular-nums">{apps.length}</CardContent>
        </Card>
        <Card>
          <CardHeader className="p-3.5 pb-1">
            <CardDescription className="text-[11px]">待消费需求 (pending)</CardDescription>
          </CardHeader>
          <CardContent className="p-3.5 pt-0 text-2xl font-bold tabular-nums text-amber-700">
            {apps.reduce((acc, a) => acc + a.pending_demands, 0)}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="p-3.5 pb-1">
            <CardDescription className="text-[11px]">消费中 / 已提 PR</CardDescription>
          </CardHeader>
          <CardContent className="p-3.5 pt-0 text-2xl font-bold tabular-nums text-primary">
            {apps.reduce((acc, a) => acc + a.claimed_demands + a.in_progress_demands + a.pr_opened_demands, 0)}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="p-3.5 pb-1">
            <CardDescription className="text-[11px]">已完成 (completed)</CardDescription>
          </CardHeader>
          <CardContent className="p-3.5 pt-0 text-2xl font-bold tabular-nums text-emerald-700">
            {apps.reduce((acc, a) => acc + a.completed_demands, 0)}
          </CardContent>
        </Card>
      </div>

      {feedback && (
        <Alert variant="info">
          <AlertDescription>{feedback}</AlertDescription>
        </Alert>
      )}

      <Tabs defaultValue="demands" className="w-full">
        <TabsList>
          <TabsTrigger value="demands">
            <ClipboardList className="h-3.5 w-3.5" />
            需求仓库 ({demands.length})
          </TabsTrigger>
          <TabsTrigger value="surveys">
            <Plus className="h-3.5 w-3.5" />
            问卷与仓库绑定 ({surveys.length})
          </TabsTrigger>
          <TabsTrigger value="mcp">
            <Server className="h-3.5 w-3.5" />
            MCP 接入配置
          </TabsTrigger>
        </TabsList>

        {/* Tab 1: Passive Demand Repository */}
        <TabsContent value="demands" className="space-y-3">
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card p-2.5">
            <div className="flex items-center gap-1.5">
              <span className="text-[11px] text-muted-foreground">应用 ID</span>
              <Select value={appFilter} onValueChange={setAppFilter}>
                <SelectTrigger className="w-[170px] h-7 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ALL">全部应用</SelectItem>
                  {apps.map((a) => (
                    <SelectItem key={a.app_id} value={a.app_id}>
                      {a.app_id}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="flex items-center gap-1.5">
              <span className="text-[11px] text-muted-foreground">状态</span>
              <Select value={statusFilter} onValueChange={setStatusFilter}>
                <SelectTrigger className="w-[170px] h-7 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">全部状态</SelectItem>
                  <SelectItem value="pending">pending (待消费)</SelectItem>
                  <SelectItem value="claimed">claimed (已认领)</SelectItem>
                  <SelectItem value="in_progress">in_progress (开发中)</SelectItem>
                  <SelectItem value="pr_opened">pr_opened (已提 PR)</SelectItem>
                  <SelectItem value="completed">completed (已完成)</SelectItem>
                  <SelectItem value="rejected">rejected (已拒绝)</SelectItem>
                  <SelectItem value="failed">failed (失败)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <Badge variant="outline" className="ml-auto text-[10px]">
              被动拉取模式（无 Webhook 主动推送）
            </Badge>
          </div>

          {demands.length === 0 ? (
            <Card className="border-dashed">
              <CardContent className="py-10 text-center text-xs text-muted-foreground space-y-2">
                <div>当前筛选条件下暂无需求记录。</div>
                <Button size="sm" variant="outline" onClick={() => onNavigate('/testing')}>
                  前往「测试与杂项 → Survey &amp; MCP 测试 Demo」体验弹窗提交
                </Button>
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-3">
              {demands.map((d) => {
                const badge = STATUS_BADGE[d.status] || { label: d.status, variant: 'secondary' as const }
                return (
                  <Card key={d.id}>
                    <CardHeader className="p-4 pb-2">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="space-y-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-[11px] text-muted-foreground">{d.id}</span>
                            <Badge variant={badge.variant}>{badge.label}</Badge>
                            <Badge variant="outline" className="text-[10px]">
                              priority: {d.priority}
                            </Badge>
                            <Badge variant="secondary" className="font-mono text-[10px]">
                              app: {d.app_id}
                            </Badge>
                            <a
                              href={`https://github.com/${d.github_repo}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-[11px] font-mono text-primary hover:underline"
                            >
                              {d.github_repo}
                              <ExternalLink className="h-3 w-3" />
                            </a>
                          </div>
                          <CardTitle className="text-sm">{d.title}</CardTitle>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                          {d.consumer_agent_id ? (
                            <Badge variant="info" className="gap-1 font-mono text-[10px]">
                              <Bot className="h-3 w-3" />
                              {d.consumer_agent_id}
                            </Badge>
                          ) : (
                            <Badge variant="unimplemented" className="text-[10px]">
                              未认领
                            </Badge>
                          )}
                          {d.pr_url && (
                            <a
                              href={d.pr_url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50 px-2 py-0.5 text-[11px] font-medium text-primary hover:bg-blue-100"
                            >
                              <GitPullRequest className="h-3 w-3" />
                              PR {d.pr_number ? `#${d.pr_number}` : ''}
                            </a>
                          )}
                        </div>
                      </div>
                    </CardHeader>
                    <CardContent className="p-4 pt-1 space-y-2">
                      {d.summary && (
                        <pre className="text-xs text-muted-foreground whitespace-pre-wrap font-sans bg-muted/35 border border-border/70 rounded-md p-2.5">
                          {d.summary}
                        </pre>
                      )}
                      {d.resolution_note && (
                        <div className="text-[11px] text-emerald-800 bg-emerald-50 border border-emerald-200 rounded px-2.5 py-1.5">
                          <strong>处理备注：</strong>
                          {d.resolution_note}
                        </div>
                      )}
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[10px] text-muted-foreground font-mono">
                        <span>提交者: {d.distinct_id}</span>
                        {d.branch_name && <span>分支: {d.branch_name}</span>}
                        {d.lease_expires_at && d.status !== 'completed' && (
                          <span>租约至: {new Date(d.lease_expires_at).toLocaleString()}</span>
                        )}
                        <span>更新: {new Date(d.updated_at).toLocaleString()}</span>
                      </div>
                      {d.status_history?.length > 0 && (
                        <details className="pt-1">
                          <summary className="text-[11px] text-muted-foreground cursor-pointer select-none hover:text-foreground">
                            查看状态审计记录 ({d.status_history.length})
                          </summary>
                          <div className="mt-2 space-y-1 pl-2 border-l-2 border-border">
                            {d.status_history.map((h, i) => (
                              <div key={i} className="text-[11px] text-muted-foreground flex flex-wrap gap-2">
                                <span className="font-mono text-foreground">{h.status}</span>
                                {h.agent_id && <span className="font-mono">({h.agent_id})</span>}
                                <span>{h.note}</span>
                                <span className="ml-auto font-mono text-[10px]">{h.at.slice(0, 19).replace('T', ' ')}</span>
                              </div>
                            ))}
                          </div>
                        </details>
                      )}
                    </CardContent>
                  </Card>
                )
              })}
            </div>
          )}
        </TabsContent>

        {/* Tab 2: Survey Definitions */}
        <TabsContent value="surveys" className="grid grid-cols-1 lg:grid-cols-[1fr_360px] gap-4 items-start">
          <div className="space-y-3">
            {surveys.map((s) => (
              <Card key={s.id}>
                <CardHeader className="p-4 pb-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge variant={s.status === 'active' ? 'success' : 'secondary'}>{s.status}</Badge>
                        <Badge variant="outline" className="text-[10px]">
                          {s.type}
                        </Badge>
                        <Badge variant="info" className="font-mono text-[10px]">
                          app_id: {s.app_id}
                        </Badge>
                        <span className="font-mono text-[11px] text-primary">
                          → {s.github_repo} ({s.default_branch})
                        </span>
                      </div>
                      <CardTitle className="text-sm">{s.name}</CardTitle>
                      {s.description && <CardDescription>{s.description}</CardDescription>}
                    </div>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 text-muted-foreground hover:text-destructive shrink-0"
                      onClick={() => void handleDeleteSurvey(s.id)}
                      title="删除问卷"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </CardHeader>
                <CardContent className="p-4 pt-2 space-y-2">
                  <div className="text-[11px] font-mono text-muted-foreground">survey_id: {s.id}</div>
                  <div className="space-y-1">
                    {s.questions.map((q, idx) => (
                      <div key={q.id} className="text-xs rounded border border-border/70 bg-muted/30 px-2.5 py-1.5 flex items-center justify-between gap-2">
                        <span>
                          <strong className="mr-1.5">Q{idx + 1}.</strong>
                          {q.question}
                        </span>
                        <Badge variant="secondary" className="text-[10px] font-mono shrink-0">
                          {q.type}
                        </Badge>
                      </div>
                    ))}
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>

          <Card>
            <CardHeader>
              <CardTitle className="text-sm">新建 Survey 并绑定仓库</CardTitle>
              <CardDescription>每个应用 ID 对应一个目标 GitHub 仓库</CardDescription>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleCreateSurvey} className="space-y-3">
                <div className="space-y-1">
                  <Label>问卷名称</Label>
                  <Input
                    placeholder="例如：FolioStream 产品需求收集"
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    required
                  />
                </div>
                <div className="space-y-1">
                  <Label>应用 ID (app_id)</Label>
                  <Input
                    placeholder="例如：foliostream"
                    value={newAppId}
                    onChange={(e) => setNewAppId(e.target.value)}
                    required
                  />
                </div>
                <div className="space-y-1">
                  <Label>目标 GitHub 仓库 (owner/repo)</Label>
                  <Input
                    placeholder="例如：gansxx/refer"
                    value={newRepo}
                    onChange={(e) => setNewRepo(e.target.value)}
                    required
                  />
                </div>
                <div className="space-y-1">
                  <Label>默认分支</Label>
                  <Input value={newBranch} onChange={(e) => setNewBranch(e.target.value)} />
                </div>
                <div className="space-y-1">
                  <Label>备注描述</Label>
                  <Input
                    placeholder="可选说明"
                    value={newDesc}
                    onChange={(e) => setNewDesc(e.target.value)}
                  />
                </div>
                <Button type="submit" size="sm" className="w-full" disabled={creating}>
                  <Plus className="h-3.5 w-3.5" />
                  {creating ? '创建中...' : '创建并启用问卷'}
                </Button>
              </form>
            </CardContent>
          </Card>
        </TabsContent>

        {/* Tab 3: MCP Config */}
        <TabsContent value="mcp" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>被动式 MCP 接入配置（Streamable HTTP &amp; Stdio）</CardTitle>
              <CardDescription>
                外部 Agent 自主决定何时轮询需求队列，无需主动推送 Webhook；认领时必须传入唯一 agent_id。
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold">方式一：远程 Streamable HTTP</span>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-6 text-[11px]"
                      onClick={() => handleCopy('http', httpConfigSnippet)}
                    >
                      {copiedKey === 'http' ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                      复制
                    </Button>
                  </div>
                  <pre className="rounded-md border border-border bg-[#f9f9f6] p-3 text-[11px] font-mono overflow-auto">
                    {httpConfigSnippet}
                  </pre>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold">方式二：本地 Stdio Bridge</span>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-6 text-[11px]"
                      onClick={() => handleCopy('stdio', stdioConfigSnippet)}
                    >
                      {copiedKey === 'stdio' ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                      复制
                    </Button>
                  </div>
                  <pre className="rounded-md border border-border bg-[#f9f9f6] p-3 text-[11px] font-mono overflow-auto">
                    {stdioConfigSnippet}
                  </pre>
                </div>
              </div>

              <div className="rounded-md border border-border bg-white p-3 text-[11px] space-y-1.5">
                <div className="font-semibold text-foreground">多路由 MCP v2 入口（参考 PostHog MCP 设计）</div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-1.5 text-muted-foreground font-mono">
                  <div><span className="text-primary font-semibold">POST {hubMcpUrl}</span> — 聚合入口</div>
                  <div><span className="text-primary font-semibold">POST {projectsMcpUrl}</span> — 项目/发 Key</div>
                  <div><span className="text-primary font-semibold">POST {mcpUrl}</span> — Survey 需求队列</div>
                  <div><span className="text-primary font-semibold">POST {origin}/mcp/analytics</span> — 分析指标</div>
                </div>
                <div className="text-muted-foreground">
                  支持 PostHog 风格过滤：<code>?features=projects,surveys</code>、<code>?tools=...</code>、<code>?readonly=true</code> 或请求头 <code>X-PostHog-Read-Only: true</code> / <code>X-Project-Id</code>。
                </div>
              </div>

              <div className="rounded-md border border-border bg-muted/25 p-3 space-y-2">
                <div className="text-xs font-semibold"><code>/mcp/surveys</code> 暴露的 MCP 工具列表（7 个被动消费工具）</div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[11px]">
                  {[
                    ['list_survey_apps', '列出所有 app_id → github_repo 映射与需求计数'],
                    ['list_demands', '按 app_id / status / consumer_agent_id 拉取需求'],
                    ['get_demand', '读取单个需求的完整问答、PR 信息与审计历史'],
                    ['claim_demand', '用唯一 agent_id 认领需求，返回 claim_token 与租约'],
                    ['update_demand_status', '更新状态（in_progress/pr_opened/completed）及 PR URL'],
                    ['release_demand', '释放认领，使需求回到 pending 队列'],
                    ['create_survey_demand', '通过 MCP 直接向需求仓库录入新需求'],
                  ].map(([tool, desc]) => (
                    <div key={tool} className="rounded border border-border bg-white px-2.5 py-2">
                      <span className="font-mono font-semibold text-primary">{tool}</span>
                      <div className="text-muted-foreground mt-0.5">{desc}</div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="text-xs text-muted-foreground">
                详细集成教程请查看公开文档站：
                <a href="/docs" target="_blank" rel="noopener noreferrer" className="text-primary hover:underline ml-1">
                  {origin}/docs ↗
                </a>
              </div>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  )
}
