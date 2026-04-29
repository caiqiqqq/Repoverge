"use client"

import { memo, useEffect, useRef, useState } from "react"
import { LoaderCircle, RefreshCw, TerminalSquare } from "lucide-react"
import { toast } from "sonner"
import { subscribeTerminalSession, terminalKill, terminalResize, terminalSpawn, terminalWrite } from "@/lib/backend/client"

interface Props {
  directory: string
}

interface FitAddonLike {
  fit: () => void
}

function createTerminalId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID()
  }
  return `terminal-${Date.now()}-${Math.random().toString(16).slice(2)}`
}

function truncateMiddle(value: string, max = 56) {
  if (value.length <= max) return value
  const side = Math.max(8, Math.floor((max - 3) / 2))
  return `${value.slice(0, side)}...${value.slice(-side)}`
}

function readCssVariable(name: string) {
  if (typeof window === "undefined") return ""
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim()
}

function resolveTerminalTheme() {
  return {
    background: readCssVariable("--vibe-terminal-bg") || "#181816",
    foreground: readCssVariable("--vibe-terminal-fg") || "#e8e8e6",
    cursor: readCssVariable("--vibe-terminal-cursor") || "#f59e0b",
    cursorAccent: readCssVariable("--vibe-terminal-cursor-accent") || "#181816",
    selectionBackground: readCssVariable("--vibe-terminal-selection") || "rgba(245, 158, 11, 0.25)",
    black: readCssVariable("--vibe-terminal-black") || "#1b1b19",
    red: readCssVariable("--vibe-terminal-red") || "#f87171",
    green: readCssVariable("--vibe-terminal-green") || "#4ade80",
    yellow: readCssVariable("--vibe-terminal-yellow") || "#facc15",
    blue: readCssVariable("--vibe-terminal-blue") || "#60a5fa",
    magenta: readCssVariable("--vibe-terminal-magenta") || "#c084fc",
    cyan: readCssVariable("--vibe-terminal-cyan") || "#22d3ee",
    white: readCssVariable("--vibe-terminal-white") || "#f5f5f4",
    brightBlack: readCssVariable("--vibe-terminal-bright-black") || "#6b7280",
    brightRed: readCssVariable("--vibe-terminal-bright-red") || "#fca5a5",
    brightGreen: readCssVariable("--vibe-terminal-bright-green") || "#86efac",
    brightYellow: readCssVariable("--vibe-terminal-bright-yellow") || "#fde047",
    brightBlue: readCssVariable("--vibe-terminal-bright-blue") || "#93c5fd",
    brightMagenta: readCssVariable("--vibe-terminal-bright-magenta") || "#d8b4fe",
    brightCyan: readCssVariable("--vibe-terminal-bright-cyan") || "#67e8f9",
    brightWhite: readCssVariable("--vibe-terminal-bright-white") || "#ffffff",
  }
}

function TerminalPanelComponent({ directory }: Props) {
  const containerRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<import("@xterm/xterm").Terminal | null>(null)
  const fitAddonRef = useRef<FitAddonLike | null>(null)
  const sessionIdRef = useRef<string | null>(null)
  const resizeTimerRef = useRef<number | null>(null)
  const cleanupRef = useRef<(() => void) | null>(null)
  const [loading, setLoading] = useState(true)
  const [restarting, setRestarting] = useState(false)
  const [exited, setExited] = useState(false)
  const [restartTick, setRestartTick] = useState(0)

  useEffect(() => {
    let disposed = false

    setLoading(true)
    setExited(false)

    if (!directory) {
      setLoading(false)
      return
    }

    const boot = async () => {
      try {
        const [{ Terminal }, { FitAddon }] = await Promise.all([
          import("@xterm/xterm"),
          import("@xterm/addon-fit"),
        ])

        if (disposed || !containerRef.current) return

        const sessionId = createTerminalId()
        sessionIdRef.current = sessionId

        const term = new Terminal({
          cursorBlink: true,
          fontSize: 13,
          fontFamily: "JetBrains Mono, Menlo, Monaco, 'Courier New', monospace",
          theme: resolveTerminalTheme(),
          allowTransparency: false,
          convertEol: false,
          scrollback: 4000,
        })
        const fitAddon = new FitAddon()
        term.loadAddon(fitAddon)
        term.open(containerRef.current)

        termRef.current = term
        fitAddonRef.current = fitAddon

        const syncSize = () => {
          const currentSessionId = sessionIdRef.current
          if (!currentSessionId) return
          const fit = fitAddonRef.current
          if (!fit) return
          fit.fit()
          const cols = term.cols
          const rows = term.rows
          if (cols > 1 && rows > 1) {
            void terminalResize({ terminalId: currentSessionId, cols, rows }).catch(() => {})
          }
        }

        const onDataDisposable = term.onData((data) => {
          const currentSessionId = sessionIdRef.current
          if (!currentSessionId) return
          void terminalWrite({ terminalId: currentSessionId, data }).catch(() => {})
        })

        const unlisten = await subscribeTerminalSession(sessionId, {
          onOutput: (payload) => {
            if (disposed || payload.terminalId !== sessionId) return
            term.write(payload.data)
          },
          onExit: (payload) => {
            if (disposed || payload.terminalId !== sessionId) return
            setExited(true)
            term.write("\r\n\x1b[90m[process exited]\x1b[0m\r\n")
          },
        })

        await terminalSpawn({ terminalId: sessionId, cwd: directory })

        if (disposed) {
          unlisten()
          onDataDisposable.dispose()
          term.dispose()
          void terminalKill(sessionId).catch(() => {})
          return
        }

        requestAnimationFrame(() => {
          syncSize()
          term.focus()
        })

        const resizeObserver = new ResizeObserver(() => {
          if (resizeTimerRef.current) {
            window.clearTimeout(resizeTimerRef.current)
          }
          resizeTimerRef.current = window.setTimeout(() => {
            syncSize()
          }, 40)
        })
        resizeObserver.observe(containerRef.current)

        cleanupRef.current = () => {
          resizeObserver.disconnect()
          unlisten()
          onDataDisposable.dispose()
          term.dispose()
          if (resizeTimerRef.current) {
            window.clearTimeout(resizeTimerRef.current)
            resizeTimerRef.current = null
          }
        }

        setLoading(false)

        const themeObserver = new MutationObserver(() => {
          term.options.theme = resolveTerminalTheme()
        })
        themeObserver.observe(document.documentElement, {
          attributes: true,
          attributeFilter: ["data-vibe-theme", "style", "class"],
        })

        const previousCleanup = cleanupRef.current
        cleanupRef.current = () => {
          themeObserver.disconnect()
          previousCleanup?.()
        }
      } catch (error) {
        if (!disposed) {
          setLoading(false)
          toast.error(error instanceof Error ? error.message : "终端启动失败")
        }
      }
    }

    void boot()

    return () => {
      disposed = true
      const currentSessionId = sessionIdRef.current
      sessionIdRef.current = null
      cleanupRef.current?.()
      cleanupRef.current = null
      if (currentSessionId) {
        void terminalKill(currentSessionId).catch(() => {})
      }
    }
  }, [directory, restartTick])

  const handleRestart = async () => {
    const currentSessionId = sessionIdRef.current
    setRestarting(true)
    try {
      if (currentSessionId) {
        await terminalKill(currentSessionId)
      }
    } catch {
      // Ignore restart cleanup failures.
    } finally {
      setExited(false)
      setRestartTick((value) => value + 1)
      setRestarting(false)
    }
  }

  if (!directory) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center rounded-xl border border-[var(--vibe-border-soft)] bg-[var(--vibe-surface-canvas)] text-[12px] text-[var(--vibe-text-faint)]">
        请先选择项目
      </div>
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-[var(--vibe-border-soft)] bg-[var(--vibe-surface-elevated)]">
      <div className="flex items-center gap-3 border-b border-[var(--vibe-border-soft)] bg-[var(--vibe-surface)] px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex h-5 w-5 items-center justify-center rounded-md border border-[var(--vibe-border-subtle)] bg-[var(--vibe-surface-chip)] text-[var(--vibe-text-secondary)]">
            <TerminalSquare size={10} />
          </div>
          <div className="min-w-0">
            <div className="text-[11px] font-medium text-[var(--vibe-text-body)]">会话式终端</div>
            <div className="truncate text-[10px] text-[var(--vibe-text-faint)]" title={directory}>
              {truncateMiddle(directory)}
            </div>
          </div>
        </div>
        <div className="ml-auto flex items-center gap-2">
          {(loading || restarting) && (
            <div className="inline-flex items-center gap-1 text-[11px] text-[var(--vibe-text-muted)]">
              <LoaderCircle size={12} className="animate-spin text-[var(--vibe-text-dim)]" />
              {restarting ? "重启中" : "初始化中"}
            </div>
          )}
          {exited && !loading && (
            <div className="text-[11px] text-[var(--vibe-text-faint)]">已退出</div>
          )}
          <button
            onClick={() => { void handleRestart() }}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--vibe-border-soft)] bg-[var(--vibe-surface-chip)] px-2.5 text-[11px] text-[var(--vibe-text-muted)] transition-colors hover:border-[var(--vibe-border)] hover:text-[var(--vibe-text-body)]"
          >
            <RefreshCw size={12} />
            重启
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 bg-[var(--vibe-surface)] p-2">
        <div
          className="relative h-full min-h-[320px] overflow-hidden rounded-xl border border-[var(--vibe-border-soft)] bg-[var(--vibe-terminal-bg)]"
          onMouseDown={() => {
            termRef.current?.focus()
          }}
        >
          <div ref={containerRef} className="h-full w-full px-1 py-1" />
          {loading && (
            <div
              className="absolute inset-0 flex items-center justify-center text-[12px] text-[var(--vibe-text-faint)]"
              style={{ background: "color-mix(in srgb, var(--vibe-terminal-bg) 88%, transparent)" }}
            >
              正在启动终端...
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

export const TerminalPanel = memo(TerminalPanelComponent, (prev, next) => prev.directory === next.directory)
