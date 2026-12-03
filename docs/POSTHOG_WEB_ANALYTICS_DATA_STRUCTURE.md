# PostHog 网页数据分析核心无状态提取与数据结构规范

> 本文档基于 [`PostHog/posthog`](https://github.com/PostHog/posthog) 源码提取并总结其**网页数据分析（Web Analytics）**在数据捕获、清洗标准化、DOM 元素链编码、热力图分桶、流量归因与会话聚合中的**核心无状态计算逻辑**，并完整说明其收集与衍生的全部数据结构。

---

## 1. 概述与数据库解耦设计

在 PostHog 完整生产架构中，网页分析事件流经 **Rust Capture (`rust/capture`) → Kafka → Node.js Ingestion (`nodejs/src/ingestion`) → PostgreSQL / Redis / ClickHouse (`posthog/models` & `posthog/hogql`)**。其中真正决定「**收集什么数据、如何清洗标准化、如何构造特征与归因**」的核心算法几乎全部是**纯函数、无状态**的；而数据库、消息队列与缓存主要用于持久化、跨请求 Person 合并、配额计费与分布式查询加速。

### 1.1 架构对比

```mermaid
flowchart LR
    subgraph Upstream["PostHog 完整有状态架构"]
        B1["浏览器 SDK (posthog-js)"] --> R1["Rust Capture"]
        R1 --> K1["Kafka Topics"]
        K1 --> N1["Node.js Ingestion Pipeline"]
        N1 <--> PG["PostgreSQL (Team / Person / Group)"]
        N1 <--> RD["Redis (Cookieless / RateLimit)"]
        N1 --> CH["ClickHouse (events / raw_sessions_v3 / heatmaps)"]
        CH --> HQ["HogQL 查询引擎 (sessions_v3 / channel_type)"]
    end

    subgraph Stateless["本项目提取的纯无状态核心 (src/core/)"]
        B2["原始事件 JSON (Capture Payload)"] --> P1["1. 元数据校验 & Person 模式判定"]
        P1 --> P2["2. 时间戳校准 (Clock Skew & 23h Clamp)"]
        P2 --> P3["3. 属性清洗 / Bloat 剥离 / URL & UTM 解析"]
        P3 --> P4["4. $set / $set_once ($initial_*) 自动提升"]
        P4 --> P5["5. 热力图与滚动深度提取 (SCALE_FACTOR=16)"]
        P5 --> P6["6. DOM elements_chain 序列化与解析"]
        P6 --> P7["7. ProcessedEvent 输出"]
        P7 --> P8["8. 无状态会话聚合 & 渠道归因 (Sessions v3)"]
    end
```

### 1.2 解耦边界清单（已剥离 vs 已提取）

| 能力维度 | 原仓有状态 / 数据库依赖（已剥离） | 提取的无状态纯计算逻辑（已保留） |
| :--- | :--- | :--- |
| **事件接入与队列** | Kafka 消费者/生产者、S3 Overflow、Token/Team 查库鉴权 | `processWebAnalyticsEvent` / `processWebAnalyticsBatch` 纯内存流水线 |
| **时间戳归一化** | Rust Capture 服务端配置开关与 Prometheus 埋点 | `sent_at` 时钟偏差校准（`skew = sent_at - now`）、`offset` 覆盖、23 小时未来时间截断、`0..9999` 年越界保护 |
| **用户标识 (Person)** | PostgreSQL `posthog_person` / `distinct_id` 合并写库、Redis 缓存 | 非法 ID 过滤（`isDistinctIdIllegal`）、`$process_person_profile` 决策、确定性 UUIDv5（`uuidFromDistinctId`）、`$set` / `$set_once`（`$initial_*`）属性提升 |
| **DOM 元素链** | ClickHouse `elements_chain` 列存储与 Sentry 异常上报 | `$elements` 裁剪（`text ≤ 400`, `href ≤ 2048`）、排序转义编码（`elementsToString`）与反向解析（`chainToElements`） |
| **热力图与滚动深度** | Kafka `heatmaps` Topic 与 ClickHouse 热力图表写入 | `SCALE_FACTOR = 16` 坐标分桶缩放、`$prev_pageview_pathname` + `$prev_pageview_max_scroll` 合成 `scrolldepth` 事件 |
| **渠道归因** | ClickHouse `channel_definition_dict` 字典与自定义规则表 | 完整加载上游 1,559 条 `channel_definitions.json` 规则与 `AI_SOURCES`，纯内存 O(1) 匹配默认/自定义渠道决策树 |
| **会话聚合** | ClickHouse `AggregatingMergeTree` (`raw_sessions_v3`) 与物化视图 | 基于 `$session_id` 的内存归约器：Pageview 优先的 Entry/Exit 提取、`$is_bounce` 精确公式、`$session_duration` 与计数去重 |

---

## 2. 网页端采集事件总览（Event Catalog）

PostHog 网页端（`posthog-js`）在常规用户交互中主要采集以下标准事件（`$` 前缀为系统保留事件）及自定义业务事件：

| 事件名 (`event`) | 触发时机 | 关键采集属性 | 核心用途 |
| :--- | :--- | :--- | :--- |
| **`$pageview`** | 首次加载或 SPA 路由切换 | `$current_url`, `$host`, `$pathname`, `$referrer`, `$referring_domain`, `$pageview_id`, `utm_*`, `gclid`/`fbclid` 等广告 ID, `$viewport_*`, `$screen_*` | PV 统计、着陆页/退出页、流量渠道归因、会跳率计算 |
| **`$pageleave`** | 离开当前页面或 SPA 路由跳转前 | `$current_url`, `$prev_pageview_pathname`, `$prev_pageview_max_scroll`, `$prev_pageview_max_content`, `$heatmap_data` | 页面停留与退出统计、提取上一页滚动深度（`scrolldepth`） |
| **`$autocapture`** | 点击、输入变更、表单提交等交互 | `$event_type` (`click`/`change`/`submit`), `$elements` 或 `$elements_chain`, `$external_click_url`, `$ce_version` | 无埋点交互分析、DOM 元素链检索、非跳出会话判定 |
| **`$rageclick`** | 短时间内同一区域连续快速点击（如 1s 内 3+ 次） | `$elements` / `$elements_chain`, `$current_url`, 坐标（常同步写入 `$heatmap_data`） | 发现交互卡顿或失效按钮（挫败信号） |
| **`$dead_click`** | 点击非交互区域后页面无 DOM/路由/滚动响应 | `$elements` / `$elements_chain`, `$current_url` | 识别误导性 UI 元素 |
| **`$web_vitals`** | 页面性能指标采集完成 | `$web_vitals_LCP_value`, `$web_vitals_CLS_value`, `$web_vitals_INP_value`, `$web_vitals_FCP_value`, `$current_url` | Core Web Vitals 性能监控 |
| **`$identify`** | 用户登录或绑定真实身份 | `distinct_id`（新用户 ID）, `$anon_distinct_id`（匿名 ID）, `$set`, `$set_once` | 匿名态与登录态串联、更新用户画像 |
| **`$set`** | 显式更新用户属性 | `$set`, `$set_once` | 仅更新用户属性而不计入业务行为统计 |
| **自定义事件** | 业务代码显式上报（如 `signup_submitted`） | 任意业务 KV + 自动附加的会话/页面/设备上下文属性 | 转化漏斗、留存与业务指标分析 |

> 注：`$heatmap_data` 既可随 `$pageview` / `$pageleave` / `$autocapture` 一并携带上报，也可通过独立内部载体事件 `$$heatmap` 上报，在无状态提取阶段均由 `extractHeatmapEvents` 统一拆解。

---

## 3. 核心数据结构规范（Schema Reference）

### 3.1 原始捕获请求载荷（Capture Payload）

前端 SDK 向 `/e/` 或 `/batch/` 发送的原始事件结构如下：

| 字段 | 类型 | 必填 | 说明与处理规则 |
| :--- | :--- | :---: | :--- |
| `event` | `string` | 是 | 事件名称；非字符串会被 JSON 序列化，最大截断至 **200 字符**（`sanitizeEventName`） |
| `distinct_id` | `string` | 是 | 用户唯一标识；会替换 `\u0000` 为 `\uFFFD`，最大长度 **400 字符**，超长将被丢弃（`distinct_id_too_long`） |
| `uuid` | `string` | 否 | 客户端生成的 UUID，缺失时服务端补齐；用于会话计数幂等去重（`uniq`） |
| `timestamp` | `string \| number` | 否 | 客户端事件发生时间（ISO-8601 或时间戳） |
| `sent_at` | `string \| number` | 否 | 批次发送时的客户端时间，用于计算时钟偏差 `skew = sent_at - now` |
| `offset` | `number` | 否 | 距发送时刻的毫秒偏移量（`now - offset`），若存在将覆盖 `timestamp` |
| `ip` | `string \| null` | 否 | 请求来源 IP；若 `properties.$ip` 缺失则回填，随后顶级 `ip` 置 `null`；若启用 `anonymizeIps` 则删除 `$ip` |
| `$set` / `$set_once` | `object` | 否 | 顶级用户属性指令，规范化阶段会合并进 `properties.$set` / `properties.$set_once` |
| `properties` | `object` | 否 | 事件属性字典（详见 3.2） |

**时间戳校准规则（对应 `rust/common/types/src/timestamp.rs`）：**
1. 若存在有效 `timestamp` 且存在未忽略的 `sent_at`：计算客户端时钟超前量 `clockSkewMs = sent_at - now`，校准后时间 `t = timestamp - clockSkewMs`（`source = 'sent_at_skew'`）。
2. 若无 `sent_at`，直接使用解析后的 `timestamp`（`source = 'timestamp_raw'`）。
3. 若提供了合法数字 `offset`（毫秒），强制覆写为 `now - offset`（`source = 'offset'`）。
4. 若解析失败或未提供，回退至服务端时间 `now`（`source = 'now_fallback'`）。
5. **未来时间截断**：若 `t - now > 23 小时`（`23 * 3600 * 1000 ms`），强制钳制为 `now`。
6. **年份越界保护**：若 UTC 年份 `< 0` 或 `> 9999`，回退至 Unix Epoch（`1970-01-01T00:00:00.000Z`）。

---

### 3.2 标准化事件对象（`ProcessedEvent`，对应 ClickHouse `events` 表）

经过无状态流水线清洗、裁剪与衍生后的事件输出结构：

```jsonc
{
  "uuid": "0193a1b2-...",
  "event": "$pageview",
  "distinct_id": "anon_0193a1...",
  "team_id": 1,
  "project_id": 1,
  "timestamp": "2026-12-03T03:40:00.000Z",
  "created_at": "2026-12-03T03:40:00.120Z",
  "captured_at": "2026-12-03T03:40:00.120Z",
  "elements_chain": "button.btn-primary:nth-child=\"1\"nth-of-type=\"1\"text=\"立即注册\";...",
  "person_id": "5c8f1a20-...",      // 基于 (team_id, distinct_id) 的确定性 UUIDv5
  "person_mode": "full",            // "full" | "propertyless" | "force_upgrade"
  "person_properties": { ... },     // 本次事件触发的 $set 映射视图
  "properties": { ... }             // 清洗后的完整事件属性
}
```

#### `properties` 核心属性分组表

##### (1) 导航与来源属性
| 属性键 | 类型 | 说明 |
| :--- | :--- | :--- |
| `$current_url` | `string` | 当前完整页面 URL |
| `$host` | `string` | 主机名（若缺失则从 `$current_url` 自动提取） |
| `$pathname` | `string` | 路径名（若缺失则从 `$current_url` 自动提取） |
| `$referrer` | `string` | 完整来源 URL |
| `$referring_domain` | `string` | 来源域名；无来源或空值规范为 **`"$direct"`** |
| `$external_click_url` | `string` | 用户点击跳出站外链接的目标 URL（仅 `$autocapture` 外链点击） |

##### (2) 营销活动与广告点击 ID（Campaign & Ad IDs）
在 `$pageview` / `$screen` 事件中，若 `properties` 未显式传入，无状态管道会使用表单解码（`URLSearchParams`，`+` 解码为空格）从 `$current_url` 自动提取并截断至 `2048` 字符：
- **标准 UTM 参数（5 项 + 2 扩展）**：`utm_source`, `utm_medium`, `utm_campaign`, `utm_content`, `utm_term`, `utm_name`, `utm_id`, `utm_source_platform`, `utm_creative_format`, `utm_marketing_tactic`
- **主流付费广告点击 ID（`person-property-utils.ts` + `raw_sessions_v3_ad_ids.py`）**：
  - Google Ads：`gclid`, `gad_source`, `gclsrc`, `dclid`, `gbraid`, `wbraid`, `gad_campaignid`, `srsltid`
  - Meta / Instagram：`fbclid`, `igshid`
  - 其他平台：`msclkid` (Microsoft), `ttclid` (TikTok), `twclid` (X/Twitter), `li_fat_id` (LinkedIn), `rdt_cid` (Reddit), `epik` (Pinterest), `qclid` (Quora), `sccid` / `ScCid` / `SsCid` (Snapchat), `mc_cid` (Mailchimp), `_kx` (Klaviyo), `irclid` / `irclickid` (Impact), `yclid` (Yandex), `tblci` (Taboola), `dicbo` (Outbrain), `ndclid` (Nextdoor), `cjevent` (CJ), `awc` (Awin), `syclid` (Shopify), `_bhlid` (Beehiiv), `rtid` (Rokt), `oppref` (OpenAI Ads), `bfcid` (Freebuff)

##### (3) 设备、视口与环境属性
| 属性键 | 类型 | 说明 |
| :--- | :--- | :--- |
| `$browser` / `$browser_version` | `string` | 浏览器名称与版本 |
| `$os` / `$os_name` / `$os_version` | `string` | 操作系统；非服务端事件若仅传 `$os_name` 且无 `$os`，自动补全 `$os = $os_name` |
| `$device_type` | `string` | 设备分类（`Desktop` / `Mobile` / `Tablet`） |
| `$viewport_width` / `$viewport_height` | `number` | 浏览器可视区域宽高（热力图提取必需） |
| `$screen_width` / `$screen_height` | `number` | 物理屏幕分辨率 |
| `$raw_user_agent` | `string` | 原始 UA 字符串（用于 Bot / TrafficType 判定） |
| `$ip` | `string` | 客户端 IP（若开启 `anonymizeIps` 则被剥离） |

##### (4) 会话、窗口与特征标识
| 属性键 | 类型 | 说明 |
| :--- | :--- | :--- |
| `$session_id` | `string` | 会话标识（推荐使用 **UUIDv7**，大写 UUID 会被 `normalizeSessionId` 统一转小写） |
| `$window_id` | `string` | 浏览器标签页/窗口唯一标识 |
| `$pageview_id` | `string` | 单次页面浏览唯一标识 |
| `$process_person_profile` | `boolean` | 为 `false` 时剥离 `$set`/`$set_once`/`$unset` 并置 `person_mode = "propertyless"`；为 `true` 时从属性中删除该标记 |

##### (5) 膨胀冗余字段剥离（`BLOAT_PROPERTIES`）
在 `prepare-event-step` 中自动清理已知老版本 SDK 泄漏的超大缓存字段（如 `ph_product_tours` 可达 247 KB）：
- `ph_product_tours`
- `$product_tours_activated`
- `$override_feature_flag_payloads`

##### (6) 用户属性自动提升规则（`personInitialAndUTMProperties`）
除 `$snapshot`、`$performance_event` 与 `$groupidentify` 外，系统对 **39 个已知事件/归因属性**（14 个 Web/Mobile 环境字段 + 25 个 UTM/广告参数）自动执行双向提升：
1. **最新触达（`$set`）**：只要属性键存在于 `properties` 中（即便值为 `null`，用于清空无参回访），即写入 `properties.$set[key]`（不覆盖已有显式 `$set`）。
2. **首次触达（`$set_once` → `$initial_*`）**：将键名转换为 `$initial_<去掉$前缀>`（例如 `utm_source` → `$initial_utm_source`，`$referring_domain` → `$initial_referring_domain`）。**关键保护**：仅当 `value !== null && value !== undefined` 时才写入 `$set_once`，防止浏览器发送显式 `null` 永久锁死真实首次触达归因。
3. **服务端隔离**：当 `$is_server === true` 时，跳过 `$os` 与 `$os_version` 的提升，避免宿主机操作系统污染用户的 `$initial_os`。

---

### 3.3 DOM 元素链结构（`elements_chain`）

用于记录 `$autocapture` / `$rageclick` 等交互点击的目标元素及其祖先链（从目标元素逐级向上到 `body`），对应 `nodejs/src/common/utils/elements-chain.ts`：

1. **原始 `$elements` 输入裁剪（`extractElements`）**：
   - `text` (`$el_text`)：最长截断 **400 字符**
   - `href` (`attr__href`)：最长截断 **2048 字符**
   - `attr_class` (`attr__class`)：按空格拆分为数组并移除引号
   - `attr_id` (`attr__id`)、`nth_child`、`nth_of_type` 及所有 `attr__*` 自定义属性（如 `attr__data-ph-capture`）
2. **序列化格式（`elementsToString`）**：
   - 单个元素格式：`<tag_name>.<按字典序排序的class...>:<按字典序排序的 key="转义后的value">`
   - 多个祖先元素以分号 `;` 拼接；属性值内的 `"` 转义为 `\"`
   - 并行将原始 `$elements` 与 `$elements_chain` 从 `properties` 中移除，只保留在顶层 `elements_chain` 字段中。

**编码前后对比示例：**
- **原始 `$elements[0]`**：
  `{ tag_name: "button", $el_text: "立即注册", attr__id: "cta-signup", attr__class: "btn primary", nth_child: 2, nth_of_type: 1, attr__data-plan: "pro" }`
- **生成的 `elements_chain` 片段**：
  `button.btn.primary:attr__data-plan="pro"attr_id="cta-signup"nth-child="2"nth-of-type="1"text="立即注册"`

---

### 3.4 热力图与滚动深度事件结构（`HeatmapEvent`）

对应 `nodejs/src/ingestion/pipelines/heatmaps/extract-heatmap-data-step.ts`：

- **坐标分桶因子**：`SCALE_FACTOR = 16`。所有像素坐标与视口尺寸均按 `Math.round(val / 16)` 缩放降维，保护隐私并大幅压缩存储。
- **滚动深度合成**：若事件包含 `$prev_pageview_pathname`、`$current_url` 与数值型 `$prev_pageview_max_scroll`，自动把 `$current_url` 的路径替换为 `$prev_pageview_pathname` 并合成一条 `type: "scrolldepth"`、`x: 0`、`y: Math.round($prev_pageview_max_scroll / 16)` 的热力图记录。
- **前置校验丢弃条件**：
  - `distinct_id` 非法（属于 `isDistinctIdIllegal` 列表，如 `'anonymous'`, `'null'`, `'undefined'`, `'$posthog_cookieless'` 等）→ 丢弃（`heatmap_invalid_distinct_id`）
  - `$viewport_width` 或 `$viewport_height` 非有效数字 → 丢弃（`heatmap_invalid_viewport_dimensions`）

| 输出字段 | 类型 | 说明 |
| :--- | :--- | :--- |
| `type` | `string` | 交互类型：`"click"` / `"rageclick"` / `"mousemove"` / `"scrolldepth"` |
| `x` / `y` | `number` | 经 `Math.round(raw / 16)` 缩放后的网格坐标 |
| `pointer_target_fixed` | `boolean` | 目标元素是否固定定位（`position: fixed/sticky`） |
| `viewport_width` / `viewport_height` | `number` | 缩放后的视口宽高（`Math.round(vp / 16)`） |
| `current_url` | `string` | 所属页面 URL（`scrolldepth` 为上一页 URL） |
| `session_id` | `string` | 关联会话 ID |
| `scale_factor` | `number` | 固定为 `16` |
| `timestamp` / `team_id` / `distinct_id` | `string \| number` | 标准化后的事件时间、团队与用户标识 |

---

### 3.5 会话聚合模型（`SessionSummary`，对应 `raw_sessions_v3` / `sessions_v3`）

按 `properties.$session_id` 对事件流进行无状态归约聚合，核心规则提取自 `posthog/models/raw_sessions/sessions_v3.py` 与 `posthog/hogql/database/schema/sessions_v3.py`：

| 聚合字段 | 聚合逻辑（Upstream 等价实现） |
| :--- | :--- |
| `$start_timestamp` / `$end_timestamp` | 会话内所有事件最小 / 最大 `timestamp` |
| `$session_duration` | `Math.floor(($end_timestamp - $start_timestamp) / 1000)`（单位：秒） |
| `$entry_current_url` / `$end_current_url` | **PV 优先排序**：`$pageview` 与 `$screen` 优先级高于普通事件（在 ClickHouse 中通过时间戳 ±1 年实现），取优先级最早/最晚事件的 `$current_url` |
| `$entry_pathname` / `$entry_hostname` | 从 `$entry_current_url` 解析的路径与主机名（Exit 同理） |
| `$entry_utm_*` / `$entry_gclid` / `$entry_fbclid` / `$entry_referring_domain` / `$entry_ad_ids` | 取 Entry 事件上的归因参数；较低层级广告 ID 支持从 Entry URL 查询串兜底解析 |
| `$pageview_count` / `$autocapture_count` / `$screen_count` | 按事件 `uuid` 去重计数（幂等去重） |
| **`$is_bounce`（跳出判定）** | 当 `pageScreenCount === 0` 时返回 `null`；否则精确遵循：<br>`!(pageScreenCount >= 2 \|\| hasAutocapture \|\| sessionDurationSeconds >= 10)`<br>即：**仅有 1 次 PV、无 `$autocapture` 交互、且会话时长小于 10 秒**才判定为跳出（`true`） |
| **`$channel_type`（流量渠道）** | 基于 Entry 事件归因属性与 1,559 条 `channel_definitions.json`（含 46 条 AI 助手/搜索引擎来源如 `chatgpt.com`、`claude.ai`、`deepseek.com`、`kimi.com`、`yiyan.baidu.com` 等）执行决策树分类 |

#### 默认渠道分类决策树优先级（`channel_type.py`）
1. **自定义渠道规则**（若配置）：优先匹配 `customChannelTypeRules`
2. **Cross Network**：`utm_campaign` 匹配 `cross-network`
3. **付费流量分支**（满足任一：`utm_medium` 属于 `cpc`/`cpm`/`cpv`/`cpa`/`ppc`/`retargeting` 或以 `paid` 开头、`gclid` 非空、`gad_source` 非空）：
   - 依次查找 `source` 付费映射 → `campaign` 购物正则 → `medium` 付费映射 → `referring_domain` 付费映射 → `gad_source == '1'` (`Paid Search`) → `campaign` 视频正则 (`Paid Video`) → `has_fbclid` (`Paid Social`) → 兜底 `Paid Unknown`
4. **Direct（直接访问）**：`referring_domain === '$direct'` 且 `medium` 为空 且 `source` 为空或为 `direct`/`(direct)`/`$direct` 且无 `fbclid`
5. **自然流量分支**：
   - 依次查找 `source` 自然映射（如 `Organic Search` / `Organic Social` / `AI` / `Organic Video` / `Organic Shopping`）→ `campaign` 购物正则 → `medium` 自然映射（如 `Email` / `Affiliate` / `Push` / `Audio`）→ `referring_domain` 自然映射 → `campaign` 视频正则 → `medium` 以 `push` 结尾 → `has_fbclid` (`Organic Social`) → `referring_domain === '$direct'` (`Direct`) → 非空 `referring_domain` (`Referral`) → 兜底 `Unknown`

---

## 4. 源码映射索引与本地运行指南

| 本项目模块 | 对应 `PostHog/posthog` 原仓文件 | 核心职责 |
| :--- | :--- | :--- |
| [src/core/timestamp.js](../src/core/timestamp.js) | `rust/common/types/src/timestamp.rs`<br>`nodejs/src/ingestion/common/timestamps.ts` | 时钟偏差校准、`offset` 覆盖、23h 未来截断 |
| [src/core/validation.js](../src/core/validation.js) | `nodejs/src/common/persons/person-utils.ts`<br>`nodejs/src/ingestion/common/persons/person-uuid.ts`<br>`nodejs/src/ingestion/common/steps/event-preprocessing/validate-event-*.ts` | 元数据校验、非法 ID 过滤、`$process_person_profile` 决策、确定性 UUIDv5 |
| [src/core/elements-chain.js](../src/core/elements-chain.js) | `nodejs/src/common/utils/elements-chain.ts`<br>`nodejs/src/ingestion/common/steps/event-processing/create-event.ts` | `$elements` 裁剪、`elements_chain` 编解码 |
| [src/core/properties.js](../src/core/properties.js) | `nodejs/src/common/persons/person-property-utils.ts`<br>`nodejs/src/common/utils/db/utils.ts`<br>`nodejs/src/common/utils/event.ts`<br>`nodejs/src/ingestion/common/steps/event-processing/strip-bloat-properties.ts`<br>`posthog/raw_sessions_v3_ad_ids.py` | Bloat 字段剥离、URL/UTM/Ad-ID 提取、`$set`/`$set_once` (`$initial_*`) 自动提升 |
| [src/core/heatmap.js](../src/core/heatmap.js) | `nodejs/src/ingestion/pipelines/heatmaps/extract-heatmap-data-step.ts` | `SCALE_FACTOR=16` 热力图分桶与 `scrolldepth` 合成 |
| [src/core/channel-type.js](../src/core/channel-type.js) + [channel_definitions.json](../src/data/channel_definitions.json) | `posthog/hogql/database/schema/channel_type.py`<br>`posthog/models/channel_type/channel_definitions.json`<br>`posthog/models/channel_type/ai_sources.py` | 1,559 条官方渠道词典与默认归因决策树 |
| [src/core/session-aggregator.js](../src/core/session-aggregator.js) | `posthog/models/raw_sessions/sessions_v3.py`<br>`posthog/hogql/database/schema/sessions_v3.py` | 无状态会话聚合、PV 优先 Entry/Exit、`$is_bounce` 判定 |
| [src/core/pipeline.js](../src/core/pipeline.js) | `nodejs/src/ingestion/pipelines/analytics/event-subpipeline.ts`<br>`nodejs/src/ingestion/common/steps/event-processing/prepare-event-step.ts` | 串联全部无状态步骤输出标准化结果 |

### 本地测试与可视化 Demo 启动

```bash
# 1. 运行无状态核心单元测试（零外部依赖，Node.js >= 20）
npm test

# 2. 启动交互式可视化测试 Demo（默认 http://127.0.0.1:3000）
npm run demo
```
