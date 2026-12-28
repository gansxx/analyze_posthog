import React from 'react'
import { ArrowLeft, CheckCircle2, Wrench } from 'lucide-react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import type { NavItem } from '@/lib/navigation'

interface UnimplementedFeaturePageProps {
  item: NavItem
  onNavigate: (path: string) => void
}

export function UnimplementedFeaturePage({ item, onNavigate }: UnimplementedFeaturePageProps) {
  const Icon = item.icon

  return (
    <div className="max-w-2xl mx-auto py-8">
      <Card className="border-dashed border-stone-300 bg-white">
        <CardHeader className="space-y-3 pb-4">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="inline-flex items-center gap-2.5">
              <div className="h-10 w-10 rounded-lg border border-border bg-stone-100 flex items-center justify-center text-stone-500">
                <Icon className="h-5 w-5" />
              </div>
              <div>
                <CardTitle className="text-lg flex items-center gap-2">
                  <span>{item.label}</span>
                  <span className="text-sm font-normal text-muted-foreground">({item.subtitle})</span>
                </CardTitle>
                <CardDescription>PostHog 产品套件模块占位</CardDescription>
              </div>
            </div>
            <Badge variant="unimplemented" className="text-xs px-2.5 py-1">
              未加入
            </Badge>
          </div>
        </CardHeader>

        <CardContent className="space-y-4">
          <p className="text-xs text-muted-foreground leading-relaxed">
            {item.description || '该模块属于 PostHog 完整版功能，目前尚未加入当前无状态 Web Analytics 核心。'}
          </p>

          {item.plannedFeatures && item.plannedFeatures.length > 0 && (
            <div className="rounded-md border border-border bg-stone-50 p-3.5 space-y-2">
              <div className="text-xs font-semibold text-foreground">参考 PostHog 原版规划能力（当前均未加入）：</div>
              <ul className="space-y-1.5">
                {item.plannedFeatures.map((feat) => (
                  <li key={feat} className="flex items-start gap-2 text-xs text-muted-foreground">
                    <CheckCircle2 className="h-3.5 w-3.5 text-stone-400 shrink-0 mt-0.5" />
                    <span>{feat}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="rounded-md border border-amber-200 bg-amber-50/70 px-3 py-2 text-[11px] text-amber-900">
            说明：当前部署以无状态内存分析管线 + GCS/BigQuery 批处理归档为主，保留此菜单项是为了完整对齐 PostHog
            信息架构并明确区分已实现与未加入功能。
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <Button size="sm" onClick={() => onNavigate('/')}>
              <ArrowLeft className="h-3.5 w-3.5" />
              返回 Web analytics
            </Button>
            <Button variant="outline" size="sm" onClick={() => onNavigate('/testing')}>
              <Wrench className="h-3.5 w-3.5" />
              前往测试与杂项
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  )
}
