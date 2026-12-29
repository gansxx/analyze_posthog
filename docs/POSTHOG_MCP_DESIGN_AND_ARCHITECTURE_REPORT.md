# PostHog MCP 设计调研与 Analyze PostHog 多路由 MCP 架构报告

> 本文参考 [`PostHog/posthog`](https://github.com/PostHog/posthog) 官方 MCP 实现（原独立仓库 `posthog/mcp`，现已合入 monorepo `services/mcp/`，托管网关 `https://mcp.posthog.com/mcp`），梳理其传输层、工具注册、上下文裁剪与凭证分层设计，并结合本仓库现状给出 **Analyze PostHog MCP v2**（多路由 + 动态项目创建与独立 Key 分发）的目标架构与落地规范。

---

## 1. 调研背景与目标

此前本应用的 `/mcp` 端点仅面向 **Survey 被动需求仓库**（服务名固定为 `posthog-survey-demand-mcp`，硬编码 7 个需求消费工具）。当外部应用或 AI Agent 接入 `posthog-stateless-sdk` 时，仍需人工在控制台创建项目并复用单一全局 `INGEST_API_KEY`，无法满足以下需求：

1. **职责边界清晰**：Survey 只是平台能力之一，不应独占根路由 `/mcp`；应按产品域拆分为独立子路由（`/mcp/projects`、`/mcp/surveys`、`/mcp/analytics`），并保留统一聚合入口 `/mcp`。
2. **AI 动态建项与发 Key**：接入 SDK 时，AI 可通过 `create_project` MCP 工具自动创建隔离项目、绑定可选的 `github_repo` 默认问卷，并即时获得一次性签发的项目级 `phk_...` 采集密钥与接入代码模板。
3. **安全最小权限**：严格隔离「MCP 控制面凭证」与「项目级采集面凭证」，防止单个前端应用代理密钥越权操作其他项目或调用 MCP 管理工具。

---

## 2. PostHog 官方 MCP 架构调研

基于官方 monorepo `services/mcp` 与 `https://mcp.posthog.com/mcp` 文档调研，核心设计特点如下：

### 2.1 传输层与托管网关

- **Streamable HTTP（JSON-RPC 2.0，协议版本 `2025-03-26`）**：通过无状态 POST JSON-RPC 提供工具发现与调用，托管端基于边缘网关统一转发并自动路由至 US/EU 数据区域。
- **鉴权方式**：推荐交互式 OAuth，无浏览器场景支持 Personal API Key（`phx_...`）通过 `Authorization: Bearer` 传递，并绑定 `MCP Server` 预设作用域。

### 2.2 工具注册中心（Schema-Driven Registry）

PostHog 在 `services/mcp/schema/` 下维护两套工具定义来源：

- `tool-definitions.json`：手写的核心工作区与交互工具元数据；
- `generated-tool-definitions.json`：从后端 Django ViewSets / OpenAPI 规范自动生成的大量产品工具。

每个工具除 `name`、`description`、`inputSchema`（Zod / JSON Schema）外，均显式声明所属特性分类（`feature`）和权限作用域（`scopes`，例如 `insight:read`、`feature_flag:write`）。

### 2.3 动态上下文裁剪（`getToolsFromContext`）与 URL/Header 控制

面对大量工具，PostHog 并不向每个 Agent 暴露全量集合，而是在请求上下文中动态过滤：

| 控制方式 | 示例 | 作用 |
| :--- | :--- | :--- |
| **`features` 查询参数** | `?features=workspace,surveys` | 仅加载指定特性域的工具组，控制上下文体积 |
| **`tools` 查询参数** | `?tools=dashboard-get,execute-sql` | 精确收敛至白名单工具列表 |
| **只读模式** | `?readonly=true` 或 `x-posthog-read-only: true` | 移除所有写操作工具，防止 Agent 误变更线上状态 |
| **上下文钉住（Pinning）** | `x-posthog-project-id` / `x-posthog-organization-id` | 将当前 MCP 会话默认锁定至指定项目或组织上下文 |

### 2.4 工作区与 Survey 工具命名参考

- **Workspace / Project**：`organizations-get`、`projects-get`、`switch-organization`、`switch-project` 等；
- **Surveys**：`survey-create`、`survey-get`、`survey-launch`、`survey-stop`、`survey-delete`、`survey-stats` 等。

### 2.5 凭证分层模型（`phx_` vs `phc_`）

| 凭证前缀 | 归属 | 能力边界 |
| :--- | :--- | :--- |
| **`phx_`（Personal API Key） / OAuth** | 用户 / 控制面 | 可访问 MCP 服务与管理 API，支持细粒度 scope 控制 |
| **`phc_`（Project Token）** | 项目客户端公开标识 | 仅用于识别项目与上报公开事件，**禁止**调用 MCP 控制面 |
| **Project Secret API Key** | 服务端采集 / 特定嵌入 | 自带项目绑定，无需外部再传入其他项目 ID 即可定向写入 |

> [!NOTE]
> PostHog 官方设计的关键安全启示：**永远不要让客户端或单项目采集密钥获得 MCP 管理面权限**；而管理面签发的项目级密钥在回传后端代理后，应由服务端自动确定目标 `project_id`，避免误写或越权跨项目写入。

---

## 3. 本仓库现状与差距分析

| 维度 | 改造前现状 | 差距 |
| :--- | :--- | :--- |
| **MCP 路由结构** | 仅在 `demo/server.js` 硬编码 `POST /mcp`，`serverInfo.name = posthog-survey-demand-mcp` | Survey 占据根入口，缺少 `/mcp/projects`、`/mcp/analytics` 等模块化路由 |
| **工具注册与过滤** | 7 个 Survey 工具平铺写死在 `MCP_TOOLS` 数组 | 不支持 `?features=`、`?tools=`、`?readonly=true`、`X-Project-Id` 等 PostHog 式过滤 |
| **项目凭证安全** | `src/core/projects.js` 中 `project_token` 为确定性占位符 `phc_${id}` | 无随机 CSPRNG 秘钥、无 SHA-256 哈希存储、无轮换机制 |
| **采集鉴权与隔离** | `requireIngestAuth` 仅校验全局单一 `INGEST_API_KEY` | 无法通过项目级 Key 自动路由并锁定目标 `project_id`，也不支持跨项目写入拒绝 |
| **SDK 代理默认行为** | `createServerProxyHandler` 默认硬编码 `projectId = '1'` | 与项目级 `phk_...` 密钥配合时容易误带 `project_id=1` 触发 403 冲突 |
| **Stdio Bridge** | 仅 `mcp/survey-mcp-server.js` 且硬编码请求 `/mcp` | 缺乏支持多路由与过滤参数的通用 Bridge |

---

## 4. Analyze PostHog MCP v2 目标架构设计

### 4.1 系统拓扑总览

```mermaid
flowchart TB
    Agent["AI Agent / MCP Client (Antigravity / Cursor / Claude / Codex)"]
    Bridge["通用 Stdio Bridge (mcp/posthog-mcp-server.js)"]
    AppProxy["业务后端 S2S 代理 (CF Worker / Node / Cloud Run)"]
    Browser["浏览器前端 SDK (posthog-stateless-sdk.js)"]

    Agent -->|"Streamable HTTP (X-API-Key: MCP_API_KEY)"| Hub["POST /mcp (posthog-platform-mcp)"]
    Agent -->|"项目域"| ProjMcp["POST /mcp/projects (posthog-project-mcp)"]
    Agent -->|"需求域"| SurvMcp["POST /mcp/surveys (posthog-survey-demand-mcp)"]
    Agent -->|"分析域"| AnaMcp["POST /mcp/analytics (posthog-analytics-mcp)"]
    Bridge -->|"--route / --features / --readonly"| Hub

    subgraph Core["src/mcp 模块化注册中心"]
        Registry["registry.js: 路由解析 + ?features/?tools/?readonly + X-Project-Id"]
        ModProj["routes/projects.js (6 tools, project://list)"]
        ModSurv["routes/surveys.js (7 tools, survey://*)"]
        ModAna["routes/analytics.js (1 tool, analytics://overview)"]
        Hub --> Registry
        ProjMcp --> Registry
        SurvMcp --> Registry
        AnaMcp --> Registry
        Registry --> ModProj
        Registry --> ModSurv
        Registry --> ModAna
    end

    Browser -->|"无密钥请求"| AppProxy
    AppProxy -->|"X-API-Key: phk_... (项目级)"| Ingest["POST /api/capture & /api/replay/capture & /api/surveys/responses"]
    ModProj -->|"createProjectWithKey / rotateProjectKey"| Store[("ProjectStore (SHA-256 hash)")]
    Ingest -->|"verifyProjectApiKey -> 强制锁定 project_id"| Store
```

### 4.2 AI 动态创建项目并接入 SDK 时序

```mermaid
sequenceDiagram
    participant AI as AI Agent
    participant MCP as POST /mcp/projects
    participant PS as ProjectStore (+ GCS)
    participant SS as SurveyStore (+ GCS)
    participant Secret as 目标应用后端 Secret
    participant Ingest as POST /api/capture
    participant Ana as POST /mcp/analytics

    AI->>MCP: tools/call create_project(name, app_id, github_repo?)
    MCP->>PS: createProjectWithKey() -> 生成 phc_... 与 phk_... (仅存 SHA-256)
    opt 提供 github_repo 且 create_default_survey != false
        MCP->>SS: createSurvey(app_id, github_repo)
    end
    MCP-->>AI: 返回 project (无 hash)、一次性 credentials.ingest_api_key (phk_...) 及不含明文 Key 的接入模板
    AI->>Secret: 将 phk_... 写入后端环境变量/Secret (严禁写入前端/仓库)
    Secret->>Ingest: 携带 X-API-Key: phk_... 上报事件 (无需强制传 X-Project-Id)
    Ingest->>PS: verifyProjectApiKey(phk_...) -> 校验通过并锁定 project_id
    Ingest-->>Secret: 200 OK (写入对应项目独立桶)
    AI->>Ana: tools/call get_project_metrics(project_id)
    Ana-->>AI: 返回新项目采集指标，确认接入成功
```

### 4.3 多路由与过滤矩阵

| 路由路径 | 别名 | `serverInfo.name` | 默认启用 `features` | 典型用途 |
| :--- | :--- | :--- | :--- | :--- |
| `POST /mcp` | — | `posthog-platform-mcp` | `projects, surveys, analytics` | 全量聚合入口，配合 `?features=` / `?tools=` / `?readonly=true` 动态裁剪 |
| `POST /mcp/projects` | `/mcp/project` | `posthog-project-mcp` | `projects` | AI 动态建项、发 Key、轮换 Key、查看/更新/删除项目 |
| `POST /mcp/surveys` | `/mcp/survey` | `posthog-survey-demand-mcp` | `surveys` | 外部 Agent 被动拉取、认领与回写 Survey 需求队列 |
| `POST /mcp/analytics` | — | `posthog-analytics-mcp` | `analytics` | 读取指定项目的分析看板与事件/会话指标 |
| `GET /mcp*` | — | — | — | 返回 JSON Discovery 清单（携带 `Accept: text/event-stream` 时返回 `405`） |

**Query 参数与请求头**：
- `?features=workspace,surveys`（兼容别名：`workspace` / `project` → `projects`，`survey` → `surveys`）；
- `?tools=create_project,get_project_metrics`（显式工具白名单）；
- `?readonly=true` / `?readonly=1` 或 Header `X-PostHog-Read-Only: true` / `X-MCP-Read-Only: true`（过滤掉全部写操作工具并在调用层拦截）；
- `X-Project-Id` / `X-PostHog-Project-Id` / `?project_id=`（钉住当前会话默认项目上下文）。

### 4.4 三层凭证安全模型

| 层级 | 凭证形式 | 存储方式 | 允许访问 | 禁止访问 |
| :--- | :--- | :--- | :--- | :--- |
| **1. 控制面** | `MCP_API_KEY` / 全局 `INGEST_API_KEY` / `cf-d1-auth` 管理员 JWT | 服务端环境变量 / OAuth | `/mcp*`、`/api/projects*`、`/api/surveys*`、管理 API | 不应暴露给浏览器前端或外部业务仓库 |
| **2. 项目采集面** | `phk_<48-hex>`（`key_id` + `preview` + `created_at`） | 仅存 SHA-256 哈希；明文仅在创建/轮换响应中一次性返回 | `POST /api/capture`、`POST /api/replay/capture`、`POST /api/surveys/responses`（强制锁定对应 `project_id`） | **严禁**访问 `/mcp*` 或 `/api/projects*`（返回 `401`）；携带不匹配的 `X-Project-Id` 返回 `403` |
| **3. 公开项目标识** | `phc_<24-hex>`（默认项目 `'1'` 兼容保留 `phc_proj_1`） | 明文元数据 | SDK 标识与前端配置展示 | 不能单独用于鉴权 |

### 4.5 工具清单与 Schema 概要

#### Projects 域（`feature: 'projects'`, 6 个工具）
| 工具名 | 只读 | Scope | 核心作用 |
| :--- | :---: | :--- | :--- |
| `create_project` | 否 | `project:write` | 创建项目、签发独立 `phk_...` Key、可选自动创建默认 Survey，并返回无明文 Key 的接入模板 |
| `list_projects` | 是 | `project:read` | 列出所有项目及事件/会话/录屏/热力图计数（脱敏，不含 Key 与哈希） |
| `get_project` | 是 | `project:read` | 获取单个项目详情（默认取 `pinnedProjectId` 或 `'1'`） |
| `update_project` | 否 | `project:write` | 更新 `name` / `slug` / `app_id` / `description` |
| `rotate_project_key` | 否 | `project:write` | 为项目重新签发 `phk_...` Key 并立即使旧 Key 失效 |
| `delete_project` | 否（破坏性） | `project:write` | 删除非默认项目并清理内存统计桶（默认项目 `'1'` 受保护） |

Resource：`project://list`

#### Surveys 域（`feature: 'surveys'`, 7 个工具）
| 工具名 | 只读 | Scope | 核心作用 |
| :--- | :---: | :--- | :--- |
| `list_survey_apps` | 是 | `survey:read` | 列出所有 `app_id → github_repo` 绑定及状态计数 |
| `list_demands` | 是 | `survey:read` | 被动拉取需求队列 |
| `get_demand` | 是 | `survey:read` | 获取单条需求详情、问答与审计历史 |
| `claim_demand` | 否 | `survey:write` | 使用唯一 `agent_id` 认领租约并获取 `claim_token` |
| `update_demand_status` | 否 | `survey:write` | 更新需求状态与 GitHub PR 元数据 |
| `release_demand` | 否 | `survey:write` | 释放租约使需求回归 `pending` |
| `create_survey_demand` | 否 | `survey:write` | 通过 MCP 直接写入一条需求 |

Resources：`survey://apps`、`survey://demands/pending`

#### Analytics 域（`feature: 'analytics'`, 1 个工具）
| 工具名 | 只读 | Scope | 核心作用 |
| :--- | :---: | :--- | :--- |
| `get_project_metrics` | 是 | `analytics:read` | 获取指定项目（支持 `channel` 过滤）的看板指标与采集健康度，用于接入后验收 |

Resource：`analytics://overview`

---

## 5. 向后兼容策略

1. **现有单 Key 客户端不变**：全局 `INGEST_API_KEY` 仍可写入任意项目及默认项目 `'1'`；`cf-d1-auth` 管理员会话可继续在沙盒测试。
2. **Survey 专用配置平滑迁移**：`POST /mcp/surveys` 保持 `serverInfo.name = posthog-survey-demand-mcp` 及全部 7 个工具名称与参数签名不变；`mcp/survey-mcp-server.js` 保留为指向通用 Bridge `mcp/posthog-mcp-server.js`（默认 `--route=surveys`）的兼容入口。
3. **默认项目 `'1'` 保护**：默认项目保留 `id: '1'` 与 `project_token: 'phc_proj_1'` 且禁止删除，如需专属 `phk_...` 密钥可通过 `rotate_project_key` 或 `POST /api/projects/1/rotate-key` 签发。
4. **SDK 代理可选 `projectId`**：`createServerProxyHandler` 不再强行注入 `project_id=1`，与项目级 `phk_...` 密钥结合时由服务端自动归属项目，同时仍支持显式传入 `projectId` 以兼容全局 Key 模式。
