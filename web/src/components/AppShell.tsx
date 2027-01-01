import React, { useMemo, useState } from 'react'
import { BookOpen, Check, ChevronRight, Copy, FolderPlus, LogOut, Menu, Search, Trash2, X } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Separator } from '@/components/ui/separator'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { PostHogMark } from '@/components/AuthGate'
import { NAV_ITEMS, type NavItem } from '@/lib/navigation'
import { signOut } from '@/lib/auth'
import { cn } from '@/lib/utils'
import type { AuthStatus, ProjectRecord } from '@/types/analytics'

interface AppShellProps {
  currentPath: string
  activeItem: NavItem
  authStatus: AuthStatus
  projects: ProjectRecord[]
  activeProjectId: string
  onSelectProject: (projectId: string) => void
  onCreateProject: (name: string) => Promise<void>
  onDeleteProject: (projectId: string) => Promise<void>
  lastIssuedKey?: { projectId: string; projectName: string; apiKey: string } | null
  onDismissIssuedKey?: () => void
  onNavigate: (path: string) => void
  headerActions?: React.ReactNode
  children: React.ReactNode
}

export function AppShell({
  currentPath,
  activeItem,
  authStatus,
  projects,
  activeProjectId,
  onSelectProject,
  onCreateProject,
  onDeleteProject,
  lastIssuedKey,
  onDismissIssuedKey,
  onNavigate,
  headerActions,
  children,
}: AppShellProps) {
  const [sidebarQuery, setSidebarQuery] = useState('')
  const [mobileOpen, setMobileOpen] = useState(false)
  const [creatingProj, setCreatingProj] = useState(false)
  const [newProjName, setNewProjName] = useState('')
  const [projBusy, setProjBusy] = useState(false)
  const [copiedIssuedKey, setCopiedIssuedKey] = useState(false)

  const activeProject = projects.find((p) => p.id === activeProjectId) || projects[0]

  const handleSubmitNewProject = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!newProjName.trim() || projBusy) return
    setProjBusy(true)
    try {
      await onCreateProject(newProjName.trim())
      setNewProjName('')
      setCreatingProj(false)
    } finally {
      setProjBusy(false)
    }
  }

  const normalizedCurrent = activeItem.path

  const filteredGroups = useMemo(() => {
    const q = sidebarQuery.trim().toLowerCase()
    const match = (item: NavItem) =>
      !q ||
      item.label.toLowerCase().includes(q) ||
      item.subtitle.toLowerCase().includes(q)
    return {
      analytics: NAV_ITEMS.filter((i) => i.group === 'analytics' && match(i)),
      people: NAV_ITEMS.filter((i) => i.group === 'people' && match(i)),
      automate: NAV_ITEMS.filter((i) => i.group === 'automate' && match(i)),
      suite: NAV_ITEMS.filter((i) => i.group === 'suite' && match(i)),
      testing: NAV_ITEMS.filter((i) => i.group === 'testing' && match(i)),
    }
  }, [sidebarQuery])

  const handleNavClick = (path: string) => {
    onNavigate(path)
    setMobileOpen(false)
  }

  const userInitial = (authStatus.user?.name || authStatus.user?.email || 'U').slice(0, 1).toUpperCase()

  const sidebarContent = (
    <div className="flex h-full flex-col bg-sidebar text-sidebar-foreground">
      {/* Brand header */}
      <div className="flex h-12 items-center justify-between px-3 border-b border-sidebar-border shrink-0">
        <button
          type="button"
          onClick={() => handleNavClick('/')}
          className="flex items-center gap-2 text-left hover:opacity-85 transition-opacity"
        >
          <PostHogMark className="h-6 w-6 shrink-0" />
          <div className="flex items-center gap-1.5">
            <span className="text-sm font-bold tracking-tight text-foreground">PostHog</span>
            <Badge variant="outline" className="text-[10px] px-1.5 py-0 h-4 bg-white/80 font-normal">
              Stateless
            </Badge>
          </div>
        </button>
        <Button
          variant="ghost"
          size="icon"
          className="lg:hidden h-7 w-7"
          onClick={() => setMobileOpen(false)}
          aria-label="关闭菜单"
        >
          <X className="h-4 w-4" />
        </Button>
      </div>

      {/* Multi-project switcher */}
      <div className="px-3 pt-2.5 pb-1.5 shrink-0 space-y-1.5">
        <div className="rounded-md border border-sidebar-border bg-white/85 p-1.5 space-y-1.5">
          <div className="flex items-center gap-1">
            <Select value={activeProjectId} onValueChange={onSelectProject}>
              <SelectTrigger className="h-7 text-[11px] font-semibold bg-white border-border flex-1 min-w-0">
                <span className="h-2 w-2 rounded-full bg-emerald-500 shrink-0 mr-1" />
                <SelectValue placeholder="选择项目" />
              </SelectTrigger>
              <SelectContent>
                {projects.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.name} ({p.id === '1' ? '#1' : p.id.slice(0, 8)})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7 shrink-0"
              title="新建项目"
              onClick={() => setCreatingProj((v) => !v)}
            >
              <FolderPlus className="h-3.5 w-3.5 text-primary" />
            </Button>
            {activeProjectId !== '1' && (
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7 shrink-0 text-muted-foreground hover:text-destructive"
                title="删除当前项目"
                onClick={() => void onDeleteProject(activeProjectId)}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            )}
          </div>
          <div className="px-1 flex items-center justify-between text-[10px] text-muted-foreground font-mono">
            <span className="truncate">token: {activeProject?.project_token || `phc_${activeProjectId}`}</span>
            <span>{activeProject?.event_count ?? 0} ev</span>
          </div>
          {activeProject?.api_key_preview && (
            <div className="px-1 text-[10px] text-muted-foreground font-mono truncate">
              key: {activeProject.api_key_preview}
            </div>
          )}
          {lastIssuedKey && (
            <div className="rounded border border-amber-300 bg-amber-50 p-1.5 space-y-1 text-[10px] text-amber-950">
              <div className="flex items-center justify-between gap-1 font-semibold">
                <span className="truncate">一次性密钥（{lastIssuedKey.projectName}）</span>
                <button
                  type="button"
                  onClick={() => onDismissIssuedKey?.()}
                  className="text-amber-700 hover:text-amber-950"
                  aria-label="关闭密钥提示"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
              <div className="flex items-center gap-1">
                <code className="flex-1 truncate rounded bg-white/90 px-1 py-0.5 font-mono text-[9px] border border-amber-200">
                  {lastIssuedKey.apiKey}
                </code>
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  className="h-5 w-5 shrink-0 border-amber-300 bg-white"
                  title="复制密钥"
                  onClick={() => {
                    void navigator.clipboard?.writeText(lastIssuedKey.apiKey)
                    setCopiedIssuedKey(true)
                    setTimeout(() => setCopiedIssuedKey(false), 1500)
                  }}
                >
                  {copiedIssuedKey ? <Check className="h-2.5 w-2.5 text-emerald-600" /> : <Copy className="h-2.5 w-2.5" />}
                </Button>
              </div>
              <div className="text-[9px] text-amber-800 leading-tight">请立即保存到后端 Secret，关闭后不再显示。</div>
            </div>
          )}
          {creatingProj && (
            <form onSubmit={handleSubmitNewProject} className="flex items-center gap-1 pt-1 border-t border-border">
              <Input
                value={newProjName}
                onChange={(e) => setNewProjName(e.target.value)}
                placeholder="新项目名称..."
                className="h-6 text-[11px] px-2"
                required
              />
              <Button type="submit" size="sm" className="h-6 px-2 text-[10px]" disabled={projBusy}>
                创建
              </Button>
            </form>
          )}
        </div>
      </div>

      {/* Quick menu search */}
      <div className="px-3 pb-2 shrink-0">
        <div className="relative">
          <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <Input
            value={sidebarQuery}
            onChange={(e) => setSidebarQuery(e.target.value)}
            placeholder="搜索菜单..."
            className="h-7 pl-8 text-xs bg-white/80 border-sidebar-border"
          />
        </div>
      </div>

      {/* Navigation groups */}
      <ScrollArea className="flex-1 px-2">
        <div className="space-y-4 pb-4">
          {filteredGroups.analytics.length > 0 && (
            <div className="space-y-0.5">
              <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                Analytics · 数据分析
              </div>
              {filteredGroups.analytics.map((item) => {
                const Icon = item.icon
                const active = normalizedCurrent === item.path
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleNavClick(item.path)}
                    className={cn(
                      'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-xs transition-colors text-left',
                      active
                        ? 'bg-white text-primary font-semibold shadow-[0_1px_2px_rgba(29,31,39,0.06)] border border-border'
                        : 'text-sidebar-foreground hover:bg-sidebar-accent border border-transparent'
                    )}
                  >
                    <Icon className={cn('h-3.5 w-3.5 shrink-0', active ? 'text-primary' : 'text-muted-foreground')} />
                    <span className="truncate flex-1">{item.label}</span>
                    <span className="text-[10px] text-muted-foreground font-normal hidden xl:inline">
                      {item.subtitle}
                    </span>
                  </button>
                )
              })}
            </div>
          )}

          {filteredGroups.people.length > 0 && (
            <div className="space-y-0.5">
              <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                People · 用户档案
              </div>
              {filteredGroups.people.map((item) => {
                const Icon = item.icon
                const active = normalizedCurrent === item.path
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleNavClick(item.path)}
                    className={cn(
                      'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-xs transition-colors text-left',
                      active
                        ? 'bg-white text-primary font-semibold shadow-[0_1px_2px_rgba(29,31,39,0.06)] border border-border'
                        : 'text-sidebar-foreground hover:bg-sidebar-accent border border-transparent'
                    )}
                  >
                    <Icon className={cn('h-3.5 w-3.5 shrink-0', active ? 'text-primary' : 'text-muted-foreground')} />
                    <span className="truncate flex-1">{item.label}</span>
                    <span className="text-[10px] text-muted-foreground font-normal hidden xl:inline">
                      {item.subtitle}
                    </span>
                  </button>
                )
              })}
            </div>
          )}

          {filteredGroups.automate.length > 0 && (
            <div className="space-y-0.5">
              <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                Automate · 自动化
              </div>
              {filteredGroups.automate.map((item) => {
                const Icon = item.icon
                const active = normalizedCurrent === item.path
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleNavClick(item.path)}
                    className={cn(
                      'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-xs transition-colors text-left',
                      active
                        ? 'bg-white text-primary font-semibold shadow-[0_1px_2px_rgba(29,31,39,0.06)] border border-border'
                        : 'text-sidebar-foreground hover:bg-sidebar-accent border border-transparent'
                    )}
                  >
                    <Icon className={cn('h-3.5 w-3.5 shrink-0', active ? 'text-primary' : 'text-muted-foreground')} />
                    <span className="truncate flex-1">{item.label}</span>
                    <span className="text-[10px] text-muted-foreground font-normal hidden xl:inline">
                      {item.subtitle}
                    </span>
                  </button>
                )
              })}
            </div>
          )}

          {filteredGroups.suite.length > 0 && (
            <div className="space-y-0.5">
              <div className="px-2 py-1 flex items-center justify-between">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                  产品套件
                </span>
                <span className="text-[10px] text-stone-400">未加入</span>
              </div>
              {filteredGroups.suite.map((item) => {
                const Icon = item.icon
                const active = normalizedCurrent === item.path
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleNavClick(item.path)}
                    className={cn(
                      'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-xs transition-colors text-left',
                      active
                        ? 'bg-white text-foreground font-medium border border-border shadow-sm'
                        : 'text-muted-foreground hover:bg-sidebar-accent hover:text-foreground border border-transparent'
                    )}
                  >
                    <Icon className="h-3.5 w-3.5 shrink-0 opacity-70" />
                    <span className="truncate flex-1">{item.label}</span>
                    <Badge variant="unimplemented" className="text-[9px] px-1.5 py-0 h-4 leading-none">
                      未加入
                    </Badge>
                  </button>
                )
              })}
            </div>
          )}

          {filteredGroups.testing.length > 0 && (
            <div className="space-y-0.5">
              <Separator className="my-2 bg-sidebar-border" />
              <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                测试与诊断
              </div>
              {filteredGroups.testing.map((item) => {
                const Icon = item.icon
                const active = normalizedCurrent === item.path
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleNavClick(item.path)}
                    className={cn(
                      'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-xs transition-colors text-left',
                      active
                        ? 'bg-white text-primary font-semibold shadow-[0_1px_2px_rgba(29,31,39,0.06)] border border-border'
                        : 'text-sidebar-foreground hover:bg-sidebar-accent border border-transparent'
                    )}
                  >
                    <Icon className={cn('h-3.5 w-3.5 shrink-0', active ? 'text-primary' : 'text-posthog-orange')} />
                    <span className="truncate flex-1">{item.label}</span>
                    <Badge variant="warning" className="text-[9px] px-1.5 py-0 h-4 leading-none">
                      工具集
                    </Badge>
                  </button>
                )
              })}
            </div>
          )}
        </div>
      </ScrollArea>

      {/* Footer docs link + user pill */}
      <div className="border-t border-sidebar-border p-2.5 shrink-0 bg-sidebar space-y-2">
        <a
          href="/docs"
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-center justify-between rounded-md bg-white/75 border border-sidebar-border px-2.5 py-1.5 text-[11px] font-medium text-foreground hover:bg-white transition-colors"
        >
          <span className="inline-flex items-center gap-1.5">
            <BookOpen className="h-3.5 w-3.5 text-primary" />
            SDK / Survey / MCP 文档站
          </span>
          <span className="text-[10px] text-muted-foreground">↗</span>
        </a>
        {authStatus.authenticated && authStatus.user ? (
          <div className="flex items-center justify-between gap-2 rounded-md bg-white/80 border border-sidebar-border px-2 py-1.5">
            <div className="flex items-center gap-2 min-w-0">
              <Avatar className="h-6 w-6">
                {authStatus.user.avatarUrl && <AvatarImage src={authStatus.user.avatarUrl} alt={authStatus.user.name} />}
                <AvatarFallback>{userInitial}</AvatarFallback>
              </Avatar>
              <div className="min-w-0">
                <div className="text-[11px] font-medium text-foreground truncate">{authStatus.user.name}</div>
                <div className="text-[10px] text-muted-foreground truncate">{authStatus.user.email}</div>
              </div>
            </div>
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7 shrink-0 text-muted-foreground hover:text-destructive"
              onClick={() => void signOut()}
              title="退出登录"
            >
              <LogOut className="h-3.5 w-3.5" />
            </Button>
          </div>
        ) : (
          <div className="flex items-center justify-between rounded-md bg-white/70 border border-sidebar-border px-2.5 py-1.5 text-[11px] text-muted-foreground">
            <span className="flex items-center gap-1.5">
              <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
              本地免登录模式
            </span>
            <span className="font-mono text-[10px]">dev</span>
          </div>
        )}
      </div>
    </div>
  )

  return (
    <div className="flex h-screen w-full overflow-hidden bg-background">
      {/* Desktop sidebar */}
      <aside className="hidden lg:block w-[248px] shrink-0 border-r border-sidebar-border h-full">
        {sidebarContent}
      </aside>

      {/* Mobile drawer overlay */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/30 backdrop-blur-[1px]"
            onClick={() => setMobileOpen(false)}
          />
          <aside className="relative w-[260px] max-w-[82vw] h-full border-r border-sidebar-border shadow-xl z-10">
            {sidebarContent}
          </aside>
        </div>
      )}

      {/* Main content area */}
      <div className="flex flex-1 flex-col min-w-0 h-full overflow-hidden">
        {/* Top breadcrumb bar */}
        <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-border bg-card/90 backdrop-blur px-4">
          <div className="flex items-center gap-2 min-w-0">
            <Button
              variant="ghost"
              size="icon"
              className="lg:hidden h-8 w-8 shrink-0"
              onClick={() => setMobileOpen(true)}
              aria-label="打开菜单"
            >
              <Menu className="h-4 w-4" />
            </Button>
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground min-w-0">
              <span className="hidden sm:inline font-medium text-foreground/75 truncate max-w-[140px]">
                {activeProject?.name || 'CloudNote'}
              </span>
              <ChevronRight className="hidden sm:inline h-3.5 w-3.5 opacity-60" />
              <span className="font-semibold text-foreground truncate">{activeItem.label}</span>
              {activeItem.subtitle && activeItem.subtitle !== activeItem.label && (
                <span className="hidden md:inline text-muted-foreground">({activeItem.subtitle})</span>
              )}
              {!activeItem.implemented && <Badge variant="unimplemented">未加入</Badge>}
            </div>
          </div>
          {headerActions && <div className="flex items-center gap-2 shrink-0">{headerActions}</div>}
        </header>

        {/* Scrollable view body */}
        <main className="flex-1 overflow-y-auto px-4 py-4 md:px-6 md:py-5">
          <div className="mx-auto max-w-[1440px]">{children}</div>
        </main>
      </div>
    </div>
  )
}
