"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Check, ChevronDown, GitBranch, Loader2, Plus, RefreshCw, Search } from "lucide-react"
import { toast } from "sonner"
import { getGitStatus, runGitAction, type GitStatusPayload } from "@/lib/backend/client"
import { cn } from "@/lib/utils"

type GitBranchInfo = GitStatusPayload["recentBranches"][number]
type GitQuickStatus = GitStatusPayload

interface Props {
  directory: string
  projectName?: string
}

export function GitQuickAccess({ directory, projectName }: Props) {
  const rootRef = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [status, setStatus] = useState<GitQuickStatus | null>(null)
  const [actionLoading, setActionLoading] = useState<string | null>(null)
  const [query, setQuery] = useState("")
  const [newBranchName, setNewBranchName] = useState("")

  const fetchStatus = useCallback(async (options?: { silent?: boolean }) => {
    if (!directory) {
      setStatus(null)
      setLoading(false)
      return null
    }

    setLoading(true)
    try {
      const data = await getGitStatus({ directory })
      setStatus(data)
      return data
    } catch (error) {
      if (!options?.silent) {
        toast.error(error instanceof Error ? error.message : "无法读取 Git 状态")
      }
      setStatus(null)
      return null
    } finally {
      setLoading(false)
    }
  }, [directory])

  useEffect(() => {
    fetchStatus({ silent: true })
  }, [fetchStatus])

  useEffect(() => {
    if (!open) return
    fetchStatus()
  }, [open, fetchStatus])

  useEffect(() => {
    setOpen(false)
    setQuery("")
    setNewBranchName("")
  }, [directory])

  useEffect(() => {
    if (!open) return

    const handleClickOutside = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false)
      }
    }

    window.addEventListener("mousedown", handleClickOutside)
    window.addEventListener("blur", () => setOpen(false), { once: true })
    return () => {
      window.removeEventListener("mousedown", handleClickOutside)
    }
  }, [open])

  const runAction = useCallback(async (
    action: string,
    options?: { branch?: string; scope?: "local" | "remote" }
  ) => {
    if (!directory) return

    setActionLoading(action)
    try {
      const data = await runGitAction({
        directory,
        action,
        branch: options?.branch,
        scope: options?.scope,
      })

      setStatus(data)

      if (action === "fetch") toast.success("已获取远端更新")
      if (action === "pull") toast.success("已拉取最新代码")
      if (action === "push") toast.success("已推送到远端")
      if (action === "checkout-branch") {
        toast.success(`已切换到 ${options?.branch}`)
        setOpen(false)
      }
      if (action === "create-branch") {
        toast.success(`已创建分支 ${options?.branch}`)
        setNewBranchName("")
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Git 操作失败")
    } finally {
      setActionLoading(null)
    }
  }, [directory])

  const normalizedQuery = query.trim().toLowerCase()

  const filterBranches = useCallback((branches: GitBranchInfo[]) => {
    if (!normalizedQuery) return branches
    return branches.filter((branch) =>
      branch.name.toLowerCase().includes(normalizedQuery) ||
      branch.upstream.toLowerCase().includes(normalizedQuery)
    )
  }, [normalizedQuery])

  const recentBranches = useMemo(() => filterBranches(status?.recentBranches ?? []), [filterBranches, status?.recentBranches])
  const localBranches = useMemo(() => filterBranches(status?.localBranches ?? []), [filterBranches, status?.localBranches])
  const remoteBranches = useMemo(
    () => filterBranches((status?.remoteBranches ?? []).slice(0, 12)),
    [filterBranches, status?.remoteBranches]
  )

  const disabled = !directory
  const currentBranch = status?.currentBranch || (loading ? "..." : "Git")

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((value) => !value)}
        className="inline-flex h-7 max-w-[132px] items-center gap-1 rounded-md border border-[var(--vibe-border)] bg-[var(--vibe-surface-chip)] px-2 text-[11px] text-[var(--vibe-text-secondary)] transition-colors hover:border-[var(--vibe-border-strong)] hover:bg-[var(--vibe-surface-chip-hover)] disabled:opacity-40"
        title={currentBranch}
      >
        <GitBranch size={12} className="shrink-0 text-amber-400" />
        <span className="truncate font-mono">{currentBranch}</span>
        <ChevronDown size={11} className="shrink-0 text-[var(--vibe-text-dim)]" />
      </button>

      {open && (
        <div className="absolute left-0 top-9 z-50 w-[520px] overflow-hidden rounded-xl border border-[var(--vibe-border-strong)] bg-[var(--vibe-surface)] shadow-2xl">
          <div className="border-b border-[var(--vibe-border)] px-3 py-3">
            <div className="flex items-center gap-2 rounded-lg border border-[var(--vibe-border)] bg-[var(--vibe-surface-elevated)] px-2.5 py-2">
              <Search size={12} className="shrink-0 text-[var(--vibe-text-faint)]" />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="搜索分支和操作"
                className="w-full bg-transparent text-[12px] text-[var(--vibe-text-body)] outline-none placeholder:text-[var(--vibe-text-faint)]"
              />
            </div>
          </div>

          <div className="grid grid-cols-[1.3fr_0.9fr]">
            <div className="border-r border-[var(--vibe-border)]">
              <div className="border-b border-[var(--vibe-border)] px-3 py-2.5">
                <div className="mb-2 text-[10px] uppercase tracking-[0.14em] text-[var(--vibe-text-faint)]">
                  项目
                </div>
                <div className="truncate text-[11px] text-[var(--vibe-text-secondary)]">
                  {projectName || directory || "未选择项目"}
                </div>
                <div className="flex items-center gap-2 text-[11px] text-[var(--vibe-text-muted)]">
                  <GitBranch size={12} className="shrink-0 text-amber-400" />
                  <span className="font-mono text-[var(--vibe-text-primary)]">{status?.currentBranch ?? "..."}</span>
                  <span className="text-[var(--vibe-text-ghost)]">→</span>
                  <span className="font-mono">{status?.baseBranch ?? "main"}</span>
                </div>
                {status?.shortStat && (
                  <div className="mt-2 text-[10px] text-[var(--vibe-text-faint)]">{status.shortStat}</div>
                )}
              </div>

              <div className="max-h-[430px] overflow-y-auto py-1">
                {loading ? (
                  <div className="flex items-center justify-center py-10 text-[var(--vibe-text-faint)]">
                    <Loader2 size={14} className="mr-2 animate-spin" />
                    <span className="text-[12px]">加载分支…</span>
                  </div>
                ) : (
                  <>
                    {recentBranches.length > 0 && (
                      <div className="px-2 py-1">
                        <div className="px-2 py-1 text-[10px] uppercase tracking-[0.14em] text-[var(--vibe-text-faint)]">最近</div>
                        {recentBranches.map((branch) => (
                          <button
                            key={`recent:${branch.scope}:${branch.name}`}
                            type="button"
                            onClick={() => runAction("checkout-branch", { branch: branch.name, scope: branch.scope })}
                            disabled={actionLoading !== null}
                            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[11px] text-[var(--vibe-text-secondary)] transition-colors hover:bg-[var(--vibe-surface-soft)] disabled:opacity-50"
                          >
                            <GitBranch size={12} className="shrink-0 text-amber-400" />
                            <span className="min-w-0 flex-1 truncate">{branch.name}</span>
                            {branch.upstream && (
                              <span className="truncate text-[10px] text-[var(--vibe-text-faint)]">{branch.upstream}</span>
                            )}
                          </button>
                        ))}
                      </div>
                    )}

                    <div className="px-2 py-1">
                      <div className="px-2 py-1 text-[10px] uppercase tracking-[0.14em] text-[var(--vibe-text-faint)]">本地</div>
                      {localBranches.length === 0 ? (
                        <div className="px-2 py-2 text-[11px] text-[var(--vibe-text-faint)]">没有匹配的本地分支</div>
                      ) : (
                        localBranches.map((branch) => (
                          <button
                            key={`local:${branch.name}`}
                            type="button"
                            onClick={() => runAction("checkout-branch", { branch: branch.name, scope: "local" })}
                            disabled={actionLoading !== null || branch.isCurrent}
                            className={cn(
                              "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[11px] transition-colors disabled:opacity-50",
                              branch.isCurrent
                                ? "bg-[var(--vibe-surface-soft)] text-[var(--vibe-text-primary)]"
                                : "text-[var(--vibe-text-secondary)] hover:bg-[var(--vibe-surface-soft)]"
                            )}
                          >
                            <GitBranch size={12} className="shrink-0 text-amber-400" />
                            <span className="min-w-0 flex-1 truncate">{branch.name}</span>
                            {branch.isCurrent && <Check size={12} className="shrink-0 text-emerald-400" />}
                          </button>
                        ))
                      )}
                    </div>

                    <div className="px-2 py-1">
                      <div className="px-2 py-1 text-[10px] uppercase tracking-[0.14em] text-[var(--vibe-text-faint)]">远端</div>
                      {remoteBranches.length === 0 ? (
                        <div className="px-2 py-2 text-[11px] text-[var(--vibe-text-faint)]">没有匹配的远端分支</div>
                      ) : (
                        remoteBranches.map((branch) => (
                          <button
                            key={`remote:${branch.name}`}
                            type="button"
                            onClick={() => runAction("checkout-branch", { branch: branch.name, scope: "remote" })}
                            disabled={actionLoading !== null}
                            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[11px] text-[var(--vibe-text-secondary)] transition-colors hover:bg-[var(--vibe-surface-soft)] disabled:opacity-50"
                          >
                            <GitBranch size={12} className="shrink-0 text-[var(--vibe-text-dim)]" />
                            <span className="min-w-0 flex-1 truncate">{branch.name}</span>
                          </button>
                        ))
                      )}
                    </div>
                  </>
                )}
              </div>
            </div>

            <div className="flex flex-col">
              <div className="border-b border-[var(--vibe-border)] px-3 py-2.5">
                <div className="text-[10px] uppercase tracking-[0.14em] text-[var(--vibe-text-faint)]">Git 操作</div>
                <div className="mt-2 grid grid-cols-1 gap-1.5">
                  {[
                    { key: "fetch", label: "更新项目" },
                    { key: "pull", label: "拉取" },
                    { key: "push", label: "推送" },
                  ].map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => runAction(item.key)}
                      disabled={actionLoading !== null}
                      className="flex items-center justify-between rounded-md border border-[var(--vibe-border)] bg-[var(--vibe-surface-chip)] px-3 py-2 text-[11px] text-[var(--vibe-text-secondary)] transition-colors hover:bg-[var(--vibe-surface-chip-hover)] disabled:opacity-50"
                    >
                      <span>{item.label}</span>
                      {actionLoading === item.key ? (
                        <Loader2 size={11} className="animate-spin text-amber-400" />
                      ) : (
                        <RefreshCw size={11} className="text-[var(--vibe-text-faint)]" />
                      )}
                    </button>
                  ))}
                </div>
              </div>

              <div className="px-3 py-3">
                <div className="text-[10px] uppercase tracking-[0.14em] text-[var(--vibe-text-faint)]">新建分支</div>
                <div className="mt-2 rounded-lg border border-[var(--vibe-border)] bg-[var(--vibe-surface-chip)] p-2">
                  <input
                    value={newBranchName}
                    onChange={(event) => setNewBranchName(event.target.value)}
                    placeholder="输入分支名..."
                    className="h-8 w-full rounded-md border border-[var(--vibe-border)] bg-[var(--vibe-surface-canvas)] px-3 text-[11px] text-[var(--vibe-text-body)] outline-none placeholder:text-[var(--vibe-text-ghost)] focus:border-amber-500"
                  />
                  <button
                    type="button"
                    onClick={() => runAction("create-branch", { branch: newBranchName })}
                    disabled={!newBranchName.trim() || actionLoading !== null}
                    className="mt-2 inline-flex h-8 w-full items-center justify-center gap-1 rounded-md bg-amber-600 px-3 text-[11px] font-medium text-white transition-colors hover:bg-amber-500 disabled:opacity-40"
                  >
                    {actionLoading === "create-branch" ? <Loader2 size={11} className="animate-spin" /> : <Plus size={11} />}
                    创建并切换
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
