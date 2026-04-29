"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { LoaderCircle, RefreshCw, Play, Square, TerminalSquare } from "lucide-react"
import { toast } from "sonner"
import type { ServiceProcessStatus } from "@/types"
import { getServiceProcessStatus, readProjectFile, restartServiceProcess, startServiceProcess, stopServiceProcess } from "@/lib/backend/client"
import { cn } from "@/lib/utils"

interface Props {
  directory: string
}

interface ScriptSuggestion {
  name: string
  command: string
}

const STORAGE_KEY_PREFIX = "vibe-service-command:"
const SUGGESTED_SCRIPT_ORDER = ["dev", "start", "serve", "preview"]

function getStorageKey(directory: string) {
  return `${STORAGE_KEY_PREFIX}${directory}`
}

function readStoredCommand(directory: string) {
  if (typeof window === "undefined") return ""
  try {
    return window.localStorage.getItem(getStorageKey(directory)) ?? ""
  } catch {
    return ""
  }
}

function persistCommand(directory: string, command: string) {
  if (typeof window === "undefined") return
  try {
    window.localStorage.setItem(getStorageKey(directory), command)
  } catch {
    // Ignore storage failures.
  }
}

function parsePackageScripts(content: string | null) {
  if (!content) return [] as ScriptSuggestion[]

  try {
    const parsed = JSON.parse(content) as {
      scripts?: Record<string, string>
      packageManager?: string
    }
    const scripts = parsed.scripts ?? {}
    const packageManager = parsed.packageManager?.split("@")[0] || "npm"
    const runner = ["npm", "pnpm", "yarn", "bun"].includes(packageManager) ? packageManager : "npm"

    return Object.keys(scripts)
      .sort((left, right) => {
        const leftIndex = SUGGESTED_SCRIPT_ORDER.indexOf(left)
        const rightIndex = SUGGESTED_SCRIPT_ORDER.indexOf(right)
        if (leftIndex === -1 && rightIndex === -1) return left.localeCompare(right)
        if (leftIndex === -1) return 1
        if (rightIndex === -1) return -1
        return leftIndex - rightIndex
      })
      .map((name) => ({
        name,
        command: `${runner} run ${name}`,
      }))
  } catch {
    return []
  }
}

function formatStatusLabel(status: ServiceProcessStatus["status"]) {
  switch (status) {
    case "running":
      return "运行中"
    case "stopped":
      return "已停止"
    case "error":
      return "异常"
    default:
      return "未启动"
  }
}

function statusTone(status: ServiceProcessStatus["status"]) {
  switch (status) {
    case "running":
      return "border-[var(--vibe-border)] bg-[var(--vibe-surface-soft)] text-[var(--vibe-text-primary)]"
    case "stopped":
      return "border-[var(--vibe-border-soft)] bg-[var(--vibe-surface)] text-[var(--vibe-text-dim)]"
    case "error":
      return "border-red-500/30 bg-red-500/10 text-red-400"
    default:
      return "border-[var(--vibe-border-soft)] bg-[var(--vibe-surface)] text-[var(--vibe-text-dim)]"
  }
}

export function ServicePanel({ directory }: Props) {
  const logViewportRef = useRef<HTMLDivElement>(null)
  const [command, setCommand] = useState("")
  const [status, setStatus] = useState<ServiceProcessStatus | null>(null)
  const [suggestions, setSuggestions] = useState<ScriptSuggestion[]>([])
  const [loading, setLoading] = useState(true)
  const [action, setAction] = useState<"start" | "stop" | "restart" | null>(null)

  const refreshStatus = useCallback(async () => {
    const next = await getServiceProcessStatus(directory)
    setStatus(next)
    return next
  }, [directory])

  useEffect(() => {
    let disposed = false

    setLoading(true)
    setSuggestions([])
    setStatus(null)
    setCommand(readStoredCommand(directory))

    const load = async () => {
      try {
        const [serviceStatus, packageJson] = await Promise.all([
          getServiceProcessStatus(directory),
          readProjectFile(directory, "package.json").catch(() => null),
        ])
        if (disposed) return

        const nextSuggestions = parsePackageScripts(packageJson?.content ?? null)
        setSuggestions(nextSuggestions)
        setStatus(serviceStatus)
        setCommand((current) => {
          if (current.trim()) return current
          if (serviceStatus.command.trim()) return serviceStatus.command
          return nextSuggestions[0]?.command ?? ""
        })
      } catch (error) {
        if (!disposed) {
          toast.error(error instanceof Error ? error.message : "读取服务信息失败")
        }
      } finally {
        if (!disposed) setLoading(false)
      }
    }

    void load()
    const timer = window.setInterval(() => {
      void refreshStatus().catch(() => {})
    }, 1200)

    return () => {
      disposed = true
      window.clearInterval(timer)
    }
  }, [directory, refreshStatus])

  useEffect(() => {
    persistCommand(directory, command)
  }, [command, directory])

  useEffect(() => {
    const viewport = logViewportRef.current
    if (!viewport) return
    viewport.scrollTop = viewport.scrollHeight
  }, [status?.output, status?.status])

  const isRunning = status?.status === "running"
  const canStart = !isRunning && command.trim().length > 0 && action === null
  const canRestart = command.trim().length > 0 && action === null
  const canStop = isRunning && action === null

  const suggestedButtons = useMemo(
    () => suggestions.slice(0, 8),
    [suggestions],
  )

  const runAction = useCallback(async (nextAction: "start" | "stop" | "restart") => {
    try {
      setAction(nextAction)
      let nextStatus: ServiceProcessStatus

      if (nextAction === "stop") {
        nextStatus = await stopServiceProcess(directory)
      } else if (nextAction === "restart") {
        if (!command.trim()) {
          toast.error("请先输入启动命令")
          return
        }
        nextStatus = await restartServiceProcess({ directory, command: command.trim() })
      } else {
        if (!command.trim()) {
          toast.error("请先输入启动命令")
          return
        }
        nextStatus = await startServiceProcess({ directory, command: command.trim() })
      }

      setStatus(nextStatus)
      if (nextAction === "start") toast.success("服务已启动")
      if (nextAction === "stop") toast.success("服务已停止")
      if (nextAction === "restart") toast.success("服务已重启")
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "服务操作失败")
      void refreshStatus().catch(() => {})
    } finally {
      setAction(null)
    }
  }, [command, directory, refreshStatus])

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="rounded-xl border border-[var(--vibe-border-subtle)] bg-[var(--vibe-surface-elevated)] p-3">
        <div className="flex items-center justify-between gap-3">
          <div>
            <div className="text-[12px] font-medium text-[var(--vibe-text-body)]">服务控制</div>
            <div className="mt-1 text-[11px] text-[var(--vibe-text-faint)]">手动输入命令启动程序，也可以直接使用脚本建议。</div>
          </div>
          <button
            onClick={() => { void refreshStatus().catch(() => toast.error("刷新服务状态失败")) }}
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--vibe-border-soft)] bg-[var(--vibe-surface-chip)] text-[var(--vibe-text-faint)] transition-colors hover:border-[var(--vibe-border)] hover:text-[var(--vibe-text-body)]"
            title="刷新状态"
          >
            <RefreshCw size={13} />
          </button>
        </div>

        <div className="mt-3 flex flex-col gap-3">
          <div className="flex items-center gap-2">
            <input
              value={command}
              onChange={(event) => setCommand(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey && canStart) {
                  event.preventDefault()
                  void runAction("start")
                }
              }}
              placeholder="例如 pnpm dev / npm run start / cargo run"
              className="h-10 min-w-0 flex-1 rounded-lg border border-[var(--vibe-border-soft)] bg-[var(--vibe-surface)] px-3 text-[12px] text-[var(--vibe-text-body)] outline-none transition-colors placeholder:text-[var(--vibe-text-ghost)] focus:border-[var(--vibe-border-strong)]"
            />
            <button
              onClick={() => { void runAction("start") }}
              disabled={!canStart}
              className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-[var(--vibe-border-soft)] bg-[var(--vibe-surface-chip)] px-3 text-[12px] text-[var(--vibe-text-secondary)] transition-colors hover:border-[var(--vibe-border)] hover:bg-[var(--vibe-surface-soft)] hover:text-[var(--vibe-text-primary)] disabled:cursor-not-allowed disabled:opacity-40"
            >
              {action === "start" ? <LoaderCircle size={13} className="animate-spin" /> : <Play size={13} />}
              启动
            </button>
            <button
              onClick={() => { void runAction("stop") }}
              disabled={!canStop}
              className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-[var(--vibe-border-soft)] bg-[var(--vibe-surface-chip)] px-3 text-[12px] text-[var(--vibe-text-secondary)] transition-colors hover:border-[var(--vibe-border)] hover:bg-[var(--vibe-surface-soft)] hover:text-[var(--vibe-text-primary)] disabled:cursor-not-allowed disabled:opacity-40"
            >
              {action === "stop" ? <LoaderCircle size={13} className="animate-spin" /> : <Square size={13} />}
              停止
            </button>
            <button
              onClick={() => { void runAction("restart") }}
              disabled={!canRestart}
              className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-[var(--vibe-border-soft)] bg-[var(--vibe-surface-chip)] px-3 text-[12px] text-[var(--vibe-text-secondary)] transition-colors hover:border-[var(--vibe-border)] hover:bg-[var(--vibe-surface-soft)] hover:text-[var(--vibe-text-primary)] disabled:cursor-not-allowed disabled:opacity-40"
            >
              {action === "restart" ? <LoaderCircle size={13} className="animate-spin" /> : <RefreshCw size={13} />}
              重启
            </button>
          </div>

          {suggestedButtons.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {suggestedButtons.map((item) => (
                <button
                  key={item.name}
                  onClick={() => setCommand(item.command)}
                  className="rounded-full border border-[var(--vibe-border-soft)] bg-[var(--vibe-surface-chip)] px-2.5 py-1 text-[11px] text-[var(--vibe-text-faint)] transition-colors hover:border-[var(--vibe-border)] hover:bg-[var(--vibe-surface-soft)] hover:text-[var(--vibe-text-body)]"
                >
                  {item.name}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2 text-[11px]">
          <span className={cn("inline-flex rounded-full border px-2 py-1", statusTone(status?.status ?? "idle"))}>
            {formatStatusLabel(status?.status ?? "idle")}
          </span>
          {status?.pid ? (
            <span className="rounded-full border border-[var(--vibe-border-soft)] bg-[var(--vibe-surface-chip)] px-2 py-1 text-[var(--vibe-text-faint)]">
              PID {status.pid}
            </span>
          ) : null}
          {status?.startedAt ? (
            <span className="text-[var(--vibe-text-faint)]">
              启动于 {new Date(status.startedAt).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })}
            </span>
          ) : null}
          {!isRunning && status?.exitCode !== null && status?.exitCode !== undefined ? (
            <span className="text-[var(--vibe-text-faint)]">退出码 {status.exitCode}</span>
          ) : null}
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col rounded-xl border border-[var(--vibe-border-subtle)] bg-[var(--vibe-terminal-bg)]">
        <div className="flex items-center justify-between border-b border-[var(--vibe-border-soft)] px-3 py-2">
          <div className="flex items-center gap-2 text-[12px] text-[var(--vibe-terminal-fg)]">
            <TerminalSquare size={13} className="text-[var(--vibe-text-dim)]" />
            服务日志
          </div>
          {loading && <LoaderCircle size={13} className="animate-spin text-[var(--vibe-text-faint)]" />}
        </div>
        <div ref={logViewportRef} className="min-h-0 flex-1 overflow-auto px-3 py-2">
          {status?.output?.trim() ? (
            <pre className="whitespace-pre-wrap break-words font-mono text-[11px] leading-5 text-[var(--vibe-terminal-fg)]">
              {status.output}
            </pre>
          ) : (
            <div className="flex h-full min-h-[160px] items-center justify-center text-[11px] text-[var(--vibe-text-faint)]">
              {loading ? "正在读取服务状态..." : "暂无日志输出"}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
