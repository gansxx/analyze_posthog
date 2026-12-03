# GCP 极简低成本架构与成本分析报告（方案 B 实装版）

> 本文基于已实际部署至 Google Cloud Platform（项目 `gen-lang-client-0768696808`，区域 `us-central1`）的 **PostHog 无状态 Web Analytics & Session Replay** 服务编写，涵盖实时架构拓扑、已部署资源清单、全链路实测结果与分档成本估算。

---

## 1. 架构总览（1 个计算服务 + 2 个有状态服务）

本架构以**“成本最优、零常驻固定底噪、最少有状态服务、零第三方 npm 依赖”**为原则，砍掉了 Load Balancer、Cloud SQL、Memorystore (Redis)、ClickHouse 与 Pub/Sub/Kafka，仅保留：
- **1 个无状态计算服务**：**Cloud Run**（`posthog-web-analytics`），同时承担埋点采集、无状态清洗（[src/core/pipeline.js](../src/core/pipeline.js)）、Session Replay Brotli 分块、动态云端配置与测试面板，以及看板展示。
- **2 个按量计费有状态服务**：
  1. **Cloud Storage (GCS)**：存储 gzip 压缩的事件批文件（`.jsonl.gz`）与 Brotli 压缩的 Session Replay 分块（`.jsonl.br`），并配置 30 天自动过期删除。
  2. **BigQuery**：按 `timestamp` 按天分区（90 天自动过期）并按 `channel_type, event` 聚簇的分析表；**只使用免费的 Batch Load Job 从 GCS 批量导入**，不使用按流量收费的 Streaming Insert。

```mermaid
flowchart LR
    Browser["浏览器 / 测试台<br/>(批量上报 /api/capture & /api/replay/capture)"] --> CR["Cloud Run (posthog-web-analytics)<br/>min-instances=0 | 512Mi | 1 vCPU | 并发=80"]
    CR -->|"内存攒批 + SIGTERM 刷盘<br/>(.jsonl.gz & .jsonl.br)"| GCS["Cloud Storage (有状态 #1)<br/>posthog-analytics-gen-lang-client-0768696808<br/>30 天 Lifecycle 自动删除"]
    GCS -->|"免费 Batch Load Job<br/>(手动触发或 Cloud Scheduler)"| BQ["BigQuery (有状态 #2)<br/>posthog_analytics.events<br/>按天分区 + 90 天过期"]
    CR -.->|"Metadata Server OAuth2<br/>无密钥零依赖鉴权"| GCS
    CR -.->|"SQL 汇总查询"| BQ
```

---

## 2. 已部署资源与实测验证记录

### 2.1 已创建的 GCP 资源清单

| 资源类型 | 名称 / 标识 | 区域 | 关键配置 |
| :--- | :--- | :--- | :--- |
| **Cloud Run 服务** | `posthog-web-analytics`（Revision `00001-7wl`） | `us-central1` | `min-instances=0`, `max-instances=3`, `1 vCPU`, `512Mi`, `concurrency=80`, 公网 HTTPS 入口：`https://posthog-web-analytics-154630058653.us-central1.run.app` |
| **Artifact Registry** | `cloud-run-source-deploy` | `us-central1` | 存储 Cloud Build 构建的 `node:20-alpine` 极简容器镜像 |
| **Cloud Storage Bucket** | `gs://posthog-analytics-gen-lang-client-0768696808` | `US-CENTRAL1` | `STANDARD` 存储类，Uniform Bucket-Level Access，已绑定 **30 天自动删除** Lifecycle 规则 |
| **BigQuery 数据集 & 表** | `gen-lang-client-0768696808.posthog_analytics.events` | `us-central1` | 按 `timestamp` `DAY` 分区（90 天过期），聚簇字段 `channel_type, event` |

### 2.2 线上全链路轻量测试实测结果

部署完成后调用 `POST /api/cloud/test` 的实测结果（总耗时 `5459 ms`）：

| 测试步骤 | 状态 | 耗时 | 实测详情 |
| :--- | :--- | :--- | :--- |
| **1. GCP 认证鉴权 (OAuth2)** | ✅ OK | `201 ms` | `authSource=metadata-server`（Cloud Run 原生免密钥鉴权） |
| **2. GCS 连通性 & 压缩写入测试** | ✅ OK | `495 ms` | 写入 `gs://posthog-analytics-gen-lang-client-0768696808/events/_cloud_test/test_1796297724500.jsonl.gz`（`394 B`） |
| **3. BigQuery 免费批量导入 (Batch Load)** | ✅ OK | `3704 ms` | `jobId=job_A-2FR-8_-rTggwYDJ83thYyr5-AA`, `state=DONE`, `outputRows=1` |
| **4. BigQuery SQL 汇总查询验证** | ✅ OK | `1059 ms` | `totalEvents=1, uniqueUsers=1, totalSessions=1, bytesProcessed=64` |

---

## 3. Demo 动态配置与云端测试能力说明

在 [demo/gcp-cloud.js](../demo/gcp-cloud.js)、[demo/server.js](../demo/server.js) 与前端「☁️ GCP 云端配置与测试」标签页中，已新增以下能力（仍保持**零第三方 npm 依赖**）：

1. **动态配置热更新（`GET /api/cloud/status`、`POST /api/cloud/config`）**：
   - 可在界面中实时修改 `enabled`、`autoFlush`、`projectId`、`region`、`gcsBucket`、`gcsEventsPrefix`、`gcsReplayPrefix`、`bqDataset`、`bqTable`、`flushBatchSize`、`flushIntervalMs`，无需重启服务即可生效。
2. **轻量云端测试（`POST /api/cloud/test`）**：
   - 一键完成「Metadata Server 鉴权 → 合成模拟 `$pageview` 经 `src/core` 清洗并 gzip 压缩写 GCS → BigQuery 免费 Batch Load → SQL 验证查询」全链路体检。
3. **手动控制与优雅刷盘**：
   - 支持手动 `POST /api/cloud/flush` 与 `POST /api/cloud/bq-load`；
   - 服务端监听 `SIGTERM` / `SIGINT`，在 Cloud Run 缩容至 0 前将内存残留事件刷入 GCS。

---

## 4. 成本分析与分档预算估算（`us-central1`）

### 4.1 为什么选择了这些“零底噪”设计？

1. **为什么选 `us-central1`？**
   - 属于 GCP Tier 1 最低定价区，且享受 **Cloud Run、GCS、BigQuery 完整 Always Free 免费额度**。
2. **为什么不用 Load Balancer / Cloud SQL / Redis？**
   - Cloud Load Balancing 转发规则固定月租约 **\$18+/月**；Cloud SQL 最小实例约 **\$10–\$15/月**；Memorystore 最小实例约 **\$30+/月**。全部砍掉后，**空载月固定成本直接归零（\$0）**。
3. **为什么用 GCS + BigQuery Batch Load 而不是 Streaming Insert？**
   - BigQuery Streaming Insert 按写入量计费（\$0.05/GB），而 **从 GCS 执行 Batch Load 导入 BigQuery 完全免费（\$0）**。

### 4.2 不同流量规模下的预估月度账单（USD）

> 以下按 GCP `us-central1` 公开按量计费模型与 Always Free 额度估算（实际账单以 GCP Billing 控制台为准）：

| 计费项 | GCP 免费额度（Always Free） | 场景 1：测试 / 个人项目<br>（`< 1 万事件/天`） | 场景 2：小微业务<br>（`10 万事件/天` ≈ 300 万/月） | 场景 3：中型业务<br>（`100 万事件/天` ≈ 3,000 万/月） |
| :--- | :--- | :--- | :--- | :--- |
| **Cloud Run 计算** | 每月 180,000 vCPU-s + 360,000 GiB-s + 200 万次请求 | **\$0.00**（完全在免费额度内） | **\$0.00 – \$1.50** | **\$5 – \$15** |
| **Cloud Storage (GCS)** | `us-central1` 每月 5 GB Standard 存储（30 天过期） | **\$0.00**（约几十 MB） | **\$0.00 – \$0.20**（压缩后 < 5 GB） | **\$0.50 – \$2.00** |
| **BigQuery 导入 (Batch Load)** | **Batch Load 永久免费** | **\$0.00** | **\$0.00** | **\$0.00** |
| **BigQuery 存储** | 每月前 **10 GB** 免费（\$0.02/GB/月） | **\$0.00** | **\$0.00**（< 3 GB） | **\$0.10 – \$0.40** |
| **BigQuery 查询** | 每月前 **1 TB** 扫描免费（\$5/TB） | **\$0.00** | **\$0.00**（分区+聚簇下每次几 MB） | **\$0.00 – \$1.00** |
| **Artifact Registry 镜像存储** | 每月前 0.5 GB 免费（`node:20-alpine` 仅 ~50 MB） | **\$0.00** | **\$0.00** | **\$0.00** |
| **预估总月费** | — | **≈ \$0.00 / 月** | **≈ \$0 – \$2 / 月** | **≈ \$6 – \$18 / 月** |

> [!TIP]
> **后续平滑演进路径**：
> 若未来需要每小时自动把 GCS 数据导入 BigQuery，可在 GCP 控制台用 **Cloud Scheduler**（每月前 3 个 Job 免费）定时 `POST https://posthog-web-analytics-154630058653.us-central1.run.app/api/cloud/bq-load`，无需增加任何新服务。
