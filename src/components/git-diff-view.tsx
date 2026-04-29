"use client"

import { Prism as SyntaxHighlighter } from "react-syntax-highlighter"
import { Plus } from "lucide-react"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { ChatContextReference } from "@/types"
import { getDiffCodeHighlightStyle } from "@/lib/code-highlighting"
import { cn } from "@/lib/utils"

export interface DiffLine {
  type: "hunk" | "add" | "remove" | "context" | "meta"
  content: string
  oldNum?: number
  newNum?: number
}

interface SplitDiffCell {
  type: "add" | "remove" | "context" | "empty"
  content: string
  lineNumber?: number
}

interface SplitDiffRow {
  type: "hunk" | "content"
  hunk?: string
  left?: SplitDiffCell
  right?: SplitDiffCell
}

export type DiffViewMode = "unified" | "split"

export interface GitDiffSelectionContext {
  path: string
  label?: string
  description?: string
}

interface DiffSelectionActionState {
  x: number
  y: number
  text: string
}

function parseUnifiedDiff(raw: string): DiffLine[] {
  const lines: DiffLine[] = []
  let oldNum = 0
  let newNum = 0

  for (const line of raw.split("\n")) {
    if (line.startsWith("@@")) {
      const match = line.match(/@@ -(\d+)(?:,\d+)? \+(\d+)/)
      if (match) {
        oldNum = Number.parseInt(match[1], 10)
        newNum = Number.parseInt(match[2], 10)
      }
      lines.push({ type: "hunk", content: line })
    } else if (
      line.startsWith("---") ||
      line.startsWith("+++") ||
      line.startsWith("diff ") ||
      line.startsWith("index ")
    ) {
      lines.push({ type: "meta", content: line })
    } else if (line.startsWith("-")) {
      lines.push({ type: "remove", content: line.slice(1), oldNum: oldNum++ })
    } else if (line.startsWith("+")) {
      lines.push({ type: "add", content: line.slice(1), newNum: newNum++ })
    } else {
      lines.push({
        type: "context",
        content: line.startsWith(" ") ? line.slice(1) : line,
        oldNum: oldNum++,
        newNum: newNum++,
      })
    }
  }

  return lines
}

function buildSplitDiffRows(lines: DiffLine[]): SplitDiffRow[] {
  const rows: SplitDiffRow[] = []
  const visibleLines = lines.filter((line) => line.type !== "meta")

  let index = 0
  while (index < visibleLines.length) {
    const line = visibleLines[index]

    if (line.type === "hunk") {
      rows.push({ type: "hunk", hunk: line.content })
      index += 1
      continue
    }

    if (line.type === "context") {
      rows.push({
        type: "content",
        left: { type: "context", content: line.content, lineNumber: line.oldNum },
        right: { type: "context", content: line.content, lineNumber: line.newNum },
      })
      index += 1
      continue
    }

    const removed: DiffLine[] = []
    const added: DiffLine[] = []

    while (index < visibleLines.length && visibleLines[index].type === "remove") {
      removed.push(visibleLines[index])
      index += 1
    }

    while (index < visibleLines.length && visibleLines[index].type === "add") {
      added.push(visibleLines[index])
      index += 1
    }

    const rowCount = Math.max(removed.length, added.length)
    for (let rowIndex = 0; rowIndex < rowCount; rowIndex += 1) {
      const leftLine = removed[rowIndex]
      const rightLine = added[rowIndex]
      rows.push({
        type: "content",
        left: leftLine
          ? { type: "remove", content: leftLine.content, lineNumber: leftLine.oldNum }
          : { type: "empty", content: "" },
        right: rightLine
          ? { type: "add", content: rightLine.content, lineNumber: rightLine.newNum }
          : { type: "empty", content: "" },
      })
    }
  }

  return rows
}

function splitCellTone(cell?: SplitDiffCell) {
  if (!cell) return "text-[var(--vibe-text-faint)]"
  if (cell.type === "add") return "bg-[#0e2019] text-emerald-200"
  if (cell.type === "remove") return "bg-[#220f0f] text-red-200"
  if (cell.type === "context") return "text-[#5a5a54]"
  return "bg-[var(--vibe-surface)]/40 text-[var(--vibe-text-faint)]"
}

export function getGitDiffViewModeKey() {
  return "vibe-git-diff-view-mode"
}

export function loadGitDiffViewMode(): DiffViewMode {
  if (typeof window === "undefined") return "unified"
  try {
    const raw = window.localStorage.getItem(getGitDiffViewModeKey())
    return raw === "split" ? "split" : "unified"
  } catch {
    return "unified"
  }
}

export function saveGitDiffViewMode(mode: DiffViewMode) {
  if (typeof window === "undefined") return
  try {
    window.localStorage.setItem(getGitDiffViewModeKey(), mode)
  } catch {
    // Ignore localStorage write failures.
  }
}

interface GitDiffViewProps {
  diff: string
  viewMode: DiffViewMode
  language?: string
  stickyHeader?: boolean
  className?: string
  selectionContext?: GitDiffSelectionContext | null
  onAskChatContext?: (context: ChatContextReference) => void
}

export function GitDiffView({
  diff,
  viewMode,
  language,
  stickyHeader = true,
  className,
  selectionContext,
  onAskChatContext,
}: GitDiffViewProps) {
  const diffLines = useMemo(() => (diff ? parseUnifiedDiff(diff) : []), [diff])
  const splitDiffRows = useMemo(() => buildSplitDiffRows(diffLines), [diffLines])
  const selectionContainerRef = useRef<HTMLDivElement>(null)
  const [selectionAction, setSelectionAction] = useState<DiffSelectionActionState | null>(null)

  const updateSelectionAction = useCallback(() => {
    if (!selectionContext || !onAskChatContext) {
      setSelectionAction(null)
      return
    }

    const container = selectionContainerRef.current
    const selection = window.getSelection()
    if (!container || !selection || selection.rangeCount === 0 || selection.isCollapsed) {
      setSelectionAction(null)
      return
    }

    const range = selection.getRangeAt(0)
    if (!container.contains(range.commonAncestorContainer)) {
      setSelectionAction(null)
      return
    }

    const selectedText = selection.toString().trim()
    if (!selectedText) {
      setSelectionAction(null)
      return
    }

    const rect = range.getBoundingClientRect()
    if (rect.width === 0 && rect.height === 0) {
      setSelectionAction(null)
      return
    }

    setSelectionAction({
      x: Math.max(12, Math.min(window.innerWidth - 44, rect.right - 10)),
      y: Math.max(12, rect.top - 38),
      text: selectedText,
    })
  }, [onAskChatContext, selectionContext])

  const handleAskSelectionContext = useCallback(() => {
    if (!selectionContext || !selectionAction || !onAskChatContext) return

    onAskChatContext({
      id: `diff-snippet:${selectionContext.path}:${Date.now()}`,
      kind: "snippet",
      path: selectionContext.path,
      label: selectionContext.label ?? selectionContext.path,
      description: selectionContext.description ?? "引用选中的差异片段",
      content: selectionAction.text,
    })

    setSelectionAction(null)
    window.getSelection()?.removeAllRanges()
  }, [onAskChatContext, selectionAction, selectionContext])

  useEffect(() => {
    setSelectionAction(null)
  }, [diff, selectionContext?.path, viewMode])

  useEffect(() => {
    if (!selectionAction) return

    const handleClose = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null
      if (target?.closest("[data-git-diff-selection-action='true']")) return
      if (target && selectionContainerRef.current?.contains(target)) return
      setSelectionAction(null)
    }

    const handleWindowChange = () => setSelectionAction(null)
    window.addEventListener("mousedown", handleClose)
    window.addEventListener("resize", handleWindowChange)
    window.addEventListener("blur", handleWindowChange)
    return () => {
      window.removeEventListener("mousedown", handleClose)
      window.removeEventListener("resize", handleWindowChange)
      window.removeEventListener("blur", handleWindowChange)
    }
  }, [selectionAction])

  const selectionActionButton = onAskChatContext && selectionContext && selectionAction ? (
    <button
      type="button"
      data-git-diff-selection-action="true"
      onMouseDown={(event) => event.preventDefault()}
      onClick={handleAskSelectionContext}
      className="fixed z-[140] inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 bg-[#1a1a18] px-2.5 py-1.5 text-[11px] text-amber-200 shadow-2xl transition-colors hover:bg-[#252523]"
      style={{ left: selectionAction.x, top: selectionAction.y }}
    >
      <Plus size={12} />
      <span>提问</span>
    </button>
  ) : null

  const renderHighlightedLine = useCallback((content: string, tone: "context" | "add" | "remove" = "context") => {
    if (!language || language === "text" || !content.trim()) {
      return <span className="whitespace-pre-wrap break-words">{content || " "}</span>
    }

    return (
      <SyntaxHighlighter
        language={language}
        PreTag="div"
        CodeTag="span"
        useInlineStyles={true}
        wrapLongLines={false}
        customStyle={{
          margin: 0,
          padding: 0,
          background: "transparent",
          color: "inherit",
          fontSize: "inherit",
          lineHeight: "inherit",
          fontFamily: "JetBrains Mono, ui-monospace, monospace",
          whiteSpace: "pre-wrap",
          wordBreak: "break-word",
        }}
        codeTagProps={{
          style: {
            fontFamily: "inherit",
            whiteSpace: "inherit",
          },
        }}
        style={getDiffCodeHighlightStyle(tone)}
      >
        {content}
      </SyntaxHighlighter>
    )
  }, [language])

  if (diffLines.length === 0) {
    return (
      <>
        <div className={cn("flex flex-1 items-center justify-center", className)}>
          <p className="text-[12px] text-[var(--vibe-text-ghost)]">暂无差异</p>
        </div>
        {selectionActionButton}
      </>
    )
  }

  if (viewMode === "split") {
    return (
      <>
        <div
          ref={selectionContainerRef}
          onMouseUp={updateSelectionAction}
          onKeyUp={updateSelectionAction}
          onScroll={() => setSelectionAction(null)}
          className={cn("flex-1 overflow-auto font-mono text-[11px] leading-5", className)}
        >
          <table className="min-w-[920px] w-full border-collapse table-fixed">
            <thead className={cn(stickyHeader ? "sticky top-0 z-10" : "z-0", "bg-[var(--vibe-surface-canvas)]")}>
              <tr className="border-b border-[var(--vibe-border)] text-[10px] uppercase tracking-[0.16em] text-[var(--vibe-text-faint)]">
                <th className="w-12 px-2 py-2 text-right font-medium">旧</th>
                <th className="border-r border-[var(--vibe-border)] px-3 py-2 text-left font-medium">修改前</th>
                <th className="w-12 px-2 py-2 text-right font-medium">新</th>
                <th className="px-3 py-2 text-left font-medium">修改后</th>
              </tr>
            </thead>
            <tbody>
              {splitDiffRows
                .filter((row) => row.type !== "hunk")
                .map((row, index) => (
                  <tr key={`row:${index}`} className="align-top">
                    <td
                      className={cn(
                        "w-12 select-none border-r border-[#2a2a28] px-2 py-0 text-right text-[#3a3a38]",
                        splitCellTone(row.left)
                      )}
                    >
                      {row.left?.type !== "empty" ? row.left?.lineNumber : ""}
                    </td>
                    <td
                      className={cn(
                        "break-all border-r border-[var(--vibe-border)] px-3 py-0 whitespace-pre-wrap",
                        splitCellTone(row.left)
                      )}
                    >
                      {row.left?.type === "empty" ? " " : renderHighlightedLine(row.left?.content || " ", row.left?.type === "remove" ? "remove" : "context")}
                    </td>
                    <td
                      className={cn(
                        "w-12 select-none border-r border-[#2a2a28] px-2 py-0 text-right text-[#3a3a38]",
                        splitCellTone(row.right)
                      )}
                    >
                      {row.right?.type !== "empty" ? row.right?.lineNumber : ""}
                    </td>
                    <td
                      className={cn(
                        "break-all px-3 py-0 whitespace-pre-wrap",
                        splitCellTone(row.right)
                      )}
                    >
                      {row.right?.type === "empty" ? " " : renderHighlightedLine(row.right?.content || " ", row.right?.type === "add" ? "add" : "context")}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
        {selectionActionButton}
      </>
    )
  }

  return (
    <>
      <div
        ref={selectionContainerRef}
        onMouseUp={updateSelectionAction}
        onKeyUp={updateSelectionAction}
        onScroll={() => setSelectionAction(null)}
        className={cn("flex-1 overflow-auto font-mono text-[11px] leading-5", className)}
      >
        <table className="w-full border-collapse">
          <tbody>
            {diffLines
              .filter((line) => line.type !== "meta" && line.type !== "hunk")
              .map((line, index) => (
                <tr
                  key={index}
                  className={cn(
                    line.type === "add" && "bg-[#0e2019] text-emerald-200",
                    line.type === "remove" && "bg-[#220f0f] text-red-200",
                    line.type === "context" && "text-[#5a5a54]"
                  )}
                >
                  <>
                    <td className="w-10 select-none border-r border-[#2a2a28] px-2 py-0 text-right text-[#3a3a38]">
                      {line.type !== "add" ? line.oldNum : ""}
                    </td>
                    <td className="w-10 select-none border-r border-[#2a2a28] px-2 py-0 text-right text-[#3a3a38]">
                      {line.type !== "remove" ? line.newNum : ""}
                    </td>
                    <td className="w-5 select-none px-1 py-0 text-center">
                      {line.type === "add" ? (
                        <span className="text-emerald-400">+</span>
                      ) : line.type === "remove" ? (
                        <span className="text-red-400">-</span>
                      ) : (
                        <span className="text-[#3a3a38]"> </span>
                      )}
                    </td>
                    <td className="break-all px-2 py-0 whitespace-pre-wrap">{renderHighlightedLine(line.content || " ", line.type === "add" ? "add" : line.type === "remove" ? "remove" : "context")}</td>
                  </>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
      {selectionActionButton}
    </>
  )
}
