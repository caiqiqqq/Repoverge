"use client"

import { useEffect, useRef, useState } from "react"
import type { Task } from "@/types"
import { getTask } from "@/lib/backend/client"
import { StatusBadge } from "./status-badge"
import { X } from "lucide-react"

interface Props {
  task: Task
  onClose: () => void
  onRefresh: () => void
}

export function TaskOutputPanel({ task, onClose, onRefresh }: Props) {
  const bottomRef = useRef<HTMLDivElement>(null)
  const viewportRef = useRef<HTMLPreElement>(null)
  const shouldStickToBottomRef = useRef(true)
  const [localTask, setLocalTask] = useState(task)

  useEffect(() => {
    setLocalTask(task)
  }, [task])

  // Poll while running
  useEffect(() => {
    if (!["running", "queued"].includes(localTask.status)) return
    const id = setInterval(async () => {
      try {
        const t = await getTask(localTask.id)
        setLocalTask(t)
        onRefresh()
        if (!["running", "queued"].includes(t.status)) clearInterval(id)
      } catch {
        // Ignore transient polling failures.
      }
    }, 1500)
    return () => clearInterval(id)
  }, [localTask.id, localTask.status, onRefresh])

  useEffect(() => {
    if (!shouldStickToBottomRef.current) return
    const viewport = viewportRef.current
    if (viewport) {
      viewport.scrollTop = viewport.scrollHeight
      return
    }
    bottomRef.current?.scrollIntoView({ behavior: "auto" })
  }, [localTask.output])

  return (
    <div className="flex flex-col h-full bg-zinc-950 border-t border-zinc-800">
      <div className="flex items-center justify-between px-4 py-2 border-b border-zinc-800 bg-zinc-900 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <StatusBadge status={localTask.status} />
          <span className="text-sm font-medium text-zinc-200 truncate">{localTask.title}</span>
        </div>
        <button onClick={onClose} className="p-1 hover:bg-zinc-700 rounded text-zinc-400 hover:text-zinc-200 shrink-0">
          <X size={16} />
        </button>
      </div>
      <pre
        ref={viewportRef}
        onScroll={() => {
          const viewport = viewportRef.current
          if (!viewport) return
          const distanceToBottom = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight
          shouldStickToBottomRef.current = distanceToBottom <= 48
        }}
        className="flex-1 overflow-auto p-4 text-xs text-zinc-300 font-mono leading-relaxed whitespace-pre-wrap break-words"
      >
        {localTask.output || <span className="text-zinc-600 italic">暂无输出...</span>}
        <div ref={bottomRef} />
      </pre>
    </div>
  )
}
