import {
  Activity,
  BarChart3,
  Bug,
  ClipboardList,
  Database,
  Flag,
  Flame,
  FlaskConical,
  GitBranch,
  Globe,
  LayoutDashboard,
  Megaphone,
  PlaySquare,
  Sparkles,
  Users,
  Workflow,
  Wrench,
  type LucideIcon,
} from 'lucide-react'

export interface NavItem {
  id: string
  path: string
  label: string
  subtitle: string
  icon: LucideIcon
  group: 'analytics' | 'people' | 'automate' | 'suite' | 'testing'
  implemented: boolean
  aliases?: string[]
  description?: string
  plannedFeatures?: string[]
}

export const NAV_ITEMS: NavItem[] = [
  // Analytics (Implemented)
  {
    id: 'product-analytics',
    path: '/product-analytics',
    label: 'Product analytics',
    subtitle: '产品分析',
    icon: BarChart3,
    group: 'analytics',
    implemented: true,
  },
  {
    id: 'web-analytics',
    path: '/',
    label: 'Web analytics',
    subtitle: 'Web 分析',
    icon: Globe,
    group: 'analytics',
    implemented: true,
    aliases: ['/dashboard', '/dashboard/'],
  },
  {
    id: 'marketing-analytics',
    path: '/marketing',
    label: 'Marketing analytics',
    subtitle: '营销分析',
    icon: Megaphone,
    group: 'analytics',
    implemented: true,
  },
  {
    id: 'events',
    path: '/events',
    label: 'Events',
    subtitle: '事件探索',
    icon: Activity,
    group: 'analytics',
    implemented: true,
    aliases: ['/activity'],
  },
  {
    id: 'heatmaps',
    path: '/heatmaps',
    label: 'Heatmaps',
    subtitle: '热力图',
    icon: Flame,
    group: 'analytics',
    implemented: true,
  },
  {
    id: 'session-replay',
    path: '/replay',
    label: 'Session replay',
    subtitle: '会话回放',
    icon: PlaySquare,
    group: 'analytics',
    implemented: true,
  },

  // People (Implemented)
  {
    id: 'people',
    path: '/people',
    label: 'People',
    subtitle: '用户档案',
    icon: Users,
    group: 'people',
    implemented: true,
  },

  // Automate (Implemented)
  {
    id: 'workflows',
    path: '/automate/workflows',
    label: 'Workflows',
    subtitle: '自动化流程',
    icon: GitBranch,
    group: 'automate',
    implemented: true,
    aliases: ['/workflows'],
  },
  {
    id: 'surveys',
    path: '/surveys',
    label: 'Surveys',
    subtitle: '问卷与需求库',
    icon: ClipboardList,
    group: 'automate',
    implemented: true,
  },

  // PostHog Suite (Unimplemented — clearly marked 未加入)
  {
    id: 'dashboards',
    path: '/suite/dashboards',
    label: 'Dashboards',
    subtitle: '自定义看板',
    icon: LayoutDashboard,
    group: 'suite',
    implemented: false,
    description: '允许将多个 Insight 卡片自由拖拽组合、共享团队看板与定时订阅发送。',
    plannedFeatures: ['拖拽式栅格布局与看板模板', '全局日期与属性变量联动', '定期邮件 / Slack 报告订阅'],
  },
  {
    id: 'feature-flags',
    path: '/suite/feature-flags',
    label: 'Feature flags',
    subtitle: '特性开关',
    icon: Flag,
    group: 'suite',
    implemented: false,
    description: '灰度发布、按用户分群或百分比放量控制前端/后端功能开关，支持本地评估与一键回滚。',
    plannedFeatures: ['灰度百分比与多条件放量规则', 'Multivariate 多变体 Payload', '实时评估日志与回滚保护'],
  },
  {
    id: 'experiments',
    path: '/suite/experiments',
    label: 'Experiments',
    subtitle: 'A/B 实验',
    icon: FlaskConical,
    group: 'suite',
    implemented: false,
    description: '基于贝叶斯与频率派统计的 A/B 实验平台，自动计算显著性、样本量与次要护栏指标。',
    plannedFeatures: ['主指标与护栏指标自动统计检验', '样本量预估与置信区间可视化', '基于 Feature Flags 一键分流'],
  },
  {
    id: 'data-pipelines',
    path: '/suite/data-pipelines',
    label: 'Data pipelines',
    subtitle: '数据管道',
    icon: Workflow,
    group: 'suite',
    implemented: false,
    description: '支持数据源导入 (Stripe/Postgres/S3)、实时转换函数与目标目的地推送 (Webhook/Slack/BigQuery)。',
    plannedFeatures: ['外部数据仓库定时同步', 'Realtime Hog Functions 清洗与路由', '失败重试与投递监控面板'],
  },
  {
    id: 'sql-editor',
    path: '/suite/sql-editor',
    label: 'SQL editor',
    subtitle: 'HogQL 查询',
    icon: Database,
    group: 'suite',
    implemented: false,
    description: '直接面向分析库运行 HogQL / SQL 查询、保存视图并与 BigQuery 数据表联查。',
    plannedFeatures: ['SQL 自动补全与查询历史', '表结构 Schema 浏览器', '查询结果保存为可视化卡片'],
  },
  {
    id: 'error-tracking',
    path: '/suite/error-tracking',
    label: 'Error tracking',
    subtitle: '错误追踪',
    icon: Bug,
    group: 'suite',
    implemented: false,
    description: '捕获前端/服务端异常堆栈、Source Map 反解聚合，并与对应用户的 Session Replay 关联。',
    plannedFeatures: ['异常指纹聚合与分配负责人', 'Source Map 堆栈还原', '关联出错前后的会话回放'],
  },
  {
    id: 'llm-analytics',
    path: '/suite/llm-analytics',
    label: 'LLM analytics',
    subtitle: 'LLM 观测',
    icon: Sparkles,
    group: 'suite',
    implemented: false,
    description: '追踪 AI 应用的 Trace、Span、Token 消耗、延迟分布与模型成本。',
    plannedFeatures: ['LLM 调用链 Trace 与 Prompt 预览', 'Token 用量与按模型成本统计', 'TTFT 与 P95 延迟分析'],
  },

  // Single consolidated menu option for ALL testing/sandbox/diagnostic miscellaneous tools
  {
    id: 'testing',
    path: '/testing',
    label: '测试与杂项',
    subtitle: 'Testing & Sandbox',
    icon: Wrench,
    group: 'testing',
    implemented: true,
  },
]

export function findNavItemByPath(pathname: string): NavItem {
  const clean = (pathname || '/').split('?')[0]
  if (clean === '/' || clean === '/dashboard' || clean === '/dashboard/') {
    return NAV_ITEMS.find((i) => i.id === 'web-analytics') || NAV_ITEMS[0]
  }
  const exact = NAV_ITEMS.find((item) => item.path === clean || item.aliases?.includes(clean))
  if (exact) return exact
  return NAV_ITEMS.find((i) => i.id === 'web-analytics') || NAV_ITEMS[0]
}
