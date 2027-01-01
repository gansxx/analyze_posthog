import React, { useCallback, useEffect, useState } from 'react'
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip as RechartsTooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { Plus, RefreshCw, Trash2 } from 'lucide-react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { apiFetch } from '@/lib/auth'
import type { MarketingAnalyticsData } from '@/types/analytics'

const ATTRIBUTION_LABELS: Record<'first_touch' | 'last_touch' | 'linear', string> = {
  first_touch: 'First touch (首次触点)',
  last_touch: 'Last touch (末次非直接触点)',
  linear: 'Linear (线性均分)',
}

export function MarketingAnalyticsPage() {
  const [data, setData] = useState<MarketingAnalyticsData | null>(null)
  const [goalEvent, setGoalEvent] = useState('signup_completed')
  const [attribution, setAttribution] = useState<'first_touch' | 'last_touch' | 'linear'>('last_touch')
  const [loading, setLoading] = useState(false)
  const [showCostForm, setShowCostForm] = useState(false)

  // New ad spend entry
  const [campaign, setCampaign] = useState('')
  const [source, setSource] = useState('google')
  const [medium, setMedium] = useState('cpc')
  const [platform, setPlatform] = useState('Google Ads')
  const [channelType, setChannelType] = useState('Paid Search')
  const [cost, setCost] = useState('120')
  const [impressions, setImpressions] = useState('8000')
  const [clicks, setClicks] = useState('220')
  const [saving, setSaving] = useState(false)

  const fetchMarketing = useCallback(async () => {
    setLoading(true)
    try {
      const qs = new URLSearchParams({
        goal_event: goalEvent,
        attribution,
      })
      const res = await apiFetch(`/api/marketing-analytics?${qs.toString()}`)
      if (!res.ok) return
      const json = await res.json()
      if (json?.data) setData(json.data as MarketingAnalyticsData)
    } finally {
      setLoading(false)
    }
  }, [goalEvent, attribution])

  useEffect(() => {
    void fetchMarketing()
  }, [fetchMarketing])

  const handleSaveCampaignCost = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!campaign.trim()) return
    setSaving(true)
    try {
      const res = await apiFetch('/api/marketing-analytics/campaigns', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          campaign: campaign.trim(),
          source: source.trim(),
          medium: medium.trim(),
          platform,
          channelType,
          cost: Number(cost) || 0,
          impressions: Number(impressions) || 0,
          clicks: Number(clicks) || 0,
        }),
      })
      if (res.ok) {
        setCampaign('')
        setShowCostForm(false)
        await fetchMarketing()
      }
    } finally {
      setSaving(false)
    }
  }

  const handleDeleteCost = async (id: string) => {
    const res = await apiFetch(`/api/marketing-analytics/campaigns/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    })
    if (res.ok) await fetchMarketing()
  }

  const ov = data?.overview
  const fmtMoney = (n: number | null | undefined) => (n === null || n === undefined ? '-' : `$${n.toFixed(2)}`)

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-lg font-bold tracking-tight">Marketing analytics</h1>
          <p className="text-xs text-muted-foreground">
            对齐 PostHog Marketing Analytics：广告花费录入 + UTM / Click-ID 多触点归因 + Campaign CPC / CTR / CPA / ROAS 核算
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Select value={goalEvent} onValueChange={setGoalEvent}>
            <SelectTrigger className="w-[175px] h-8 text-xs">
              <SelectValue placeholder="转化目标事件" />
            </SelectTrigger>
            <SelectContent>
              {(data?.availableGoalEvents || ['signup_completed']).map((ev) => (
                <SelectItem key={ev} value={ev}>
                  目标: {ev}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select
            value={attribution}
            onValueChange={(v) => setAttribution(v as 'first_touch' | 'last_touch' | 'linear')}
          >
            <SelectTrigger className="w-[195px] h-8 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Object.entries(ATTRIBUTION_LABELS).map(([k, label]) => (
                <SelectItem key={k} value={k}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button variant="outline" size="sm" onClick={() => setShowCostForm((v) => !v)} className="h-8 text-xs">
            <Plus className="h-3.5 w-3.5" />
            录入广告花费
          </Button>
          <Button variant="outline" size="sm" onClick={() => void fetchMarketing()} disabled={loading} className="h-8 text-xs">
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            刷新
          </Button>
        </div>
      </div>

      {showCostForm && (
        <Card className="border-primary/40 bg-blue-50/20">
          <CardHeader className="pb-2">
            <CardTitle className="text-xs">录入或更新 Campaign 广告花费（仅对当前项目生效）</CardTitle>
            <CardDescription>campaign 名称与事件中的 utm_campaign 自动匹配合并</CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleSaveCampaignCost} className="grid grid-cols-2 md:grid-cols-4 gap-3 items-end">
              <div className="space-y-1">
                <Label className="text-[11px]">utm_campaign</Label>
                <Input
                  value={campaign}
                  onChange={(e) => setCampaign(e.target.value)}
                  placeholder="cloudnote_search_q4"
                  className="h-8 text-xs bg-white"
                  required
                />
              </div>
              <div className="space-y-1">
                <Label className="text-[11px]">Platform</Label>
                <Select value={platform} onValueChange={setPlatform}>
                  <SelectTrigger className="h-8 text-xs bg-white">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="Google Ads">Google Ads</SelectItem>
                    <SelectItem value="Meta Ads">Meta Ads</SelectItem>
                    <SelectItem value="Microsoft Ads">Microsoft Ads</SelectItem>
                    <SelectItem value="LinkedIn Ads">LinkedIn Ads</SelectItem>
                    <SelectItem value="TikTok Ads">TikTok Ads</SelectItem>
                    <SelectItem value="Email">Email</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label className="text-[11px]">Source / Medium</Label>
                <div className="flex gap-1">
                  <Input value={source} onChange={(e) => setSource(e.target.value)} placeholder="google" className="h-8 text-xs bg-white" />
                  <Input value={medium} onChange={(e) => setMedium(e.target.value)} placeholder="cpc" className="h-8 text-xs bg-white" />
                </div>
              </div>
              <div className="space-y-1">
                <Label className="text-[11px]">Channel</Label>
                <Select value={channelType} onValueChange={setChannelType}>
                  <SelectTrigger className="h-8 text-xs bg-white">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="Paid Search">Paid Search</SelectItem>
                    <SelectItem value="Paid Social">Paid Social</SelectItem>
                    <SelectItem value="Email">Email</SelectItem>
                    <SelectItem value="AI">AI</SelectItem>
                    <SelectItem value="Referral">Referral</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label className="text-[11px]">Cost ($)</Label>
                <Input type="number" step="0.01" value={cost} onChange={(e) => setCost(e.target.value)} className="h-8 text-xs bg-white" />
              </div>
              <div className="space-y-1">
                <Label className="text-[11px]">Impressions</Label>
                <Input type="number" value={impressions} onChange={(e) => setImpressions(e.target.value)} className="h-8 text-xs bg-white" />
              </div>
              <div className="space-y-1">
                <Label className="text-[11px]">Clicks</Label>
                <Input type="number" value={clicks} onChange={(e) => setClicks(e.target.value)} className="h-8 text-xs bg-white" />
              </div>
              <div className="flex gap-2">
                <Button type="submit" size="sm" className="h-8 text-xs flex-1" disabled={saving}>
                  保存
                </Button>
                <Button type="button" variant="outline" size="sm" className="h-8 text-xs" onClick={() => setShowCostForm(false)}>
                  取消
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}

      {/* 6 KPI tiles */}
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
        <Card>
          <CardContent className="p-3.5">
            <div className="text-[11px] text-muted-foreground">Total Spend</div>
            <div className="text-xl font-bold tabular-nums mt-0.5">{fmtMoney(ov?.totalSpend ?? 0)}</div>
            <div className="text-[10px] text-muted-foreground">CTR: {ov?.ctrPct !== null && ov?.ctrPct !== undefined ? `${ov.ctrPct}%` : '-'}</div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3.5">
            <div className="text-[11px] text-muted-foreground">Clicks / Impressions</div>
            <div className="text-xl font-bold tabular-nums mt-0.5">{ov?.totalClicks ?? 0}</div>
            <div className="text-[10px] text-muted-foreground">{(ov?.totalImpressions ?? 0).toLocaleString()} imp</div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3.5">
            <div className="text-[11px] text-muted-foreground">Avg CPC</div>
            <div className="text-xl font-bold tabular-nums mt-0.5">{fmtMoney(ov?.avgCpc)}</div>
            <div className="text-[10px] text-muted-foreground">{ov?.attributedSessions ?? 0} sessions</div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3.5">
            <div className="text-[11px] text-muted-foreground">Conversions</div>
            <div className="text-xl font-bold tabular-nums mt-0.5 text-primary">{ov?.attributedConversions ?? 0}</div>
            <div className="text-[10px] text-muted-foreground">CVR: {ov?.conversionRatePct ?? 0}%</div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3.5">
            <div className="text-[11px] text-muted-foreground">Avg CPA</div>
            <div className="text-xl font-bold tabular-nums mt-0.5">{fmtMoney(ov?.cpa)}</div>
            <div className="text-[10px] text-muted-foreground">Revenue: {fmtMoney(ov?.totalRevenue ?? 0)}</div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3.5">
            <div className="text-[11px] text-muted-foreground">ROAS</div>
            <div className="text-xl font-bold tabular-nums mt-0.5 text-emerald-700">
              {ov?.roas !== null && ov?.roas !== undefined ? `${ov.roas}x` : '-'}
            </div>
            <div className="text-[10px] text-muted-foreground truncate">{ATTRIBUTION_LABELS[attribution]}</div>
          </CardContent>
        </Card>
      </div>

      {/* Campaign performance table */}
      <Card>
        <CardHeader>
          <CardTitle className="text-sm">Campaign Performance Table</CardTitle>
          <CardDescription>广告花费与实际产品事件归因结果合并视图（含未配置花费的自然/AI流量）</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Campaign</TableHead>
                  <TableHead>Platform / Channel</TableHead>
                  <TableHead className="text-right">Cost</TableHead>
                  <TableHead className="text-right">Impr.</TableHead>
                  <TableHead className="text-right">Clicks</TableHead>
                  <TableHead className="text-right">CTR</TableHead>
                  <TableHead className="text-right">CPC</TableHead>
                  <TableHead className="text-right">Conv.</TableHead>
                  <TableHead className="text-right">CPA</TableHead>
                  <TableHead className="text-right">Revenue</TableHead>
                  <TableHead className="text-right">ROAS</TableHead>
                  <TableHead className="w-[40px]" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {!data?.campaigns?.length ? (
                  <TableRow>
                    <TableCell colSpan={12} className="text-center text-muted-foreground py-8">
                      暂无营销归因数据，可先在「测试与杂项」写入种子数据或录入广告花费
                    </TableCell>
                  </TableRow>
                ) : (
                  data.campaigns.map((row) => (
                    <TableRow key={row.campaign}>
                      <TableCell>
                        <div className="font-mono text-xs font-medium">{row.campaign}</div>
                        <div className="text-[10px] text-muted-foreground">
                          {row.source} / {row.medium}
                        </div>
                      </TableCell>
                      <TableCell>
                        <Badge variant={row.isCostConfigured ? 'info' : 'outline'} className="text-[10px]">
                          {row.platform}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{fmtMoney(row.cost)}</TableCell>
                      <TableCell className="text-right tabular-nums">{row.impressions.toLocaleString()}</TableCell>
                      <TableCell className="text-right tabular-nums">{row.clicks}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        {row.ctrPct !== null ? `${row.ctrPct}%` : '-'}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{fmtMoney(row.cpc)}</TableCell>
                      <TableCell className="text-right tabular-nums font-semibold">{row.conversions}</TableCell>
                      <TableCell className="text-right tabular-nums">{fmtMoney(row.cpa)}</TableCell>
                      <TableCell className="text-right tabular-nums">{fmtMoney(row.revenue)}</TableCell>
                      <TableCell className="text-right tabular-nums font-semibold text-emerald-700">
                        {row.roas !== null ? `${row.roas}x` : '-'}
                      </TableCell>
                      <TableCell>
                        {row.id && (
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7 text-muted-foreground hover:text-destructive"
                            onClick={() => void handleDeleteCost(row.id!)}
                            title="删除花费记录"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">多触点归因模型对比 (Channel Attribution Comparison)</CardTitle>
            <CardDescription>并排对比 First Touch / Last Touch / Linear 对各渠道的转化功劳分配</CardDescription>
          </CardHeader>
          <CardContent className="h-[270px]">
            {data?.channelComparison?.length ? (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={data.channelComparison}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e7e7df" />
                  <XAxis dataKey="channelType" tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} />
                  <RechartsTooltip />
                  <Legend wrapperStyle={{ fontSize: 11 }} />
                  <Bar dataKey="firstTouchConversions" name="First touch" fill="#1D4AFF" radius={[3, 3, 0, 0]} />
                  <Bar dataKey="lastTouchConversions" name="Last touch" fill="#16A34A" radius={[3, 3, 0, 0]} />
                  <Bar dataKey="linearConversions" name="Linear" fill="#F54E00" radius={[3, 3, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            ) : (
              <div className="h-full flex items-center justify-center text-xs text-muted-foreground border border-dashed rounded-md">
                暂无归因渠道数据
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Top Marketing Landing Pages</CardTitle>
            <CardDescription>按着陆页统计会话数、访客与转化率</CardDescription>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Landing Path</TableHead>
                  <TableHead className="text-right">Sessions</TableHead>
                  <TableHead className="text-right">Visitors</TableHead>
                  <TableHead className="text-right">Conv.</TableHead>
                  <TableHead className="text-right">CVR</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {!data?.landingPages?.length ? (
                  <TableRow>
                    <TableCell colSpan={5} className="text-center text-muted-foreground py-8">
                      暂无着陆页数据
                    </TableCell>
                  </TableRow>
                ) : (
                  data.landingPages.map((lp) => (
                    <TableRow key={lp.pathname}>
                      <TableCell className="font-mono text-xs">{lp.pathname}</TableCell>
                      <TableCell className="text-right tabular-nums">{lp.sessions}</TableCell>
                      <TableCell className="text-right tabular-nums">{lp.visitors}</TableCell>
                      <TableCell className="text-right tabular-nums">{lp.conversions}</TableCell>
                      <TableCell className="text-right tabular-nums">{lp.conversionRatePct}%</TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
