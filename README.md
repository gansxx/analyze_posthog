# PostHog Stateless Web Analytics & Session Replay Core

从 [`PostHog/posthog`](https://github.com/PostHog/posthog) 提取的**网页数据分析与 Session Replay 核心无状态管线**，已完全解耦 PostgreSQL、ClickHouse、Kafka、Redis 与 Sentry，零第三方 npm 依赖（基于 Node.js >= 20 原生 ESM 与 `node:zlib` 运行）。

## 包含内容

1. **核心无状态提取引擎**（[src/core/](file:///g:/projects/web_project/analyze_posthog/src/core)）
   - `timestamp.js`：时钟偏差校准（`sent_at` skew）、`offset` 覆盖与 23h 未来截断
   - `validation.js`：元数据/属性长度校验、非法 `distinct_id` 过滤、`$process_person_profile` 决策与 UUIDv5
   - `elements-chain.js`：DOM `$elements` 裁剪、`elements_chain` 编码与反向解析
   - `properties.js`：Bloat 冗余剥离、URL/UTM/34+ 广告点击 ID 解析、`$set` / `$set_once`（`$initial_*`）自动提升
   - `heatmap.js`：`SCALE_FACTOR = 16` 热力图分桶与 `scrolldepth` 合成
   - `channel-type.js`：内嵌 PostHog 官方 1,559 条 `channel_definitions.json`（含 AI 来源）渠道归因决策树
   - `session-aggregator.js`：对标 `sessions_v3` 的无状态会话聚合（PV 优先 Entry/Exit、`$is_bounce`、`$session_duration`）
   - `session-replay.js`：rrweb `$snapshot` 标准化、活跃度分段（5s 静默阈值）、Console 日志（`rrweb/console@1`）提取、JSONL `[windowId, event]` 打包与 Brotli 压缩/解压
   - `dashboard-metrics.js`：无状态看板聚合器（UV/PV/会话/跳出率、时间趋势、渠道归因、转化漏斗、Top Pages、设备分布、Core Web Vitals 与录屏健康度）
   - `pipeline.js`：`processWebAnalyticsEvent` 与 `processWebAnalyticsBatch` 统一入口
2. **架构与数据结构文档**
   - [docs/POSTHOG_WEB_ANALYTICS_DATA_STRUCTURE.md](file:///g:/projects/web_project/analyze_posthog/docs/POSTHOG_WEB_ANALYTICS_DATA_STRUCTURE.md)：网页分析解耦架构与收集数据结构详解
   - [docs/POSTHOG_ARCHITECTURE_AND_CLOUD_MIGRATION.md](file:///g:/projects/web_project/analyze_posthog/docs/POSTHOG_ARCHITECTURE_AND_CLOUD_MIGRATION.md)：PostHog 原库整体架构全景与云端迁移推荐产品及分级架构方案
3. **可视化交互测试实例 & 数据看板**（[demo/](file:///g:/projects/web_project/analyze_posthog/demo)）
   - 交互沙盒（`/`）：左侧为拟真 Web 应用交互沙盒，右侧提供 Raw vs Processed 对比、DOM Elements Chain、16px 网格热力图、Sessions v3 & 渠道归因、以及 **Session Replay 回放器**
   - 数据看板（`/dashboard`）：独立 PostHog 风格 Analytics Dashboard，提供 6 项核心 KPI、SVG 流量趋势图、渠道归因环形图、3 步转化漏斗、热门页面表、事件与设备分布、Core Web Vitals、录屏压缩统计，以及**内置 Session Replay 录屏列表与可视化回放器**（支持按渠道联动过滤、倍速与跳过静默回放、一键注入多渠道演示数据）

## 快速开始

```bash
# 运行核心模块单元测试
npm test

# 启动可视化测试实例（默认端口 3000，可通过 PORT 环境变量修改）
npm run demo
```
