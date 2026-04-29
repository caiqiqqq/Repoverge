"use client"

import React, { startTransition, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react"
import {
  Plus,
  Play,
  StopCircle,
  Trash2,
  Pencil,
  RefreshCw,
  Search,
  Settings,
  Terminal,
  ChevronRight,
  ChevronDown,
  MoreHorizontal,
  GitBranch,
  X,
  Layers,
  FolderOpen,
  GitMerge,
  GitCommit,
  ExternalLink,
  Copy,
  Check,
  Clock,
  Cpu,
  Loader2,
  Monitor,
  Moon,
  Palette,
  Sun,
  Type,
  ZoomIn,
} from "lucide-react"
import { toast } from "sonner"
import type { Project, Task, CreateProjectInput, CreateTaskInput, AgentType, ChatRunStats, AppGitSettings, ChatContextReference } from "@/types"
import { DialogHost, type DialogHostRef } from "@/components/dialog-host"
import { ProjectSidebar, TaskSidebar } from "@/components/sidebar-panels"
import { ChatPanel } from "@/components/chat-panel"
import { GitPanel } from "@/components/git-panel"
import { FilePanel } from "@/components/file-panel"
import { TerminalPanel } from "@/components/terminal-panel"
import { ServicePanel } from "@/components/service-panel"
import { EditorIcon } from "@/components/editor-icon"
import {
  applyGitIgnoreSettings,
  BackendError,
  createProject,
  createTask,
  deleteProject as removeProject,
  deleteTask as removeTask,
  getGitSettings,
  getTask,
  listProjects,
  listTasks,
  openEditor,
  openFolder,
  ProjectListItem,
  runTask,
  subscribeLiveFeed,
  updateGitSettings as saveGitSettings,
  updateProject,
  updateTask,
  updateTaskStatus,
} from "@/lib/backend/client"
import { subscribeChatContextRequests } from "@/lib/chat-context-bridge"
import { notifyTaskReviewReady } from "@/lib/system-notification"
import { useTaskViewManager } from "@/hooks/use-task-view-manager"
import { cn } from "@/lib/utils"

type ExtProject = ProjectListItem

type TaskStatus = "pending" | "queued" | "running" | "reviewing" | "completed" | "cancelled"

interface StatusGroup {
  label: string
  statuses: TaskStatus[]
  color: string
  dotColor: string
}

type ResizablePanelKey = "project" | "task" | "right"

interface PanelWidths {
  project: number
  task: number
  right: number
}

type ThemeId = "system" | "light" | "dark"
type FontId = "inter" | "pingfang" | "system"
type TaskInitConfirm = {
  task?: Task
  data: CreateTaskInput
  runNow?: boolean
}
type SettingsTab = "appearance" | "git"

const STATUS_GROUPS: StatusGroup[] = [
  { label: "待办",   statuses: ["pending"],            color: "border-yellow-500", dotColor: "bg-yellow-500" },
  { label: "进行中", statuses: ["queued", "running"],  color: "border-blue-500",   dotColor: "bg-blue-500" },
  { label: "审查中", statuses: ["reviewing"],           color: "border-purple-500", dotColor: "bg-purple-500" },
  { label: "已完成", statuses: ["completed"],           color: "border-green-500",  dotColor: "bg-green-500" },
  { label: "已取消", statuses: ["cancelled"],           color: "border-zinc-600",   dotColor: "bg-zinc-600" },
]

const AGENT_LABEL: Record<string, string> = {
  "claude-code": "CLAUDE_CODE",
  "codex-cli":   "CODEX_CLI",
  "gemini-cli":  "GEMINI_CLI",
}

const DEFAULT_GIT_IGNORE_PATTERNS = [
  ".vibe-runtime/",
  "logs/",
  "log/",
  "*.log",
  "*.log.*",
  "npm-debug.log*",
  "yarn-debug.log*",
  "pnpm-debug.log*",
  "*.pid",
  "*.pid.lock",
]

const DEFAULT_PANEL_WIDTHS: PanelWidths = {
  project: 176,
  task: 224,
  right: 288,
}

const MIN_PANEL_WIDTHS: PanelWidths = {
  project: 144,
  task: 192,
  right: 240,
}

const MAX_PANEL_WIDTHS: PanelWidths = {
  project: 320,
  task: 360,
  right: 420,
}

const MAIN_PANEL_MIN_WIDTH = 420
const RESIZE_HANDLE_WIDTH = 8
const PANEL_WIDTHS_STORAGE_KEY = "repoverge:panel-widths"
const LEGACY_PANEL_WIDTHS_STORAGE_KEY = "vibe-coding:panel-widths"
const UI_SCALE_STORAGE_KEY = "repoverge:ui-scale"
const LEGACY_UI_SCALE_STORAGE_KEY = "vibe-coding:ui-scale"
const THEME_STORAGE_KEY = "repoverge:theme"
const LEGACY_THEME_STORAGE_KEY = "vibe-coding:theme"
const FONT_STORAGE_KEY = "repoverge:font"
const LEGACY_FONT_STORAGE_KEY = "vibe-coding:font"
const UI_SCALE_OPTIONS = [90, 100, 110] as const
const GIT_SETTINGS_SAVE_DEBOUNCE_MS = 320
const THEME_OPTIONS: Array<{
  id: ThemeId
  name: string
  description: string
}> = [
  {
    id: "system",
    name: "跟随系统",
    description: "跟随 macOS 或系统的浅色 / 深色模式自动切换。",
  },
  {
    id: "light",
    name: "浅色",
    description: "使用亮色界面，适合白天和高亮环境。",
  },
  {
    id: "dark",
    name: "深色",
    description: "使用深色界面，适合夜间或长时间编码。",
  },
]

const LEGACY_THEME_MIGRATION: Record<string, ThemeId> = {
  amber: "dark",
  graphite: "dark",
  forest: "dark",
}

const FONT_OPTIONS: Array<{
  id: FontId
  name: string
  description: string
  preview: string
}> = [
  {
    id: "inter",
    name: "Inter",
    description: "现代感更强，界面更紧凑。",
    preview: "Aa 现代界面",
  },
  {
    id: "pingfang",
    name: "苹方中文",
    description: "中文显示更自然，更适合长文本。",
    preview: "字 中文优先",
  },
  {
    id: "system",
    name: "系统默认",
    description: "跟随系统字体栈，兼容性最好。",
    preview: "UI System",
  },
]

const DEFAULT_GIT_SETTINGS: AppGitSettings = {
  branchPrefix: "task",
  deleteTaskBranchOnDelete: true,
  deleteLocalBranchAfterMerge: false,
  gitIgnorePatterns: DEFAULT_GIT_IGNORE_PATTERNS,
  bypassGitHooks: false,
  autoGenerateCommitMessage: true,
  useCustomCommitPrompt: false,
  customCommitPrompt: "",
  autoGeneratePrDescription: true,
  useCustomPrPrompt: false,
  customPrPrompt: "",
}

function buildGitSettingsSignature(settings: AppGitSettings) {
  return JSON.stringify(settings)
}

function readPersistedUiSetting(primaryKey: string, legacyKey?: string) {
  if (typeof window === "undefined") return null

  const primaryValue = window.localStorage.getItem(primaryKey)
  if (primaryValue !== null) return primaryValue

  if (!legacyKey) return null
  return window.localStorage.getItem(legacyKey)
}

function normalizeGitIgnorePatterns(patterns: string[]) {
  const seen = new Set<string>()
  const normalized: string[] = []
  for (const pattern of patterns) {
    const value = pattern.trim().replaceAll("\\", "/")
    if (!value || seen.has(value)) continue
    seen.add(value)
    normalized.push(value)
  }
  return normalized
}

function normalizeBranchPrefix(value?: string | null) {
  const normalized = value?.trim().replace(/^\/+|\/+$/g, "")
  return normalized || "task"
}

function buildWorktreeDisplayLabel(task: Task | null, branchPrefix?: string | null) {
  if (!task?.use_worktree) return ""

  const worktreeName = task.worktree_path?.split(/[\\/]/).filter(Boolean).at(-1)?.trim() ?? ""
  if (worktreeName) {
    const prefix = normalizeBranchPrefix(branchPrefix)
    return prefix ? `${prefix}/${worktreeName}` : worktreeName
  }

  return task.worktree_branch?.trim() ?? ""
}

function isTauriRuntime() {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window
}

async function ensureNotificationPermission() {
  if (typeof window === "undefined") return
  try {
    const { isPermissionGranted, requestPermission } = await import("@tauri-apps/plugin-notification")
    const granted = await isPermissionGranted()
    if (granted) return "granted"
    return await requestPermission()
  } catch {
    return "denied"
  }
}

function summarizeTextSignature(value?: string, tail = 120) {
  const text = value ?? ""
  return `${text.length}:${text.slice(-tail)}`
}

function buildProjectsSignature(projects: ExtProject[]) {
  return projects
    .map((project) => [
      project.id,
      project.updated_at,
      project.name,
      project.directory,
      project.task_count,
      project.running_count,
      project.completed_count,
      project.failed_count,
    ].join(":"))
    .join("|")
}

function buildTasksSignature(tasks: Task[]) {
  return tasks
    .map((task) => [
      task.id,
      task.status,
      task.title,
      task.agent_type,
      task.model,
      task.permission_mode,
      task.use_plan ? "1" : "0",
      task.use_worktree ? "1" : "0",
      task.target_branch ?? "",
      task.worktree_branch ?? "",
      task.worktree_path ?? "",
      task.started_at ?? "",
      task.completed_at ?? "",
    ].join(":"))
    .join("|")
}

function buildTaskSignature(task: Task | null) {
  if (!task) return "null"

  const attachmentList = Array.isArray(task.attachments) ? task.attachments : []

  return [
    task.id,
    task.status,
    task.title,
    summarizeTextSignature(task.prompt, 120),
    task.agent_type,
    task.execution_mode,
    task.permission_mode,
    task.model,
    task.use_plan ? "1" : "0",
    task.use_worktree ? "1" : "0",
    attachmentList.join(","),
    summarizeTextSignature(task.output, 160),
    task.target_branch ?? "",
    task.worktree_branch ?? "",
    task.worktree_path ?? "",
    task.created_at,
    task.started_at ?? "",
    task.completed_at ?? "",
  ].join("|")
}

function mergeTaskSnapshot(previous: Task, incoming: Task): Task {
  const incomingAttachments = Array.isArray(incoming.attachments) ? incoming.attachments : []

  return {
    ...previous,
    ...incoming,
    prompt: incoming.prompt || previous.prompt,
    output: incoming.output || previous.output,
    attachments: incomingAttachments.length ? incomingAttachments : previous.attachments,
  }
}

export default function Home() {
  type MainTab = "chat" | "git" | "files" | "terminal" | "info" | "actions"
  const [projects, setProjects] = useState<ExtProject[]>([])
  const [selectedProjId, setSelectedProjId] = useState<string | null>(null)
  const [tasks, setTasks] = useState<Task[]>([])
  const [selectedTask, setSelectedTask] = useState<Task | null>(null)
  const [localTask, setLocalTask] = useState<Task | null>(null)
  const [projectSearch, setProjectSearch] = useState("")
  const [taskSearch, setTaskSearch] = useState("")
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set())
  const [openTaskMenu, setOpenTaskMenu] = useState<string | null>(null)
  const [draggingTaskId, setDraggingTaskId] = useState<string | null>(null)
  const [dropTargetGroup, setDropTargetGroup] = useState<string | null>(null)
  const draggingTaskRef = useRef<string | null>(null)
  const dragStartPos = useRef<{ x: number; y: number } | null>(null)
  const isDragging = useRef(false)
  const ghostRef = useRef<HTMLDivElement | null>(null)
  const resizeStateRef = useRef<{
    panel: ResizablePanelKey
    startX: number
    startWidth: number
  } | null>(null)

  const [mainTab, setMainTab] = useState<MainTab>("chat")
  const [mountedMainTabs, setMountedMainTabs] = useState<Set<MainTab>>(() => new Set(["chat"]))
  const [panelWidths, setPanelWidths] = useState<PanelWidths>(DEFAULT_PANEL_WIDTHS)
  const [filePanelTarget, setFilePanelTarget] = useState<{ path: string; nonce: number } | null>(null)
  const [chatContextRequest, setChatContextRequest] = useState<{ context: ChatContextReference; nonce: number } | null>(null)
  const dialogHostRef = useRef<DialogHostRef>(null)
  const [showSettingsDialog, setShowSettingsDialog] = useState(false)
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("appearance")
  const [uiScale, setUiScale] = useState<(typeof UI_SCALE_OPTIONS)[number]>(100)
  const [theme, setTheme] = useState<ThemeId>("system")
  const [font, setFont] = useState<FontId>("inter")
  const [gitSettings, setGitSettings] = useState<AppGitSettings>(DEFAULT_GIT_SETTINGS)
  const [gitSettingsLoaded, setGitSettingsLoaded] = useState(false)
  const [gitSettingsSaving, setGitSettingsSaving] = useState(false)
  const [gitIgnorePatternDraft, setGitIgnorePatternDraft] = useState("")
  const [projContextMenu, setProjContextMenu] = useState<{ x: number; y: number; project: ExtProject } | null>(null)
  const [deleteConfirm, setDeleteConfirm] = useState<{ type: "project"; project: Project } | { type: "task"; taskId: string } | null>(null)
  const [deleteSubmitting, setDeleteSubmitting] = useState(false)
  const [taskInitConfirm, setTaskInitConfirm] = useState<TaskInitConfirm | null>(null)
  const projectsSignatureRef = useRef("[]")
  const tasksSignatureRef = useRef("[]")
  const activeTaskSignatureRef = useRef("null")
  const gitSettingsSignatureRef = useRef(buildGitSettingsSignature(DEFAULT_GIT_SETTINGS))
  const taskStatusNotificationRef = useRef<Record<string, TaskStatus>>({})
  const taskStatusNotificationInitializedRef = useRef(false)
  const suppressReviewNotificationPassesRef = useRef(0)
  const selectedProjIdRef = useRef<string | null>(null)
  const selectedTaskRef = useRef<Task | null>(null)
  const taskListCacheRef = useRef<Record<string, Task[]>>({})
  const selectedTaskByProjectRef = useRef<Record<string, string>>({})
  const taskListRequestIdRef = useRef(0)
  const [activeTaskRuntimeStats, setActiveTaskRuntimeStats] = useState<ChatRunStats | null>(null)
  const deferredProjectSearch = useDeferredValue(projectSearch)
  const deferredTaskSearch = useDeferredValue(taskSearch)
  const [resolvedTheme, setResolvedTheme] = useState<"light" | "dark">("dark")

  const selectedProject = projects.find((p) => p.id === selectedProjId)
  const projectDirectoryById = useMemo(
    () => Object.fromEntries(projects.map((project) => [project.id, project.directory])),
    [projects],
  )
  const activeTask = useMemo(() => {
    if (!selectedProjId) return null

    const scopedSelectedTask = selectedTask?.project_id === selectedProjId ? selectedTask : null
    const scopedLocalTask = localTask?.project_id === selectedProjId ? localTask : null

    if (scopedSelectedTask && scopedLocalTask?.id === scopedSelectedTask.id) {
      return scopedLocalTask
    }
    return scopedSelectedTask ?? scopedLocalTask
  }, [localTask, selectedProjId, selectedTask])
  const activeTaskDirectory =
    activeTask?.use_worktree && activeTask.worktree_path
      ? activeTask.worktree_path
      : selectedProject?.directory ?? ""
  const activeWorktreeLabel = useMemo(
    () => buildWorktreeDisplayLabel(activeTask, gitSettings.branchPrefix),
    [activeTask, gitSettings.branchPrefix],
  )

  useEffect(() => {
    setFilePanelTarget(null)
  }, [activeTask?.id])

  useEffect(() => {
    setActiveTaskRuntimeStats(null)
  }, [activeTask?.id])

  useEffect(() => {
    selectedProjIdRef.current = selectedProjId
  }, [selectedProjId])

  useEffect(() => {
    selectedTaskRef.current = selectedTask
  }, [selectedTask])

  useEffect(() => {
    if (!selectedProjId || !selectedTask || selectedTask.project_id !== selectedProjId) return
    selectedTaskByProjectRef.current[selectedProjId] = selectedTask.id
  }, [selectedProjId, selectedTask])

  useEffect(() => {
    let disposed = false

    const requestNotificationPermission = async () => {
      if (disposed) return
      await ensureNotificationPermission()
    }

    const handleFirstInteraction = () => {
      void requestNotificationPermission()
      window.removeEventListener("pointerdown", handleFirstInteraction)
      window.removeEventListener("keydown", handleFirstInteraction)
    }

    window.addEventListener("pointerdown", handleFirstInteraction, { once: true })
    window.addEventListener("keydown", handleFirstInteraction, { once: true })

    return () => {
      disposed = true
      window.removeEventListener("pointerdown", handleFirstInteraction)
      window.removeEventListener("keydown", handleFirstInteraction)
    }
  }, [])

  useEffect(() => {
    const previousStatuses = taskStatusNotificationRef.current
    const nextStatuses: Record<string, TaskStatus> = {}

    if (!taskStatusNotificationInitializedRef.current) {
      for (const task of tasks) {
        nextStatuses[task.id] = task.status as TaskStatus
      }
      taskStatusNotificationRef.current = nextStatuses
      taskStatusNotificationInitializedRef.current = true
      return
    }

    if (suppressReviewNotificationPassesRef.current > 0) {
      for (const task of tasks) {
        nextStatuses[task.id] = task.status as TaskStatus
      }
      taskStatusNotificationRef.current = nextStatuses
      suppressReviewNotificationPassesRef.current -= 1
      return
    }

    for (const task of tasks) {
      nextStatuses[task.id] = task.status as TaskStatus

      const previousStatus = previousStatuses[task.id]
      const currentStatus = task.status as TaskStatus
      const enteredFinishedState =
        currentStatus === "reviewing" &&
        previousStatus !== undefined &&
        previousStatus !== "reviewing"

      if (enteredFinishedState) {
        void notifyTaskReviewReady(task.title || "任务执行结束，等待审查")
      }
    }

    taskStatusNotificationRef.current = nextStatuses
  }, [tasks])

  const handleRuntimeStatsChange = useCallback((nextStats: ChatRunStats | null) => {
    setActiveTaskRuntimeStats((current) => {
      const currentSignature = current
        ? `${current.durationMs ?? 0}:${current.estimatedTokens ?? 0}:${current.tokensPerSecond ?? 0}`
        : "null"
      const nextSignature = nextStats
        ? `${nextStats.durationMs ?? 0}:${nextStats.estimatedTokens ?? 0}:${nextStats.tokensPerSecond ?? 0}`
        : "null"

      return currentSignature === nextSignature ? current : nextStats
    })
  }, [])

  const fetchGitSettings = useCallback(async () => {
    try {
      const data = await getGitSettings()
      const nextSettings = { ...DEFAULT_GIT_SETTINGS, ...(data.git ?? {}) }
      gitSettingsSignatureRef.current = buildGitSettingsSignature(nextSettings)
      setGitSettings(nextSettings)
      setGitSettingsLoaded(true)
    } catch {
      setGitSettingsLoaded(true)
    }
  }, [])

  useEffect(() => {
    void fetchGitSettings()
  }, [fetchGitSettings])

  useEffect(() => {
    if (!gitSettingsLoaded) return

    const nextSignature = buildGitSettingsSignature(gitSettings)
    if (nextSignature === gitSettingsSignatureRef.current) return

    setGitSettingsSaving(true)
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const data = await saveGitSettings(gitSettings)
          const nextSettings = { ...DEFAULT_GIT_SETTINGS, ...(data.git ?? gitSettings) }
          gitSettingsSignatureRef.current = buildGitSettingsSignature(nextSettings)
          setGitSettings(nextSettings)
          if (selectedProject?.directory) {
            await applyGitIgnoreSettings(selectedProject.directory)
          }
        } catch (error) {
          toast.error(error instanceof Error ? error.message : "保存 Git 设置失败")
        } finally {
          setGitSettingsSaving(false)
        }
      })()
    }, GIT_SETTINGS_SAVE_DEBOUNCE_MS)

    return () => {
      window.clearTimeout(timer)
      setGitSettingsSaving(false)
    }
  }, [gitSettings, gitSettingsLoaded, selectedProject?.directory])

  useEffect(() => {
    if (!gitSettingsLoaded || !selectedProject?.directory) return
    void applyGitIgnoreSettings(selectedProject.directory).catch((error) => {
      console.error("apply git ignore settings failed", error)
    })
  }, [gitSettingsLoaded, selectedProject?.directory])

  // ── data fetching ──────────────────────────────────────────────────
  const syncProjects = useCallback((nextProjects: ExtProject[]) => {
    const nextSignature = buildProjectsSignature(nextProjects)
    if (projectsSignatureRef.current === nextSignature) return nextProjects
    projectsSignatureRef.current = nextSignature
    startTransition(() => {
      setProjects(nextProjects)
    })
    return nextProjects
  }, [])

  const syncTasks = useCallback((nextTasks: Task[]) => {
    const nextSignature = buildTasksSignature(nextTasks)
    if (selectedProjIdRef.current) {
      taskListCacheRef.current[selectedProjIdRef.current] = nextTasks
    }
    if (tasksSignatureRef.current === nextSignature) {
      return nextTasks
    }

    console.info("[tasks] apply sync", {
      count: nextTasks.length,
    })
    tasksSignatureRef.current = nextSignature
    startTransition(() => {
      setTasks(nextTasks)
    })
    setSelectedTask((prev) => {
      if (!prev) return null
      const nextTask = nextTasks.find((task) => task.id === prev.id)
      return nextTask ? mergeTaskSnapshot(prev, nextTask) : null
    })
    setLocalTask((prev) => {
      if (!prev) return null
      const nextTask = nextTasks.find((task) => task.id === prev.id)
      return nextTask ? mergeTaskSnapshot(prev, nextTask) : null
    })
    return nextTasks
  }, [])

  const resolvePreferredTask = useCallback((projectId: string, nextTasks: Task[], currentTask?: Task | null) => {
    if (currentTask?.project_id === projectId) {
      const matchedCurrent = nextTasks.find((task) => task.id === currentTask.id)
      if (matchedCurrent) return matchedCurrent
    }

    const rememberedTaskId = selectedTaskByProjectRef.current[projectId]
    if (rememberedTaskId) {
      const rememberedTask = nextTasks.find((task) => task.id === rememberedTaskId)
      if (rememberedTask) return rememberedTask
    }

    return nextTasks[0] ?? null
  }, [])

  const syncActiveTask = useCallback((nextTask: Task | null) => {
    const nextSignature = buildTaskSignature(nextTask)
    if (activeTaskSignatureRef.current === nextSignature) return
    activeTaskSignatureRef.current = nextSignature
    startTransition(() => {
      setLocalTask((prev) => {
        if (!nextTask) return null
        if (!prev || prev.id !== nextTask.id) return nextTask
        return mergeTaskSnapshot(prev, nextTask)
      })
      setSelectedTask((prev) => {
        if (!prev) return nextTask
        if (!nextTask) return prev.id === activeTask?.id ? null : prev
        return prev.id === nextTask.id ? mergeTaskSnapshot(prev, nextTask) : prev
      })
    })
  }, [activeTask?.id])

  const fetchProjects = useCallback(async () => {
    try {
      const data = await listProjects()
      return syncProjects(data as ExtProject[])
    } catch {
      return null
    }
  }, [syncProjects])

  const fetchTasks = useCallback(async (projectId: string, options?: { hydrateSelection?: boolean }) => {
    const requestId = ++taskListRequestIdRef.current
    console.info("[tasks] fetch start", { projectId })
    try {
      const data = await listTasks(projectId)
      const nextTasks = data as Task[]
      taskListCacheRef.current[projectId] = nextTasks
      console.info("[tasks] fetch success", {
        projectId,
        count: nextTasks.length,
      })
      if (selectedProjIdRef.current !== projectId || requestId !== taskListRequestIdRef.current) {
        return nextTasks
      }

      const syncedTasks = syncTasks(nextTasks)
      if (options?.hydrateSelection) {
        const preferredTask = resolvePreferredTask(projectId, syncedTasks, selectedTaskRef.current)
        setSelectedTask(preferredTask)
        setLocalTask(preferredTask)
      }
      return syncedTasks
    } catch {
      console.error("[tasks] fetch failed", { projectId })
      return null
    }
  }, [resolvePreferredTask, syncTasks])

  const fetchTaskDetail = useCallback(async (taskId: string) => {
    try {
      const nextTask = await getTask(taskId)
      syncActiveTask(nextTask)
      return nextTask
    } catch {
      return null
    }
  }, [syncActiveTask])

  useEffect(() => { fetchProjects() }, [fetchProjects])

  useEffect(() => {
    if (projects.length === 0) return

    setSelectedProjId((prev) => {
      if (prev && projects.some((project) => project.id === prev)) return prev
      return projects[0].id
    })
  }, [projects])

  useEffect(() => {
    if (projects.length > 0) return

    const retryId = window.setInterval(() => {
      fetchProjects()
    }, 2500)

    return () => window.clearInterval(retryId)
  }, [projects.length, fetchProjects])

  // Show Tauri window once page is rendered (avoids white flash)
  useEffect(() => {
    import("@tauri-apps/api/window")
      .then(({ getCurrentWindow }) => getCurrentWindow().show())
      .catch(() => {}) // not in Tauri
  }, [])

  // Disable WebView dev context menu
  useEffect(() => {
    const handleContextMenu = (e: MouseEvent) => e.preventDefault()
    window.addEventListener("contextmenu", handleContextMenu)
    return () => window.removeEventListener("contextmenu", handleContextMenu)
  }, [])

  useEffect(() => {
    tasksSignatureRef.current = "[]"
    activeTaskSignatureRef.current = "null"
    suppressReviewNotificationPassesRef.current = 3
    console.info("[tasks] reset for project change", { selectedProjId })
    setOpenTaskMenu(null)

    if (!selectedProjId) {
      setTasks([])
      setSelectedTask(null)
      setLocalTask(null)
      return
    }

    const cachedTasks = taskListCacheRef.current[selectedProjId]
    let refreshTimer: number | null = null

    if (cachedTasks && cachedTasks.length > 0) {
      const preferredTask = resolvePreferredTask(selectedProjId, cachedTasks, selectedTaskRef.current)
      setTasks(cachedTasks)
      setSelectedTask(preferredTask)
      setLocalTask(preferredTask)
      refreshTimer = window.setTimeout(() => {
        void fetchTasks(selectedProjId, { hydrateSelection: true })
      }, 120)
    } else {
      setTasks([])
      setSelectedTask(null)
      setLocalTask(null)
      void fetchTasks(selectedProjId, { hydrateSelection: true })
    }

    return () => {
      if (refreshTimer !== null) {
        window.clearTimeout(refreshTimer)
      }
    }
  }, [fetchTasks, resolvePreferredTask, selectedProjId])

  useEffect(() => {
    console.info("[tasks] state updated", {
      count: tasks.length,
      statuses: tasks.map((task) => `${task.title}:${task.status}`),
    })
  }, [tasks])

  useEffect(() => {
    if (!selectedTask?.id) {
      setLocalTask(null)
      return
    }

    setLocalTask((current) => {
      if (!current || current.id !== selectedTask.id) return selectedTask
      return mergeTaskSnapshot(current, selectedTask)
    })
  }, [selectedTask])

  useEffect(() => {
    if (mainTab === "info") {
      setMainTab("chat")
    }
  }, [mainTab])

  useEffect(() => {
    setMainTab("chat")
    setMountedMainTabs((current) => {
      if (current.size === 1 && current.has("chat")) return current
      return new Set(["chat"])
    })
  }, [selectedProjId])

  useEffect(() => {
    setMountedMainTabs((current) => {
      if (current.has(mainTab)) return current
      const next = new Set(current)
      next.add(mainTab)
      return next
    })
  }, [mainTab])

  useEffect(() => {
    try {
      const raw = readPersistedUiSetting(PANEL_WIDTHS_STORAGE_KEY, LEGACY_PANEL_WIDTHS_STORAGE_KEY)
      if (!raw) return

      const parsed = JSON.parse(raw) as Partial<PanelWidths>
      setPanelWidths((prev) => ({
        project: typeof parsed.project === "number" ? parsed.project : prev.project,
        task: typeof parsed.task === "number" ? parsed.task : prev.task,
        right: typeof parsed.right === "number" ? parsed.right : prev.right,
      }))
    } catch {
      // Ignore malformed persisted widths and fall back to defaults.
    }
  }, [])

  useEffect(() => {
    try {
      const raw = readPersistedUiSetting(UI_SCALE_STORAGE_KEY, LEGACY_UI_SCALE_STORAGE_KEY)
      if (!raw) return
      const parsed = Number(raw)
      if (UI_SCALE_OPTIONS.includes(parsed as (typeof UI_SCALE_OPTIONS)[number])) {
        setUiScale(parsed as (typeof UI_SCALE_OPTIONS)[number])
      }
    } catch {
      // Ignore malformed persisted scale and fall back to default.
    }
  }, [])

  useEffect(() => {
    try {
      const raw = readPersistedUiSetting(THEME_STORAGE_KEY, LEGACY_THEME_STORAGE_KEY)
      const nextTheme = raw && raw in LEGACY_THEME_MIGRATION
        ? LEGACY_THEME_MIGRATION[raw]
        : raw

      if (nextTheme && THEME_OPTIONS.some((option) => option.id === nextTheme)) {
        setTheme(nextTheme as ThemeId)
      }
    } catch {
      // Ignore malformed persisted theme and fall back to default.
    }
  }, [])

  useEffect(() => {
    try {
      const raw = readPersistedUiSetting(FONT_STORAGE_KEY, LEGACY_FONT_STORAGE_KEY) as FontId | null
      if (raw && FONT_OPTIONS.some((option) => option.id === raw)) {
        setFont(raw)
      }
    } catch {
      // Ignore malformed persisted font and fall back to default.
    }
  }, [])

  useEffect(() => {
    window.localStorage.setItem(PANEL_WIDTHS_STORAGE_KEY, JSON.stringify(panelWidths))
  }, [panelWidths])

  useEffect(() => {
    window.localStorage.setItem(UI_SCALE_STORAGE_KEY, String(uiScale))
  }, [uiScale])

  useEffect(() => {
    if (theme !== "system") {
      setResolvedTheme(theme)
      return
    }

    const media = window.matchMedia("(prefers-color-scheme: dark)")
    const applySystemTheme = () => {
      setResolvedTheme(media.matches ? "dark" : "light")
    }

    applySystemTheme()
    media.addEventListener("change", applySystemTheme)
    return () => media.removeEventListener("change", applySystemTheme)
  }, [theme])

  useEffect(() => {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme)
    document.documentElement.dataset.vibeThemeMode = theme
    document.documentElement.dataset.vibeTheme = resolvedTheme
  }, [resolvedTheme, theme])

  useEffect(() => {
    window.localStorage.setItem(FONT_STORAGE_KEY, font)
    document.documentElement.dataset.vibeFont = font
  }, [font])

  useEffect(() => {
    if (!selectedProjId) return

    return subscribeLiveFeed(
      { projectId: selectedProjId, taskId: activeTask?.id, includeProjects: true },
      {
        onProjects: (projects) => { syncProjects(projects as ExtProject[]) },
        onTasks: (nextTasks) => { syncTasks(nextTasks) },
        onTask: (task) => { syncActiveTask(task) },
      }
    )
  }, [activeTask?.id, selectedProjId, syncActiveTask, syncProjects, syncTasks])

  // Close task menu on outside click
  useEffect(() => {
    const handler = () => { setOpenTaskMenu(null); setProjContextMenu(null) }
    window.addEventListener("mousedown", handler)
    return () => window.removeEventListener("mousedown", handler)
  }, [])

  // ── project actions ────────────────────────────────────────────────
  const handleSaveProject = useCallback(async (projectToEdit: Project | undefined, data: CreateProjectInput) => {
    let shouldClose = false

    if (projectToEdit) {
      try {
        await updateProject(projectToEdit.id, data)
        toast.success("项目已更新")
        await fetchProjects()
        shouldClose = true
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "更新失败")
      }
    } else {
      try {
        const project = await createProject(data)
        toast.success("项目已创建")
        await fetchProjects()
        setSelectedProjId(project.id)
        shouldClose = true
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "创建失败")
      }
    }

    return shouldClose
  }, [fetchProjects])

  const handleDeleteProject = async (p: Project) => {
    setDeleteConfirm({ type: "project", project: p })
  }

  const confirmDelete = async () => {
    if (!deleteConfirm || deleteSubmitting) return
    const pending = deleteConfirm
    if (pending.type === "project") {
      setDeleteSubmitting(true)
      setDeleteConfirm(null)
      if (selectedProjId === pending.project.id) { setSelectedProjId(null); setSelectedTask(null) }
      try {
        await removeProject(pending.project.id)
        toast.success("项目已删除")
        void fetchProjects()
      } catch {
        toast.error("删除失败")
        void fetchProjects()
      } finally {
        setDeleteSubmitting(false)
      }
    } else {
      const deletedTaskId = pending.taskId
      const previousTasks = tasks
      const previousSelectedTask = selectedTask
      const previousLocalTask = localTask
      const previousProjectId = selectedProjId
      const previousRememberedTaskId = previousProjectId
        ? selectedTaskByProjectRef.current[previousProjectId] ?? null
        : null

      if (selectedProjId) {
        taskListCacheRef.current[selectedProjId] = previousTasks.filter((task) => task.id !== deletedTaskId)
      }
      if (previousProjectId && selectedTaskByProjectRef.current[previousProjectId] === deletedTaskId) {
        delete selectedTaskByProjectRef.current[previousProjectId]
      }

      setDeleteSubmitting(true)
      setDeleteConfirm(null)
      startTransition(() => {
        setTasks((prev) => prev.filter((task) => task.id !== deletedTaskId))
        setSelectedTask((prev) => (prev?.id === deletedTaskId ? null : prev))
        setLocalTask((prev) => (prev?.id === deletedTaskId ? null : prev))
      })

      void (async () => {
        try {
          await removeTask(deletedTaskId)
          dropTaskView(deletedTaskId)
          toast.success("任务已删除")
          window.setTimeout(() => {
            void fetchProjects()
          }, 0)
        } catch {
          if (previousProjectId) {
            taskListCacheRef.current[previousProjectId] = previousTasks
            if (previousRememberedTaskId) {
              selectedTaskByProjectRef.current[previousProjectId] = previousRememberedTaskId
            } else {
              delete selectedTaskByProjectRef.current[previousProjectId]
            }
          }
          startTransition(() => {
            setTasks(previousTasks)
            setSelectedTask(previousSelectedTask)
            setLocalTask(previousLocalTask)
          })
          toast.error("删除失败")
        } finally {
          setDeleteSubmitting(false)
        }
      })()
    }
  }

  const handleOpenInFolder = async (directory: string) => {
    await openFolder(directory).catch(() => {})
    setProjContextMenu(null)
  }

  const handleOpenInEditor = async (directoryOverride?: string) => {
    if (!selectedProject) return

    const directory = directoryOverride || (
      activeTask?.use_worktree && activeTask.worktree_path
        ? activeTask.worktree_path
        : selectedProject.directory
    )

    try {
      await openEditor({
        directory,
        editor: selectedProject.preferred_editor || "vscode",
        custom_editor: selectedProject.custom_editor || "",
      })
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "无法打开编辑器")
    }
  }

  const handleAskChatContext = useCallback((context: ChatContextReference) => {
    setChatContextRequest({
      context,
      nonce: Date.now(),
    })
    setMainTab("chat")
  }, [])

  useEffect(() => {
    return subscribeChatContextRequests((request) => {
      if (!request?.context || !activeTask || request.taskId !== activeTask.id) return
      handleAskChatContext(request.context)
    })
  }, [activeTask, handleAskChatContext])

  // ── task actions ───────────────────────────────────────────────────
  const startTask = async (taskId: string) => runTask(taskId)

  const startTaskAfterSave = useCallback((task: Task) => {
    void startTask(task.id)
      .then((startedTask) => {
        setSelectedTask(startedTask)
        if (selectedProjId) {
          startTransition(() => {
            fetchTasks(selectedProjId)
            fetchProjects()
          })
        }
      })
      .catch((error) => {
        toast.error(error instanceof Error ? error.message : "启动失败")
        setSelectedTask(task)
        if (selectedProjId) {
          startTransition(() => {
            fetchTasks(selectedProjId)
            fetchProjects()
          })
        }
      })
  }, [fetchProjects, fetchTasks, selectedProjId])

  const handleSaveTask = useCallback(async (taskToEdit: Task | undefined, data: CreateTaskInput, runNow?: boolean, allowInitPrompt = true) => {
    const shouldRunNow = !!runNow
    let shouldClose = false

    if (taskToEdit) {
      try {
        const updated = await updateTask(taskToEdit.id, data)
        if (shouldRunNow) {
          setSelectedTask(updated)
          toast.success("任务已更新，正在启动")
          startTaskAfterSave(updated)
        } else {
          toast.success("任务已更新")
        }
        shouldClose = true
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "更新失败")
      }
    } else {
      try {
        const newTask = await createTask(data)
        if (shouldRunNow) {
          setSelectedTask(newTask)
          toast.success("任务已创建，正在启动")
          startTaskAfterSave(newTask)
        } else {
          toast.success("任务已创建")
        }
        shouldClose = true
      } catch (error) {
        if (error instanceof BackendError && error.code === "missing_head" && allowInitPrompt) {
          setTaskInitConfirm({
            task: taskToEdit,
            data: { ...data, auto_initialize_repo: true },
            runNow,
          })
          return false
        }
        toast.error(error instanceof Error ? error.message : "创建失败")
      }
    }

    if (shouldClose) {
      if (selectedProjId) {
        startTransition(() => {
          fetchTasks(selectedProjId)
          fetchProjects()
        })
      }
    }
    return shouldClose
  }, [fetchProjects, fetchTasks, selectedProjId, startTaskAfterSave])

  const handleRunTask = async (taskId: string) => {
    try {
      const task = await startTask(taskId)
      setSelectedTask((prev) => (prev?.id === task.id ? task : prev))
      if (selectedProjId) fetchTasks(selectedProjId)
      fetchProjects()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "启动失败")
    }
  }

  const handleCancelTask = async (taskId: string) => {
    try {
      await updateTaskStatus(taskId, "cancelled")
      toast.success("任务已取消")
      if (selectedProjId) fetchTasks(selectedProjId)
    } catch {
      // ignore
    }
  }

  const handleDeleteTask = async (taskId: string) => {
    setDeleteConfirm({ type: "task", taskId })
  }

  const handleMoveTaskToStatus = async (taskId: string, newStatus: TaskStatus) => {
    try {
      await updateTaskStatus(taskId, newStatus)
      if (selectedProjId) fetchTasks(selectedProjId)
      fetchProjects()
    } catch {
      // ignore
    }
  }

  // ── Mouse-based drag-and-drop ──────────────────────────────────────
  const startDrag = (taskId: string, e: React.MouseEvent) => {
    // Don't start drag from menu button
    if ((e.target as HTMLElement).closest("[data-no-drag]")) return
    draggingTaskRef.current = taskId
    dragStartPos.current = { x: e.clientX, y: e.clientY }
  }

  useEffect(() => {
    const onMouseMove = (e: MouseEvent) => {
      if (!draggingTaskRef.current || !dragStartPos.current) return

      const dx = e.clientX - dragStartPos.current.x
      const dy = e.clientY - dragStartPos.current.y
      if (!isDragging.current && Math.abs(dx) + Math.abs(dy) < 5) return

      if (!isDragging.current) {
        isDragging.current = true
        setDraggingTaskId(draggingTaskRef.current)
        // Create ghost
        const ghost = document.createElement("div")
        ghost.className = "fixed z-[9999] px-3 py-1.5 bg-[#3a3a38] text-[#d4d4d0] text-xs rounded shadow-lg pointer-events-none opacity-90"
        const task = tasks.find(t => t.id === draggingTaskRef.current)
        ghost.textContent = task?.title ?? ""
        document.body.appendChild(ghost)
        ghostRef.current = ghost
      }

      if (ghostRef.current) {
        ghostRef.current.style.left = `${e.clientX + 12}px`
        ghostRef.current.style.top = `${e.clientY - 10}px`
      }

      // Hit-test for drop target
      const els = document.elementsFromPoint(e.clientX, e.clientY)
      const groupEl = els.find(el => el.hasAttribute("data-drop-status"))
      if (groupEl) {
        const status = groupEl.getAttribute("data-drop-status")
        setDropTargetGroup(status)
      } else {
        setDropTargetGroup(null)
      }
    }

    const onMouseUp = () => {
      if (isDragging.current && draggingTaskRef.current && dropTargetGroup) {
        const taskId = draggingTaskRef.current
        const draggedTask = tasks.find(t => t.id === taskId)
        const targetGroup = STATUS_GROUPS.find(g => g.statuses[0] === dropTargetGroup)
        if (draggedTask && targetGroup && !targetGroup.statuses.includes(draggedTask.status as TaskStatus)) {
          handleMoveTaskToStatus(taskId, targetGroup.statuses[0] as TaskStatus)
        }
      }

      // Cleanup
      if (ghostRef.current) {
        ghostRef.current.remove()
        ghostRef.current = null
      }
      draggingTaskRef.current = null
      dragStartPos.current = null
      isDragging.current = false
      setDraggingTaskId(null)
      setDropTargetGroup(null)
    }

    document.addEventListener("mousemove", onMouseMove)
    document.addEventListener("mouseup", onMouseUp)
    return () => {
      document.removeEventListener("mousemove", onMouseMove)
      document.removeEventListener("mouseup", onMouseUp)
    }
  }, [tasks, dropTargetGroup])

  const toggleGroup = (label: string) => {
    setCollapsedGroups((prev) => {
      const s = new Set(prev)
      s.has(label) ? s.delete(label) : s.add(label)
      return s
    })
  }

  const normalizedProjectSearch = deferredProjectSearch.trim().toLowerCase()
  const normalizedTaskSearch = deferredTaskSearch.trim().toLowerCase()

  const filteredProjects = useMemo(() => {
    if (!normalizedProjectSearch) return projects
    return projects.filter((project) =>
      project.name.toLowerCase().includes(normalizedProjectSearch)
    )
  }, [normalizedProjectSearch, projects])

  const filteredTasks = useMemo(() => {
    if (!normalizedTaskSearch) return tasks
    return tasks.filter((task) =>
      task.title.toLowerCase().includes(normalizedTaskSearch) ||
      task.prompt.toLowerCase().includes(normalizedTaskSearch)
    )
  }, [normalizedTaskSearch, tasks])

  const tasksByStatus = useMemo(() => {
    const grouped: Record<TaskStatus, Task[]> = {
      pending: [],
      queued: [],
      running: [],
      reviewing: [],
      completed: [],
      cancelled: [],
    }

    for (const task of filteredTasks) {
      const status = task.status as TaskStatus
      if (grouped[status]) {
        grouped[status].push(task)
      }
    }

    return grouped
  }, [filteredTasks])

  const handleProjectSearchChange = useCallback((value: string) => {
    setProjectSearch(value)
  }, [])

  const handleTaskSearchChange = useCallback((value: string) => {
    setTaskSearch(value)
  }, [])

  const handleProjectSelect = useCallback((projectId: string) => {
    startTransition(() => {
      setSelectedProjId((current) => (current === projectId ? current : projectId))
    })
  }, [])

  const handleProjectContextMenu = useCallback((event: React.MouseEvent, project: ExtProject) => {
    event.preventDefault()
    event.stopPropagation()
    setProjContextMenu({ x: event.clientX, y: event.clientY, project })
  }, [])

  const handleCloseProjectContextMenu = useCallback(() => {
    setProjContextMenu(null)
  }, [])

  const handleOpenCreateProject = useCallback(() => {
    dialogHostRef.current?.openCreateProject()
  }, [])

  const handleOpenSettings = useCallback(() => {
    setShowSettingsDialog(true)
  }, [])

  const handleEditProject = useCallback((project: Project) => {
    dialogHostRef.current?.openEditProject(project)
    setProjContextMenu(null)
  }, [])

  const handleOpenCreateTask = useCallback(() => {
    if (!selectedProject) return
    dialogHostRef.current?.openCreateTask({
      projectId: selectedProject.id,
      projectDirectory: selectedProject.directory,
      defaultAgent: selectedProject.default_agent as AgentType,
    })
  }, [selectedProject])

  const handleEditTask = useCallback((task: Task) => {
    if (!selectedProject) return
    dialogHostRef.current?.openEditTask({
      projectId: selectedProject.id,
      projectDirectory: selectedProject.directory,
      defaultAgent: selectedProject.default_agent as AgentType,
      task,
    })
    setOpenTaskMenu(null)
  }, [selectedProject])

  const handleSelectTask = useCallback((task: Task, isSelected: boolean) => {
    if (!isDragging.current) {
      startTransition(() => {
        setSelectedTask(isSelected ? null : task)
      })
    }
  }, [])

  const resolveTaskDirectory = useCallback((task: Task | null) => {
    if (!task) return ""
    if (task.use_worktree && task.worktree_path) return task.worktree_path
    return projectDirectoryById[task.project_id] ?? ""
  }, [projectDirectoryById])
  const {
    chatTask,
    gitTask,
    filesTask,
    terminalTask,
    infoTask,
    chatTaskDirectory,
    gitTaskDirectory,
    filesTaskDirectory,
    terminalTaskDirectory,
    activeChatTaskId,
    activeFilesTaskId,
    activeGitTaskId,
    activeTerminalTaskId,
    chatRenderTaskIds,
    filesRenderTaskIds,
    gitRenderTaskIds,
    terminalRenderTaskIds,
    taskViewCache,
    dropTaskView,
  } = useTaskViewManager({
    activeTask,
    mainTab,
    projectId: selectedProjId,
    resolveTaskDirectory,
  })

  const handleToggleTaskMenu = useCallback((taskId: string, event: React.MouseEvent) => {
    event.stopPropagation()
    setOpenTaskMenu((current) => current === taskId ? null : taskId)
  }, [])

  const handleCancelTaskFromMenu = useCallback((taskId: string) => {
    void handleCancelTask(taskId)
    setOpenTaskMenu(null)
  }, [handleCancelTask])

  const handleDeleteTaskFromMenu = useCallback((taskId: string) => {
    handleDeleteTask(taskId)
    setOpenTaskMenu(null)
  }, [handleDeleteTask])

  const clampPanelWidth = useCallback((panel: ResizablePanelKey, requestedWidth: number, widths: PanelWidths) => {
    const occupiedByPanels = widths.project + widths.task + widths.right - widths[panel]
    const reservedWidth = occupiedByPanels + MAIN_PANEL_MIN_WIDTH + RESIZE_HANDLE_WIDTH * 3
    const maxFromViewport = window.innerWidth - reservedWidth
    const maxWidth = Math.min(MAX_PANEL_WIDTHS[panel], maxFromViewport)

    return Math.max(MIN_PANEL_WIDTHS[panel], Math.min(requestedWidth, Math.max(MIN_PANEL_WIDTHS[panel], maxWidth)))
  }, [])

  const startPanelResize = (panel: ResizablePanelKey, e: React.MouseEvent) => {
    e.preventDefault()
    resizeStateRef.current = {
      panel,
      startX: e.clientX,
      startWidth: panelWidths[panel],
    }
    document.body.style.cursor = "col-resize"
    document.body.style.userSelect = "none"
  }

  useEffect(() => {
    const stopResize = () => {
      resizeStateRef.current = null
      document.body.style.removeProperty("cursor")
      document.body.style.removeProperty("user-select")
    }

    const onMouseMove = (e: MouseEvent) => {
      const resizeState = resizeStateRef.current
      if (!resizeState) return

      const deltaX = e.clientX - resizeState.startX
      const signedDelta = resizeState.panel === "right" ? -deltaX : deltaX

      setPanelWidths((prev) => {
        const next = {
          ...prev,
          [resizeState.panel]: clampPanelWidth(
            resizeState.panel,
            resizeState.startWidth + signedDelta,
            prev
          ),
        }
        return next
      })
    }

    const onMouseUp = () => stopResize()

    window.addEventListener("mousemove", onMouseMove)
    window.addEventListener("mouseup", onMouseUp)
    window.addEventListener("blur", onMouseUp)

    return () => {
      window.removeEventListener("mousemove", onMouseMove)
      window.removeEventListener("mouseup", onMouseUp)
      window.removeEventListener("blur", onMouseUp)
      stopResize()
    }
  }, [clampPanelWidth])

  useEffect(() => {
    const onResize = () => {
      setPanelWidths((prev) => ({
        project: clampPanelWidth("project", prev.project, prev),
        task: clampPanelWidth("task", prev.task, prev),
        right: clampPanelWidth("right", prev.right, prev),
      }))
    }

    window.addEventListener("resize", onResize)
    return () => window.removeEventListener("resize", onResize)
  }, [clampPanelWidth])

  const updateGitSettings = useCallback((patch: Partial<AppGitSettings>) => {
    setGitSettings((current) => ({
      ...current,
      ...patch,
      gitIgnorePatterns: patch.gitIgnorePatterns
        ? normalizeGitIgnorePatterns(patch.gitIgnorePatterns)
        : current.gitIgnorePatterns,
    }))
  }, [])

  const addGitIgnorePattern = useCallback(() => {
    const pattern = gitIgnorePatternDraft.trim()
    if (!pattern) return
    updateGitSettings({
      gitIgnorePatterns: [...gitSettings.gitIgnorePatterns, pattern],
    })
    setGitIgnorePatternDraft("")
  }, [gitIgnorePatternDraft, gitSettings.gitIgnorePatterns, updateGitSettings])

  const removeGitIgnorePattern = useCallback((pattern: string) => {
    updateGitSettings({
      gitIgnorePatterns: gitSettings.gitIgnorePatterns.filter((item) => item !== pattern),
    })
  }, [gitSettings.gitIgnorePatterns, updateGitSettings])

  const restoreDefaultGitIgnorePatterns = useCallback(() => {
    updateGitSettings({
      gitIgnorePatterns: [...DEFAULT_GIT_IGNORE_PATTERNS],
    })
  }, [updateGitSettings])

  return (
    <div
      className="flex h-screen overflow-hidden bg-[var(--vibe-surface)] text-[13px] text-[var(--vibe-text-primary)]"
      style={{ zoom: uiScale / 100 }}
    >

      <ProjectSidebar
        width={panelWidths.project}
        projects={filteredProjects}
        selectedProjId={selectedProjId}
        projectSearch={projectSearch}
        projectContextMenu={projContextMenu}
        onProjectSearchChange={handleProjectSearchChange}
        onProjectSelect={handleProjectSelect}
        onProjectContextMenu={handleProjectContextMenu}
        onCloseProjectContextMenu={handleCloseProjectContextMenu}
        onOpenCreateProject={handleOpenCreateProject}
        onOpenProjectInFolder={handleOpenInFolder}
        onEditProject={handleEditProject}
        onDeleteProject={handleDeleteProject}
        onOpenSettings={handleOpenSettings}
      />

      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="调整项目栏宽度"
        onMouseDown={(e) => startPanelResize("project", e)}
        className="group relative z-10 w-2 shrink-0 cursor-col-resize bg-transparent"
      >
        <div className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-[var(--vibe-border)] transition-colors group-hover:bg-amber-500/80" />
      </div>

      <TaskSidebar
        width={panelWidths.task}
        selectedProject={selectedProject}
        selectedTaskId={selectedTask?.id ?? null}
        taskSearch={taskSearch}
        statusGroups={STATUS_GROUPS}
        tasksByStatus={tasksByStatus}
        collapsedGroups={collapsedGroups}
        dropTargetGroup={dropTargetGroup}
        draggingTaskId={draggingTaskId}
        openTaskMenu={openTaskMenu}
        onTaskSearchChange={handleTaskSearchChange}
        onRefreshTasks={() => { if (selectedProjId) void fetchTasks(selectedProjId) }}
        onOpenCreateTask={handleOpenCreateTask}
        onToggleGroup={toggleGroup}
        onSelectTask={handleSelectTask}
        onStartTaskDrag={startDrag}
        onToggleTaskMenu={handleToggleTaskMenu}
        onCancelTask={handleCancelTaskFromMenu}
        onEditTask={handleEditTask}
        onDeleteTask={handleDeleteTaskFromMenu}
      />

      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="调整任务栏宽度"
        onMouseDown={(e) => startPanelResize("task", e)}
        className="group relative z-10 w-2 shrink-0 cursor-col-resize bg-transparent"
      >
        <div className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-[var(--vibe-border)] transition-colors group-hover:bg-amber-500/80" />
      </div>

      {/* ── Col 3: Main Content ────────────────────────────────── */}
      <main className="flex min-w-[420px] flex-1 flex-col bg-[var(--vibe-surface)]">
        {!activeTask ? (
          <div className="flex flex-1 flex-col items-center justify-center text-[var(--vibe-text-ghost)]">
            <Layers size={40} className="mb-3 opacity-20" />
            <p className="text-sm">选择一个任务查看详情</p>
            {!selectedProject && (
              <p className="text-xs mt-1 text-zinc-800">或先从左侧选择项目</p>
            )}
          </div>
        ) : (
          <>
            {/* Session header */}
            <div
              className="flex shrink-0 items-center border-b bg-[var(--vibe-surface-elevated)] px-2"
              style={{ height: 36, borderBottomColor: "var(--vibe-session-divider)" }}
            >
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setMainTab("chat")}
                  className={cn(
                    "flex items-center gap-1.5 px-3 py-1 rounded-t text-[11px] border-t border-l border-r transition-colors",
                    mainTab === "chat"
                      ? "border-[var(--vibe-border-strong)] bg-[var(--vibe-surface-soft)] text-[var(--vibe-text-secondary)]"
                      : "border-transparent bg-transparent text-[var(--vibe-text-faint)] hover:text-[var(--vibe-text-muted)]"
                  )}
                >
                  <span className="font-mono">{AGENT_LABEL[activeTask.agent_type] ?? activeTask.agent_type}</span>
                </button>
              </div>
              {selectedProject && (
                <div className="ml-auto flex items-center gap-2">
                  {activeWorktreeLabel && (
                    <div className="inline-flex max-w-[260px] items-center gap-1.5 rounded-md border border-[var(--vibe-border-soft)] bg-[var(--vibe-surface-soft)] px-2 py-1 text-[10px] text-[var(--vibe-text-primary)]">
                      <GitBranch size={11} className="shrink-0 text-[var(--vibe-text-secondary)]" />
                      <span className="truncate font-mono">{activeWorktreeLabel}</span>
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleOpenInEditor()}
                    className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--vibe-text-faint)] transition-colors hover:bg-[var(--vibe-surface-soft)] hover:text-[var(--vibe-text-secondary)]"
                  >
                    <EditorIcon editor={selectedProject.preferred_editor} />
                  </button>
                </div>
              )}
            </div>

            {/* Status bar — only in chat view */}
            {mainTab === "chat" && (
              <div
                className="flex shrink-0 items-center gap-3 border-b bg-[var(--vibe-surface-status)] px-4 py-1.5 text-[11px] text-[var(--vibe-text-dim)]"
                style={{ borderBottomColor: "var(--vibe-session-divider)" }}
              >
                <span className="truncate font-medium text-[var(--vibe-text-secondary)]">{activeTask.title}</span>
                <span className="text-[var(--vibe-text-ghost)]">·</span>
                {activeTask.status === "running" && <span className="text-amber-400 animate-pulse">运行中</span>}
                {activeTask.status === "queued" && <span className="text-amber-400">排队中</span>}
                {activeTask.status === "reviewing" && <span className="text-purple-400">审查中</span>}
                {activeTask.status === "completed" && <span className="text-green-400">已完成</span>}
                {activeTask.status === "cancelled" && <span className="text-[var(--vibe-text-dim)]">已取消</span>}
                {activeTask.status === "pending" && <span className="text-yellow-400">待运行</span>}
                <div className="flex-1" />
                <div className="flex items-center gap-1.5">
                  <button
                    onClick={() => selectedProjId && fetchTasks(selectedProjId)}
                    className="hover:text-[var(--vibe-text-secondary)]"
                    title="刷新"
                  >
                    <RefreshCw size={11} />
                  </button>
                </div>
              </div>
            )}

            <div className={cn("min-h-0 flex flex-1 flex-col", mainTab === "chat" ? "" : "hidden")}>
              {mountedMainTabs.has("chat")
                ? chatRenderTaskIds.map((taskId) => {
                    const renderTask = taskViewCache[taskId] ?? (chatTask?.id === taskId ? chatTask : null)
                    if (!renderTask) return null
                    const renderTaskDirectory = resolveTaskDirectory(renderTask)
                    const isActiveChatTask = mainTab === "chat" && activeChatTaskId === taskId
                    return (
                      <div key={taskId} className={cn("min-h-0 flex flex-1 flex-col", isActiveChatTask ? "" : "hidden")}>
                        <ChatPanel
                          task={renderTask}
                          projectDir={renderTaskDirectory}
                          isActive={isActiveChatTask}
                          worktreePath={renderTask.worktree_path ?? renderTaskDirectory}
                          contextRequest={isActiveChatTask ? chatContextRequest : null}
                          onRuntimeStatsChange={isActiveChatTask ? handleRuntimeStatsChange : undefined}
                          onOpenGit={() => setMainTab("git")}
                          onOpenEditor={handleOpenInEditor}
                          onOpenFile={(filePath) => {
                            setFilePanelTarget({ path: filePath, nonce: Date.now() })
                            setMainTab("files")
                          }}
                          onStatusChange={(status) => {
                            if (status) {
                              setTasks((prev) => prev.map((task) => (
                                task.id === renderTask.id ? { ...task, status } : task
                              )))
                              setSelectedTask((prev) => (
                                prev?.id === renderTask.id ? { ...prev, status } : prev
                              ))
                              setLocalTask((prev) => (
                                prev?.id === renderTask.id ? { ...prev, status } : prev
                              ))
                            }
                            if (selectedProjId) fetchTasks(selectedProjId)
                            void fetchTaskDetail(renderTask.id)
                          }}
                          onTaskMissing={() => {
                            dropTaskView(renderTask.id)
                            setSelectedTask((prev) => (prev?.id === renderTask.id ? null : prev))
                            setLocalTask((prev) => (prev?.id === renderTask.id ? null : prev))
                            setTasks((prev) => prev.filter((task) => task.id !== renderTask.id))
                            if (selectedProjId) {
                              fetchTasks(selectedProjId)
                              fetchProjects()
                            }
                          }}
                        />
                      </div>
                    )
                  })
                : null}
            </div>

            <div className={cn("min-h-0 flex flex-1 flex-col", mainTab === "git" ? "" : "hidden")}>
              {mountedMainTabs.has("git")
                ? gitRenderTaskIds.map((taskId) => {
                    const renderTask = taskViewCache[taskId] ?? (gitTask?.id === taskId ? gitTask : null)
                    if (!renderTask) return null
                    const renderTaskDirectory = resolveTaskDirectory(renderTask)
                    const isActiveGitTask = mainTab === "git" && activeGitTaskId === taskId
                    return (
                      <div key={taskId} className={cn("min-h-0 flex flex-1 flex-col", isActiveGitTask ? "" : "hidden")}>
                        <GitPanel
                          taskId={renderTask.id}
                          taskTitle={renderTask.title}
                          directory={renderTaskDirectory}
                          isVisible={isActiveGitTask}
                          taskStatus={renderTask.status}
                          targetBranch={renderTask.target_branch ?? undefined}
                          worktreeBranch={renderTask.worktree_branch ?? undefined}
                          agentType={renderTask.agent_type}
                          model={renderTask.model}
                          permissionMode={renderTask.permission_mode}
                          usePlan={renderTask.use_plan}
                          onOpenEditor={handleOpenInEditor}
                          onOpenChat={() => setMainTab("chat")}
                          onAskChatContext={handleAskChatContext}
                          onTaskStatusChange={(status) => {
                            setTasks((prev) => prev.map((task) => (
                              task.id === renderTask.id ? { ...task, status } : task
                            )))
                            setSelectedTask((prev) => (
                              prev?.id === renderTask.id ? { ...prev, status } : prev
                            ))
                            setLocalTask((prev) => (
                              prev?.id === renderTask.id ? { ...prev, status } : prev
                            ))
                            if (selectedProjId) {
                              void fetchTasks(selectedProjId)
                            }
                            void fetchTaskDetail(renderTask.id)
                          }}
                          onTargetBranchChange={(branch) => {
                            setTasks((prev) => prev.map((task) => (
                              task.id === renderTask.id ? { ...task, target_branch: branch } : task
                            )))
                            setSelectedTask((prev) => (
                              prev?.id === renderTask.id ? { ...prev, target_branch: branch } : prev
                            ))
                            setLocalTask((prev) => (
                              prev?.id === renderTask.id ? { ...prev, target_branch: branch } : prev
                            ))
                          }}
                        />
                      </div>
                    )
                  })
                : null}
            </div>

            <div className={cn("min-h-0 flex flex-1 flex-col", mainTab === "files" ? "" : "hidden")}>
              {mountedMainTabs.has("files")
                ? filesRenderTaskIds.map((taskId) => {
                    const renderTask = taskViewCache[taskId] ?? (filesTask?.id === taskId ? filesTask : null)
                    if (!renderTask) return null
                    const renderTaskDirectory = resolveTaskDirectory(renderTask)
                    const isActiveFilesTask = mainTab === "files" && activeFilesTaskId === taskId
                    return (
                      <div key={taskId} className={cn("min-h-0 flex flex-1 flex-col", isActiveFilesTask ? "" : "hidden")}>
                        <FilePanel
                          directory={renderTaskDirectory}
                          taskPrompt={renderTask.prompt}
                          onOpenInFolder={handleOpenInFolder}
                          targetFileRequest={isActiveFilesTask ? filePanelTarget : null}
                          onAskChatContext={handleAskChatContext}
                        />
                      </div>
                    )
                  })
                : null}
            </div>

            <div className={cn("min-h-0 flex flex-1 flex-col", mainTab === "terminal" ? "" : "hidden")}>
              {mountedMainTabs.has("terminal")
                ? terminalRenderTaskIds.map((taskId) => {
                    const renderTask = taskViewCache[taskId] ?? (terminalTask?.id === taskId ? terminalTask : null)
                    if (!renderTask) return null
                    const renderTaskDirectory = resolveTaskDirectory(renderTask)
                    return (
                      <div key={taskId} className={cn("min-h-0 flex flex-1 flex-col", mainTab === "terminal" && activeTerminalTaskId === taskId ? "" : "hidden")}>
                        <TerminalPanel directory={renderTaskDirectory} />
                      </div>
                    )
                  })
                : null}
            </div>

            <div className={cn("flex flex-1 items-start p-4", mainTab === "info" ? "" : "hidden")}>
              {mountedMainTabs.has("info") && infoTask ? (
                <div className="w-full max-w-xl space-y-3 rounded-xl border border-[var(--vibe-border-subtle)] bg-[var(--vibe-surface-canvas)] p-4">
                  <div className="flex items-center gap-2">
                    <Cpu size={11} className="shrink-0 text-[var(--vibe-text-faint)]" />
                    <span className="text-[11px] text-[var(--vibe-text-faint)]">Agent</span>
                    <span className="ml-auto font-mono text-[11px] text-[var(--vibe-text-muted)]">
                      {AGENT_LABEL[infoTask.agent_type] ?? infoTask.agent_type}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className={cn(
                      "text-[10px] px-2 py-0.5 rounded-full font-medium",
                      infoTask.status === "running" ? "bg-blue-950/60 text-blue-300 border border-blue-800" :
                      infoTask.status === "completed" ? "bg-emerald-950/60 text-emerald-300 border border-emerald-800" :
                      infoTask.status === "pending" ? "bg-amber-950/60 text-amber-300 border border-amber-800" :
                      infoTask.status === "cancelled" ? "border border-[var(--vibe-border)] bg-[var(--vibe-surface-soft)] text-[var(--vibe-text-dim)]" :
                      "bg-purple-950/60 text-purple-300 border border-purple-800"
                    )}>
                      {infoTask.status === "running" ? "运行中" :
                       infoTask.status === "completed" ? "已完成" :
                       infoTask.status === "pending" ? "待运行" :
                       infoTask.status === "cancelled" ? "已取消" :
                       infoTask.status === "queued" ? "排队中" : "审查中"}
                    </span>
                  </div>
                  {infoTask.created_at && (
                    <div className="flex items-center gap-2">
                      <Clock size={11} className="shrink-0 text-[var(--vibe-text-faint)]" />
                      <span className="text-[11px] text-[var(--vibe-text-faint)]">创建</span>
                      <span className="ml-auto text-[11px] text-[var(--vibe-text-muted)]">
                        {new Date(infoTask.created_at).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })}
                      </span>
                    </div>
                  )}
                  {infoTask.started_at && (
                    <div className="flex items-center gap-2">
                      <Clock size={11} className="shrink-0 text-[var(--vibe-text-faint)]" />
                      <span className="text-[11px] text-[var(--vibe-text-faint)]">开始</span>
                      <span className="ml-auto text-[11px] text-[var(--vibe-text-muted)]">
                        {new Date(infoTask.started_at).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })}
                      </span>
                    </div>
                  )}
                  {infoTask.completed_at && (
                    <div className="flex items-center gap-2">
                      <Check size={11} className="text-emerald-500 shrink-0" />
                      <span className="text-[11px] text-[var(--vibe-text-faint)]">完成</span>
                      <span className="ml-auto text-[11px] text-[var(--vibe-text-muted)]">
                        {new Date(infoTask.completed_at).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })}
                      </span>
                    </div>
                  )}
                </div>
              ) : null}
            </div>

            <div className={cn("flex min-h-0 flex-1 flex-col p-4", mainTab === "actions" ? "" : "hidden")}>
              {mountedMainTabs.has("actions") && selectedProject ? (
                <ServicePanel directory={selectedProject.directory} />
              ) : null}
            </div>
          </>
        )}
      </main>

      <div className="flex w-14 shrink-0 flex-col items-center gap-2 border-l border-[var(--vibe-border-soft)] bg-[var(--vibe-surface-elevated)] px-2 py-3">
        {localTask ? (
          [
            { key: "files", icon: <FolderOpen size={14} />, label: "文件", active: mainTab === "files", onClick: () => setMainTab("files") },
            { key: "git", icon: <GitBranch size={14} />, label: "Git", active: mainTab === "git", onClick: () => setMainTab("git") },
            { key: "terminal", icon: <Terminal size={14} />, label: "终端", active: mainTab === "terminal", onClick: () => setMainTab("terminal") },
            { key: "actions", icon: <Play size={14} />, label: "服务", active: mainTab === "actions", onClick: () => setMainTab("actions") },
          ].map((tab) => (
            <button
              key={tab.key}
              onClick={tab.onClick}
              title={tab.label}
              className={cn(
                "flex h-9 w-9 items-center justify-center rounded-lg border transition-colors",
                tab.active
                  ? "border-[var(--vibe-border)] bg-[var(--vibe-surface-soft)] text-[var(--vibe-text-primary)]"
                  : "border-[var(--vibe-border-soft)] bg-[var(--vibe-surface-chip)] text-[var(--vibe-text-faint)] hover:border-[var(--vibe-border)] hover:bg-[var(--vibe-surface-soft)] hover:text-[var(--vibe-text-muted)]"
              )}
            >
              {tab.icon}
            </button>
          ))
        ) : (
          <div className="mt-1 flex h-9 w-9 items-center justify-center rounded-lg border border-[var(--vibe-border-soft)] bg-[var(--vibe-surface-chip)] text-[var(--vibe-text-ghost)]">
            <Layers size={14} />
          </div>
        )}
      </div>

      {/* ── Dialogs ────────────────────────────────────────────── */}
      <DialogHost
        ref={dialogHostRef}
        onSaveProject={handleSaveProject}
        onSaveTask={handleSaveTask}
      />
      {showSettingsDialog && (
        <div
          className="repo-settings-backdrop fixed inset-0 z-[100] flex items-center justify-center bg-black/45 px-8 py-6"
          onMouseDown={() => setShowSettingsDialog(false)}
        >
          <div
            className="repo-settings-dialog flex h-[700px] w-full max-w-5xl overflow-hidden rounded-[28px] border border-[var(--vibe-border)] bg-[var(--vibe-surface-settings)] shadow-[0_30px_80px_rgba(0,0,0,0.24)]"
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="repo-settings-sidebar flex w-[236px] shrink-0 flex-col border-r border-[var(--vibe-border)] bg-[var(--vibe-surface-canvas)]">
              <div className="border-b border-[var(--vibe-border)] px-5 py-5">
                <div className="text-[12px] font-medium uppercase tracking-[0.18em] text-[var(--vibe-text-dim)]">Preferences</div>
                <span className="mt-2 block text-[20px] font-semibold tracking-[-0.02em] text-[var(--vibe-text-primary)]">设置</span>
              </div>
              <div className="space-y-2 p-3">
                <button
                  type="button"
                  onClick={() => setSettingsTab("appearance")}
                  data-active={settingsTab === "appearance" ? "true" : "false"}
                  className={cn(
                    "repo-settings-nav-button flex w-full items-center gap-3 rounded-2xl border px-4 py-3 text-left text-[13px] font-medium transition-colors",
                    settingsTab === "appearance" ? "text-[var(--vibe-text-primary)]" : "text-[var(--vibe-text-dim)]"
                  )}
                >
                  <span className="repo-settings-nav-icon">
                    <Settings size={14} />
                  </span>
                  <span className="flex flex-col">
                    <span className="text-[13px] font-semibold">外观</span>
                    <span className="text-[11px] font-normal text-[var(--vibe-text-dim)]">主题、字体、缩放</span>
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setSettingsTab("git")}
                  data-active={settingsTab === "git" ? "true" : "false"}
                  className={cn(
                    "repo-settings-nav-button flex w-full items-center gap-3 rounded-2xl border px-4 py-3 text-left text-[13px] font-medium transition-colors",
                    settingsTab === "git" ? "text-[var(--vibe-text-primary)]" : "text-[var(--vibe-text-dim)]"
                  )}
                >
                  <span className="repo-settings-nav-icon">
                    <GitBranch size={14} />
                  </span>
                  <span className="flex flex-col">
                    <span className="text-[13px] font-semibold">Git</span>
                    <span className="text-[11px] font-normal text-[var(--vibe-text-dim)]">分支、忽略规则、提交策略</span>
                  </span>
                </button>
              </div>
            </div>

            <div className="repo-settings-shell flex min-w-0 flex-1 flex-col bg-[var(--vibe-surface)]">
              <div className="flex items-center justify-between border-b border-[var(--vibe-border)] px-7 py-5">
                <div>
                  <h2 className="text-[22px] font-semibold tracking-[-0.02em] text-[var(--vibe-text-primary)]">
                    {settingsTab === "appearance" ? "外观" : "Git"}
                  </h2>
                  <p className="mt-1 text-[13px] text-[var(--vibe-text-dim)]">
                    {settingsTab === "appearance"
                      ? "参考桌面应用设置页的卡片式布局，统一调整主题、字体和缩放。"
                      : "配置任务分支、提交行为和提交说明生成。"}
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  {settingsTab === "git" && (
                    <div className="rounded-full border border-[var(--vibe-border)] bg-[var(--vibe-surface-elevated)] px-3 py-1 text-[11px] text-[var(--vibe-text-dim)]">
                      {gitSettingsSaving ? "正在保存…" : gitSettingsLoaded ? "已自动保存" : "读取中…"}
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowSettingsDialog(false)}
                    className="rounded-full border border-[var(--vibe-border)] bg-[var(--vibe-surface-elevated)] p-2 text-[var(--vibe-text-dim)] transition-colors hover:bg-[var(--vibe-surface-soft)] hover:text-[var(--vibe-text-primary)]"
                    title="关闭"
                  >
                    <X size={16} />
                  </button>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto px-7 py-6">
                {settingsTab === "appearance" ? (
                  <div className="max-w-4xl space-y-4">
                    <div className="repo-settings-panel rounded-[24px] border border-[var(--vibe-border)] bg-[var(--vibe-surface-elevated)] p-6 shadow-[0_14px_34px_rgba(65,46,20,0.08)]">
                      <div className="pb-5">
                        <h3 className="text-[24px] font-semibold tracking-[-0.02em] text-[var(--vibe-text-primary)]">显示</h3>
                        <p className="mt-2 text-[13px] leading-6 text-[var(--vibe-text-dim)]">
                          调整窗口渲染的主题、字体和显示比例，切换后立即生效。
                        </p>
                      </div>

                      <div className="repo-settings-field pt-2">
                        <div className="repo-settings-field-copy">
                          <div className="repo-settings-field-title">
                            <Palette size={16} />
                            <span>主题</span>
                          </div>
                          <p className="repo-settings-field-description">沿用当前产品的三套配色，但改成更标准的分段选择器。</p>
                        </div>
                        <div className="repo-settings-segmented" role="radiogroup" aria-label="主题">
                          {THEME_OPTIONS.map((option) => (
                            <button
                              key={option.id}
                              type="button"
                              role="radio"
                              aria-checked={theme === option.id}
                              data-active={theme === option.id ? "true" : "false"}
                              onClick={() => setTheme(option.id)}
                              className="repo-settings-segmented-button"
                              title={option.description}
                            >
                              <span
                                className="repo-settings-segment-icon"
                                data-theme-kind={option.id}
                              >
                                {option.id === "system" ? (
                                  <Monitor size={12} />
                                ) : option.id === "light" ? (
                                  <Sun size={12} />
                                ) : (
                                  <Moon size={12} />
                                )}
                              </span>
                              <span>{option.name}</span>
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="repo-settings-field pt-2">
                        <div className="repo-settings-field-copy">
                          <div className="repo-settings-field-title">
                            <Type size={16} />
                            <span>界面字体</span>
                          </div>
                          <p className="repo-settings-field-description">保持即时切换，减少大卡片预览带来的视觉干扰。</p>
                        </div>
                        <div className="repo-settings-segmented" role="radiogroup" aria-label="界面字体">
                          {FONT_OPTIONS.map((option) => (
                            <button
                              key={option.id}
                              type="button"
                              role="radio"
                              aria-checked={font === option.id}
                              data-active={font === option.id ? "true" : "false"}
                              onClick={() => setFont(option.id)}
                              className="repo-settings-segmented-button"
                              title={option.description}
                            >
                              <span className="repo-settings-segment-icon repo-settings-segment-icon--neutral text-[11px] font-semibold">
                                {option.id === "pingfang" ? "字" : option.id === "system" ? "UI" : "Aa"}
                              </span>
                              <span>{option.name}</span>
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="repo-settings-field pt-2">
                        <div className="repo-settings-field-copy">
                          <div className="repo-settings-field-title">
                            <ZoomIn size={16} />
                            <span>界面缩放</span>
                          </div>
                          <p className="repo-settings-field-description">直接切换常用缩放档位，避免下拉选择打断操作。</p>
                        </div>
                        <div className="repo-settings-segmented" role="radiogroup" aria-label="界面缩放">
                          {UI_SCALE_OPTIONS.map((scale) => (
                            <button
                              key={scale}
                              type="button"
                              role="radio"
                              aria-checked={uiScale === scale}
                              data-active={uiScale === scale ? "true" : "false"}
                              onClick={() => setUiScale(scale)}
                              className="repo-settings-segmented-button"
                            >
                              <span className="repo-settings-segment-icon repo-settings-segment-icon--neutral text-[10px] font-semibold">
                                {scale}
                              </span>
                              <span>{scale}%{scale === 100 ? " 默认" : ""}</span>
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="repo-settings-note mt-5 rounded-2xl border border-[var(--vibe-border)] bg-[var(--vibe-surface)] px-4 py-3 text-[12px] leading-6 text-[var(--vibe-text-dim)]">
                        当前版本保留“外观”设置项，包含主题、界面字体与界面缩放。设置页会跟随当前主题一起切换，保持和主工作区一致。
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="max-w-4xl space-y-4">
                    <div className="rounded-2xl border border-[var(--vibe-border)] bg-[var(--vibe-surface-elevated)] shadow-[0_1px_2px_rgba(0,0,0,0.25)]">
                      <div className="border-b border-[var(--vibe-border)] px-5 py-4">
                        <h3 className="text-[14px] font-medium text-[var(--vibe-text-primary)]">Git</h3>
                        <p className="mt-1 text-[12px] leading-5 text-[var(--vibe-text-dim)]">
                          配置任务工作树命名方式，以及分支清理策略。
                        </p>
                      </div>
                      <div className="space-y-4 px-5 py-5">
                        <div className="rounded-xl border border-[var(--vibe-border)] bg-[var(--vibe-surface)] px-4 py-4">
                          <div className="text-[12px] font-medium text-[var(--vibe-text-primary)]">分支前缀</div>
                          <input
                            value={gitSettings.branchPrefix}
                            onChange={(e) => updateGitSettings({ branchPrefix: e.target.value })}
                            placeholder="task"
                            className="mt-3 h-11 w-full rounded-lg border border-[var(--vibe-border-strong)] bg-[var(--vibe-surface-canvas)] px-3 text-[13px] text-[var(--vibe-text-primary)] outline-none transition-colors focus:border-amber-500"
                          />
                          <p className="mt-2 text-[11px] leading-5 text-[var(--vibe-text-dim)]">
                            自动生成的任务分支会使用这个前缀，例如：{gitSettings.branchPrefix || "task"}/v1-lab2-任务名称
                          </p>
                        </div>

                        <label className="flex items-start gap-3 rounded-xl border border-[var(--vibe-border)] bg-[var(--vibe-surface)] px-4 py-4">
                          <input
                            type="checkbox"
                            checked={gitSettings.deleteTaskBranchOnDelete}
                            onChange={(e) => updateGitSettings({ deleteTaskBranchOnDelete: e.target.checked })}
                            className="mt-1 h-4 w-4 rounded border-[var(--vibe-border-strong)] bg-transparent text-amber-500 focus:ring-amber-500"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="text-[12px] font-medium text-[var(--vibe-text-primary)]">删除任务时删除分支</div>
                            <p className="mt-1 text-[11px] leading-5 text-[var(--vibe-text-dim)]">
                              启用后，删除任务会同时删除对应任务工作树分支；关闭后只移除工作树目录。
                            </p>
                          </div>
                        </label>

                        <label className="flex items-start gap-3 rounded-xl border border-[var(--vibe-border)] bg-[var(--vibe-surface)] px-4 py-4">
                          <input
                            type="checkbox"
                            checked={gitSettings.deleteLocalBranchAfterMerge}
                            onChange={(e) => updateGitSettings({ deleteLocalBranchAfterMerge: e.target.checked })}
                            className="mt-1 h-4 w-4 rounded border-[var(--vibe-border-strong)] bg-transparent text-amber-500 focus:ring-amber-500"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="text-[12px] font-medium text-[var(--vibe-text-primary)]">合并后删除本地任务分支</div>
                            <p className="mt-1 text-[11px] leading-5 text-[var(--vibe-text-dim)]">
                              启用后，从任务工作树执行合并成功时，会自动移除任务工作树并清理对应本地分支。
                            </p>
                          </div>
                        </label>
                      </div>
                    </div>

                    <div className="rounded-2xl border border-[var(--vibe-border)] bg-[var(--vibe-surface-elevated)] shadow-[0_1px_2px_rgba(0,0,0,0.25)]">
                      <div className="border-b border-[var(--vibe-border)] px-5 py-4">
                        <h3 className="text-[14px] font-medium text-[var(--vibe-text-primary)]">本地忽略规则</h3>
                        <p className="mt-1 text-[12px] leading-5 text-[var(--vibe-text-dim)]">
                          默认过滤日志、PID 和运行时产物。规则会同步到当前仓库的 <code className="rounded bg-[var(--vibe-surface-chip)] px-1 py-0.5 text-[11px]">.git/info/exclude</code>，不会改动项目的 <code className="rounded bg-[var(--vibe-surface-chip)] px-1 py-0.5 text-[11px]">.gitignore</code>。
                        </p>
                      </div>
                      <div className="space-y-4 px-5 py-5">
                        <div className="rounded-xl border border-[var(--vibe-border)] bg-[var(--vibe-surface)] px-4 py-4">
                          <div className="flex flex-wrap items-center gap-2">
                            <div className="text-[12px] font-medium text-[var(--vibe-text-primary)]">当前规则</div>
                            <button
                              type="button"
                              onClick={restoreDefaultGitIgnorePatterns}
                              className="inline-flex h-7 items-center rounded-lg border border-[var(--vibe-border-soft)] bg-[var(--vibe-surface-chip)] px-2.5 text-[11px] text-[var(--vibe-text-dim)] transition-colors hover:border-[var(--vibe-border)] hover:text-[var(--vibe-text-primary)]"
                            >
                              恢复默认
                            </button>
                          </div>
                          <div className="mt-3 flex flex-wrap gap-2">
                            {gitSettings.gitIgnorePatterns.length > 0 ? gitSettings.gitIgnorePatterns.map((pattern) => (
                              <span
                                key={pattern}
                                className="inline-flex items-center gap-1 rounded-full border border-[var(--vibe-border-soft)] bg-[var(--vibe-surface-chip)] px-2.5 py-1 text-[11px] text-[var(--vibe-text-primary)]"
                              >
                                <span className="font-mono">{pattern}</span>
                                <button
                                  type="button"
                                  onClick={() => removeGitIgnorePattern(pattern)}
                                  className="rounded-full p-0.5 text-[var(--vibe-text-faint)] transition-colors hover:bg-[var(--vibe-surface-chip-hover)] hover:text-[var(--vibe-text-primary)]"
                                  title={`删除规则 ${pattern}`}
                                >
                                  <X size={11} />
                                </button>
                              </span>
                            )) : (
                              <div className="text-[11px] text-[var(--vibe-text-dim)]">暂无规则，输入后可添加。</div>
                            )}
                          </div>
                        </div>

                        <div className="rounded-xl border border-[var(--vibe-border)] bg-[var(--vibe-surface)] px-4 py-4">
                          <div className="text-[12px] font-medium text-[var(--vibe-text-primary)]">添加规则</div>
                          <div className="mt-3 flex gap-2">
                            <input
                              value={gitIgnorePatternDraft}
                              onChange={(e) => setGitIgnorePatternDraft(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                  e.preventDefault()
                                  addGitIgnorePattern()
                                }
                              }}
                              placeholder="例如：*.trace 或 runtime/*.log"
                              className="h-11 flex-1 rounded-lg border border-[var(--vibe-border-strong)] bg-[var(--vibe-surface-canvas)] px-3 text-[13px] text-[var(--vibe-text-primary)] outline-none transition-colors focus:border-amber-500"
                            />
                            <button
                              type="button"
                              onClick={addGitIgnorePattern}
                              className="inline-flex h-11 items-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 text-[12px] text-amber-300 transition-colors hover:bg-amber-500/15"
                            >
                              <Plus size={13} />
                              添加
                            </button>
                          </div>
                          <p className="mt-2 text-[11px] leading-5 text-[var(--vibe-text-dim)]">
                            支持 Git ignore 通配规则。这里只影响未跟踪或未暂存的生成文件；如果文件已经被 Git 跟踪，还需要先执行 <code className="rounded bg-[var(--vibe-surface-chip)] px-1 py-0.5">git rm --cached &lt;file&gt;</code>。
                          </p>
                        </div>
                      </div>
                    </div>

                    <div className="rounded-2xl border border-[var(--vibe-border)] bg-[var(--vibe-surface-elevated)] shadow-[0_1px_2px_rgba(0,0,0,0.25)]">
                      <div className="border-b border-[var(--vibe-border)] px-5 py-4">
                        <h3 className="text-[14px] font-medium text-[var(--vibe-text-primary)]">自动提交（高级）</h3>
                        <p className="mt-1 text-[12px] leading-5 text-[var(--vibe-text-dim)]">
                          任务进入“审查中”后，会自动暂存全部变更并创建一次 Git 提交。
                        </p>
                      </div>
                      <div className="px-5 py-5">
                        <label className="flex items-start gap-3 rounded-xl border border-[var(--vibe-border)] bg-[var(--vibe-surface)] px-4 py-4">
                          <input
                            type="checkbox"
                            checked={gitSettings.bypassGitHooks}
                            onChange={(e) => updateGitSettings({ bypassGitHooks: e.target.checked })}
                            className="mt-1 h-4 w-4 rounded border-[var(--vibe-border-strong)] bg-transparent text-amber-500 focus:ring-amber-500"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="text-[12px] font-medium text-[var(--vibe-text-primary)]">跳过 Git hooks（--no-verify）</div>
                            <p className="mt-1 text-[11px] leading-5 text-[var(--vibe-text-dim)]">
                              启用后，Git 面板手动提交和任务完成后的自动提交都会附带 <span className="font-mono">--no-verify</span>。
                            </p>
                          </div>
                        </label>
                      </div>
                    </div>

                    <div className="rounded-2xl border border-[var(--vibe-border)] bg-[var(--vibe-surface-elevated)] shadow-[0_1px_2px_rgba(0,0,0,0.25)]">
                      <div className="border-b border-[var(--vibe-border)] px-5 py-4">
                        <h3 className="text-[14px] font-medium text-[var(--vibe-text-primary)]">提交说明（高级）</h3>
                        <p className="mt-1 text-[12px] leading-5 text-[var(--vibe-text-dim)]">
                          配置 Git 面板中的提交说明自动生成和自定义模板。
                        </p>
                      </div>
                      <div className="space-y-4 px-5 py-5">
                        <label className="flex items-start gap-3 rounded-xl border border-[var(--vibe-border)] bg-[var(--vibe-surface)] px-4 py-4">
                          <input
                            type="checkbox"
                            checked={gitSettings.autoGenerateCommitMessage}
                            onChange={(e) => updateGitSettings({ autoGenerateCommitMessage: e.target.checked })}
                            className="mt-1 h-4 w-4 rounded border-[var(--vibe-border-strong)] bg-transparent text-amber-500 focus:ring-amber-500"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="text-[12px] font-medium text-[var(--vibe-text-primary)]">自动生成提交说明</div>
                            <p className="mt-1 text-[11px] leading-5 text-[var(--vibe-text-dim)]">
                              启用后，Git 面板和任务完成后的自动提交都会根据当前任务、最新助手总结和文件变更生成提交说明。
                            </p>
                          </div>
                        </label>

                        <label className="flex items-start gap-3 rounded-xl border border-[var(--vibe-border)] bg-[var(--vibe-surface)] px-4 py-4">
                          <input
                            type="checkbox"
                            checked={gitSettings.useCustomCommitPrompt}
                            onChange={(e) => updateGitSettings({ useCustomCommitPrompt: e.target.checked })}
                            disabled={!gitSettings.autoGenerateCommitMessage}
                            className="mt-1 h-4 w-4 rounded border-[var(--vibe-border-strong)] bg-transparent text-amber-500 focus:ring-amber-500 disabled:opacity-50"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="text-[12px] font-medium text-[var(--vibe-text-primary)]">使用自定义提示</div>
                            <p className="mt-1 text-[11px] leading-5 text-[var(--vibe-text-dim)]">
                              支持模板变量：{"{summary}"}、{"{taskTitle}"}、{"{taskPrompt}"}、{"{shortStat}"}、{"{changedFiles}"}、{"{changedFilesList}"}、{"{changedFileCount}"}、{"{currentBranch}"}、{"{targetBranch}"}、{"{commitType}"}、{"{defaultCommit}"}。
                            </p>
                          </div>
                        </label>

                        {gitSettings.useCustomCommitPrompt && gitSettings.autoGenerateCommitMessage && (
                          <textarea
                            value={gitSettings.customCommitPrompt}
                            onChange={(e) => updateGitSettings({ customCommitPrompt: e.target.value })}
                            placeholder="输入提交说明自定义提示..."
                            className="min-h-[108px] w-full rounded-xl border border-[var(--vibe-border-strong)] bg-[var(--vibe-surface)] px-4 py-3 text-[12px] leading-6 text-[var(--vibe-text-primary)] outline-none transition-colors focus:border-amber-500"
                          />
                        )}
                      </div>
                    </div>

                    <div className="rounded-2xl border border-[var(--vibe-border)] bg-[var(--vibe-surface-elevated)] shadow-[0_1px_2px_rgba(0,0,0,0.25)]">
                      <div className="border-b border-[var(--vibe-border)] px-5 py-4">
                        <h3 className="text-[14px] font-medium text-[var(--vibe-text-primary)]">拉取请求</h3>
                        <p className="mt-1 text-[12px] leading-5 text-[var(--vibe-text-dim)]">
                          配置 Git 面板中的 PR 标题和描述自动生成模板。
                        </p>
                      </div>
                      <div className="space-y-4 px-5 py-5">
                        <label className="flex items-start gap-3 rounded-xl border border-[var(--vibe-border)] bg-[var(--vibe-surface)] px-4 py-4">
                          <input
                            type="checkbox"
                            checked={gitSettings.autoGeneratePrDescription}
                            onChange={(e) => updateGitSettings({ autoGeneratePrDescription: e.target.checked })}
                            className="mt-1 h-4 w-4 rounded border-[var(--vibe-border-strong)] bg-transparent text-amber-500 focus:ring-amber-500"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="text-[12px] font-medium text-[var(--vibe-text-primary)]">默认自动生成 PR 描述</div>
                            <p className="mt-1 text-[11px] leading-5 text-[var(--vibe-text-dim)]">
                              启用后，Git 面板会自动生成 PR 标题和描述，便于直接复制使用。
                            </p>
                          </div>
                        </label>

                        <label className="flex items-start gap-3 rounded-xl border border-[var(--vibe-border)] bg-[var(--vibe-surface)] px-4 py-4">
                          <input
                            type="checkbox"
                            checked={gitSettings.useCustomPrPrompt}
                            onChange={(e) => updateGitSettings({ useCustomPrPrompt: e.target.checked })}
                            disabled={!gitSettings.autoGeneratePrDescription}
                            className="mt-1 h-4 w-4 rounded border-[var(--vibe-border-strong)] bg-transparent text-amber-500 focus:ring-amber-500 disabled:opacity-50"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="text-[12px] font-medium text-[var(--vibe-text-primary)]">使用自定义提示</div>
                            <p className="mt-1 text-[11px] leading-5 text-[var(--vibe-text-dim)]">
                              支持模板变量：{"{summary}"}、{"{taskTitle}"}、{"{taskPrompt}"}、{"{shortStat}"}、{"{changedFiles}"}、{"{changedFilesList}"}、{"{changedFileCount}"}、{"{currentBranch}"}、{"{targetBranch}"}、{"{prTitle}"}。
                            </p>
                          </div>
                        </label>

                        {gitSettings.useCustomPrPrompt && gitSettings.autoGeneratePrDescription && (
                          <textarea
                            value={gitSettings.customPrPrompt}
                            onChange={(e) => updateGitSettings({ customPrPrompt: e.target.value })}
                            placeholder="输入 PR 描述自定义提示..."
                            className="min-h-[108px] w-full rounded-xl border border-[var(--vibe-border-strong)] bg-[var(--vibe-surface)] px-4 py-3 text-[12px] leading-6 text-[var(--vibe-text-primary)] outline-none transition-colors focus:border-amber-500"
                          />
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
      {deleteConfirm && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50 backdrop-blur-sm">
          <div className="w-80 rounded-xl border border-[var(--vibe-border-strong)] bg-[var(--vibe-surface-elevated)] p-5 shadow-2xl" onMouseDown={(e) => e.stopPropagation()}>
            <p className="mb-4 text-sm text-[var(--vibe-text-primary)]">
              {deleteConfirm.type === "project"
                ? `确认删除项目「${deleteConfirm.project.name}」及其所有任务？（仅从工具中移除，不会删除实际文件）`
                : "确认删除该任务？"}
            </p>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => {
                  if (!deleteSubmitting) {
                    setDeleteConfirm(null)
                  }
                }}
                disabled={deleteSubmitting}
                className="rounded-lg bg-[var(--vibe-surface-soft)] px-3 py-1.5 text-xs text-[var(--vibe-text-secondary)] hover:bg-[var(--vibe-border)] hover:text-[var(--vibe-text-primary)]"
              >
                取消
              </button>
              <button
                onClick={confirmDelete}
                disabled={deleteSubmitting}
                className="inline-flex items-center gap-2 rounded bg-red-600 px-3 py-1.5 text-xs text-white hover:bg-red-500 disabled:cursor-not-allowed disabled:opacity-70"
              >
                {deleteSubmitting && <Loader2 size={12} className="animate-spin" />}
                {deleteSubmitting ? "删除中..." : "确认删除"}
              </button>
            </div>
          </div>
        </div>
      )}
      {taskInitConfirm && (
        <div className="fixed inset-0 z-[110] flex items-center justify-center bg-black/55 backdrop-blur-sm">
          <div className="w-[420px] rounded-xl border border-[var(--vibe-border-strong)] bg-[var(--vibe-surface-elevated)] p-5 shadow-2xl" onMouseDown={(e) => e.stopPropagation()}>
            <p className="mb-2 text-sm font-medium text-[var(--vibe-text-primary)]">当前仓库还没有任何提交</p>
            <p className="mb-4 text-sm leading-6 text-[var(--vibe-text-muted)]">
              当前仓库还没有任何提交，无法创建任务工作树。请先提交一次初始版本后再试。
            </p>
            <p className="mb-5 text-xs leading-5 text-[var(--vibe-text-dim)]">
              点击确认自动进行一次初始化提交，点击取消后由你自己手动提交。
            </p>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setTaskInitConfirm(null)}
                className="rounded-lg bg-[var(--vibe-surface-soft)] px-3 py-1.5 text-xs text-[var(--vibe-text-secondary)] hover:bg-[var(--vibe-border)] hover:text-[var(--vibe-text-primary)]"
              >
                取消
              </button>
              <button
                onClick={() => {
                  const pending = taskInitConfirm
                  setTaskInitConfirm(null)
                  void handleSaveTask(pending.task, pending.data, pending.runNow, false)
                }}
                className="rounded bg-amber-600 px-3 py-1.5 text-xs text-white hover:bg-amber-500"
              >
                确认
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
