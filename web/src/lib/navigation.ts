import {
  Activity,
  BarChart3,
  Bug,
  ClipboardList,
  Database,
  Flag,
  Flame,
  FlaskConical,
  Globe,
  LayoutDashboard,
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
  group: 'core' | 'suite' | 'testing'
  implemented: boolean
  description?: string
  plannedFeatures?: string[]
}

export const NAV_ITEMS: NavItem[] = [
  // Core Analytics (Implemented)
  {
    id: 'web-analytics',
    path: '/',
    label: 'Web analytics',
    subtitle: 'Web 分析',
    icon: Globe,
    group: 'core',
    implemented: true,
  },
  {
    id: 'session-replay',
    path: '/replay',
    label: 'Session replay',
    subtitle: '会话回放',
    icon: PlaySquare,
    group: 'core',
    implemented: true,
  },
  {
    id: 'activity',
    path: '/activity',
    label: 'Activity',
    subtitle: '事件与会话',
    icon: Activity,
    group: 'core',
    implemented: true,
  },
  {
    id: 'heatmaps',
    path: '/heatmaps',
    label: 'Heatmaps',
    subtitle: '热力图',
    icon: Flame,
    group: 'core',
    implemented: true,
  },
  {
    id: 'surveys',
    path: '/surveys',
    label: 'Surveys',
    subtitle: '问卷与需求库',
    icon: ClipboardList,
    group: 'core',
    implemented: true,
  },

  // PostHog Suite (Unimplemented — clearly marked 未加入)
  {
    id: 'product-analytics',
    path: '/suite/product-analytics',
    label: 'Product analytics',
    subtitle: '产品分析',
    icon: BarChart3,
    group: 'suite',
    implemented: false,
    description: 'PostHog 产品分析套件支持灵活的 Trends、Funnels、Retention、Paths、Stickiness 与 Lifecycle 多维查询。',
    plannedFeatures: ['多事件 Trends 趋势与公式对比', '多步骤自定义 Funnel 与转化耗时分布', 'Cohort 留存矩阵 (Retention)', '用户行为路径图 (Paths)'],
  },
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
    id: 'persons-groups',
    path: '/suite/persons-groups',
    label: 'Persons & Groups',
    subtitle: '用户与分群',
    icon: Users,
    group: 'suite',
    implemented: false,
    description: '持久化维护用户档案 ($set/$set_once)、公司/团队 Group 模型以及动态行为 Cohorts。',
    plannedFeatures: ['持久化用户档案与属性合并', 'B2B Group 维度聚合分析', '动态 Cohort 分群规则引擎'],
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
  if (pathname === '/' || pathname === '/dashboard' || pathname === '/dashboard/') {
    return NAV_ITEMS[0]
  }
  const exact = NAV_ITEMS.find((item) => item.path === pathname)
  if (exact) return exact
  return NAV_ITEMS[0]
}
