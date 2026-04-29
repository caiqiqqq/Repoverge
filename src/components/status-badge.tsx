"use client"

import { cn } from "@/lib/utils"
import type { TaskStatus } from "@/types"

const STATUS_CONFIG: Record<TaskStatus, { label: string; className: string }> = {
  pending:   { label: "待运行", className: "bg-zinc-700 text-zinc-300" },
  queued:    { label: "排队中", className: "bg-blue-900 text-blue-300" },
  running:   { label: "运行中", className: "bg-yellow-900 text-yellow-300 animate-pulse" },
  reviewing: { label: "审查中", className: "bg-purple-900 text-purple-300" },
  completed: { label: "已完成", className: "bg-green-900 text-green-300" },
  cancelled: { label: "已取消", className: "bg-zinc-800 text-zinc-500" },
}

export function StatusBadge({ status }: { status: TaskStatus }) {
  const cfg = STATUS_CONFIG[status] ?? STATUS_CONFIG.pending
  return (
    <span className={cn("inline-flex items-center px-2 py-0.5 rounded text-xs font-medium", cfg.className)}>
      {cfg.label}
    </span>
  )
}
