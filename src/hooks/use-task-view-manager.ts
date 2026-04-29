"use client"

import { useCallback, useMemo } from "react"
import type { Task } from "@/types"

type MainTab = "chat" | "git" | "files" | "terminal" | "info" | "actions"

interface UseTaskViewManagerArgs {
  activeTask: Task | null
  mainTab: MainTab
  projectId: string | null
  resolveTaskDirectory: (task: Task | null) => string
}

export function useTaskViewManager({
  activeTask,
  mainTab,
  projectId,
  resolveTaskDirectory,
}: UseTaskViewManagerArgs) {
  void projectId

  const activeTaskId = activeTask?.id ?? null
  const activeTaskDirectory = resolveTaskDirectory(activeTask)

  const taskViewCache = useMemo(() => {
    if (!activeTask || !activeTaskId) return {}
    return { [activeTaskId]: activeTask }
  }, [activeTask, activeTaskId])

  const dropTaskView = useCallback((_taskId: string) => {
    // No-op: task views are no longer cached across task/project switches.
  }, [])

  return {
    chatTask: mainTab === "chat" ? activeTask : null,
    gitTask: mainTab === "git" ? activeTask : null,
    filesTask: mainTab === "files" ? activeTask : null,
    terminalTask: mainTab === "terminal" ? activeTask : null,
    infoTask: mainTab === "info" ? activeTask : null,
    chatTaskDirectory: mainTab === "chat" ? activeTaskDirectory : "",
    gitTaskDirectory: mainTab === "git" ? activeTaskDirectory : "",
    filesTaskDirectory: mainTab === "files" ? activeTaskDirectory : "",
    terminalTaskDirectory: mainTab === "terminal" ? activeTaskDirectory : "",
    activeChatTaskId: mainTab === "chat" ? activeTaskId : null,
    activeFilesTaskId: mainTab === "files" ? activeTaskId : null,
    activeGitTaskId: mainTab === "git" ? activeTaskId : null,
    activeTerminalTaskId: mainTab === "terminal" ? activeTaskId : null,
    chatRenderTaskIds: mainTab === "chat" && activeTaskId ? [activeTaskId] : [],
    filesRenderTaskIds: mainTab === "files" && activeTaskId ? [activeTaskId] : [],
    gitRenderTaskIds: mainTab === "git" && activeTaskId ? [activeTaskId] : [],
    terminalRenderTaskIds: mainTab === "terminal" && activeTaskId ? [activeTaskId] : [],
    taskViewCache,
    dropTaskView,
  }
}
