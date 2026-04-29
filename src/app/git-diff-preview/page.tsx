"use client"

import { Suspense, useCallback, useEffect, useMemo, useState } from "react"
import { useSearchParams } from "next/navigation"
import { FileCode2, GitCommit, Loader2, X } from "lucide-react"
import { toast } from "sonner"
import { DiffViewMode, GitDiffView, loadGitDiffViewMode, saveGitDiffViewMode } from "@/components/git-diff-view"
import { getGitDiff } from "@/lib/backend/client"
import { publishChatContextRequest } from "@/lib/chat-context-bridge"
import { getCodeLanguageFromPath } from "@/lib/code-highlighting"
import type { ChatContextReference } from "@/types"
import { cn } from "@/lib/utils"

function isValidSection(value: string | null): value is "working" | "staged" | "committed" | "commit" {
  return value === "working" || value === "staged" || value === "committed" || value === "commit"
}

function isValidViewMode(value: string | null): value is DiffViewMode {
  return value === "unified" || value === "split"
}

function GitDiffPreviewContent() {
  const searchParams = useSearchParams()
  const [diff, setDiff] = useState("")
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [diffViewMode, setDiffViewMode] = useState<DiffViewMode>("unified")

  const directory = searchParams.get("directory") ?? ""
  const section = searchParams.get("section")
  const file = searchParams.get("file")
  const ref = searchParams.get("ref")
  const title = searchParams.get("title") ?? ""
  const subtitle = searchParams.get("subtitle") ?? ""
  const kind = searchParams.get("kind")
  const requestedViewMode = searchParams.get("view")
  const targetBranch = searchParams.get("targetBranch")
  const taskId = searchParams.get("taskId") ?? ""
  const diffLanguage = useMemo(() => kind === "commit" ? undefined : getCodeLanguageFromPath(file || title), [file, kind, title])

  const resolvedSection = useMemo(() => {
    if (isValidSection(section)) return section
    return null
  }, [section])

  useEffect(() => {
    if (isValidViewMode(requestedViewMode)) {
      setDiffViewMode(requestedViewMode)
      saveGitDiffViewMode(requestedViewMode)
      return
    }

    setDiffViewMode(loadGitDiffViewMode())
  }, [requestedViewMode])

  useEffect(() => {
    const nextTitle = kind === "commit"
      ? `Diff · ${subtitle || title || "Commit"}`
      : `Diff · ${title || file || "文件"}`

    document.title = nextTitle

    import("@tauri-apps/api/window")
      .then(({ getCurrentWindow }) => getCurrentWindow().setTitle(nextTitle))
      .catch(() => {})
  }, [file, kind, subtitle, title])

  useEffect(() => {
    if (!directory || !resolvedSection) {
      setLoading(false)
      setError("缺少必要的 diff 参数")
      return
    }

    let cancelled = false
    setLoading(true)
    setError(null)

    void getGitDiff({
      directory,
      section: resolvedSection,
      file: file || null,
      ref: ref || null,
      targetBranch: targetBranch || null,
    }).then((data) => {
      if (cancelled) return
      setDiff(data.diff ?? "")
    }).catch((nextError) => {
      if (cancelled) return
      const message = nextError instanceof Error ? nextError.message : "读取 Git Diff 失败"
      setError(message)
      toast.error(message)
    }).finally(() => {
      if (!cancelled) {
        setLoading(false)
      }
    })

    return () => {
      cancelled = true
    }
  }, [directory, file, ref, resolvedSection, targetBranch])

  const handleChangeDiffViewMode = (mode: DiffViewMode) => {
    setDiffViewMode(mode)
    saveGitDiffViewMode(mode)
  }

  const handleAskChatContext = useCallback((context: ChatContextReference) => {
    if (!taskId) {
      toast.error("缺少任务上下文，无法把差异片段发送到聊天面板")
      return
    }

    publishChatContextRequest({
      taskId,
      context,
      nonce: Date.now(),
    })
    toast.success("已将差异片段发送到主窗口聊天")
  }, [taskId])

  const selectionContext = useMemo(() => {
    if (kind === "commit") {
      return {
        path: `commit:${subtitle || ref || title || "diff"} (diff)`,
        label: subtitle || title || ref || "提交差异",
        description: "引用选中的提交差异片段",
      }
    }

    return {
      path: `${file || title || "差异文件"} (diff)`,
      label: file || title || "差异文件",
      description: "引用选中的差异片段",
    }
  }, [file, kind, ref, subtitle, title])

  const handleCloseWindow = async () => {
    try {
      if ("__TAURI_INTERNALS__" in window) {
        const { getCurrentWebviewWindow } = await import("@tauri-apps/api/webviewWindow")
        await getCurrentWebviewWindow().close()
        return
      }
    } catch (error) {
      console.error("close git diff preview window failed", error)
    }

    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window")
      await getCurrentWindow().destroy()
      return
    } catch (error) {
      console.error("destroy git diff preview window failed", error)
    }

    try {
      window.close()
    } catch (error) {
      console.error("window.close fallback failed", error)
      toast.error("关闭窗口失败")
    }
  }

  return (
    <main className="flex h-screen min-h-screen flex-col overflow-hidden bg-[var(--vibe-surface-elevated)] text-[var(--vibe-text-primary)]">
      <header className="flex shrink-0 items-start justify-between gap-4 border-b border-[var(--vibe-border)] bg-[var(--vibe-surface-canvas)] px-5 py-4">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            {kind === "commit" ? (
              <GitCommit size={14} className="shrink-0 text-amber-400" />
            ) : (
              <FileCode2 size={14} className="shrink-0 text-sky-400" />
            )}
            <div className="truncate text-[15px] font-medium text-[var(--vibe-text-primary)]">
              {title || "差异对比"}
            </div>
          </div>
          {subtitle ? (
            <div className="mt-1 truncate font-mono text-[11px] text-[var(--vibe-text-ghost)]">{subtitle}</div>
          ) : null}
          <div className="mt-2 truncate font-mono text-[11px] text-[var(--vibe-text-dim)]">{directory}</div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <div className="inline-flex items-center rounded-lg border border-[var(--vibe-border)] bg-[var(--vibe-surface)] p-0.5">
            <button
              type="button"
              onClick={() => handleChangeDiffViewMode("unified")}
              className={cn(
                "rounded-md px-2.5 py-1 text-[10px] transition-colors",
                diffViewMode === "unified"
                  ? "bg-[var(--vibe-surface-soft)] text-[var(--vibe-text-primary)]"
                  : "text-[var(--vibe-text-faint)] hover:text-[var(--vibe-text-secondary)]"
              )}
            >
              统一
            </button>
            <button
              type="button"
              onClick={() => handleChangeDiffViewMode("split")}
              className={cn(
                "rounded-md px-2.5 py-1 text-[10px] transition-colors",
                diffViewMode === "split"
                  ? "bg-[var(--vibe-surface-soft)] text-[var(--vibe-text-primary)]"
                  : "text-[var(--vibe-text-faint)] hover:text-[var(--vibe-text-secondary)]"
              )}
            >
              左右对比
            </button>
          </div>
          <button
            type="button"
            onClick={() => void handleCloseWindow()}
            className="relative z-10 inline-flex h-8 items-center gap-1 rounded-lg border border-transparent bg-[var(--vibe-surface-chip)] px-3 text-[11px] text-[var(--vibe-text-secondary)] transition-colors hover:border-[var(--vibe-border)] hover:bg-[var(--vibe-surface-chip-hover)]"
          >
            <X size={12} />
            关闭
          </button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {loading ? (
          <div className="flex flex-1 items-center justify-center text-[var(--vibe-text-faint)]">
            <Loader2 size={16} className="mr-2 animate-spin" />
            <span className="text-[12px]">加载 diff…</span>
          </div>
        ) : error ? (
          <div className="flex flex-1 items-center justify-center px-8">
            <div className="rounded-xl border border-red-900/70 bg-red-950/30 px-4 py-3 text-[12px] text-red-200">
              {error}
            </div>
          </div>
        ) : (
          <GitDiffView
            diff={diff}
            viewMode={diffViewMode}
            language={diffLanguage}
            stickyHeader={false}
            selectionContext={selectionContext}
            onAskChatContext={handleAskChatContext}
          />
        )}
      </div>
    </main>
  )
}

export default function GitDiffPreviewPage() {
  return (
    <Suspense
      fallback={
        <main className="flex h-screen min-h-screen items-center justify-center bg-[var(--vibe-surface-elevated)] text-[var(--vibe-text-faint)]">
          <Loader2 size={16} className="mr-2 animate-spin" />
          <span className="text-[12px]">准备差异预览…</span>
        </main>
      }
    >
      <GitDiffPreviewContent />
    </Suspense>
  )
}
