import React, { useState } from 'react'
import { AlertCircle, Loader2, LogOut, Mail, ShieldCheck } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Separator } from '@/components/ui/separator'
import { Badge } from '@/components/ui/badge'
import { signInWithPassword, signOut, startGoogleLogin } from '@/lib/auth'
import type { AuthStatus } from '@/types/analytics'

function GoogleIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-4 w-4 shrink-0" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
      />
      <path
        fill="#FBBC05"
        d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
      />
    </svg>
  )
}

export function PostHogMark({ className = 'h-6 w-6' }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden="true">
      <rect width="32" height="32" rx="7" fill="#1D1F27" />
      <rect x="6" y="17" width="4.5" height="8" rx="1.5" fill="#1D4AFF" />
      <rect x="13.75" y="12" width="4.5" height="13" rx="1.5" fill="#F9BD2B" />
      <rect x="21.5" y="7" width="4.5" height="18" rx="1.5" fill="#F54E00" />
    </svg>
  )
}

interface AuthGateProps {
  authStatus: AuthStatus
  onAuthenticated: () => void
}

export function AuthGate({ authStatus, onAuthenticated }: AuthGateProps) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [googleLoading, setGoogleLoading] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  const handleGoogleClick = async () => {
    setErrorMsg(null)
    setGoogleLoading(true)
    try {
      await startGoogleLogin()
    } catch (err) {
      setGoogleLoading(false)
      setErrorMsg(err instanceof Error ? err.message : '无法发起 Google 登录，请重试。')
    }
  }

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!email.trim() || !password) return
    setErrorMsg(null)
    setSubmitting(true)
    try {
      const next = await signInWithPassword(email, password)
      if (next.authenticated) {
        onAuthenticated()
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '邮箱或密码错误。')
    } finally {
      setSubmitting(false)
    }
  }

  const handleSwitchAccount = async () => {
    setErrorMsg(null)
    await signOut()
  }

  const activeMessage = errorMsg || (authStatus.forbidden ? authStatus.error : null)

  return (
    <div className="min-h-screen w-full bg-background flex items-center justify-center p-4">
      <div className="w-full max-w-[420px] space-y-4">
        <div className="flex flex-col items-center text-center gap-2">
          <PostHogMark className="h-10 w-10 shadow-sm" />
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-bold tracking-tight text-foreground">PostHog Web Analytics</h1>
            <Badge variant="outline" className="text-[10px] font-medium">
              Stateless
            </Badge>
          </div>
          <p className="text-xs text-muted-foreground">已接入 CF D1 Auth 统一认证中心 · 仅支持 Google 与邮箱密码登录</p>
        </div>

        <Card className="border-border shadow-md">
          <CardHeader className="pb-4">
            <CardTitle className="text-base">登录控制台</CardTitle>
            <CardDescription>使用管理员授权的 Google 账号或邮箱密码进入分析面板</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {authStatus.forbidden && (
              <Alert variant="destructive" className="flex-col gap-2">
                <div className="flex items-start gap-2">
                  <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                  <AlertDescription>
                    当前已登录账号 <strong className="font-semibold">{authStatus.user?.email || '未知账号'}</strong>{' '}
                    不在允许访问名单中。
                  </AlertDescription>
                </div>
                <Button variant="destructive" size="sm" onClick={handleSwitchAccount} className="w-full">
                  <LogOut className="h-3.5 w-3.5" />
                  切换账号 / 退出登录
                </Button>
              </Alert>
            )}

            {activeMessage && !authStatus.forbidden && (
              <Alert variant="destructive">
                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                <AlertDescription>{activeMessage}</AlertDescription>
              </Alert>
            )}

            {!activeMessage && authStatus.error && (
              <Alert variant="info">
                <ShieldCheck className="h-4 w-4 shrink-0 mt-0.5" />
                <AlertDescription>{authStatus.error}</AlertDescription>
              </Alert>
            )}

            <Button
              type="button"
              variant="outline"
              className="w-full h-10 bg-white hover:bg-stone-50 border-stone-300 font-medium text-foreground"
              onClick={handleGoogleClick}
              disabled={googleLoading || submitting}
            >
              {googleLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <GoogleIcon />}
              <span>使用 Google 账号登录</span>
            </Button>

            {!authStatus.googleEnabled && (
              <p className="text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded-md px-2.5 py-1.5">
                提示：当前认证中心尚未启用 Google OAuth，可直接使用下方邮箱密码登录。
              </p>
            )}

            <div className="relative flex items-center py-1">
              <Separator className="flex-1" />
              <span className="px-3 text-[11px] text-muted-foreground shrink-0">或使用邮箱密码登录</span>
              <Separator className="flex-1" />
            </div>

            <form onSubmit={handleEmailSubmit} className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="login-email">邮箱地址</Label>
                <Input
                  id="login-email"
                  type="email"
                  autoComplete="email"
                  placeholder="name@example.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                  disabled={submitting}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="login-password">密码</Label>
                <Input
                  id="login-password"
                  type="password"
                  autoComplete="current-password"
                  placeholder="输入密码"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  disabled={submitting}
                />
              </div>
              <Button type="submit" className="w-full h-9" disabled={submitting || googleLoading}>
                {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Mail className="h-4 w-4" />}
                <span>使用邮箱密码登录</span>
              </Button>
            </form>
          </CardContent>
        </Card>

        <p className="text-center text-[11px] text-muted-foreground">
          Token 登录模式已停用 · 由 <span className="font-mono">cf-d1-auth</span> 提供安全会话鉴权
        </p>
      </div>
    </div>
  )
}
