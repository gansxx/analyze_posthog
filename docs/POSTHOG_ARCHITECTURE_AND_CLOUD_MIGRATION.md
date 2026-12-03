# PostHog 原库整体架构全景与云端迁移架构指南

> 本文基于 [`PostHog/posthog`](https://github.com/PostHog/posthog) 源码（`docker-compose.base.yml`、`docker-compose.dev.yml`、`rust/`、`nodejs/`、`posthog/`、`products/`、`services/`、`livestream/`）梳理其**整体生产架构与核心设计哲学**，并结合不同业务体量给出**云端迁移的推荐产品选型与落地架构方案**。

---

## 1. PostHog 原库整体架构全景

PostHog 本质上是一个**「Rust 边缘高并发采集 + Kafka 异步多车道削峰 + Node.js/Rust 流式摄入 + ClickHouse 列式分析与 S3 冷热分离 + Django/React 模块化应用平台」**的混合架构系统。

### 1.1 系统拓扑总览图

```mermaid
flowchart TB
    Client["客户端 SDK (posthog-js / Mobile / Server SDK / OTel)"] --> Proxy["边缘反向代理 (Caddy / Ingress / Contour)"]

    subgraph Edge["1. 高并发采集与低延迟读网关 (Rust)"]
        Proxy --> Capture["capture (Rust)<br/>/e/ /batch/ /i/v1/analytics"]
        Proxy --> ReplayCap["replay-capture (Rust)<br/>/s/ 录屏快照"]
        Proxy --> CaptureAI["capture-ai / capture-logs (Rust)<br/>LLM 事件 & OTel Logs/Traces"]
        Proxy --> Flags["feature-flags & hypercache-server (Rust)<br/>/flags /array /surveys"]
        Proxy --> Livestream["livestream (Go)<br/>实时 SSE 事件流"]
    end

    subgraph Bus["2. 消息总线与车道隔离 (Kafka / Redpanda)"]
        Capture --> KMain["analytics-events / heatmaps / overflow"]
        ReplayCap --> KReplay["session-recording-snapshots"]
        CaptureAI --> KAI["ai-events / logs / traces"]
    end

    subgraph Ingestion["3. 流式摄入与异步计算 (Node.js & Rust Workers)"]
        KMain --> NodeAnalytics["nodejs: ingestion-analytics<br/>校验 / 清洗 / PersonHog / CDP"]
        KMain --> NodeHeatmaps["nodejs: ingestion-heatmaps<br/>SCALE_FACTOR=16 热力图提取"]
        KReplay --> NodeReplay["nodejs: ingestion-sessionreplay<br/>分块 JSONL + Brotli/Snappy + Console 提取"]
        KAI --> RustIngest["rust: cymbal / logs-ingestion / property-defs-rs"]
        PersonHog["rust: personhog-router / leader / replica / writer<br/>独立 Person 状态读写服务"] <--> NodeAnalytics
        Temporal["Temporal + temporal-django-worker<br/>长周期任务 / 导出 / 定时调度"]
    end

    subgraph Storage["4. 多引擎分层存储"]
        NodeAnalytics --> CH["ClickHouse 集群<br/>events / raw_sessions_v3 / heatmaps / web_*_preaggregated"]
        NodeHeatmaps --> CH
        NodeReplay --> S3["对象存储 (S3 / MinIO)<br/>Session Replay 压缩分块文件"]
        NodeReplay --> CH
        PersonHog --> PG["PostgreSQL<br/>Team / User / Person / FeatureFlag / Dashboard"]
        Flags <--> Redis["Redis / Valkey 集群<br/>HyperCache / 限流 / 实时开关"]
        DjangoWeb["Django Web API + HogQL (posthog/ & products/)"] <--> PG
        DjangoWeb <--> CH
        DjangoWeb <--> Redis
        RecordingAPI["nodejs: recording-api"] <--> S3
        RecordingAPI <--> CH
    end

    DjangoWeb --> Frontend["React + Kea 前端应用 (frontend/)"]
    RecordingAPI --> Frontend
```

---

### 1.2 核心子系统与原仓目录对照表

| 层级 | 核心服务 / 模块 | 原仓关键路径 | 核心职责与技术栈 |
| :--- | :--- | :--- | :--- |
| **边缘网关** | `proxy` / Ingress | `docker-compose.base.yml` | 统一路由 `/e/`、`/batch/`、`/s/`、`/flags/`、`/array/*`、`/i/v1/logs`、`/livestream` 至专用微服务 |
| **高吞吐采集** | `capture` / `replay-capture` / `capture-ai` / `capture-logs` | `rust/capture/`<br>`rust/capture-logs/` | Rust + Axum：解压缩（gzip/lz64）、Token 格式校验、客户端时钟偏差（`sent_at`）校准、限流与 Overflow 分流，直接投递 Kafka |
| **低延迟配置/开关** | `feature-flags` / `hypercache-server` | `rust/feature-flags/`<br>`rust/hypercache-server/` | Rust + Redis/Valkey：毫秒级响应 `/flags` 与远程配置 `/array/*`，彻底避开 Django 主进程阻塞 |
| **实时流推送** | `livestream` | `livestream/` | Go 服务：消费 Kafka 实时事件并通过 SSE 推送给前端实时活动流与活跃访客地图 |
| **分析与热力图摄入** | `ingestion-analytics` / `ingestion-heatmaps` | `nodejs/src/ingestion/pipelines/analytics/`<br>`nodejs/src/ingestion/pipelines/heatmaps/` | Node.js Pipeline 框架：标准化事件、Bloat 剥离、`elements_chain` 编码、热力图 `SCALE_FACTOR=16` 抽取、Hog 转换与 CDP Webhook |
| **录屏摄入与回放** | `ingestion-sessionreplay` / `recording-api` | `nodejs/src/ingestion/pipelines/sessionreplay/`<br>`nodejs/src/session-replay/recording-api/` | 消费 rrweb `$snapshot`，按会话聚合成 `[windowId, event]` JSONL 块并 Snappy/Brotli 压缩写入 S3，提取 Console 日志与活跃度分段存入 ClickHouse |
| **独立用户状态层** | `personhog-*`（leader / replica / router / writer / identity） | `rust/personhog-*/`<br>`packages/personhog-proto/` | Rust gRPC 服务群：将 `Person` / `DistinctId` 的高并发读写与合并从通用 PostgreSQL/Node.js 中抽离为独立可水平扩展状态层 |
| **元数据与错误跟踪** | `property-defs-rs` / `cymbal` / `kafka-deduplicator` | `rust/property-defs-rs/`<br>`rust/cymbal/` | Rust：属性定义异步发现、SourceMap 反解与异常聚合（Error Tracking）、Kafka 去重 |
| **应用平台与查询语义层** | `web`（Django + HogQL）& `products/*` | `posthog/`<br>`posthog/hogql/`<br>`products/*` | Django + DRF + HogQL 编译器：将统一 SQL 语义安全翻译为多租户隔离的 ClickHouse SQL，各业务域按 `products/<name>/` 隔离并通过 `facade/api.py` + `hoglint` 治理边界 |
| **编排与调度** | `temporal` & `temporal-django-worker` | `products/*/backend/temporal/` | 负责批量导出（Batch Exports）、数据仓库同步、预聚合（`web_analytics` 预计算）与清理任务 |

---

### 1.3 五大核心架构设计剖析

1. **采集与计算解耦（Write-Path Isolation）**：
   Rust `capture` 不做任何重型业务查询，只完成解压、时钟修正与路由；高体积的 `$snapshot`（Session Replay）和普通分析事件走不同端点与 Kafka Topic，防止录屏大报文挤占业务埋点吞吐；单团队突发流量则通过 `rate-limit-to-overflow` 切入 Overflow 车道，保障全局 SLA。
2. **Personless Events 与 PersonHog 状态分离**：
   对于匿名网页浏览，通过 `$process_person_profile: false` 跳过 PostgreSQL Person 写入，直接用 `(team_id, distinct_id)` 的确定性 UUIDv5 落盘 ClickHouse；而需要用户档案合并时由独立 `personhog-*` 集群承载，大幅降低 Postgres IOPS 压力。
3. **ClickHouse `AggregatingMergeTree` 预聚合（`raw_sessions_v3`）**：
   网页会话指标（入口/退出页、渠道归因、跳出率 `$is_bounce`）并非每次查询全表扫描 `events`，而是通过 Kafka 引擎 + 物化视图实时增量写入 `raw_sessions_v3` 聚合状态表，使 Web Analytics 看板在百亿行级下保持亚秒响应。
4. **Session Replay 冷热分离（S3 Block + ClickHouse Index）**：
   原始 DOM 快照体积极大但仅在“观看单个回放”时点查。PostHog 将多批 `$snapshot` 在内存中按会话合并为 JSONL 块并用 Brotli/Snappy 压缩，整块直存对象存储（S3/OSS），ClickHouse 仅保留极轻量的起止时间、活跃时长（`active_milliseconds`）、点击数、URL 列表与 S3 Block 索引（`block_url` + 字节偏移）。
5. **Monolith 的模块化约束（`products/` + Turbo + Hoglint）**：
   虽然 Django 层是单体仓库，但通过 `products/<product>/facade/`、冻结 dataclass 契约、`db_routing.yaml` 物理库路由以及 `hoglint` 静态边界检查，实现多团队按业务模块独立演进与 CI 选择性测试。

---

## 2. 迁移到云端：推荐产品与分级架构

在云上直接原封不动部署全套自托管 PostHog（Kafka + ZooKeeper + ClickHouse 集群 + Temporal + Elasticsearch/OpenSearch + 20 余个微服务），运维复杂度和固定底噪成本极高。建议根据**日均事件量与团队运维能力**采用以下分级云架构。

### 2.1 选型决策矩阵

| 维度 | 方案 A：轻量化 Serverless 云架构（推荐起步） | 方案 B：标准云原生托管架构（中大型自建） | 方案 C：直接使用 PostHog Cloud（SaaS） |
| :--- | :--- | :--- | :--- |
| **适用规模** | **< 500 万事件/天**（初创 / 独立业务线 / 仅 Web 分析 + Replay） | **500 万 ~ 1 亿+ 事件/天**（强数据合规 / 私有化 / 定制数据湖） | 任意规模且允许数据出境（US/EU） |
| **基础设施运维** | **极低**（无 K8s、无自建 Kafka/CH） | **中等**（全托管 PaaS + K8s 无状态容器） | **零运维** |
| **本仓库代码复用度** | **直接复用** `src/core/` 无状态引擎 + Session Replay 打包器 | 以本仓库逻辑作 Edge/Worker，或部署官方 Helm Chart 裁剪版 | 仅接入官方 `posthog-js` SDK |
| **预估月度起底成本** | 极低（按量付费，约 \$50–\$300/月） | 中高（ClickHouse + Kafka + K8s 起底约 \$1,500+/月） | 按事件量与录屏条数阶梯计费（有免费额度） |

---

### 2.2 方案 A：轻量化 Serverless 云架构（直接承载本项目无状态核心）

如果你只需要**网页埋点分析（Web Analytics）+ 热力图 + Session Replay**，无需运行庞大复杂的全套 PostHog 微服务，可直接将本项目的 `src/core/` 部署到无服务器计算层 + 全托管数据服务：

```mermaid
flowchart LR
    Browser["浏览器端 SDK<br/>(posthog-js / 精简采集脚本)"] --> EdgeGW["边缘函数 / API 网关<br/>(Cloudflare Workers / 阿里云 ESA / Vercel)"]
    EdgeGW -->|"实时响应 200"| Queue["Serverless 消息队列<br/>(CF Queues / AWS SQS / 阿里云 MNS·RocketMQ)"]
    Queue --> Worker["无状态消费函数 (运行本项目的 src/core/)<br/>校验 / 时钟校准 / elements_chain / 热力图 / Replay Brotli 分块"]
    Worker -->|"events / heatmaps / replay_meta"| CH["托管 ClickHouse<br/>(ClickHouse Cloud / Tinybird / 阿里云 ClickHouse Serverless)"]
    Worker -->|"Brotli 压缩录屏块"| Obj["对象存储 (零/低出口流量)<br/>(Cloudflare R2 / 阿里云 OSS / 腾讯云 COS)"]
    CH <--> App["查询 API & 看板<br/>(Next.js / Serverless API + Neon Postgres / RDS PG)"]
    Obj <--> App
```

#### 推荐云产品清单（按地区生态对照）

| 组件角色 | 海外云生态推荐（AWS / Cloudflare / Vercel 组合） | 国内云生态推荐（阿里云 / 腾讯云生态） | 选型理由 |
| :--- | :--- | :--- | :--- |
| **边缘采集网关 + 无状态提取** | **Cloudflare Workers** 或 **Vercel Functions** | **阿里云函数计算 FC** / **腾讯云 SCF** + API 网关 | 本项目 `src/core/` 零外部依赖、冷启动 <20ms，天然适配 Serverless 弹性扩容 |
| **异步削峰队列** | **Cloudflare Queues** 或 **AWS SQS** + Lambda | **阿里云轻量消息队列 (MNS / RocketMQ Serverless)** / **腾讯云 TDMQ** | 替代重型 Kafka，抗住突发流量并实现批量拉取（Batch Consume） |
| **分析型列式库（核心）** | **ClickHouse Cloud (Scale/Development)** 或 **Tinybird** | **阿里云云数据库 ClickHouse（企业/Serverless 版）** 或 **火山引擎 ByteHouse** | 完美原生支持 `AggregatingMergeTree`、`raw_sessions_v3` 物化视图及异步插入（`async_insert=1`） |
| **Session Replay 块存储** | **Cloudflare R2**（首推）或 **AWS S3** | **阿里云 OSS** / **腾讯云 COS**（搭配 CDN 回源） | Brotli 分块直写对象存储；**Cloudflare R2 免收公网出口流量费**，回放成本可降 70%+ |
| **配置与用户元数据库** | **Neon Postgres** / **Supabase** + **Upstash Redis** | **阿里云 RDS PostgreSQL** + **云数据库 Tair (Redis)** | 仅存储团队配置、API Key、自定义渠道规则与高频读取缓存 |

---

### 2.3 方案 B：中大型标准云原生架构（全栈对标 PostHog 生产形态）

当需要承载 **Error Tracking、Feature Flags 毫秒级分流、CDP 实时 Webhook、高并发 Person 合并** 或迁移完整 `PostHog/posthog` 仓库上云时，强烈建议**所有有状态中间件全部采用云厂商全托管 PaaS**，Kubernetes 仅托管无状态计算节点：

| 原仓组件 | 云上托管替代产品（海外推荐） | 云上托管替代产品（国内推荐） | 关键架构建议 |
| :--- | :--- | :--- | :--- |
| **K8s 计算底座** | **AWS EKS** / **GCP GKE**（配合 Karpenter 自动扩缩） | **阿里云 ACK** / **腾讯云 TKE**（NodePool + Spot 节点） | 将 `capture`、`feature-flags`、`ingestion-*` 独立节点池隔离，避免 OOM 互相波及 |
| **Kafka 消息总线** | **AWS MSK (Managed Kafka)** 或 **Confluent Cloud** / **WarpStream** | **阿里云云消息队列 Kafka 版** / **腾讯云 CKafka** | 按 Topic 物理隔离：`events_json`、`session_recording_snapshot_events`、`overflow` 独立分区与保留期 |
| **ClickHouse 分析集群** | **ClickHouse Cloud**（存算分离） | **火山引擎 ByteHouse** / **阿里云 ClickHouse 企业版** | **切忌自建裸机 ClickHouse 主从集群**，存算分离可独立扩展存储且免去 ZooKeeper/Keeper 运维 |
| **PostgreSQL 事务库** | **AWS Aurora PostgreSQL** / **RDS Multi-AZ** | **阿里云 RDS PostgreSQL 高可用版** | 与 `personhog` 读副本配合，连接池前挂 PgBouncer |
| **Redis / Valkey 缓存** | **AWS ElastiCache (Valkey)** / **Memorystore** | **阿里云 Tair (兼容 Redis 7/Valkey)** | 拆分两个实例：**非持久化缓存实例**（HyperCache / Feature Flags）与**持久化队列/状态实例** |
| **对象存储 (Replay / 导出)** | **AWS S3 + KMS**（配生命周期规则） | **阿里云 OSS + KMS** / **腾讯云 COS** | 启用 Bucket 级生命周期（例如 30 天自动转低频/90 天自动过期删除） |
| **任务编排 Temporal** | **Temporal Cloud** | 自托管 Temporal Server + RDS PG（ACK 内运行） | 优先用 Temporal Cloud 省去复杂的 Elasticsearch/Visibility 索引运维 |
| **可观测性** | **Datadog** / **Grafana Cloud**（OTel 直出） | **阿里云 SLS + ARMS / Prometheus** | 原仓已内置 OpenTelemetry（`otel-collector`）与 Prometheus 指标 |

---

### 2.4 云迁移关键成本与稳定性避坑指南

1. **Replay 必须做“先聚合分块再写对象存储”**：
   浏览器每 ~1s 上报一次 `$snapshot`，若每次请求直写一个 S3/OSS 小文件，会产生天量 `PUT` 请求费（比存储费贵 10 倍以上）。应严格沿用 PostHog 的设计：在消费端（或队列批处理窗口）按 `session_id` 聚合成 **1–5 MB 或会话级 JSONL 块 + Brotli 压缩** 后再一次性写入 S3/R2/OSS。
2. **ClickHouse 开启 `async_insert` 与合理分区**：
   低频或实时单条写入会触发 ClickHouse `Too many parts` 异常。Serverless 写入端建议开启 `async_insert=1, wait_for_async_insert=0`，或由队列消费者攒批（如每 1,000 条 / 每 2 秒 Flush 一次）。
3. **跨云回放带宽陷阱**：
   Session Replay 回放会频繁拉取几百 KB 至几 MB 的压缩块。若使用 AWS S3，公网回放出口流量费（~\$0.09/GB）在大流量下非常可观；优先选用 **Cloudflare R2（零出口费）** 或在同地域 CDN/内网代理层做缓存。
4. **隐私与数据合规（PII 治理）**：
   - 前端开启敏感输入框遮罩（`maskAllInputs`），避免密码/身份证/银行卡进入 `$snapshot`。
   - 服务端启用 `anonymizeIps`（本仓库 `processWebAnalyticsEvent({ anonymizeIps: true })` 已内置），并利用 ClickHouse `TTL timestamp + INTERVAL 90 DAY` 与对象存储 Lifecycle 统一自动化清理过期数据。
5. **渐进式迁移路线（推荐三步走）**：
   - **Phase 1（1–2 天上线）**：以本项目 `src/core/` 为核心部署 Serverless 采集 + 托管 ClickHouse + R2/OSS，跑通 Web Analytics、热力图与 Session Replay 闭环。
   - **Phase 2（业务增长期）**：引入队列 Overflow 车道隔离与 `raw_sessions_v3` 物化视图预聚合，支撑千万级日事件查询。
   - **Phase 3（全平台能力）**：按需引入 `feature-flags`（Rust + Redis）与 Error Tracking（SourceMap 解析），或平滑对接完整 PostHog Helm/Cloud 集群。
