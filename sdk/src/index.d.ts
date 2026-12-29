export interface AnalyticsClientOptions {
  endpoint: string
  appId?: string
  projectId?: string
  projectToken?: string
  apiKey?: string
  distinctId?: string
  fetch?: typeof fetch
}

export interface SurveyQuestionInput {
  question_id: string
  question?: string
  answer: unknown
}

export interface SubmitSurveyResponseInput {
  app_id?: string
  survey_id?: string
  title?: string
  summary?: string
  priority?: 'low' | 'medium' | 'high' | 'critical'
  tags?: string[]
  responses?: SurveyQuestionInput[]
  distinct_id?: string
  metadata?: Record<string, unknown>
}

export interface AnalyticsClient {
  getDistinctId(): string
  getSessionId(): string
  getProjectId(): string
  capture(event: string, properties?: Record<string, unknown>, extra?: Record<string, unknown>): Promise<any>
  pageview(extraProps?: Record<string, unknown>): Promise<any>
  identify(userId: string, traits?: Record<string, unknown>): Promise<any>
  captureWebVitals(metrics?: { lcp?: number; fcp?: number; inp?: number; cls?: number }): Promise<any>
  startAutoTracking(): () => void
  getActiveSurveys(overrideAppId?: string): Promise<any[]>
  submitSurveyResponse(input?: SubmitSurveyResponseInput): Promise<any>
  mountSurveyWidget(options?: {
    appId?: string
    survey?: any
    submitLabel?: string
    onSubmitted?: (result: any) => void
  }): Promise<HTMLElement | null>
}

export function createAnalyticsClient(options: AnalyticsClientOptions): AnalyticsClient
export function createServerProxyHandler(config: {
  targetBaseUrl: string
  apiKey: string
  projectId?: string
}): (request: Request, routePath: string) => Promise<Response>
