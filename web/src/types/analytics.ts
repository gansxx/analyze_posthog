export interface AuthUser {
  id: string
  email: string
  name: string
  avatarUrl: string | null
  emailVerified?: boolean
  authMethod?: string
}

export interface AuthStatus {
  ok: boolean
  authRequired: boolean
  authMode: 'cf-d1-auth' | 'none'
  cfAuthUrl: string | null
  googleEnabled: boolean
  emailEnabled: boolean
  googleRedirectUri: string
  ingestKeyRequired: boolean
  authenticated: boolean
  forbidden: boolean
  user: AuthUser | null
  error: string | null
}

export interface ReplaySegment {
  startTimestamp: number
  endTimestamp: number
  durationMs: number
  isActive: boolean
}

export interface ReplayMetadata {
  session_id: string
  distinct_id?: string
  channel_type?: string
  first_url?: string
  urls?: string[]
  start_time?: string
  end_time?: string
  event_count: number
  active_milliseconds: number
  click_count: number
  keypress_count: number
  mouse_activity_count: number
  console_log_count: number
  console_warn_count: number
  console_error_count: number
  uncompressed_bytes: number
  compressed_bytes: number
  compression_ratio: number
  codec?: string
  segments?: ReplaySegment[]
}

export interface ReplayConsoleLog {
  level: string
  message: string
  timestampMs: number
}

export interface ReplayDetail {
  ok: boolean
  metadata: ReplayMetadata
  events: Array<[string, Record<string, any>]>
  consoleLogs: ReplayConsoleLog[]
  jsonlSample: string
}

export interface DashboardMetrics {
  channelFilter: string | null
  availableChannels: string[]
  overview: {
    uniqueVisitors: number
    totalPageviews: number
    totalEvents: number
    totalSessions: number
    bounceRate: number | null
    avgSessionDurationSec: number
    autocaptureCount: number
    rageclickCount: number
    conversionCount: number
    heatmapPointCount: number
  }
  timeline: Array<{
    label: string
    bucketIso: string
    totalEvents: number
    pageviews: number
    autocaptures: number
  }>
  channels: Array<{
    channelType: string
    sessions: number
    pageviews: number
    bounceRate: number | null
    sharePct: number
  }>
  topPages: Array<{
    pathname: string
    views: number
    uniqueVisitors: number
    entries: number
    exits: number
  }>
  eventBreakdown: Array<{
    event: string
    count: number
    sharePct: number
  }>
  funnel: Array<{
    step: number
    label: string
    users: number
    conversionFromStartPct: number
    conversionFromPrevPct: number
  }>
  devices: {
    browsers: Array<{ name: string; count: number }>
    os: Array<{ name: string; count: number }>
    deviceTypes: Array<{ name: string; count: number }>
  }
  webVitals: {
    sampleCount: number
    LCP: { avg: number | null; unit: string; rating: string }
    FCP: { avg: number | null; unit: string; rating: string }
    INP: { avg: number | null; unit: string; rating: string }
    CLS: { avg: number | null; unit: string; rating: string }
  }
  replaySummary: {
    recordingCount: number
    totalEvents: number
    totalActiveMs: number
    avgActiveMs: number
    totalClicks: number
    totalInputs: number
    consoleErrors: number
    consoleWarns: number
    totalUncompressedBytes: number
    totalCompressedBytes: number
    avgCompressionRatio: number
  }
  recordings: ReplayMetadata[]
}

export interface ParsedElement {
  order?: number
  tag_name?: string
  text?: string
  attr_id?: string
  attr_class?: string[]
  nth_child?: number
  nth_of_type?: number
  href?: string
  attributes?: Record<string, string>
}

export interface CapturedRecord {
  id: string
  receivedAt: string
  rawEvent: Record<string, any>
  result: {
    status: string
    event?: Record<string, any>
    meta?: {
      timestampSource?: string
      clockSkewMs?: number | null
      strippedBloatKeys?: string[]
    }
    channelClassification?: {
      channelType?: string
      rule?: string
    }
    parsedElements?: ParsedElement[]
  }
}

export interface HeatmapPoint {
  type: string
  x: number
  y: number
  viewport_width: number
  viewport_height: number
  current_url: string
  session_id?: string
  scale_factor?: number
}

export interface SessionSummary {
  session_id: string
  $channel_type: string
  $channel_type_rule?: string
  $is_bounce: boolean | null
  $pageview_count: number
  $autocapture_count: number
  $num_uniq_urls: number
  $session_duration: number
  $entry_pathname?: string
  $end_pathname?: string
  $has_replay_events?: boolean
  replay_event_count?: number
  replay_active_ms?: number
  browser?: string
  os?: string
  device_type?: string
  [key: string]: any
}

export interface StateSnapshot {
  records: CapturedRecord[]
  heatmapEvents: HeatmapPoint[]
  sessions: SessionSummary[]
  recordings: ReplayMetadata[]
}

export interface CloudConfig {
  enabled: boolean
  autoFlush: boolean
  projectId: string
  region: string
  gcsBucket: string
  gcsEventsPrefix: string
  gcsReplayPrefix: string
  bqDataset: string
  bqTable: string
  flushBatchSize: number
  flushIntervalMs: number
}

export interface CloudRuntime {
  authSource: string
  pendingEventCount: number
  dirtyReplayCount: number
  unloadedGcsUriCount: number
  lastFlushAt: string | null
  lastFlushError: string | null
  lastBqLoadJobId: string | null
  lastBqLoadAt: string | null
  totalFlushedEvents: number
  totalFlushedReplays: number
}

export interface CloudStatus {
  ok?: boolean
  config: CloudConfig
  runtime: CloudRuntime
}

export interface CloudStep {
  step: string
  status: 'ok' | 'error' | ''
  latencyMs: number
  detail: string
}

export type DemandStatus =
  | 'pending'
  | 'claimed'
  | 'in_progress'
  | 'pr_opened'
  | 'completed'
  | 'rejected'
  | 'failed'

export interface SurveyQuestion {
  id: string
  type: 'open' | 'rating' | 'single_choice' | 'multiple_choice' | 'link'
  question: string
  description?: string
  required?: boolean
  choices?: string[]
  scale?: number
}

export interface SurveyRecord {
  id: string
  app_id: string
  github_repo: string
  default_branch: string
  name: string
  description?: string
  type: 'popover' | 'widget' | 'api'
  status: 'active' | 'draft' | 'archived'
  questions: SurveyQuestion[]
  targeting?: {
    urlMatch?: string
    eventTrigger?: string
  }
  created_at: string
  updated_at: string
}

export interface SurveyAppSummary {
  app_id: string
  github_repo: string
  default_branch: string
  survey_count: number
  active_survey_count: number
  pending_demands: number
  claimed_demands: number
  in_progress_demands: number
  pr_opened_demands: number
  completed_demands: number
  total_demands: number
}

export interface DemandStatusHistoryItem {
  status: DemandStatus
  agent_id: string | null
  note?: string
  pr_url?: string
  at: string
}

export interface DemandRecord {
  id: string
  survey_id: string | null
  app_id: string
  github_repo: string
  default_branch: string
  title: string
  summary: string
  responses: Array<{ question_id?: string; question?: string; answer: any }>
  priority: 'low' | 'medium' | 'high' | 'critical'
  tags: string[]
  distinct_id: string
  metadata?: Record<string, any>
  status: DemandStatus
  consumer_agent_id: string | null
  consumer_agent_name: string | null
  claim_token?: string | null
  claimed_at: string | null
  lease_expires_at: string | null
  pr_url: string | null
  pr_number: number | null
  branch_name: string | null
  commit_sha: string | null
  resolution_note: string | null
  status_history: DemandStatusHistoryItem[]
  created_at: string
  updated_at: string
}

export interface ProjectRecord {
  id: string
  name: string
  slug: string
  project_token: string
  app_id: string
  description?: string
  api_key_id?: string | null
  api_key_preview?: string | null
  api_key_created_at?: string | null
  has_api_key?: boolean
  created_at: string
  updated_at: string
  event_count?: number
  session_count?: number
  replay_count?: number
  heatmap_count?: number
}
