import React, { useCallback, useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { AppShell } from '@/components/AppShell'
import { AuthGate } from '@/components/AuthGate'
import { WebAnalyticsPage } from '@/pages/WebAnalyticsPage'
import { ProductAnalyticsPage } from '@/pages/ProductAnalyticsPage'
import { MarketingAnalyticsPage } from '@/pages/MarketingAnalyticsPage'
import { SessionReplayPage } from '@/pages/SessionReplayPage'
import { ActivityPage } from '@/pages/ActivityPage'
import { HeatmapsPage } from '@/pages/HeatmapsPage'
import { PeoplePage } from '@/pages/PeoplePage'
import { WorkflowsPage } from '@/pages/WorkflowsPage'
import { SurveysPage } from '@/pages/SurveysPage'
import { UnimplementedFeaturePage } from '@/pages/UnimplementedFeaturePage'
import { TestingMiscPage } from '@/pages/TestingMiscPage'
import {
  apiFetch,
  bootstrapAuth,
  getActiveProjectId,
  getAuthStatus,
  setActiveProjectId,
  subscribeAuthStatus,
} from '@/lib/auth'
import { findNavItemByPath } from '@/lib/navigation'
import type { AuthStatus, ProjectRecord } from '@/types/analytics'

export function App() {
  const [authReady, setAuthReady] = useState(false)
  const [authStatus, setAuthStatus] = useState<AuthStatus>(getAuthStatus())
  const [pathname, setPathname] = useState(() => `${window.location.pathname || '/'}${window.location.search || ''}`)
  const [projects, setProjects] = useState<ProjectRecord[]>([])
  const [activeProjectId, setActiveProjectIdState] = useState<string>(() => getActiveProjectId())
  const [lastIssuedKey, setLastIssuedKey] = useState<{
    projectId: string
    projectName: string
    apiKey: string
  } | null>(null)

  const loadProjects = useCallback(async () => {
    const res = await apiFetch('/api/projects')
    if (!res.ok) return
    const data = await res.json()
    const list: ProjectRecord[] = data.projects || []
    setProjects(list)
    if (list.length > 0 && !list.some((p) => p.id === getActiveProjectId())) {
      setActiveProjectId(list[0].id)
      setActiveProjectIdState(list[0].id)
    }
  }, [])

  useEffect(() => {
    const unsub = subscribeAuthStatus((next) => {
      setAuthStatus(next)
    })
    bootstrapAuth()
      .then((status) => {
        setAuthStatus(status)
      })
      .finally(() => {
        setAuthReady(true)
      })
    return unsub
  }, [])

  useEffect(() => {
    const onPop = () => setPathname(`${window.location.pathname || '/'}${window.location.search || ''}`)
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  useEffect(() => {
    if (authReady && (!authStatus.authRequired || authStatus.authenticated)) {
      void loadProjects()
    }
  }, [authReady, authStatus.authRequired, authStatus.authenticated, loadProjects])

  const handleSelectProject = (projectId: string) => {
    setActiveProjectId(projectId)
    setActiveProjectIdState(projectId)
    void loadProjects()
  }

  const handleCreateProject = async (name: string) => {
    const res = await apiFetch('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    })
    if (!res.ok) return
    const data = await res.json()
    if (data?.project?.id) {
      setActiveProjectId(data.project.id)
      setActiveProjectIdState(data.project.id)
      if (data.api_key) {
        setLastIssuedKey({
          projectId: data.project.id,
          projectName: data.project.name || name,
          apiKey: data.api_key,
        })
      }
    }
    await loadProjects()
  }

  const handleDeleteProject = async (projectId: string) => {
    const res = await apiFetch(`/api/projects/${encodeURIComponent(projectId)}`, { method: 'DELETE' })
    if (!res.ok) return
    setActiveProjectId('1')
    setActiveProjectIdState('1')
    await loadProjects()
  }

  const navigate = (nextPath: string) => {
    const currentFull = `${window.location.pathname}${window.location.search}`
    if (nextPath !== currentFull) {
      window.history.pushState({}, '', nextPath)
    }
    setPathname(nextPath)
  }

  if (!authReady) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin text-primary" />
          正在检查登录状态...
        </div>
      </div>
    )
  }

  if (authStatus.authRequired && !authStatus.authenticated) {
    return <AuthGate authStatus={authStatus} onAuthenticated={() => void bootstrapAuth()} />
  }

  const activeItem = findNavItemByPath(pathname)
  const searchQuery = pathname.includes('?') ? pathname.slice(pathname.indexOf('?')) : ''

  const renderPage = () => {
    if (!activeItem.implemented) {
      return <UnimplementedFeaturePage item={activeItem} onNavigate={navigate} />
    }
    switch (activeItem.id) {
      case 'product-analytics':
        return <ProductAnalyticsPage key={activeProjectId} />
      case 'marketing-analytics':
        return <MarketingAnalyticsPage key={activeProjectId} />
      case 'session-replay':
        return <SessionReplayPage key={activeProjectId} />
      case 'events':
        return <ActivityPage key={activeProjectId} onNavigate={navigate} />
      case 'heatmaps':
        return <HeatmapsPage key={activeProjectId} />
      case 'people':
        return <PeoplePage key={`${activeProjectId}-${searchQuery}`} initialSearch={searchQuery} onNavigate={navigate} />
      case 'workflows':
        return <WorkflowsPage key={activeProjectId} onNavigate={navigate} />
      case 'surveys':
        return <SurveysPage key={activeProjectId} onNavigate={navigate} />
      case 'testing':
        return <TestingMiscPage key={activeProjectId} onNavigate={navigate} />
      case 'web-analytics':
      default:
        return <WebAnalyticsPage key={activeProjectId} onNavigate={navigate} />
    }
  }

  return (
    <AppShell
      currentPath={pathname}
      activeItem={activeItem}
      authStatus={authStatus}
      projects={projects}
      activeProjectId={activeProjectId}
      onSelectProject={handleSelectProject}
      onCreateProject={handleCreateProject}
      onDeleteProject={handleDeleteProject}
      lastIssuedKey={lastIssuedKey}
      onDismissIssuedKey={() => setLastIssuedKey(null)}
      onNavigate={navigate}
    >
      {renderPage()}
    </AppShell>
  )
}

export default App
