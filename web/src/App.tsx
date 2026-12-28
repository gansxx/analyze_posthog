import React, { useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { AppShell } from '@/components/AppShell'
import { AuthGate } from '@/components/AuthGate'
import { WebAnalyticsPage } from '@/pages/WebAnalyticsPage'
import { SessionReplayPage } from '@/pages/SessionReplayPage'
import { ActivityPage } from '@/pages/ActivityPage'
import { HeatmapsPage } from '@/pages/HeatmapsPage'
import { SurveysPage } from '@/pages/SurveysPage'
import { UnimplementedFeaturePage } from '@/pages/UnimplementedFeaturePage'
import { TestingMiscPage } from '@/pages/TestingMiscPage'
import { bootstrapAuth, getAuthStatus, subscribeAuthStatus } from '@/lib/auth'
import { findNavItemByPath } from '@/lib/navigation'
import type { AuthStatus } from '@/types/analytics'

export function App() {
  const [authReady, setAuthReady] = useState(false)
  const [authStatus, setAuthStatus] = useState<AuthStatus>(getAuthStatus())
  const [pathname, setPathname] = useState(() => window.location.pathname || '/')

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
    const onPop = () => setPathname(window.location.pathname || '/')
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  const navigate = (nextPath: string) => {
    if (nextPath !== window.location.pathname) {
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

  const renderPage = () => {
    if (!activeItem.implemented) {
      return <UnimplementedFeaturePage item={activeItem} onNavigate={navigate} />
    }
    switch (activeItem.id) {
      case 'session-replay':
        return <SessionReplayPage />
      case 'activity':
        return <ActivityPage />
      case 'heatmaps':
        return <HeatmapsPage />
      case 'surveys':
        return <SurveysPage onNavigate={navigate} />
      case 'testing':
        return <TestingMiscPage onNavigate={navigate} />
      case 'web-analytics':
      default:
        return <WebAnalyticsPage onNavigate={navigate} />
    }
  }

  return (
    <AppShell currentPath={pathname} activeItem={activeItem} authStatus={authStatus} onNavigate={navigate}>
      {renderPage()}
    </AppShell>
  )
}

export default App
