import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  Bot,
  Cloud,
  Database,
  ExternalLink,
  FlaskConical,
  MessageSquarePlus,
  Play,
  RotateCcw,
  Save,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { apiFetch } from '@/lib/auth'
import { SandboxCollector } from '@/lib/sandbox-collector'
import { SandboxReplayRecorder } from '@/lib/replay-recorder'
import type { CloudConfig, CloudRuntime, CloudStep, SessionSummary, StateSnapshot } from '@/types/analytics'

const TRAFFIC_PRESETS: Record<string, { label: string; query: string; referrer: string }> = {
  direct: { label: 'Direct (直接访问)', query: '', referrer: '$direct' },
  google_cpc: {
    label: 'Google Ads (cpc + gclid)',
    query: '?utm_source=google&utm_medium=cpc&utm_campaign=cloudnote_search_q4&gclid=EAIaIQobChMI_demo_123&gad_source=1',
    referrer: 'https://www.google.com/',
  },
  chatgpt_ai: {
    label: 'ChatGPT AI 推荐 (chat.openai.com)',
    query: '?utm_source=chatgpt.com',
    referrer: 'https://chat.openai.com/',
  },
  social_fbclid: {
    label: 'Meta Paid Social (fbclid)',
    query: '?fbclid=IwAR3_demo_fb_token_999&utm_campaign=winter_launch',
    referrer: 'https://m.facebook.com/',
  },
  email_newsletter: {
    label: 'Email Newsletter (utm_medium=email)',
    query: '?utm_source=weekly_digest&utm_medium=email&utm_campaign=product_update',
    referrer: '$direct',
  },
  organic_search: {
    label: 'Google 自然搜索 (google.com)',
    query: '',
    referrer: 'https://www.google.com/search?q=cloudnote',
  },
}

interface TestingMiscPageProps {
  onNavigate: (path: string) => void
}

export function TestingMiscPage({ onNavigate }: TestingMiscPageProps) {
  // Sandbox refs & state
  const scrollAreaRef = useRef<HTMLDivElement | null>(null)
  const sandboxRootRef = useRef<HTMLDivElement | null>(null)
  const collectorRef = useRef<SandboxCollector | null>(null)
  const recorderRef = useRef<SandboxReplayRecorder | null>(null)

  const [presetKey, setPresetKey] = useState('direct')
  const [route, setRoute] = useState<'/' | '/pricing' | '/docs' | '/signup'>('/')
  const [clockSkew, setClockSkew] = useState(false)
  const [injectBloat, setInjectBloat] = useState(false)
  const [anonIp, setAnonIp] = useState(false)
  const [scrollDepth, setScrollDepth] = useState(0)
  const [signupEmail, setSignupEmail] = useState('alice@cloudnote.app')
  const [signupPlan, setSignupPlan] = useState('pro')
  const [copiedSnippet, setCopiedSnippet] = useState(false)
  const [sandboxState, setSandboxState] = useState<Partial<StateSnapshot>>({
    records: [],
    heatmapEvents: [],
    sessions: [],
    recordings: [],
  })
  const [sandboxFeedback, setSandboxFeedback] = useState<string | null>(null)

  // Seed / Reset tab state
  const [seedBusy, setSeedBusy] = useState(false)
  const [seedMessage, setSeedMessage] = useState<string | null>(null)

  // Cloud config tab state
  const [cloudCfg, setCloudCfg] = useState<CloudConfig>({
    enabled: false,
    autoFlush: true,
    projectId: '',
    region: 'us-central1',
    gcsBucket: '',
    gcsEventsPrefix: 'events',
    gcsReplayPrefix: 'replays',
    bqDataset: 'posthog_analytics',
    bqTable: 'events',
    flushBatchSize: 20,
    flushIntervalMs: 30000,
  })
  const [cloudRuntime, setCloudRuntime] = useState<CloudRuntime | null>(null)
  const [cloudSteps, setCloudSteps] = useState<CloudStep[]>([])
  const [cloudRaw, setCloudRaw] = useState<unknown>({})
  const [cloudBusy, setCloudBusy] = useState(false)

  // Survey & MCP demo tab state
  const [demoAppId, setDemoAppId] = useState('analyze-posthog')
  const [demoAgentId, setDemoAgentId] = useState('demo-agent-001')
  const [demoDemandId, setDemoDemandId] = useState('')
  const [demoClaimToken, setDemoClaimToken] = useState('')
  const [demoWidgetOpen, setDemoWidgetOpen] = useState(false)
  const [demoTitle, setDemoTitle] = useState('')
  const [demoPriority, setDemoPriority] = useState('high')
  const [demoDetail, setDemoDetail] = useState('')
  const [demoMcpLog, setDemoMcpLog] = useState<string>('')
  const [demoMcpBusy, setDemoMcpBusy] = useState(false)

  const invokeDemoMcp = async (method: string, params?: Record<string, any>) => {
    setDemoMcpBusy(true)
    const reqBody = {
      jsonrpc: '2.0',
      id: Date.now(),
      method,
      ...(params ? { params } : {}),
    }
    try {
      const res = await apiFetch('/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(reqBody),
      })
      const json = await res.json()
      setDemoMcpLog(JSON.stringify({ request: reqBody, response: json }, null, 2))
      const sc = json?.result?.structuredContent
      if (sc?.demands?.length && !demoDemandId) {
        setDemoDemandId(sc.demands[0].id)
      }
      if (sc?.demand?.id) {
        setDemoDemandId(sc.demand.id)
      }
      if (sc?.demand?.claim_token) {
        setDemoClaimToken(sc.demand.claim_token)
      }
    } finally {
      setDemoMcpBusy(false)
    }
  }

  const submitDemoSurvey = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!demoTitle.trim()) return
    const res = await apiFetch('/api/surveys/responses', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        app_id: demoAppId.trim() || 'analyze-posthog',
        title: demoTitle.trim(),
        priority: demoPriority,
        distinct_id: 'testing_demo_user',
        responses: [
          { question_id: 'q_title', answer: demoTitle.trim() },
          { question_id: 'q_priority', answer: demoPriority },
          { question_id: 'q_detail', answer: demoDetail.trim() },
        ],
      }),
    })
    const json = await res.json()
    setDemoMcpLog(JSON.stringify({ submitSurveyResponse: json }, null, 2))
    if (res.ok && json?.demand?.id) {
      setDemoDemandId(json.demand.id)
      setDemoTitle('')
      setDemoDetail('')
      setDemoWidgetOpen(false)
    }
  }

  const buildUrl = (r: string, pk: string) => {
    const p = TRAFFIC_PRESETS[pk] || TRAFFIC_PRESETS.direct
    return `https://demo.cloudnote.app${r}${r === '/' ? p.query : ''}`
  }

  const refreshCounts = useCallback(async () => {
    const res = await apiFetch('/api/state')
    if (!res.ok) return
    const data = (await res.json()) as StateSnapshot
    setSandboxState(data)
  }, [])

  const refreshCloud = useCallback(async () => {
    const res = await apiFetch('/api/cloud/status')
    if (!res.ok) return
    const data = await res.json()
    if (data.config) setCloudCfg(data.config)
    if (data.runtime) setCloudRuntime(data.runtime)
  }, [])

  useEffect(() => {
    void refreshCounts()
    void refreshCloud()
  }, [refreshCounts, refreshCloud])

  const ensureSandboxInitialized = useCallback(() => {
    if (!scrollAreaRef.current || !sandboxRootRef.current) return null
    if (!collectorRef.current) {
      collectorRef.current = new SandboxCollector({
        scrollContainer: scrollAreaRef.current,
        sandboxRoot: sandboxRootRef.current,
        onBatchSent: (data) => {
          setSandboxState({
            records: data.records || [],
            heatmapEvents: data.heatmapEvents || [],
            sessions: data.sessions || [],
            recordings: data.recordings || [],
          })
        },
      })
    }
    if (!recorderRef.current) {
      recorderRef.current = new SandboxReplayRecorder({
        scrollContainer: scrollAreaRef.current,
        sandboxRoot: sandboxRootRef.current,
        onFlushed: (data) => {
          setSandboxState((prev) => ({
            ...prev,
            sessions: data.sessions || prev.sessions || [],
            recordings: data.recordings || prev.recordings || [],
          }))
        },
      })
    }
    return { collector: collectorRef.current, recorder: recorderRef.current }
  }, [])

  useEffect(() => {
    const ctx = ensureSandboxInitialized()
    if (!ctx) return
    const preset = TRAFFIC_PRESETS[presetKey]
    const initialUrl = buildUrl('/', presetKey)
    ctx.recorder.startSession({
      sessionId: ctx.collector.sessionId,
      windowId: ctx.collector.windowId,
      distinctId: ctx.collector.distinctId,
      currentUrl: initialUrl,
    })
    return () => {
      recorderRef.current?.destroy()
      recorderRef.current = null
    }
    // Initialize sandbox once on mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ensureSandboxInitialized])

  useEffect(() => {
    if (collectorRef.current) collectorRef.current.simulateClockSkew = clockSkew
  }, [clockSkew])

  useEffect(() => {
    if (collectorRef.current) collectorRef.current.injectBloat = injectBloat
  }, [injectBloat])

  useEffect(() => {
    if (collectorRef.current) collectorRef.current.anonymizeIps = anonIp
  }, [anonIp])

  const startNewSandboxSession = async (nextPreset = presetKey) => {
    const ctx = ensureSandboxInitialized()
    if (!ctx) return
    const preset = TRAFFIC_PRESETS[nextPreset] || TRAFFIC_PRESETS.direct
    await ctx.recorder.flush()
    ctx.collector.resetSession({ newDistinctId: false })
    setRoute('/')
    setCopiedSnippet(false)
    const nextUrl = buildUrl('/', nextPreset)
    ctx.recorder.startSession({
      sessionId: ctx.collector.sessionId,
      windowId: ctx.collector.windowId,
      distinctId: ctx.collector.distinctId,
      currentUrl: nextUrl,
    })
    await ctx.collector.capturePageview(nextUrl, preset.referrer, { emitLeave: false })
    await ctx.recorder.flush()
    setSandboxFeedback(`已开启新会话（渠道预设：${preset.label}）`)
  }

  const navigateSandbox = async (nextRoute: '/' | '/pricing' | '/docs' | '/signup') => {
    const ctx = ensureSandboxInitialized()
    if (!ctx) return
    setRoute(nextRoute)
    if (scrollAreaRef.current) scrollAreaRef.current.scrollTop = 0
    const nextUrl = buildUrl(nextRoute, presetKey)
    ctx.recorder.recordNavigation(nextUrl)
    await ctx.collector.capturePageview(nextUrl, ctx.collector.referrer, { emitLeave: true })
  }

  const handleSandboxClick = async (e: React.MouseEvent<HTMLDivElement>) => {
    const ctx = ensureSandboxInitialized()
    if (!ctx) return
    await ctx.collector.captureDomInteraction(e.nativeEvent, 'click')
  }

  const handleSignupSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const ctx = ensureSandboxInitialized()
    if (!ctx) return
    await ctx.collector.captureDomInteraction(e.nativeEvent as SubmitEvent, 'submit')
    await ctx.collector.captureCustomEvent('signup_completed', {
      plan: signupPlan,
      email_domain: signupEmail.split('@')[1] || 'unknown',
    })
    setSandboxFeedback('已上报 signup_completed 转化事件！')
  }

  const handleSeed = async () => {
    setSeedBusy(true)
    setSeedMessage(null)
    try {
      const res = await apiFetch('/api/demo/seed', { method: 'POST' })
      const data = await res.json()
      if (res.ok) {
        setSeedMessage(`成功注入 ${data.seededSessions ?? 8} 组多渠道演示会话及 3 条 Brotli 录屏！`)
        await refreshCounts()
      } else {
        setSeedMessage(`注入失败: ${data.error || res.status}`)
      }
    } finally {
      setSeedBusy(false)
    }
  }

  const handleReset = async () => {
    setSeedBusy(true)
    setSeedMessage(null)
    try {
      const res = await apiFetch('/api/reset', { method: 'POST' })
      if (res.ok) {
        setSeedMessage('已清空全部内存事件、会话、热力图与录屏缓存。')
        await refreshCounts()
      }
    } finally {
      setSeedBusy(false)
    }
  }

  const handleSaveCloudConfig = async (e: React.FormEvent) => {
    e.preventDefault()
    setCloudBusy(true)
    try {
      const res = await apiFetch('/api/cloud/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(cloudCfg),
      })
      const data = await res.json()
      if (data.config) setCloudCfg(data.config)
      if (data.runtime) setCloudRuntime(data.runtime)
      setCloudSteps([
        {
          step: '动态配置已更新',
          status: res.ok ? 'ok' : 'error',
          latencyMs: 0,
          detail: `enabled=${data.config?.enabled}, bucket=${data.config?.gcsBucket}`,
        },
      ])
      setCloudRaw(data)
    } finally {
      setCloudBusy(false)
    }
  }

  const handleCloudAction = async (endpoint: string, body?: object, label?: string) => {
    setCloudBusy(true)
    setCloudSteps([{ step: `正在执行 ${label || endpoint}...`, status: '', latencyMs: 0, detail: '请稍候' }])
    try {
      const res = await apiFetch(endpoint, {
        method: 'POST',
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      })
      const data = await res.json()
      if (data.config) setCloudCfg(data.config)
      if (data.runtime) setCloudRuntime(data.runtime)
      if (Array.isArray(data.steps)) {
        setCloudSteps(data.steps)
      } else {
        setCloudSteps([
          {
            step: label || endpoint,
            status: res.ok ? 'ok' : 'error',
            latencyMs: 0,
            detail: JSON.stringify(data.flushResult || data.loadResult || data.error || data),
          },
        ])
      }
      setCloudRaw(data)
    } finally {
      setCloudBusy(false)
    }
  }

  const activeSession: SessionSummary | null =
    (sandboxState.sessions || []).find((s) => s.session_id === collectorRef.current?.sessionId) ||
    (sandboxState.sessions || [])[0] ||
    null

  const currentUrlBar = buildUrl(route, presetKey)
  const currentRef = TRAFFIC_PRESETS[presetKey]?.referrer || '$direct'

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-lg font-bold tracking-tight">测试与杂项</h1>
          <p className="text-xs text-muted-foreground">
            所有与测试、模拟、演示数据注入及 GCP 云端诊断相关的辅助工具集中收纳于此
          </p>
        </div>
        <Badge variant="warning">Testing &amp; Diagnostics</Badge>
      </div>

      <Tabs defaultValue="sandbox" className="w-full">
        <TabsList className="flex-wrap h-auto">
          <TabsTrigger value="sandbox">
            <FlaskConical className="h-3.5 w-3.5" />
            交互沙盒 (CloudNote)
          </TabsTrigger>
          <TabsTrigger value="seed">
            <Database className="h-3.5 w-3.5" />
            测试数据管理 (Seed / Reset)
          </TabsTrigger>
          <TabsTrigger value="cloud">
            <Cloud className="h-3.5 w-3.5" />
            GCP 云端配置与测试
          </TabsTrigger>
          <TabsTrigger value="survey-mcp">
            <Bot className="h-3.5 w-3.5" />
            Survey &amp; MCP 测试 Demo
          </TabsTrigger>
        </TabsList>

        {/* Tab 1: Interactive CloudNote Sandbox */}
        <TabsContent value="sandbox" className="space-y-4">
          <Card>
            <CardContent className="p-3 flex flex-wrap items-center gap-3">
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] font-medium text-muted-foreground">模拟入站来源</span>
                <Select
                  value={presetKey}
                  onValueChange={(val) => {
                    setPresetKey(val)
                    void startNewSandboxSession(val)
                  }}
                >
                  <SelectTrigger className="w-[230px] h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {Object.entries(TRAFFIC_PRESETS).map(([k, v]) => (
                      <SelectItem key={k} value={k}>
                        {v.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="flex items-center gap-1.5">
                <Switch id="sb-skew" checked={clockSkew} onCheckedChange={setClockSkew} />
                <Label htmlFor="sb-skew" className="text-[11px] font-normal cursor-pointer">
                  时钟偏差 +12.5s
                </Label>
              </div>

              <div className="flex items-center gap-1.5">
                <Switch id="sb-bloat" checked={injectBloat} onCheckedChange={setInjectBloat} />
                <Label htmlFor="sb-bloat" className="text-[11px] font-normal cursor-pointer">
                  注入 Bloat 脏字段
                </Label>
              </div>

              <div className="flex items-center gap-1.5">
                <Switch id="sb-anon" checked={anonIp} onCheckedChange={setAnonIp} />
                <Label htmlFor="sb-anon" className="text-[11px] font-normal cursor-pointer">
                  IP 匿名化
                </Label>
              </div>

              <Button variant="outline" size="sm" onClick={() => void startNewSandboxSession()} className="h-8 text-xs ml-auto">
                <RotateCcw className="h-3.5 w-3.5" />
                新建会话
              </Button>
            </CardContent>
          </Card>

          {sandboxFeedback && (
            <Alert variant="success">
              <AlertDescription>{sandboxFeedback}</AlertDescription>
            </Alert>
          )}

          <div className="grid grid-cols-1 xl:grid-cols-[1fr_320px] gap-4 items-start">
            {/* Mini CloudNote Browser */}
            <Card className="overflow-hidden">
              <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-border bg-muted/50">
                <div className="flex items-center gap-2 min-w-0 flex-1">
                  <div className="flex gap-1">
                    <span className="h-2.5 w-2.5 rounded-full bg-red-400" />
                    <span className="h-2.5 w-2.5 rounded-full bg-amber-400" />
                    <span className="h-2.5 w-2.5 rounded-full bg-emerald-400" />
                  </div>
                  <div className="font-mono text-[11px] bg-white border border-border rounded px-2 py-0.5 truncate flex-1">
                    {currentUrlBar}
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <Badge variant="outline" className="text-[10px] font-mono hidden sm:inline-flex">
                    ref: {currentRef === '$direct' ? '$direct' : new URL(currentRef).hostname}
                  </Badge>
                  <Badge variant="destructive" className="text-[10px]">
                    ● REC
                  </Badge>
                  <Badge variant="info" className="text-[10px]">
                    滚动: {scrollDepth}px
                  </Badge>
                </div>
              </div>

              <div
                ref={scrollAreaRef}
                onScroll={() => {
                  const depth = collectorRef.current?.updateScrollDepth() ?? 0
                  setScrollDepth(depth)
                }}
                className="h-[460px] overflow-y-auto bg-[#f8f8f5] p-4"
              >
                <div ref={sandboxRootRef} onClick={handleSandboxClick} className="space-y-4">
                  {/* CloudNote Navbar */}
                  <nav className="flex items-center justify-between rounded-lg border border-border bg-white px-4 py-2.5">
                    <span className="text-sm font-bold text-foreground">CloudNote</span>
                    <div className="flex items-center gap-1">
                      {(
                        [
                          ['/', '首页'],
                          ['/pricing', '定价'],
                          ['/docs', '文档'],
                          ['/signup', '注册'],
                        ] as const
                      ).map(([r, label]) => (
                        <button
                          key={r}
                          type="button"
                          onClick={() => void navigateSandbox(r)}
                          className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
                            route === r
                              ? 'bg-blue-50 text-primary border border-blue-200'
                              : 'text-muted-foreground hover:bg-muted'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </nav>

                  {/* Dynamic Route View */}
                  {route === '/' && (
                    <div className="rounded-lg border border-border bg-white p-5 space-y-3">
                      <h3 className="text-lg font-bold">随时随地记录灵感的轻量化云笔记</h3>
                      <p className="text-xs text-muted-foreground">
                        点击任意按钮、链接或导航标签，事件将实时进入 PostHog 无状态提取管线并同步录制 Session Replay。
                      </p>
                      <div className="flex flex-wrap gap-2">
                        <Button size="sm" onClick={() => void navigateSandbox('/signup')}>
                          免费开始使用
                        </Button>
                        <Button variant="outline" size="sm" onClick={() => void navigateSandbox('/pricing')}>
                          查看定价方案
                        </Button>
                      </div>
                    </div>
                  )}

                  {route === '/pricing' && (
                    <div className="space-y-3">
                      <h3 className="text-base font-bold">灵活透明的团队定价</h3>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div className="rounded-lg border border-border bg-white p-4 space-y-2">
                          <div className="font-semibold text-sm">Starter 免费版</div>
                          <div className="text-xl font-bold text-primary">¥0 / 月</div>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => void collectorRef.current?.captureCustomEvent('plan_selected', { plan: 'starter' })}
                          >
                            选择 Starter
                          </Button>
                        </div>
                        <div className="rounded-lg border border-primary/40 bg-white p-4 space-y-2">
                          <div className="font-semibold text-sm">Pro 专业版</div>
                          <div className="text-xl font-bold text-primary">¥99 / 月</div>
                          <Button
                            size="sm"
                            onClick={() => void collectorRef.current?.captureCustomEvent('plan_selected', { plan: 'pro' })}
                          >
                            升级 Pro 方案
                          </Button>
                        </div>
                      </div>
                    </div>
                  )}

                  {route === '/docs' && (
                    <div className="rounded-lg border border-border bg-white p-5 space-y-3">
                      <h3 className="text-base font-bold">CloudNote API &amp; 无状态埋点文档</h3>
                      <p className="text-xs text-muted-foreground">
                        在文档页停留并向下滚动，切换路由时观察 <code>$pageleave</code> 携带的 <code>scrolldepth</code> 热力图事件。
                      </p>
                      <Button
                        size="sm"
                        onClick={() => {
                          setCopiedSnippet(true)
                          void collectorRef.current?.captureCustomEvent('docs_snippet_copied', { language: 'javascript' })
                        }}
                      >
                        {copiedSnippet ? '已复制初始化代码 ✓' : '复制 SDK 初始化代码'}
                      </Button>
                    </div>
                  )}

                  {route === '/signup' && (
                    <form onSubmit={handleSignupSubmit} className="rounded-lg border border-border bg-white p-5 space-y-3 max-w-md">
                      <h3 className="text-base font-bold">创建 CloudNote 账号</h3>
                      <div className="space-y-1">
                        <Label htmlFor="sb-signup-email">工作邮箱</Label>
                        <Input
                          id="sb-signup-email"
                          type="email"
                          value={signupEmail}
                          onChange={(e) => setSignupEmail(e.target.value)}
                          required
                        />
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor="sb-signup-plan">订阅方案</Label>
                        <select
                          id="sb-signup-plan"
                          value={signupPlan}
                          onChange={(e) => setSignupPlan(e.target.value)}
                          className="h-9 w-full rounded-md border border-input bg-card px-3 text-xs"
                        >
                          <option value="pro">Pro 专业版</option>
                          <option value="starter">Starter 免费版</option>
                        </select>
                      </div>
                      <Button type="submit" size="sm">
                        提交注册并触发自定义转化事件
                      </Button>
                    </form>
                  )}

                  {/* Special triggers */}
                  <div className="rounded-lg border border-border bg-white p-4 space-y-2.5">
                    <div className="text-xs font-semibold text-foreground">高级交互 / 异常测试触发器</div>
                    <div className="flex flex-wrap gap-2">
                      <Button type="button" variant="outline" size="sm" className="border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100">
                        连续快速点击测试 ($rageclick)
                      </Button>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => {
                          if (!collectorRef.current) return
                          void collectorRef.current.identifyUser('user_alice_42', {
                            email: 'alice@cloudnote.app',
                            plan: 'pro',
                            company: 'CloudNote Demo',
                          })
                          if (recorderRef.current) recorderRef.current.distinctId = collectorRef.current.distinctId
                          setSandboxFeedback('已触发 $identify + $set (user_alice_42)')
                        }}
                      >
                        触发 $identify + $set
                      </Button>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => {
                          void collectorRef.current?.captureWebVitals()
                          setSandboxFeedback('已上报随机 $web_vitals 样本')
                        }}
                      >
                        上报 $web_vitals
                      </Button>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => {
                          recorderRef.current?.emitConsoleLog('info', '[CloudNote] User checked replay console stream')
                          recorderRef.current?.emitConsoleLog('warn', '[CloudNote] Rate-limit header approaching 80%')
                          recorderRef.current?.emitConsoleLog('error', '[CloudNote] Simulated API timeout on /v1/sync')
                          setSandboxFeedback('已向 Session Replay 注入 info/warn/error Console 日志')
                        }}
                      >
                        触发 Console 日志 (rrweb)
                      </Button>
                      <a
                        href="https://posthog.com/docs/web-analytics"
                        onClick={(e) => e.preventDefault()}
                        className="inline-flex items-center gap-1 h-8 px-2.5 rounded-md border border-blue-200 bg-blue-50/60 text-primary text-xs font-medium hover:bg-blue-50"
                      >
                        外链点击 ($external_click_url)
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    </div>
                  </div>

                  {/* Scroll depth demo block */}
                  <div className="rounded-lg border border-border bg-white p-4 space-y-3">
                    <div className="text-xs font-semibold">向下滚动测试页面阅读深度（切换路由时自动提取 scrolldepth）</div>
                    <div className="h-28 rounded-md border border-dashed border-stone-300 bg-stone-50 flex items-center justify-center text-xs text-muted-foreground">
                      深度标记点 · 50% 阅读位置
                    </div>
                    <div className="h-28 rounded-md border border-dashed border-stone-300 bg-stone-50 flex items-center justify-center text-xs text-muted-foreground">
                      深度标记点 · 100% 页面底部
                    </div>
                  </div>
                </div>
              </div>
            </Card>

            {/* Right compact readout card */}
            <Card>
              <CardHeader>
                <CardTitle className="text-sm">当前实时会话状态</CardTitle>
                <CardDescription>点击下方快捷入口查看详细透视结果</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="grid grid-cols-2 gap-2">
                  <div className="rounded-md border border-border bg-muted/30 p-2.5">
                    <div className="text-[10px] text-muted-foreground">$channel_type</div>
                    <div className="text-sm font-bold truncate">{activeSession?.$channel_type || '-'}</div>
                  </div>
                  <div className="rounded-md border border-border bg-muted/30 p-2.5">
                    <div className="text-[10px] text-muted-foreground">$is_bounce</div>
                    <div className="text-sm font-bold">
                      {activeSession?.$is_bounce === true
                        ? 'TRUE'
                        : activeSession?.$is_bounce === false
                          ? 'FALSE'
                          : '-'}
                    </div>
                  </div>
                  <div className="rounded-md border border-border bg-muted/30 p-2.5">
                    <div className="text-[10px] text-muted-foreground">PV / Auto</div>
                    <div className="text-sm font-bold tabular-nums">
                      {activeSession ? `${activeSession.$pageview_count} / ${activeSession.$autocapture_count}` : '0 / 0'}
                    </div>
                  </div>
                  <div className="rounded-md border border-border bg-muted/30 p-2.5">
                    <div className="text-[10px] text-muted-foreground">会话时长</div>
                    <div className="text-sm font-bold tabular-nums">{activeSession?.$session_duration ?? 0}s</div>
                  </div>
                </div>

                <div className="rounded-md border border-border p-2.5 text-[11px] space-y-1 text-muted-foreground">
                  <div className="flex justify-between">
                    <span>已捕获事件</span>
                    <strong className="text-foreground tabular-nums">{sandboxState.records?.length ?? 0}</strong>
                  </div>
                  <div className="flex justify-between">
                    <span>热力坐标点</span>
                    <strong className="text-foreground tabular-nums">{sandboxState.heatmapEvents?.length ?? 0}</strong>
                  </div>
                  <div className="flex justify-between">
                    <span>Session Replay 块</span>
                    <strong className="text-foreground tabular-nums">{sandboxState.recordings?.length ?? 0}</strong>
                  </div>
                </div>

                <div className="flex flex-col gap-2 pt-1">
                  <Button variant="outline" size="sm" onClick={() => onNavigate('/activity')}>
                    前往 Activity 查看 Raw vs Processed Diff
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => onNavigate('/replay')}>
                    前往 Session replay 回放当前录屏
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => onNavigate('/')}>
                    前往 Web analytics 查看看板汇总
                  </Button>
                </div>
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        {/* Tab 2: Seed & Reset */}
        <TabsContent value="seed">
          <Card>
            <CardHeader>
              <CardTitle>测试数据管理 (Seed &amp; Reset)</CardTitle>
              <CardDescription>快速向内存注入多渠道模拟会话或清空当前运行态数据</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <div className="rounded-md border border-border bg-muted/30 p-3">
                  <div className="text-[11px] text-muted-foreground">事件总数</div>
                  <div className="text-2xl font-bold tabular-nums">{sandboxState.records?.length ?? 0}</div>
                </div>
                <div className="rounded-md border border-border bg-muted/30 p-3">
                  <div className="text-[11px] text-muted-foreground">会话总数</div>
                  <div className="text-2xl font-bold tabular-nums">{sandboxState.sessions?.length ?? 0}</div>
                </div>
                <div className="rounded-md border border-border bg-muted/30 p-3">
                  <div className="text-[11px] text-muted-foreground">热力坐标</div>
                  <div className="text-2xl font-bold tabular-nums">{sandboxState.heatmapEvents?.length ?? 0}</div>
                </div>
                <div className="rounded-md border border-border bg-muted/30 p-3">
                  <div className="text-[11px] text-muted-foreground">Replay 录屏</div>
                  <div className="text-2xl font-bold tabular-nums">{sandboxState.recordings?.length ?? 0}</div>
                </div>
              </div>

              {seedMessage && (
                <Alert variant="info">
                  <AlertDescription>{seedMessage}</AlertDescription>
                </Alert>
              )}

              <div className="flex flex-wrap gap-2">
                <Button onClick={() => void handleSeed()} disabled={seedBusy}>
                  <Sparkles className="h-4 w-4" />
                  注入演示数据 (8 会话 + 3 录屏)
                </Button>
                <Button variant="destructive" onClick={() => void handleReset()} disabled={seedBusy}>
                  <Trash2 className="h-4 w-4" />
                  清空内存数据
                </Button>
                <Button variant="outline" onClick={() => void refreshCounts()} disabled={seedBusy}>
                  刷新统计
                </Button>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        {/* Tab 3: GCP Cloud Config & Diagnostics */}
        <TabsContent value="cloud" className="space-y-4">
          <Card>
            <CardHeader>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <CardTitle>GCP 云端同步配置与连通性测试</CardTitle>
                  <CardDescription>动态调整 GCS / BigQuery 刷盘参数并执行轻量端到端测试</CardDescription>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <Badge variant="info">鉴权: {cloudRuntime?.authSource || 'uninitialized'}</Badge>
                  <Badge variant="secondary">
                    待刷盘: {cloudRuntime?.pendingEventCount ?? 0} 事件 | {cloudRuntime?.dirtyReplayCount ?? 0} 录屏
                  </Badge>
                  <Badge variant="success">
                    上次 Flush:{' '}
                    {cloudRuntime?.lastFlushAt
                      ? `${cloudRuntime.lastFlushAt.slice(11, 19)} (累计 ${cloudRuntime.totalFlushedEvents})`
                      : '-'}
                  </Badge>
                </div>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              <form onSubmit={handleSaveCloudConfig} className="space-y-4">
                <div className="flex flex-wrap gap-5">
                  <div className="flex items-center gap-2">
                    <Switch
                      id="cfg-enabled"
                      checked={cloudCfg.enabled}
                      onCheckedChange={(v) => setCloudCfg((p) => ({ ...p, enabled: v }))}
                    />
                    <Label htmlFor="cfg-enabled" className="cursor-pointer">
                      启用云端同步 (GCS + BigQuery)
                    </Label>
                  </div>
                  <div className="flex items-center gap-2">
                    <Switch
                      id="cfg-autoflush"
                      checked={cloudCfg.autoFlush}
                      onCheckedChange={(v) => setCloudCfg((p) => ({ ...p, autoFlush: v }))}
                    />
                    <Label htmlFor="cfg-autoflush" className="cursor-pointer">
                      自动定时/定量 Flush
                    </Label>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
                  <div className="space-y-1">
                    <Label>GCP Project ID</Label>
                    <Input
                      value={cloudCfg.projectId}
                      onChange={(e) => setCloudCfg((p) => ({ ...p, projectId: e.target.value }))}
                      placeholder="gen-lang-client-0768696808"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label>Region</Label>
                    <Input
                      value={cloudCfg.region}
                      onChange={(e) => setCloudCfg((p) => ({ ...p, region: e.target.value }))}
                      placeholder="us-central1"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label>GCS Bucket</Label>
                    <Input
                      value={cloudCfg.gcsBucket}
                      onChange={(e) => setCloudCfg((p) => ({ ...p, gcsBucket: e.target.value }))}
                      placeholder="posthog-analytics-..."
                    />
                  </div>
                  <div className="space-y-1">
                    <Label>GCS Events Prefix</Label>
                    <Input
                      value={cloudCfg.gcsEventsPrefix}
                      onChange={(e) => setCloudCfg((p) => ({ ...p, gcsEventsPrefix: e.target.value }))}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label>GCS Replay Prefix</Label>
                    <Input
                      value={cloudCfg.gcsReplayPrefix}
                      onChange={(e) => setCloudCfg((p) => ({ ...p, gcsReplayPrefix: e.target.value }))}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label>BigQuery Dataset</Label>
                    <Input
                      value={cloudCfg.bqDataset}
                      onChange={(e) => setCloudCfg((p) => ({ ...p, bqDataset: e.target.value }))}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label>BigQuery Table</Label>
                    <Input
                      value={cloudCfg.bqTable}
                      onChange={(e) => setCloudCfg((p) => ({ ...p, bqTable: e.target.value }))}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label>Batch Size (条)</Label>
                    <Input
                      type="number"
                      min={1}
                      max={5000}
                      value={cloudCfg.flushBatchSize}
                      onChange={(e) => setCloudCfg((p) => ({ ...p, flushBatchSize: Number(e.target.value) }))}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label>Flush Interval (ms)</Label>
                    <Input
                      type="number"
                      min={1000}
                      max={3600000}
                      value={cloudCfg.flushIntervalMs}
                      onChange={(e) => setCloudCfg((p) => ({ ...p, flushIntervalMs: Number(e.target.value) }))}
                    />
                  </div>
                </div>

                <div className="flex flex-wrap gap-2">
                  <Button type="submit" size="sm" disabled={cloudBusy}>
                    <Save className="h-3.5 w-3.5" />
                    保存动态配置
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={cloudBusy}
                    className="border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100"
                    onClick={() => void handleCloudAction('/api/cloud/test', undefined, '轻量云端全链路测试')}
                  >
                    <Play className="h-3.5 w-3.5" />
                    运行轻量云端测试 (GCS + BQ)
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={cloudBusy}
                    onClick={() => void handleCloudAction('/api/cloud/flush', undefined, '手动 Flush 到 GCS')}
                  >
                    <Upload className="h-3.5 w-3.5" />
                    立即 Flush 到 GCS
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={cloudBusy}
                    onClick={() => void handleCloudAction('/api/cloud/bq-load', { wait: true }, 'BigQuery 免费批量导入')}
                  >
                    <Database className="h-3.5 w-3.5" />
                    触发 BQ 免费批量导入
                  </Button>
                </div>
              </form>

              <div className="space-y-2 pt-2 border-t border-border">
                <div className="text-xs font-semibold">云端测试与操作诊断结果</div>
                <ul className="space-y-1.5">
                  {cloudSteps.length === 0 ? (
                    <li className="text-xs text-muted-foreground rounded-md border border-dashed border-border px-3 py-2">
                      点击「运行轻量云端测试」验证 OAuth2 鉴权 → GCS 写入 → BigQuery Batch Load → SQL 查询。
                    </li>
                  ) : (
                    cloudSteps.map((s, idx) => (
                      <li
                        key={idx}
                        className={`flex items-start justify-between gap-3 rounded-md border px-3 py-2 text-xs ${
                          s.status === 'ok'
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                            : s.status === 'error'
                              ? 'bg-red-50 border-red-200 text-red-900'
                              : 'bg-muted/40 border-border text-foreground'
                        }`}
                      >
                        <span className="break-all">
                          <strong>{s.step}</strong> — {s.detail}
                        </span>
                        <span className="font-mono text-[11px] shrink-0">{s.latencyMs} ms</span>
                      </li>
                    ))
                  )}
                </ul>
                <pre className="rounded-md border border-border bg-[#f9f9f6] p-3 text-[11px] font-mono overflow-auto max-h-[200px]">
                  {JSON.stringify(cloudRaw, null, 2)}
                </pre>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        {/* Tab 4: Survey & MCP Interactive Demo */}
        <TabsContent value="survey-mcp" className="space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
            <Card>
              <CardHeader>
                <CardTitle className="text-sm flex items-center gap-2">
                  <MessageSquarePlus className="h-4 w-4 text-posthog-orange" />
                  1. PostHog 风格弹窗 Survey 测试
                </CardTitle>
                <CardDescription>模拟用户在产品内弹出问卷并提交需求，自动入库到被动需求仓库</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="space-y-1">
                  <Label>目标 app_id</Label>
                  <Input value={demoAppId} onChange={(e) => setDemoAppId(e.target.value)} />
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" onClick={() => setDemoWidgetOpen(true)}>
                    <MessageSquarePlus className="h-3.5 w-3.5" />
                    弹出 Survey 问卷窗口
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => onNavigate('/surveys')}>
                    查看 Surveys 需求仓库
                  </Button>
                </div>
                <p className="text-[11px] text-muted-foreground">
                  提交后将调用 <code className="font-mono">POST /api/surveys/responses</code>，同时上报标准{' '}
                  <code className="font-mono">$survey_sent</code> 分析事件。
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-sm flex items-center gap-2">
                  <Bot className="h-4 w-4 text-primary" />
                  2. 外部 Agent MCP 被动消费模拟器
                </CardTitle>
                <CardDescription>直接向 POST /mcp 发送真实 JSON-RPC 2.0 工具调用</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <Label>Agent 唯一标识 (agent_id)</Label>
                    <Input value={demoAgentId} onChange={(e) => setDemoAgentId(e.target.value)} />
                  </div>
                  <div className="space-y-1">
                    <Label>目标需求 ID (demand_id)</Label>
                    <Input
                      placeholder="自动填充或手动输入 dem_..."
                      value={demoDemandId}
                      onChange={(e) => setDemoDemandId(e.target.value)}
                    />
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={demoMcpBusy}
                    onClick={() => void invokeDemoMcp('tools/list')}
                  >
                    tools/list
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={demoMcpBusy}
                    onClick={() => void invokeDemoMcp('tools/call', { name: 'list_demands', arguments: { app_id: demoAppId } })}
                  >
                    1. list_demands
                  </Button>
                  <Button
                    size="sm"
                    disabled={demoMcpBusy || !demoDemandId}
                    onClick={() =>
                      void invokeDemoMcp('tools/call', {
                        name: 'claim_demand',
                        arguments: { demand_id: demoDemandId, agent_id: demoAgentId, agent_name: 'Demo Simulator Agent' },
                      })
                    }
                  >
                    2. claim_demand
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={demoMcpBusy || !demoDemandId}
                    onClick={() =>
                      void invokeDemoMcp('tools/call', {
                        name: 'update_demand_status',
                        arguments: {
                          demand_id: demoDemandId,
                          agent_id: demoAgentId,
                          claim_token: demoClaimToken || undefined,
                          status: 'in_progress',
                          note: 'Simulated agent started implementation',
                        },
                      })
                    }
                  >
                    3. 标为 in_progress
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={demoMcpBusy || !demoDemandId}
                    onClick={() =>
                      void invokeDemoMcp('tools/call', {
                        name: 'update_demand_status',
                        arguments: {
                          demand_id: demoDemandId,
                          agent_id: demoAgentId,
                          claim_token: demoClaimToken || undefined,
                          status: 'completed',
                          note: 'Simulated completion',
                        },
                      })
                    }
                  >
                    4. 标为 completed
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={demoMcpBusy || !demoDemandId}
                    onClick={() =>
                      void invokeDemoMcp('tools/call', {
                        name: 'release_demand',
                        arguments: { demand_id: demoDemandId, agent_id: demoAgentId, reason: 'Released from demo UI' },
                      })
                    }
                  >
                    释放认领
                  </Button>
                </div>
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-xs">JSON-RPC 2.0 请求 / 响应实时日志</CardTitle>
            </CardHeader>
            <CardContent>
              <pre className="rounded-md border border-border bg-[#f9f9f6] p-3 text-[11px] font-mono overflow-auto max-h-[300px]">
                {demoMcpLog || '// 点击上方按钮执行 Survey 提交或 MCP 工具调用...'}
              </pre>
            </CardContent>
          </Card>

          {/* Floating PostHog-style Survey Popover */}
          {demoWidgetOpen && (
            <div className="fixed bottom-5 right-5 z-50 w-[340px] max-w-[calc(100vw-2rem)] rounded-xl border border-border bg-white shadow-2xl p-4 space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-xs font-bold text-foreground">提交产品需求 ({demoAppId})</div>
                  <div className="text-[11px] text-muted-foreground">提交后进入被动需求队列等待 Agent 消费</div>
                </div>
                <button
                  type="button"
                  onClick={() => setDemoWidgetOpen(false)}
                  className="text-muted-foreground hover:text-foreground"
                  aria-label="关闭问卷"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <form onSubmit={submitDemoSurvey} className="space-y-2.5">
                <div className="space-y-1">
                  <Label className="text-[11px]">功能标题 / 需求简述</Label>
                  <Input
                    value={demoTitle}
                    onChange={(e) => setDemoTitle(e.target.value)}
                    placeholder="例如：支持多项目管理与数据隔离"
                    required
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-[11px]">优先级</Label>
                  <select
                    value={demoPriority}
                    onChange={(e) => setDemoPriority(e.target.value)}
                    className="h-8 w-full rounded-md border border-input bg-card px-2 text-xs"
                  >
                    <option value="low">low</option>
                    <option value="medium">medium</option>
                    <option value="high">high</option>
                    <option value="critical">critical</option>
                  </select>
                </div>
                <div className="space-y-1">
                  <Label className="text-[11px]">详细场景说明</Label>
                  <textarea
                    value={demoDetail}
                    onChange={(e) => setDemoDetail(e.target.value)}
                    placeholder="描述期望行为或验收标准..."
                    rows={3}
                    className="w-full rounded-md border border-input bg-card px-2.5 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-ring"
                  />
                </div>
                <div className="flex justify-end gap-2">
                  <Button type="button" variant="ghost" size="sm" onClick={() => setDemoWidgetOpen(false)}>
                    取消
                  </Button>
                  <Button type="submit" size="sm">
                    提交需求
                  </Button>
                </div>
              </form>
            </div>
          )}
        </TabsContent>
      </Tabs>
    </div>
  )
}
