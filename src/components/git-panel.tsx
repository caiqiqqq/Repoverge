"use client"

import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react"
import {
  Check,
  ChevronsUpDown,
  ChevronDown,
  ChevronRight,
  Clipboard,
  ClipboardCheck,
  FileCode2,
  FileEdit,
  FileMinus,
  FilePlus,
  Folder,
  GitBranch,
  GitCommit,
  Loader2,
  RefreshCw,
  RotateCcw,
  Search,
  Undo2,
  X,
} from "lucide-react"
import { toast } from "sonner"
import type { AgentType, ChatContextReference, TaskStatus } from "@/types"
import {
  BackendError,
  getGitDiff,
  getGitStatus,
  getGitSuggestions,
  runGitAction,
  sendChatMessage,
  updateTask,
} from "@/lib/backend/client"
import { getCodeLanguageFromPath } from "@/lib/code-highlighting"
import { DiffViewMode, GitDiffView, loadGitDiffViewMode, saveGitDiffViewMode } from "@/components/git-diff-view"
import { notifyTaskCompleted } from "@/lib/system-notification"
import { cn } from "@/lib/utils"

interface GitFile {
  status: string
  path: string
  addedLines: number
  removedLines: number
}

interface GitCommitInfo {
  hash: string
  message: string
}

interface GitBranchInfo {
  name: string
  upstream: string
  isCurrent: boolean
  lastCommitUnix: number
  scope: "local" | "remote"
}

interface GitStatus {
  currentBranch: string
  baseBranch: string
  mergeInProgress: boolean
  shortStat: string
  committedFiles: GitFile[]
  workingFiles: GitFile[]
  stagedFiles: GitFile[]
  commits: GitCommitInfo[]
  recentBranches: GitBranchInfo[]
  localBranches: GitBranchInfo[]
  remoteBranches: GitBranchInfo[]
}

interface GitSuggestions {
  commitMessage: string
  prTitle: string
  prBody: string
}

interface GitFileTreeDirectoryNode {
  type: "directory"
  name: string
  path: string
  addedLines: number
  removedLines: number
  children: GitFileTreeNode[]
}

interface GitFileTreeLeafNode {
  type: "file"
  name: string
  path: string
  addedLines: number
  removedLines: number
  file: GitFile
}

type GitFileTreeNode = GitFileTreeDirectoryNode | GitFileTreeLeafNode

const gitStatusCache = new Map<string, GitStatus>()
const gitDiffCache = new Map<string, string>()
const gitSuggestionsCache = new Map<string, GitSuggestions>()
const GIT_VISIBLE_REFRESH_DEBOUNCE_MS = 150
const GIT_VISIBLE_REFRESH_THROTTLE_MS = 15_000

interface MergeConflictState {
  conflicts: string[]
  worktreePath: string
  currentBranch: string
  targetBranch: string
  operation: "merge-to-target" | "sync-from-target"
}

type ActiveSection = "committed" | "working" | "staged" | "commits"

type SelectedEntry =
  | { type: "file"; path: string; section: Exclude<ActiveSection, "commits"> }
  | { type: "commit"; hash: string; message: string }

function normalizeGitCacheBranch(branch?: string | null) {
  const normalized = branch?.trim()
  return normalized ? normalized : "<default>"
}

function buildGitStatusCacheKey(directory: string, branch?: string | null) {
  return `${directory}::${normalizeGitCacheBranch(branch)}`
}

function buildGitSuggestionsCacheKey(directory: string, taskId: string, branch?: string | null) {
  return `${directory}::${taskId}::${normalizeGitCacheBranch(branch)}`
}

function buildGitDiffCacheKey(directory: string, entry: SelectedEntry, branch?: string | null) {
  const params = new URLSearchParams({
    action: "diff",
    directory,
  })

  if (entry.type === "file") {
    params.set("section", entry.section)
    params.set("file", entry.path)
  } else {
    params.set("section", "commit")
    params.set("ref", entry.hash)
  }

  const normalizedBranch = branch?.trim()
  if (normalizedBranch) {
    params.set("targetBranch", normalizedBranch)
  }

  return params.toString()
}

function findCachedGitStatus(directory: string, branches: Array<string | null | undefined>) {
  for (const branch of branches) {
    const cached = gitStatusCache.get(buildGitStatusCacheKey(directory, branch))
    if (cached) return cached
  }

  for (const [key, value] of gitStatusCache.entries()) {
    if (key.startsWith(`${directory}::`)) return value
  }

  return null
}

function findCachedGitSuggestions(directory: string, taskId: string, branches: Array<string | null | undefined>) {
  for (const branch of branches) {
    const cached = gitSuggestionsCache.get(buildGitSuggestionsCacheKey(directory, taskId, branch))
    if (cached) return cached
  }

  for (const [key, value] of gitSuggestionsCache.entries()) {
    if (key.startsWith(`${directory}::${taskId}::`)) return value
  }

  return null
}

function clearCachedGitEntries(directory: string, taskId: string) {
  for (const key of gitStatusCache.keys()) {
    if (key.startsWith(`${directory}::`)) {
      gitStatusCache.delete(key)
    }
  }

  const encodedDirectory = encodeURIComponent(directory)
  for (const key of gitDiffCache.keys()) {
    if (key.includes(`directory=${encodedDirectory}`)) {
      gitDiffCache.delete(key)
    }
  }

  for (const key of gitSuggestionsCache.keys()) {
    if (key.startsWith(`${directory}::${taskId}::`)) {
      gitSuggestionsCache.delete(key)
    }
  }
}

function fileStatusIcon(status: string) {
  if (status === "A") return <FilePlus size={12} className="text-emerald-400 shrink-0" />
  if (status === "D") return <FileMinus size={12} className="text-red-400 shrink-0" />
  if (status === "R") return <FileEdit size={12} className="text-amber-400 shrink-0" />
  return <FileCode2 size={12} className="text-sky-400 shrink-0" />
}

function GitChangeStats({ addedLines, removedLines }: { addedLines: number; removedLines: number }) {
  if (addedLines === 0 && removedLines === 0) return null

  return (
    <div className="flex shrink-0 items-center gap-2 font-mono text-[10px]">
      <span className={cn(addedLines > 0 ? "text-emerald-400" : "text-[var(--vibe-text-ghost)]")}>+{addedLines}</span>
      <span className={cn(removedLines > 0 ? "text-red-400" : "text-[var(--vibe-text-ghost)]")}>-{removedLines}</span>
    </div>
  )
}

function sortGitTreeNodes(nodes: GitFileTreeNode[]) {
  nodes.sort((left, right) => {
    if (left.type !== right.type) {
      return left.type === "directory" ? -1 : 1
    }
    return left.name.localeCompare(right.name, "zh-CN")
  })

  nodes.forEach((node) => {
    if (node.type === "directory") {
      sortGitTreeNodes(node.children)
    }
  })
}

function compressGitTreeNodes(nodes: GitFileTreeNode[]): GitFileTreeNode[] {
  return nodes.map((node) => {
    if (node.type === "file") {
      return node
    }

    const compressedChildren = compressGitTreeNodes(node.children)
    const compressedNode: GitFileTreeDirectoryNode = {
      ...node,
      children: compressedChildren,
    }

    let currentNode = compressedNode
    while (currentNode.children.length === 1 && currentNode.children[0]?.type === "directory") {
      const childNode = currentNode.children[0]
      currentNode = {
        type: "directory",
        name: `${currentNode.name}/${childNode.name}`,
        path: childNode.path,
        addedLines: childNode.addedLines,
        removedLines: childNode.removedLines,
        children: childNode.children,
      }
    }

    return currentNode
  })
}

function buildGitFileTree(files: GitFile[]) {
  const root: GitFileTreeDirectoryNode = {
    type: "directory",
    name: "",
    path: "",
    addedLines: 0,
    removedLines: 0,
    children: [],
  }

  const directoryMap = new Map<string, GitFileTreeDirectoryNode>([["", root]])

  files.forEach((file) => {
    const segments = file.path.split("/").filter(Boolean)
    if (segments.length === 0) return

    let parentPath = ""
    let parentNode = root

    segments.slice(0, -1).forEach((segment) => {
      const currentPath = parentPath ? `${parentPath}/${segment}` : segment
      let directoryNode = directoryMap.get(currentPath)
      if (!directoryNode) {
        directoryNode = {
          type: "directory",
          name: segment,
          path: currentPath,
          addedLines: 0,
          removedLines: 0,
          children: [],
        }
        parentNode.children.push(directoryNode)
        directoryMap.set(currentPath, directoryNode)
      }
      parentNode = directoryNode
      parentPath = currentPath
    })

    parentNode.children.push({
      type: "file",
      name: segments[segments.length - 1],
      path: file.path,
      addedLines: file.addedLines,
      removedLines: file.removedLines,
      file,
    })
  })

  sortGitTreeNodes(root.children)
  const annotateCounts = (nodes: GitFileTreeNode[]) => {
    nodes.forEach((node) => {
      if (node.type === "directory") {
        annotateCounts(node.children)
        node.addedLines = node.children.reduce((sum, child) => sum + child.addedLines, 0)
        node.removedLines = node.children.reduce((sum, child) => sum + child.removedLines, 0)
      }
    })
  }

  annotateCounts(root.children)
  return compressGitTreeNodes(root.children)
}

interface Props {
  taskId: string
  taskTitle?: string
  directory: string
  isVisible?: boolean
  taskStatus?: TaskStatus
  targetBranch?: string | null
  worktreeBranch?: string
  agentType: AgentType
  model?: string | null
  permissionMode?: string | null
  usePlan?: boolean
  onTargetBranchChange?: (branch: string) => void
  onTaskStatusChange?: (status: TaskStatus) => void
  onOpenEditor?: (directory?: string) => void
  onOpenChat?: () => void
  onAskChatContext?: (context: ChatContextReference) => void
}

function buildAiConflictResolutionPrompt(conflict: MergeConflictState) {
  const conflictList = conflict.conflicts.length > 0
    ? conflict.conflicts.map((file) => `- ${file}`).join("\n")
    : "- 请先通过 git status / git diff --name-only --diff-filter=U 检查冲突文件"

  return [
    "当前仓库正处于 Git merge 冲突处理中，请直接在当前工作目录解决冲突并完成合并。",
    "",
    `当前分支: ${conflict.currentBranch}`,
    `目标分支: ${conflict.targetBranch}`,
    `操作方向: ${conflict.operation === "sync-from-target" ? "同步目标分支到当前工作树" : "合并当前分支到目标分支"}`,
    "",
    "冲突文件：",
    conflictList,
    "",
    "要求：",
    "1. 分析并解决所有冲突标记，保留两边必要改动。",
    "2. 修改冲突文件后，确认工作区不再存在未解决冲突。",
    "3. 执行必要的最小验证，避免明显语法或构建错误。",
    "4. 使用 git add 标记已解决文件，如需要请完成 merge commit，结束这次合并。",
    "5. 最后用简洁中文总结解决了哪些冲突、是否还有风险。",
  ].join("\n")
}

function GitFileTreeRow({
  node,
  activeSection,
  selectedEntry,
  onSelectFile,
  collapsedPaths,
  onToggleDirectory,
  depth = 0,
}: {
  node: GitFileTreeNode
  activeSection: Exclude<ActiveSection, "commits">
  selectedEntry: SelectedEntry | null
  onSelectFile: (path: string, section: Exclude<ActiveSection, "commits">) => void
  collapsedPaths: Set<string>
  onToggleDirectory: (path: string) => void
  depth?: number
}) {
  if (node.type === "directory") {
    const isCollapsed = collapsedPaths.has(`${activeSection}:${node.path}`)
    return (
      <div>
        <button
          type="button"
          onClick={() => onToggleDirectory(node.path)}
          className="flex w-full items-center gap-2 rounded-lg px-2 py-1 text-[11px] text-[var(--vibe-text-muted)] transition-colors hover:bg-[var(--vibe-surface)]"
          style={{ paddingLeft: `${8 + depth * 16}px` }}
        >
          {isCollapsed ? (
            <ChevronRight size={12} className="shrink-0 text-[var(--vibe-text-ghost)]" />
          ) : (
            <ChevronDown size={12} className="shrink-0 text-[var(--vibe-text-ghost)]" />
          )}
          <Folder size={12} className="shrink-0 text-[var(--vibe-text-ghost)]" />
          <span className="min-w-0 flex-1 truncate text-left">{node.name}</span>
        </button>
        {!isCollapsed && (
          <div>
            {node.children.map((childNode) => (
              <GitFileTreeRow
                key={childNode.path}
                node={childNode}
                activeSection={activeSection}
                selectedEntry={selectedEntry}
                onSelectFile={onSelectFile}
                collapsedPaths={collapsedPaths}
                onToggleDirectory={onToggleDirectory}
                depth={depth + 1}
              />
            ))}
          </div>
        )}
      </div>
    )
  }

  const isSelected =
    selectedEntry?.type === "file" &&
    selectedEntry.path === node.file.path &&
    selectedEntry.section === activeSection

  return (
    <button
      type="button"
      onClick={() => onSelectFile(node.file.path, activeSection)}
      className={cn(
        "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors",
        isSelected
          ? "bg-[var(--vibe-surface-soft)] text-[var(--vibe-text-primary)]"
          : "text-[var(--vibe-text-muted)] hover:bg-[var(--vibe-surface)]"
      )}
      style={{ paddingLeft: `${8 + depth * 16}px` }}
    >
      {fileStatusIcon(node.file.status)}
      <div className="min-w-0 flex-1">
        <p className="truncate text-[11px]">{node.name}</p>
      </div>
      <GitChangeStats addedLines={node.file.addedLines} removedLines={node.file.removedLines} />
    </button>
  )
}

function areGitPanelPropsEqual(prev: Props, next: Props) {
  return prev.taskId === next.taskId
    && prev.taskTitle === next.taskTitle
    && prev.directory === next.directory
    && prev.isVisible === next.isVisible
    && prev.taskStatus === next.taskStatus
    && prev.targetBranch === next.targetBranch
    && prev.worktreeBranch === next.worktreeBranch
    && prev.agentType === next.agentType
    && prev.model === next.model
    && prev.permissionMode === next.permissionMode
    && prev.usePlan === next.usePlan
}

function GitPanelComponent({
  taskId,
  taskTitle,
  directory,
  isVisible = false,
  taskStatus,
  targetBranch,
  worktreeBranch,
  agentType,
  model,
  permissionMode,
  usePlan,
  onTargetBranchChange,
  onTaskStatusChange,
  onOpenEditor,
  onOpenChat,
  onAskChatContext,
}: Props) {
  const branchMenuRef = useRef<HTMLDivElement>(null)
  const lastSuggestedCommitRef = useRef("")
  const lastSuggestedPrTitleRef = useRef("")
  const lastSuggestedPrBodyRef = useRef("")
  const commitMessageEditedRef = useRef(false)
  const statusCacheRef = useRef(gitStatusCache)
  const diffCacheRef = useRef(gitDiffCache)
  const suggestionsCacheRef = useRef(gitSuggestionsCache)
  const statusRequestIdRef = useRef(0)
  const diffRequestIdRef = useRef(0)
  const [status, setStatus] = useState<GitStatus | null>(() => findCachedGitStatus(directory, [targetBranch, worktreeBranch]))
  const [loading, setLoading] = useState(() => findCachedGitStatus(directory, [targetBranch, worktreeBranch]) === null)
  const [activeSection, setActiveSection] = useState<ActiveSection>("committed")
  const [selectedEntry, setSelectedEntry] = useState<SelectedEntry | null>(null)
  const [diff, setDiff] = useState("")
  const [diffLoading, setDiffLoading] = useState(false)
  const [commitMessage, setCommitMessage] = useState("")
  const [actionLoading, setActionLoading] = useState<string | null>(null)
  const [branchMenuOpen, setBranchMenuOpen] = useState(false)
  const [branchQuery, setBranchQuery] = useState("")
  const [selectedTargetBranch, setSelectedTargetBranch] = useState(targetBranch ?? "")
  const [suggestions, setSuggestions] = useState<GitSuggestions | null>(() => findCachedGitSuggestions(directory, taskId, [targetBranch, worktreeBranch]))
  const [suggestionsLoading, setSuggestionsLoading] = useState(false)
  const [editablePrTitle, setEditablePrTitle] = useState("")
  const [editablePrBody, setEditablePrBody] = useState("")
  const [copiedField, setCopiedField] = useState<"title" | "body" | null>(null)
  const [mergeDialogOpen, setMergeDialogOpen] = useState(false)
  const [mergeConflictState, setMergeConflictState] = useState<MergeConflictState | null>(null)
  const [manualMergeDialogOpen, setManualMergeDialogOpen] = useState(false)
  const [diffViewMode, setDiffViewMode] = useState<DiffViewMode>("unified")
  const [collapsedDirectories, setCollapsedDirectories] = useState<Set<string>>(new Set())
  const deferredBranchQuery = useDeferredValue(branchQuery)
  const wasVisibleRef = useRef(false)
  const visibleRefreshTimerRef = useRef<number | null>(null)
  const lastVisibleRefreshAtRef = useRef(0)

  const resetSelection = useCallback(() => {
    setSelectedEntry(null)
    setDiff("")
  }, [])

  const clearGitCaches = useCallback(() => {
    clearCachedGitEntries(directory, taskId)
  }, [directory, taskId])

  useEffect(() => {
    setSelectedTargetBranch(targetBranch ?? "")
  }, [targetBranch])

  useEffect(() => {
    setDiffViewMode(loadGitDiffViewMode())
  }, [])

  useEffect(() => {
    setCommitMessage("")
    commitMessageEditedRef.current = false
    lastSuggestedCommitRef.current = ""
    setEditablePrTitle("")
    setEditablePrBody("")
    lastSuggestedPrTitleRef.current = ""
    lastSuggestedPrBodyRef.current = ""
    const cachedSuggestions = findCachedGitSuggestions(directory, taskId, [targetBranch, worktreeBranch])
    setSuggestions(cachedSuggestions)
    if (cachedSuggestions?.commitMessage) {
      lastSuggestedCommitRef.current = cachedSuggestions.commitMessage
      setCommitMessage(cachedSuggestions.commitMessage)
    }
    if (cachedSuggestions?.prTitle) {
      lastSuggestedPrTitleRef.current = cachedSuggestions.prTitle
      setEditablePrTitle(cachedSuggestions.prTitle)
    }
    if (cachedSuggestions?.prBody) {
      lastSuggestedPrBodyRef.current = cachedSuggestions.prBody
      setEditablePrBody(cachedSuggestions.prBody)
    }
  }, [directory, targetBranch, taskId, worktreeBranch])

  useEffect(() => {
    const cachedStatus = findCachedGitStatus(directory, [targetBranch, worktreeBranch])
    setStatus(cachedStatus)
    setLoading(cachedStatus === null)
    setDiff("")
    setSelectedEntry(null)
    setSelectedTargetBranch(targetBranch ?? cachedStatus?.baseBranch ?? worktreeBranch ?? cachedStatus?.currentBranch ?? "")
  }, [directory, targetBranch, worktreeBranch])

  const resolveTargetBranch = useCallback((branchOverride?: string | null) => {
    const explicitBranch = branchOverride?.trim()
    if (explicitBranch) return explicitBranch

    const selectedBranch = selectedTargetBranch.trim()
    if (selectedBranch) return selectedBranch

    const taskBranch = targetBranch?.trim()
    if (taskBranch) return taskBranch

    const statusBranch = status?.baseBranch?.trim()
    if (statusBranch) return statusBranch

    const branchFromWorktree = worktreeBranch?.trim()
    if (branchFromWorktree) return branchFromWorktree

    return ""
  }, [selectedTargetBranch, status?.baseBranch, targetBranch, worktreeBranch])

  const fetchGitSuggestions = useCallback(async (options?: { force?: boolean }) => {
    if (!taskId || !directory) return

    const resolvedTargetBranch = resolveTargetBranch()
    const cacheKey = buildGitSuggestionsCacheKey(directory, taskId, resolvedTargetBranch)

    if (!options?.force) {
      const cached = suggestionsCacheRef.current.get(cacheKey)
      if (cached) {
        setSuggestions(cached)
        const nextCommitMessage = cached.commitMessage ?? ""
        const nextPrTitle = cached.prTitle ?? ""
        const nextPrBody = cached.prBody ?? ""
        setCommitMessage((prev) => {
          if (!commitMessageEditedRef.current || !prev.trim() || prev === lastSuggestedCommitRef.current) {
            lastSuggestedCommitRef.current = nextCommitMessage
            commitMessageEditedRef.current = false
            return nextCommitMessage
          }
          return prev
        })
        setEditablePrTitle((prev) => {
          if (!prev.trim() || prev === lastSuggestedPrTitleRef.current) {
            lastSuggestedPrTitleRef.current = nextPrTitle
            return nextPrTitle
          }
          return prev
        })
        setEditablePrBody((prev) => {
          if (!prev.trim() || prev === lastSuggestedPrBodyRef.current) {
            lastSuggestedPrBodyRef.current = nextPrBody
            return nextPrBody
          }
          return prev
        })
        setSuggestionsLoading(false)
        return cached
      }
    }

    setSuggestionsLoading(true)
    try {
      const nextSuggestions = await getGitSuggestions({
        directory,
        taskId,
        targetBranch: resolvedTargetBranch || null,
      })
      suggestionsCacheRef.current.set(cacheKey, nextSuggestions)
      setSuggestions(nextSuggestions)
      const nextCommitMessage = nextSuggestions.commitMessage ?? ""
      const nextPrTitle = nextSuggestions.prTitle ?? ""
      const nextPrBody = nextSuggestions.prBody ?? ""

      setCommitMessage((prev) => {
        if (!nextCommitMessage) {
          if (!commitMessageEditedRef.current || !prev.trim() || prev === lastSuggestedCommitRef.current) {
            lastSuggestedCommitRef.current = ""
            commitMessageEditedRef.current = false
            return ""
          }
          return prev
        }

        if (!commitMessageEditedRef.current || !prev.trim() || prev === lastSuggestedCommitRef.current) {
          lastSuggestedCommitRef.current = nextCommitMessage
          commitMessageEditedRef.current = false
          return nextCommitMessage
        }
        return prev
      })
      setEditablePrTitle((prev) => {
        if (!nextPrTitle) {
          if (!prev.trim() || prev === lastSuggestedPrTitleRef.current) {
            lastSuggestedPrTitleRef.current = ""
            return ""
          }
          return prev
        }

        if (!prev.trim() || prev === lastSuggestedPrTitleRef.current) {
          lastSuggestedPrTitleRef.current = nextPrTitle
          return nextPrTitle
        }
        return prev
      })
      setEditablePrBody((prev) => {
        if (!nextPrBody) {
          if (!prev.trim() || prev === lastSuggestedPrBodyRef.current) {
            lastSuggestedPrBodyRef.current = ""
            return ""
          }
          return prev
        }

        if (!prev.trim() || prev === lastSuggestedPrBodyRef.current) {
          lastSuggestedPrBodyRef.current = nextPrBody
          return nextPrBody
        }
        return prev
      })
    } catch {
      // Ignore suggestion fetch failures.
    } finally {
      setSuggestionsLoading(false)
    }
  }, [directory, resolveTargetBranch, taskId])

  const fetchStatus = useCallback(async (branchOverride?: string | null, options?: { force?: boolean; silent?: boolean }) => {
    if (!directory) {
      setStatus(null)
      setLoading(false)
      return null
    }

    const resolvedTargetBranch = resolveTargetBranch(branchOverride)
    const cacheKey = buildGitStatusCacheKey(directory, resolvedTargetBranch)

    if (!options?.force) {
      const cached = statusCacheRef.current.get(cacheKey)
      if (cached) {
        setStatus(cached)
        setLoading(false)
        setSelectedTargetBranch((prev) => prev || targetBranch || cached.baseBranch || worktreeBranch || cached.currentBranch)
        return cached
      }
    }

    if (!status) {
      setLoading(true)
    }
    const requestId = ++statusRequestIdRef.current
    try {
      const nextStatus = await getGitStatus({
        directory,
        taskId,
        targetBranch: resolvedTargetBranch || null,
      }) as GitStatus
      statusCacheRef.current.set(cacheKey, nextStatus)
      if (requestId !== statusRequestIdRef.current) return nextStatus
      setStatus(nextStatus)
      setSelectedTargetBranch((prev) => prev || targetBranch || nextStatus.baseBranch || worktreeBranch || nextStatus.currentBranch)
      return nextStatus
    } catch (error) {
      if (!options?.silent) {
        toast.error(error instanceof Error ? error.message : "无法读取 Git 状态")
      }
      return null
    } finally {
      if (requestId === statusRequestIdRef.current) {
        setLoading(false)
      }
    }
  }, [directory, resolveTargetBranch, targetBranch, taskId, worktreeBranch])

  useEffect(() => {
    void fetchStatus(null, { silent: true })
  }, [directory, taskId, targetBranch, worktreeBranch])

  useEffect(() => {
    void fetchGitSuggestions()
  }, [directory, targetBranch, taskId, worktreeBranch])

  useEffect(() => {
    if (taskStatus !== "reviewing") return
    void fetchGitSuggestions()
  }, [directory, targetBranch, taskId, taskStatus, worktreeBranch])

  useEffect(() => {
    setBranchMenuOpen(false)
    setBranchQuery("")
  }, [directory])

  useEffect(() => {
    if (!branchMenuOpen) return

    const handleClickOutside = (event: MouseEvent) => {
      if (!branchMenuRef.current?.contains(event.target as Node)) {
        setBranchMenuOpen(false)
      }
    }

    document.addEventListener("mousedown", handleClickOutside)
    return () => document.removeEventListener("mousedown", handleClickOutside)
  }, [branchMenuOpen])

  const fetchDiff = useCallback(async (entry: SelectedEntry, options?: { force?: boolean; silent?: boolean }) => {
    if (!directory) return

    setDiffLoading(true)
    const requestId = ++diffRequestIdRef.current

    try {
      const resolvedTargetBranch = resolveTargetBranch()
      const cacheKey = buildGitDiffCacheKey(directory, entry, resolvedTargetBranch)
      if (!options?.force) {
        const cached = diffCacheRef.current.get(cacheKey)
        if (cached !== undefined) {
          setDiff(cached)
          return
        }
      }

      const data = await getGitDiff({
        directory,
        section: entry.type === "file" ? entry.section : "commit",
        file: entry.type === "file" ? entry.path : null,
        ref: entry.type === "commit" ? entry.hash : null,
        targetBranch: resolvedTargetBranch || null,
      })
      const nextDiff = data.diff ?? ""
      diffCacheRef.current.set(cacheKey, nextDiff)
      if (requestId !== diffRequestIdRef.current) return
      setDiff(nextDiff)
    } catch (error) {
      if (!options?.silent) {
        toast.error(error instanceof Error ? error.message : "无法加载 diff")
      }
    } finally {
      if (requestId === diffRequestIdRef.current) {
        setDiffLoading(false)
      }
    }
  }, [directory, resolveTargetBranch])

  useEffect(() => {
    if (!isVisible) {
      if (visibleRefreshTimerRef.current !== null) {
        window.clearTimeout(visibleRefreshTimerRef.current)
        visibleRefreshTimerRef.current = null
      }
      wasVisibleRef.current = false
      return
    }

    if (wasVisibleRef.current) return
    wasVisibleRef.current = true

    const resolvedTargetBranch = resolveTargetBranch()
    const cachedStatus = findCachedGitStatus(directory, [resolvedTargetBranch, targetBranch, worktreeBranch])
    const cachedSuggestions = findCachedGitSuggestions(directory, taskId, [resolvedTargetBranch, targetBranch, worktreeBranch])
    const diffCacheKey = selectedEntry ? buildGitDiffCacheKey(directory, selectedEntry, resolvedTargetBranch) : null
    const cachedDiff = diffCacheKey ? diffCacheRef.current.get(diffCacheKey) : undefined

    if (!cachedStatus && !status) {
      void fetchStatus(null, { silent: true })
    }
    if (!cachedSuggestions && !suggestions) {
      void fetchGitSuggestions()
    }
    if (selectedEntry && cachedDiff === undefined && !diff) {
      void fetchDiff(selectedEntry, { silent: true })
    }

    const now = Date.now()
    if (now - lastVisibleRefreshAtRef.current < GIT_VISIBLE_REFRESH_THROTTLE_MS) {
      return
    }
    lastVisibleRefreshAtRef.current = now

    visibleRefreshTimerRef.current = window.setTimeout(() => {
      visibleRefreshTimerRef.current = null
      void fetchStatus(null, { force: true, silent: true })
      void fetchGitSuggestions({ force: true })
      if (selectedEntry) {
        void fetchDiff(selectedEntry, { force: true, silent: true })
      }
    }, GIT_VISIBLE_REFRESH_DEBOUNCE_MS)
  }, [
    diff,
    directory,
    fetchDiff,
    fetchGitSuggestions,
    fetchStatus,
    isVisible,
    resolveTargetBranch,
    selectedEntry,
    status,
    suggestions,
    targetBranch,
    taskId,
    worktreeBranch,
  ])

  const handleSelectFile = useCallback((path: string, section: Exclude<ActiveSection, "commits">) => {
    const entry: SelectedEntry = { type: "file", path, section }
    setSelectedEntry(entry)
    fetchDiff(entry)
  }, [fetchDiff])

  const handleSelectCommit = useCallback((commit: GitCommitInfo) => {
    const entry: SelectedEntry = { type: "commit", hash: commit.hash, message: commit.message }
    setSelectedEntry(entry)
    fetchDiff(entry)
  }, [fetchDiff])

  const runAction = useCallback(async (action: string, options?: { file?: string; message?: string; branch?: string }) => {
    if (!directory) return

    setActionLoading(action)
    try {
      const data = await runGitAction({
        directory,
        action,
        taskId,
        file: options?.file,
        message: options?.message,
        branch: options?.branch,
      })

      clearGitCaches()
      if (data && typeof data.currentBranch === "string") {
        setStatus(data as GitStatus)
      } else {
        await fetchStatus(options?.branch ?? null, { force: true })
      }
      resetSelection()
      if (action !== "merge") {
        void fetchGitSuggestions()
      }

      if (action === "commit") {
        setCommitMessage("")
        lastSuggestedCommitRef.current = ""
        setActiveSection("commits")
        toast.success("提交已创建")
      } else if (action === "sync-target") {
        toast.success("已同步目标分支到当前工作树")
      } else if (action === "merge") {
        onTaskStatusChange?.("completed")
        await notifyTaskCompleted(taskTitle ?? "任务已成功合并并标记完成")
      } else if (action === "abort-merge") {
        toast.success("已取消合并")
      } else if (action === "stage" || action === "stage-all") {
        toast.success("已加入暂存区")
      } else if (action === "unstage" || action === "unstage-all") {
        toast.success("已取消暂存")
      } else if (action === "discard") {
        toast.success("工作区改动已丢弃")
      }
      return true
    } catch (error) {
      if (error instanceof BackendError && (action === "merge" || action === "sync-target") && error.code === "merge_conflict") {
        const payload = (error.payload ?? null) as {
          conflicts?: unknown
          worktreePath?: unknown
          currentBranch?: unknown
          targetBranch?: unknown
          operation?: unknown
        } | null

        if (
          typeof payload?.worktreePath === "string" &&
          typeof payload?.currentBranch === "string" &&
          typeof payload?.targetBranch === "string"
        ) {
          setMergeDialogOpen(false)
          setMergeConflictState({
            conflicts: Array.isArray(payload.conflicts)
              ? payload.conflicts.filter((entry: unknown): entry is string => typeof entry === "string" && entry.trim().length > 0)
              : [],
            worktreePath: payload.worktreePath,
            currentBranch: payload.currentBranch,
            targetBranch: payload.targetBranch,
            operation: payload.operation === "sync_from_target" ? "sync-from-target" : "merge-to-target",
          })
          await fetchStatus(options?.branch ?? null, { force: true })
          return false
        }
      }

      toast.error(error instanceof Error ? error.message : "Git 操作失败")
      return false
    } finally {
      setActionLoading(null)
    }
  }, [clearGitCaches, directory, fetchGitSuggestions, fetchStatus, onTaskStatusChange, resetSelection, taskId, taskTitle])

  const startAiConflictResolution = useCallback(async (conflict: MergeConflictState) => {
    setActionLoading("resolve-conflicts-ai")
    try {
      await sendChatMessage({
        taskId,
        message: buildAiConflictResolutionPrompt(conflict),
        agentType,
        model: model ?? "",
        permissionMode: permissionMode ?? "",
        usePlan: usePlan ?? false,
        cwd: conflict.worktreePath,
      })

      setMergeConflictState(null)
      setManualMergeDialogOpen(false)
      onOpenChat?.()
      toast.success("已发送 AI 冲突解决请求")
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "发送 AI 冲突解决请求失败")
    } finally {
      setActionLoading(null)
    }
  }, [agentType, model, onOpenChat, permissionMode, taskId, usePlan])

  const currentFiles = useMemo(() => {
    if (!status) return []
    if (activeSection === "committed") return status.committedFiles
    if (activeSection === "working") return status.workingFiles
    if (activeSection === "staged") return status.stagedFiles
    return []
  }, [activeSection, status])
  const currentFileTree = useMemo(() => buildGitFileTree(currentFiles), [currentFiles])
  const handleToggleDirectory = useCallback((path: string) => {
    setCollapsedDirectories((current) => {
      const next = new Set(current)
      const key = `${activeSection}:${path}`
      if (next.has(key)) {
        next.delete(key)
      } else {
        next.add(key)
      }
      return next
    })
  }, [activeSection])

  const hasStagedFiles = (status?.stagedFiles.length ?? 0) > 0
  const hasWorkingFiles = (status?.workingFiles.length ?? 0) > 0
  const normalizedBranchQuery = deferredBranchQuery.trim().toLowerCase()
  const filterBranches = useCallback((branches: GitBranchInfo[]) => {
    if (!normalizedBranchQuery) return branches
    return branches.filter((branch) =>
      branch.name.toLowerCase().includes(normalizedBranchQuery) ||
      branch.upstream.toLowerCase().includes(normalizedBranchQuery)
    )
  }, [normalizedBranchQuery])
  const recentBranches = useMemo(() => filterBranches(status?.recentBranches ?? []), [filterBranches, status?.recentBranches])
  const localBranches = useMemo(() => filterBranches(status?.localBranches ?? []), [filterBranches, status?.localBranches])
  const remoteBranches = useMemo(
    () => filterBranches((status?.remoteBranches ?? []).slice(0, 12)),
    [filterBranches, status?.remoteBranches]
  )
  const effectiveTargetBranch = selectedTargetBranch || status?.baseBranch || worktreeBranch || status?.currentBranch || ""
  const blockingLoading = loading && !status
  const taskInProgress = taskStatus === "queued" || taskStatus === "running"
  const mergeDisabled =
    actionLoading !== null ||
    taskInProgress ||
    !directory ||
    !effectiveTargetBranch ||
    effectiveTargetBranch === (status?.currentBranch ?? "")
  const syncTargetDisabled = mergeDisabled || !!status?.mergeInProgress
  const activeSectionLabel =
    activeSection === "committed" ? "分支差异" :
    activeSection === "working" ? "工作区" :
    activeSection === "staged" ? "暂存区" :
    "提交日志"

  useEffect(() => {
    if (hasStagedFiles) return
    setCommitMessage((prev) => {
      if (prev.trim() && prev !== lastSuggestedCommitRef.current) {
        return prev
      }
      commitMessageEditedRef.current = false
      lastSuggestedCommitRef.current = ""
      return ""
    })
  }, [hasStagedFiles])

  const persistTargetBranch = useCallback(async (branch: string) => {
    const trimmedBranch = branch.trim()
    if (!trimmedBranch || !taskId) return

    const previousBranch = selectedTargetBranch
    setSelectedTargetBranch(trimmedBranch)
    setBranchMenuOpen(false)
    setBranchQuery("")
    setActionLoading("target-branch")

    try {
      const data = await updateTask(taskId, { target_branch: trimmedBranch })

      onTargetBranchChange?.(data.target_branch ?? trimmedBranch)
      clearGitCaches()
      await fetchStatus(data.target_branch ?? trimmedBranch, { force: true })
      resetSelection()
      void fetchGitSuggestions()
    } catch (error) {
      setSelectedTargetBranch(previousBranch)
      toast.error(error instanceof Error ? error.message : "目标分支更新失败")
    } finally {
      setActionLoading(null)
    }
  }, [clearGitCaches, fetchGitSuggestions, fetchStatus, onTargetBranchChange, resetSelection, selectedTargetBranch, taskId])

  const handleCopySuggestion = useCallback(async (field: "title" | "body", value: string) => {
    if (!value) return
    try {
      await navigator.clipboard.writeText(value)
      setCopiedField(field)
      window.setTimeout(() => setCopiedField((current) => current === field ? null : current), 1800)
    } catch {
      toast.error("复制失败")
    }
  }, [])

  const handleChangeDiffViewMode = useCallback((mode: DiffViewMode) => {
    setDiffViewMode(mode)
    saveGitDiffViewMode(mode)
  }, [])

  const openNativeDiffWindow = useCallback(async () => {
    if (!selectedEntry || !directory) return

    const params = new URLSearchParams({
      directory,
      taskId,
      section: selectedEntry.type === "file" ? selectedEntry.section : "commit",
      view: diffViewMode,
      kind: selectedEntry.type,
    })

    if (selectedEntry.type === "file") {
      params.set("file", selectedEntry.path)
      params.set("title", selectedEntry.path)
    } else {
      params.set("ref", selectedEntry.hash)
      params.set("title", selectedEntry.message)
      params.set("subtitle", selectedEntry.hash)
    }

    const resolvedTargetBranch = resolveTargetBranch()
    if (resolvedTargetBranch) {
      params.set("targetBranch", resolvedTargetBranch)
    }

    if (typeof window === "undefined") return
    const previewUrl = new URL(`/git-diff-preview?${params.toString()}`, window.location.origin).toString()

    if ("__TAURI_INTERNALS__" in window) {
      try {
        const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow")
        const basename = selectedEntry.type === "file"
          ? selectedEntry.path.split("/").at(-1) || "Diff"
          : selectedEntry.hash.slice(0, 8)
        const safeBasename = basename.replace(/[^a-zA-Z0-9:_/-]/g, "-")
        const windowLabel = `git-diff-preview-${safeBasename}-${Date.now()}`

        const previewWindow = new WebviewWindow(windowLabel, {
          url: previewUrl,
          title: `Diff · ${basename}`,
          width: 1440,
          height: 920,
          minWidth: 900,
          minHeight: 600,
          resizable: true,
          center: true,
          focus: true,
        })

        previewWindow.once("tauri://error", (event) => {
          console.error("open git diff preview window failed", { event, previewUrl, windowLabel })
          const message = event.payload
            ? String(event.payload)
            : "打开差异预览窗口失败"
          toast.error(message)
        })
        return
      } catch (error) {
        console.error("create git diff preview window threw", { error, previewUrl })
        toast.error(error instanceof Error ? error.message : "打开差异预览窗口失败")
        return
      }
    }

    window.open(previewUrl, "_blank", "noopener,noreferrer")
  }, [diffViewMode, directory, resolveTargetBranch, selectedEntry, taskId])

  const openMergeDialog = useCallback(() => {
    if (mergeDisabled) return
    setMergeDialogOpen(true)
    void fetchGitSuggestions()
  }, [fetchGitSuggestions, mergeDisabled])

  const handleRefresh = useCallback(() => {
    void fetchStatus(null, { force: true })
    void fetchGitSuggestions({ force: true })
    if (selectedEntry) {
      void fetchDiff(selectedEntry, { force: true })
    }
  }, [fetchDiff, fetchGitSuggestions, fetchStatus, selectedEntry])

  const selectedFileActions =
    selectedEntry?.type === "file"
      ? selectedEntry.section === "working"
        ? (
            <>
              <button
                onClick={() => runAction("stage", { file: selectedEntry.path })}
                disabled={actionLoading !== null}
                className="inline-flex items-center gap-1 rounded border border-emerald-800 bg-emerald-950/40 px-2 py-1 text-[10px] text-emerald-300 transition-colors hover:bg-emerald-900/40 disabled:opacity-50"
              >
                <Check size={10} /> 暂存
              </button>
              <button
                onClick={() => runAction("discard", { file: selectedEntry.path })}
                disabled={actionLoading !== null}
                className="inline-flex items-center gap-1 rounded border border-red-900 bg-red-950/30 px-2 py-1 text-[10px] text-red-300 transition-colors hover:bg-red-900/30 disabled:opacity-50"
              >
                <RotateCcw size={10} /> 丢弃
              </button>
            </>
          )
        : selectedEntry.section === "staged"
          ? (
              <button
                onClick={() => runAction("unstage", { file: selectedEntry.path })}
                disabled={actionLoading !== null}
                className="inline-flex items-center gap-1 rounded border border-amber-800 bg-amber-950/30 px-2 py-1 text-[10px] text-amber-300 transition-colors hover:bg-amber-900/30 disabled:opacity-50"
              >
                <Undo2 size={10} /> 取消暂存
              </button>
            )
          : null
      : null

  const selectedDiffContext = useMemo(() => {
    if (!selectedEntry) return null

    if (selectedEntry.type === "file") {
      return {
        path: `${selectedEntry.path} (diff)`,
        label: selectedEntry.path,
        description: "引用选中的差异片段",
      }
    }

    return {
      path: `commit:${selectedEntry.hash} (diff)`,
      label: selectedEntry.message || selectedEntry.hash,
      description: "引用选中的提交差异片段",
    }
  }, [selectedEntry])
  const selectedDiffLanguage = useMemo(
    () => selectedEntry?.type === "file" ? getCodeLanguageFromPath(selectedEntry.path) : undefined,
    [selectedEntry],
  )

  return (
    <div className="flex h-full flex-col bg-[var(--vibe-surface-elevated)]">
      <div className="shrink-0 border-b border-[var(--vibe-border)] bg-[var(--vibe-surface-elevated)] px-4 py-3">
        <div className="flex flex-col gap-2 rounded-2xl border border-[var(--vibe-border)] bg-[var(--vibe-surface)] px-3 py-2">
          <div className="flex items-center gap-2 rounded-xl border border-transparent bg-[var(--vibe-surface)] px-2 py-1">
              <input
                value={commitMessage}
                onChange={(e) => {
                  commitMessageEditedRef.current = true
                  setCommitMessage(e.target.value)
                }}
                placeholder={hasStagedFiles ? "输入 commit message..." : "没有可提交的暂存内容"}
                className="h-8 flex-1 bg-transparent px-2 text-[11px] text-[var(--vibe-text-body)] outline-none placeholder:text-[var(--vibe-text-ghost)]"
              />
              <button
                onClick={() => runAction("commit", { message: commitMessage })}
                disabled={!hasStagedFiles || !commitMessage.trim() || actionLoading !== null}
                className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-amber-600 px-3 text-[11px] font-medium text-white transition-colors hover:bg-amber-500 disabled:opacity-40"
              >
                {actionLoading === "commit" ? <Loader2 size={11} className="animate-spin" /> : <GitCommit size={11} />}
                Commit
              </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex h-9 min-w-[180px] max-w-[260px] items-center gap-2 rounded-xl bg-[var(--vibe-surface)] px-3 text-[12px] text-[var(--vibe-text-secondary)]">
              <GitBranch size={13} className="shrink-0 text-amber-400" />
              <span className="truncate font-mono text-[var(--vibe-text-primary)]">
                {status?.currentBranch ?? worktreeBranch ?? "..."}
              </span>
            </div>

            <div className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--vibe-surface)] text-[var(--vibe-text-faint)]">
              <ChevronRight size={14} />
            </div>

            <div ref={branchMenuRef} className="relative min-w-[260px] flex-1">
            <button
              type="button"
              onClick={() => setBranchMenuOpen((value) => !value)}
              disabled={loading || !directory}
              className="inline-flex h-9 w-full items-center gap-2 rounded-xl border border-transparent bg-[var(--vibe-surface)] px-3 text-left text-[12px] text-[var(--vibe-text-secondary)] transition-colors hover:border-[var(--vibe-border)] hover:bg-[var(--vibe-surface-chip-hover)] disabled:opacity-50"
            >
              <GitBranch size={13} className="shrink-0 text-amber-400" />
              <span className="truncate font-mono text-[var(--vibe-text-primary)]">
                {effectiveTargetBranch || "选择目标分支"}
              </span>
              <ChevronsUpDown size={13} className="shrink-0 text-[var(--vibe-text-dim)]" />
            </button>

            {branchMenuOpen && (
              <div className="absolute left-0 top-[calc(100%+8px)] z-40 w-[460px] overflow-hidden rounded-2xl border border-[var(--vibe-border-strong)] bg-[var(--vibe-surface)] shadow-2xl">
                <div className="border-b border-[var(--vibe-border)] px-3 py-3">
                  <div className="flex items-center gap-2 rounded-xl border border-[var(--vibe-border)] bg-[var(--vibe-surface-elevated)] px-3 py-2.5">
                    <Search size={13} className="shrink-0 text-[var(--vibe-text-faint)]" />
                    <input
                      value={branchQuery}
                      onChange={(event) => setBranchQuery(event.target.value)}
                      placeholder="搜索分支..."
                      className="w-full bg-transparent text-[12px] text-[var(--vibe-text-body)] outline-none placeholder:text-[var(--vibe-text-faint)]"
                    />
                  </div>
                </div>
                <div className="max-h-[420px] overflow-y-auto py-2">
                      {loading ? (
                        <div className="flex items-center justify-center py-10 text-[var(--vibe-text-faint)]">
                          <Loader2 size={14} className="mr-2 animate-spin" />
                          <span className="text-[12px]">加载分支…</span>
                        </div>
                      ) : (
                        <>
                          {recentBranches.length > 0 && (
                            <div className="px-2 pb-2">
                              <div className="px-2 py-1 text-[10px] uppercase tracking-[0.16em] text-[var(--vibe-text-faint)]">最近分支</div>
                              {recentBranches.map((branch: GitBranchInfo) => (
                                <button
                                  key={`recent:${branch.scope}:${branch.name}`}
                                  type="button"
                                  onClick={() => persistTargetBranch(branch.name)}
                                  disabled={actionLoading !== null}
                                  className={cn(
                                    "flex w-full items-center gap-2 rounded-xl px-2 py-2 text-left text-[11px] transition-colors disabled:opacity-50",
                                    effectiveTargetBranch === branch.name
                                      ? "bg-[var(--vibe-surface-soft)] text-[var(--vibe-text-primary)]"
                                      : "text-[var(--vibe-text-secondary)] hover:bg-[var(--vibe-surface-soft)]"
                                  )}
                                >
                                  <GitBranch size={12} className="shrink-0 text-amber-400" />
                                  <span className="min-w-0 flex-1 truncate">{branch.name}</span>
                                  {branch.upstream && <span className="truncate text-[10px] text-[var(--vibe-text-faint)]">{branch.upstream}</span>}
                                  {effectiveTargetBranch === branch.name && <Check size={12} className="shrink-0 text-emerald-400" />}
                                </button>
                              ))}
                            </div>
                          )}
                          <div className="px-2 pb-2">
                            <div className="px-2 py-1 text-[10px] uppercase tracking-[0.16em] text-[var(--vibe-text-faint)]">本地分支</div>
                            {localBranches.length === 0 ? (
                              <div className="px-2 py-3 text-[11px] text-[var(--vibe-text-faint)]">没有匹配的本地分支</div>
                            ) : (
                              localBranches.map((branch: GitBranchInfo) => (
                                <button
                                  key={`local:${branch.name}`}
                                  type="button"
                                  onClick={() => persistTargetBranch(branch.name)}
                                  disabled={actionLoading !== null}
                                  className={cn(
                                    "flex w-full items-center gap-2 rounded-xl px-2 py-2 text-left text-[11px] transition-colors disabled:opacity-50",
                                    effectiveTargetBranch === branch.name
                                      ? "bg-[var(--vibe-surface-soft)] text-[var(--vibe-text-primary)]"
                                      : "text-[var(--vibe-text-secondary)] hover:bg-[var(--vibe-surface-soft)]"
                                  )}
                                >
                                  <GitBranch size={12} className="shrink-0 text-amber-400" />
                                  <span className="min-w-0 flex-1 truncate">{branch.name}</span>
                                  {effectiveTargetBranch === branch.name && <Check size={12} className="shrink-0 text-emerald-400" />}
                                </button>
                              ))
                            )}
                          </div>
                          <div className="px-2 pb-2">
                      <div className="px-2 py-1 text-[10px] uppercase tracking-[0.16em] text-[var(--vibe-text-faint)]">远端分支</div>
                      {remoteBranches.length === 0 ? (
                        <div className="px-2 py-3 text-[11px] text-[var(--vibe-text-faint)]">没有匹配的远端分支</div>
                      ) : (
                        remoteBranches.map((branch: GitBranchInfo) => (
                          <button
                            key={`remote:${branch.name}`}
                            type="button"
                            onClick={() => persistTargetBranch(branch.name)}
                            disabled={actionLoading !== null}
                            className={cn(
                              "flex w-full items-center gap-2 rounded-xl px-2 py-2 text-left text-[11px] transition-colors disabled:opacity-50",
                              effectiveTargetBranch === branch.name
                                ? "bg-[var(--vibe-surface-soft)] text-[var(--vibe-text-primary)]"
                                : "text-[var(--vibe-text-secondary)] hover:bg-[var(--vibe-surface-soft)]"
                            )}
                          >
                            <GitBranch size={12} className="shrink-0 text-sky-400" />
                            <span className="min-w-0 flex-1 truncate">{branch.name}</span>
                            {effectiveTargetBranch === branch.name && <Check size={12} className="shrink-0 text-emerald-400" />}
                          </button>
                        ))
                      )}
                    </div>
                        </>
                      )}
                </div>
              </div>
            )}
          </div>

          <div className="flex items-center gap-1">
            <button
              onClick={() => runAction("sync-target", { branch: effectiveTargetBranch })}
              disabled={syncTargetDisabled}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-transparent bg-[var(--vibe-surface)] px-3 text-[11px] text-[var(--vibe-text-secondary)] transition-colors hover:border-[var(--vibe-border)] hover:bg-[var(--vibe-surface-chip-hover)] disabled:opacity-50"
              title="把目标分支同步到当前工作树"
            >
              {actionLoading === "sync-target" ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
              同步
            </button>
            <button
              onClick={openMergeDialog}
              disabled={mergeDisabled}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-transparent bg-[var(--vibe-surface)] px-3 text-[11px] text-[var(--vibe-text-secondary)] transition-colors hover:border-[var(--vibe-border)] hover:bg-[var(--vibe-surface-chip-hover)] disabled:opacity-50"
            >
              {actionLoading === "merge" ? <Loader2 size={12} className="animate-spin" /> : <GitCommit size={12} />}
              合并
            </button>
            <button
              onClick={() => runAction("abort-merge", { branch: effectiveTargetBranch })}
              disabled={actionLoading !== null || !status?.mergeInProgress}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-transparent bg-[var(--vibe-surface)] px-3 text-[11px] text-[var(--vibe-text-secondary)] transition-colors hover:border-[var(--vibe-border)] hover:bg-[var(--vibe-surface-chip-hover)] disabled:opacity-50"
            >
              {actionLoading === "abort-merge" ? <Loader2 size={12} className="animate-spin" /> : <RotateCcw size={12} />}
              取消合并
            </button>
            <button
              onClick={handleRefresh}
              disabled={loading}
              className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-transparent bg-[var(--vibe-surface)] text-[var(--vibe-text-faint)] transition-colors hover:border-[var(--vibe-border)] hover:bg-[var(--vibe-surface-chip-hover)] hover:text-[var(--vibe-text-secondary)] disabled:opacity-50"
              title="刷新"
            >
              <RefreshCw size={12} className={cn(loading && "animate-spin")} />
            </button>
          </div>
          </div>
        </div>
      </div>

      <div className="flex min-h-0 flex-1">
          <div className="flex w-[272px] shrink-0 flex-col border-r border-[var(--vibe-border)] bg-[var(--vibe-surface)]">
            <div className="flex shrink-0 border-b border-[var(--vibe-border)] text-[10px]">
              {([
                { key: "committed", label: "差异", count: status?.committedFiles.length ?? 0 },
                { key: "working", label: "工作区", count: status?.workingFiles.length ?? 0 },
                { key: "staged", label: "暂存", count: status?.stagedFiles.length ?? 0 },
                { key: "commits", label: "提交日志", count: status?.commits.length ?? 0 },
              ] as { key: ActiveSection; label: string; count: number }[]).map((section) => (
                <button
                  key={section.key}
                  onClick={() => {
                    setActiveSection(section.key)
                    resetSelection()
                  }}
                  className={cn(
                    "flex-1 py-1.5 text-center transition-colors",
                    activeSection === section.key
                      ? "border-b border-amber-500 bg-[var(--vibe-surface-elevated)] text-[var(--vibe-text-primary)]"
                      : "text-[var(--vibe-text-faint)] hover:text-[var(--vibe-text-muted)]"
                  )}
                >
                  {section.label}
                  {section.count > 0 && <span className="ml-1 text-[9px] text-[var(--vibe-text-faint)]">{section.count}</span>}
                </button>
              ))}
            </div>

            <div className="shrink-0 border-b border-[var(--vibe-border-soft)] bg-[var(--vibe-surface-elevated)] px-3 py-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-medium uppercase tracking-[0.16em] text-[var(--vibe-text-faint)]">
                  {activeSectionLabel}
                </span>
                {activeSection === "working" && (
                  <button
                    onClick={() => runAction("stage-all")}
                    disabled={!hasWorkingFiles || actionLoading !== null}
                    className="inline-flex items-center gap-1 rounded-md border border-emerald-900/70 bg-emerald-950/30 px-2 py-1 text-[10px] text-emerald-300 transition-colors hover:bg-emerald-900/30 disabled:opacity-40"
                  >
                    <Check size={10} /> 全部暂存
                  </button>
                )}
                {activeSection === "staged" && (
                  <button
                    onClick={() => runAction("unstage-all")}
                    disabled={!hasStagedFiles || actionLoading !== null}
                    className="inline-flex items-center gap-1 rounded-md border border-amber-900/70 bg-amber-950/30 px-2 py-1 text-[10px] text-amber-300 transition-colors hover:bg-amber-900/30 disabled:opacity-40"
                  >
                    <Undo2 size={10} /> 全部取消暂存
                  </button>
                )}
              </div>
            </div>

            <div className="flex-1 overflow-y-auto py-1">
              {blockingLoading ? (
                <div className="flex items-center justify-center px-4 py-8 text-[var(--vibe-text-faint)]">
                  <Loader2 size={14} className="mr-2 animate-spin" />
                  <span className="text-[12px]">读取 Git 状态…</span>
                </div>
              ) : activeSection === "commits" ? (
                (status?.commits.length ?? 0) === 0 ? (
                  <p className="px-4 py-6 text-center text-[11px] text-[var(--vibe-text-ghost)]">当前分支还没有新提交</p>
                ) : (
                  status?.commits.map((commit) => (
                    <button
                      key={commit.hash}
                      onClick={() => handleSelectCommit(commit)}
                        className={cn(
                          "w-full px-3 py-2 text-left transition-colors",
                          selectedEntry?.type === "commit" && selectedEntry.hash === commit.hash
                          ? "bg-[var(--vibe-surface-soft)] text-[var(--vibe-text-primary)]"
                          : "text-[var(--vibe-text-muted)] hover:bg-[var(--vibe-surface)]"
                      )}
                    >
                      <div className="flex items-start gap-2">
                        <GitCommit size={11} className="mt-0.5 shrink-0 text-amber-400" />
                        <div className="min-w-0">
                          <p className="break-words text-[11px] leading-5">{commit.message}</p>
                          <span className="font-mono text-[10px] text-[var(--vibe-text-ghost)]">{commit.hash}</span>
                        </div>
                      </div>
                    </button>
                  ))
                )
              ) : currentFiles.length === 0 ? (
                <p className="px-4 py-6 text-center text-[11px] text-[var(--vibe-text-ghost)]">这个分区目前没有文件</p>
              ) : (
                <div className="px-2 py-1">
                  {currentFileTree.map((node) => (
                    <GitFileTreeRow
                      key={`${activeSection}:${node.path || node.name}`}
                      node={node}
                      activeSection={activeSection as Exclude<ActiveSection, "commits">}
                      selectedEntry={selectedEntry}
                      onSelectFile={handleSelectFile}
                      collapsedPaths={collapsedDirectories}
                      onToggleDirectory={handleToggleDirectory}
                    />
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
            {blockingLoading ? (
              <div className="flex flex-1 items-center justify-center text-[var(--vibe-text-faint)]">
                <Loader2 size={14} className="mr-2 animate-spin" />
                <span className="text-[12px]">正在准备 Git 面板…</span>
              </div>
            ) : !selectedEntry ? (
              <div className="flex flex-1 items-center justify-center text-[var(--vibe-border)]">
                <div className="text-center">
                  <FileCode2 size={32} className="mx-auto mb-3 opacity-30" />
                  <p className="text-[12px] text-[var(--vibe-text-ghost)]">选择文件或 commit 查看变更</p>
                </div>
              </div>
            ) : diffLoading ? (
              <div className="flex flex-1 items-center justify-center text-[var(--vibe-text-faint)]">
                <Loader2 size={14} className="mr-2 animate-spin" />
                <span className="text-[12px]">加载 diff…</span>
              </div>
            ) : (
              <>
                <div className="flex shrink-0 items-center gap-2 border-b border-[var(--vibe-border)] bg-[var(--vibe-surface-canvas)] px-4 py-2">
                  {selectedEntry.type === "commit" ? (
                    <>
                      <GitCommit size={12} className="shrink-0 text-amber-400" />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[11px] text-[var(--vibe-text-secondary)]">{selectedEntry.message}</p>
                        <p className="font-mono text-[10px] text-[var(--vibe-text-ghost)]">{selectedEntry.hash}</p>
                      </div>
                    </>
                  ) : (
                    <>
                      <FileCode2 size={12} className="shrink-0 text-sky-400" />
                      <span
                        className="flex-1 truncate font-mono text-[11px] text-[var(--vibe-text-secondary)]"
                        title={selectedEntry.path}
                      >
                        {selectedEntry.path.split("/").at(-1) || selectedEntry.path}
                      </span>
                    </>
                  )}
                  <div className="flex items-center gap-2 shrink-0">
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
                      onClick={() => void openNativeDiffWindow()}
                      className="inline-flex items-center rounded-lg border border-[var(--vibe-border)] bg-[var(--vibe-surface)] px-3 py-1 text-[10px] text-[var(--vibe-text-secondary)] transition-colors hover:bg-[var(--vibe-surface-chip-hover)]"
                    >
                      弹出查看
                    </button>
                    <div className="flex items-center gap-1.5">{selectedFileActions}</div>
                  </div>
                </div>

                <GitDiffView
                  diff={diff}
                  viewMode={diffViewMode}
                  language={selectedDiffLanguage}
                  selectionContext={selectedDiffContext}
                  onAskChatContext={onAskChatContext}
                />
              </>
            )}
          </div>
        </div>

      {mergeDialogOpen && (
        <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/55 px-8 py-6" onMouseDown={() => setMergeDialogOpen(false)}>
          <div
            className="flex h-full max-h-[720px] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-[var(--vibe-border-strong)] bg-[var(--vibe-surface-elevated)] shadow-2xl"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4 border-b border-[var(--vibe-border)] px-5 py-4">
              <div className="min-w-0">
                <div className="text-[15px] font-medium text-[var(--vibe-text-primary)]">合并确认</div>
                <div className="mt-1 text-[12px] leading-5 text-[var(--vibe-text-dim)]">
                  查看标题和描述后再执行合并，不再占用主面板空间。
                </div>
              </div>
              <button
                type="button"
                onClick={() => setMergeDialogOpen(false)}
                className="inline-flex h-8 items-center rounded-lg border border-transparent bg-[var(--vibe-surface-chip)] px-3 text-[11px] text-[var(--vibe-text-secondary)] transition-colors hover:border-[var(--vibe-border)] hover:bg-[var(--vibe-surface-chip-hover)]"
              >
                关闭
              </button>
            </div>

            <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="rounded-xl border border-[var(--vibe-border)] bg-[var(--vibe-surface)] px-4 py-3">
                  <div className="text-[10px] uppercase tracking-[0.16em] text-[var(--vibe-text-faint)]">当前分支</div>
                  <div className="mt-2 break-all font-mono text-[12px] text-[var(--vibe-text-primary)]">
                    {status?.currentBranch ?? worktreeBranch ?? "HEAD"}
                  </div>
                </div>
                <div className="rounded-xl border border-[var(--vibe-border)] bg-[var(--vibe-surface)] px-4 py-3">
                  <div className="text-[10px] uppercase tracking-[0.16em] text-[var(--vibe-text-faint)]">目标分支</div>
                  <div className="mt-2 break-all font-mono text-[12px] text-[var(--vibe-text-primary)]">
                    {effectiveTargetBranch || "未选择"}
                  </div>
                </div>
              </div>

              <div className="rounded-xl border border-[var(--vibe-border)] bg-[var(--vibe-surface)] px-4 py-4">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="text-[10px] uppercase tracking-[0.16em] text-[var(--vibe-text-faint)]">PR 标题</div>
                    <div className="mt-1 text-[12px] text-[var(--vibe-text-dim)]">
                      {suggestionsLoading ? "正在生成建议…" : "可直接复制到代码托管平台"}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void fetchGitSuggestions()}
                      disabled={suggestionsLoading || actionLoading !== null}
                      className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-transparent bg-[var(--vibe-surface-chip)] text-[var(--vibe-text-faint)] transition-colors hover:border-[var(--vibe-border)] hover:text-[var(--vibe-text-secondary)] disabled:opacity-50"
                      title="刷新建议"
                    >
                      <RefreshCw size={12} className={cn(suggestionsLoading && "animate-spin")} />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleCopySuggestion("title", editablePrTitle.trim())}
                      disabled={!editablePrTitle.trim()}
                      className="inline-flex items-center gap-1 rounded-lg border border-transparent bg-[var(--vibe-surface-chip)] px-3 py-1.5 text-[11px] text-[var(--vibe-text-secondary)] transition-colors hover:border-[var(--vibe-border)] hover:bg-[var(--vibe-surface-chip-hover)] disabled:opacity-50"
                    >
                      {copiedField === "title" ? <ClipboardCheck size={11} /> : <Clipboard size={11} />}
                      {copiedField === "title" ? "已复制" : "复制"}
                    </button>
                  </div>
                </div>
                <input
                  value={editablePrTitle}
                  onChange={(event) => setEditablePrTitle(event.target.value)}
                  placeholder={suggestionsLoading ? "正在生成…" : "暂无标题"}
                  className="mt-3 h-11 w-full rounded-lg border border-[var(--vibe-border)] bg-[var(--vibe-surface-canvas)] px-3 text-[12px] text-[var(--vibe-text-primary)] outline-none transition-colors placeholder:text-[var(--vibe-text-faint)] focus:border-[var(--vibe-border-strong)]"
                />
              </div>

              <div className="rounded-xl border border-[var(--vibe-border)] bg-[var(--vibe-surface)] px-4 py-4">
                <div className="mb-3 flex items-center justify-between gap-2">
                  <div className="text-[10px] uppercase tracking-[0.16em] text-[var(--vibe-text-faint)]">PR 描述</div>
                  <button
                    type="button"
                    onClick={() => void handleCopySuggestion("body", editablePrBody.trim())}
                    disabled={!editablePrBody.trim()}
                    className="inline-flex items-center gap-1 rounded-lg border border-transparent bg-[var(--vibe-surface-chip)] px-3 py-1.5 text-[11px] text-[var(--vibe-text-secondary)] transition-colors hover:border-[var(--vibe-border)] hover:bg-[var(--vibe-surface-chip-hover)] disabled:opacity-50"
                  >
                    {copiedField === "body" ? <ClipboardCheck size={11} /> : <Clipboard size={11} />}
                    {copiedField === "body" ? "已复制" : "复制"}
                  </button>
                </div>
                <textarea
                  value={editablePrBody}
                  onChange={(event) => setEditablePrBody(event.target.value)}
                  placeholder={suggestionsLoading ? "正在生成…" : "暂无描述"}
                  className="min-h-[320px] w-full resize-y rounded-lg border border-[var(--vibe-border)] bg-[var(--vibe-surface-canvas)] px-3 py-3 text-[12px] leading-6 text-[var(--vibe-text-primary)] outline-none transition-colors placeholder:text-[var(--vibe-text-faint)] focus:border-[var(--vibe-border-strong)]"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-[var(--vibe-border)] px-5 py-4">
              <button
                type="button"
                onClick={() => setMergeDialogOpen(false)}
                className="inline-flex h-9 items-center rounded-xl border border-transparent bg-[var(--vibe-surface)] px-4 text-[11px] text-[var(--vibe-text-secondary)] transition-colors hover:border-[var(--vibe-border)] hover:bg-[var(--vibe-surface-chip-hover)]"
              >
                取消
              </button>
              <button
                type="button"
                onClick={async () => {
                  const merged = await runAction("merge", { branch: effectiveTargetBranch })
                  if (merged) {
                    setMergeDialogOpen(false)
                  }
                }}
                disabled={mergeDisabled}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-amber-600 px-4 text-[11px] font-medium text-white transition-colors hover:bg-amber-500 disabled:opacity-50"
              >
                {actionLoading === "merge" ? <Loader2 size={12} className="animate-spin" /> : <GitCommit size={12} />}
                确认合并
              </button>
            </div>
          </div>
        </div>
      )}

      {mergeConflictState && !manualMergeDialogOpen && (
        <div className="fixed inset-0 z-[125] flex items-center justify-center bg-black/60 px-8 py-6" onMouseDown={() => setMergeConflictState(null)}>
          <div
            className="w-full max-w-2xl overflow-hidden rounded-2xl border border-[var(--vibe-border-strong)] bg-[var(--vibe-surface-elevated)] shadow-2xl"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="border-b border-[var(--vibe-border)] px-5 py-4">
              <div className="text-[15px] font-medium text-[var(--vibe-text-primary)]">检测到合并冲突</div>
              <div className="mt-1 text-[12px] leading-5 text-[var(--vibe-text-dim)]">
                {mergeConflictState.operation === "sync-from-target"
                  ? `同步 \`${mergeConflictState.targetBranch}\` 到 \`${mergeConflictState.currentBranch}\` 时出现冲突，请选择处理方式。`
                  : `合并 \`${mergeConflictState.currentBranch}\` 到 \`${mergeConflictState.targetBranch}\` 时出现冲突，请选择处理方式。`}
              </div>
            </div>
            <div className="px-5 py-4">
              <div className="rounded-xl border border-[var(--vibe-border)] bg-[var(--vibe-surface)] px-4 py-3">
                <div className="text-[10px] uppercase tracking-[0.16em] text-[var(--vibe-text-faint)]">冲突文件</div>
                <div className="mt-3 space-y-2">
                  {mergeConflictState.conflicts.length > 0 ? (
                    mergeConflictState.conflicts.map((file) => (
                      <div
                        key={file}
                        className="rounded-lg border border-[var(--vibe-border)] bg-[var(--vibe-surface-canvas)] px-3 py-2 font-mono text-[11px] text-[var(--vibe-text-primary)]"
                      >
                        {file}
                      </div>
                    ))
                  ) : (
                    <div className="rounded-lg border border-[var(--vibe-border)] bg-[var(--vibe-surface-canvas)] px-3 py-2 text-[11px] text-[var(--vibe-text-dim)]">
                      暂未解析到具体冲突文件，可通过 Git 面板或编辑器继续检查。
                    </div>
                  )}
                </div>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-[var(--vibe-border)] px-5 py-4">
              <button
                type="button"
                onClick={() => setMergeConflictState(null)}
                className="inline-flex h-9 items-center rounded-xl border border-transparent bg-[var(--vibe-surface)] px-4 text-[11px] text-[var(--vibe-text-secondary)] transition-colors hover:border-[var(--vibe-border)] hover:bg-[var(--vibe-surface-chip-hover)]"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => setManualMergeDialogOpen(true)}
                className="inline-flex h-9 items-center rounded-xl border border-[var(--vibe-border)] bg-[var(--vibe-surface)] px-4 text-[11px] text-[var(--vibe-text-secondary)] transition-colors hover:bg-[var(--vibe-surface-chip-hover)]"
              >
                手动解决
              </button>
              <button
                type="button"
                onClick={() => void startAiConflictResolution(mergeConflictState)}
                disabled={actionLoading !== null}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-amber-600 px-4 text-[11px] font-medium text-white transition-colors hover:bg-amber-500 disabled:opacity-50"
              >
                {actionLoading === "resolve-conflicts-ai" ? <Loader2 size={12} className="animate-spin" /> : <GitCommit size={12} />}
                AI 解决
              </button>
            </div>
          </div>
        </div>
      )}

      {mergeConflictState && manualMergeDialogOpen && (
        <div className="fixed inset-0 z-[126] flex items-center justify-center bg-black/60 px-8 py-6" onMouseDown={() => setManualMergeDialogOpen(false)}>
          <div
            className="flex w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-[var(--vibe-border-strong)] bg-[var(--vibe-surface-elevated)] shadow-2xl"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4 border-b border-[var(--vibe-border)] px-5 py-4">
              <div className="min-w-0">
                <div className="text-[15px] font-medium text-[var(--vibe-text-primary)]">手动解决合并冲突</div>
                <div className="mt-1 text-[12px] leading-5 text-[var(--vibe-text-dim)]">
                  {mergeConflictState.operation === "sync-from-target"
                    ? "当前工作树已进入冲突状态。请在编辑器中处理冲突文件，处理完成后返回 Git 面板继续检查或取消合并。"
                    : "已在目标工作树中进入冲突状态。请在编辑器中处理冲突文件，处理完成后返回 Git 面板继续检查或取消合并。"}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setManualMergeDialogOpen(false)}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-transparent bg-[var(--vibe-surface-chip)] text-[var(--vibe-text-secondary)] transition-colors hover:border-[var(--vibe-border)] hover:bg-[var(--vibe-surface-chip-hover)]"
              >
                <X size={14} />
              </button>
            </div>
            <div className="space-y-4 px-5 py-4">
              <div className="rounded-xl border border-[var(--vibe-border)] bg-[var(--vibe-surface)] px-4 py-3">
                <div className="text-[10px] uppercase tracking-[0.16em] text-[var(--vibe-text-faint)]">
                  {mergeConflictState.operation === "sync-from-target" ? "当前工作树" : "合并工作树"}
                </div>
                <div className="mt-2 break-all font-mono text-[12px] text-[var(--vibe-text-primary)]">
                  {mergeConflictState.worktreePath}
                </div>
              </div>
              <div className="rounded-xl border border-[var(--vibe-border)] bg-[var(--vibe-surface)] px-4 py-3">
                <div className="text-[10px] uppercase tracking-[0.16em] text-[var(--vibe-text-faint)]">冲突文件</div>
                <div className="mt-3 max-h-[280px] space-y-2 overflow-y-auto">
                  {mergeConflictState.conflicts.length > 0 ? (
                    mergeConflictState.conflicts.map((file) => (
                      <div
                        key={file}
                        className="rounded-lg border border-[var(--vibe-border)] bg-[var(--vibe-surface-canvas)] px-3 py-2 font-mono text-[11px] text-[var(--vibe-text-primary)]"
                      >
                        {file}
                      </div>
                    ))
                  ) : (
                    <div className="rounded-lg border border-[var(--vibe-border)] bg-[var(--vibe-surface-canvas)] px-3 py-2 text-[11px] text-[var(--vibe-text-dim)]">
                      暂未解析到具体冲突文件，请直接在编辑器或 Git 工具中检查。
                    </div>
                  )}
                </div>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-[var(--vibe-border)] px-5 py-4">
              <button
                type="button"
                onClick={() => setManualMergeDialogOpen(false)}
                className="inline-flex h-9 items-center rounded-xl border border-transparent bg-[var(--vibe-surface)] px-4 text-[11px] text-[var(--vibe-text-secondary)] transition-colors hover:border-[var(--vibe-border)] hover:bg-[var(--vibe-surface-chip-hover)]"
              >
                关闭
              </button>
              <button
                type="button"
                onClick={() => void runAction("abort-merge", { branch: mergeConflictState.targetBranch })}
                disabled={actionLoading !== null}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[var(--vibe-border)] bg-[var(--vibe-surface)] px-4 text-[11px] text-[var(--vibe-text-secondary)] transition-colors hover:bg-[var(--vibe-surface-chip-hover)] disabled:opacity-50"
              >
                {actionLoading === "abort-merge" ? <Loader2 size={12} className="animate-spin" /> : <RotateCcw size={12} />}
                取消合并
              </button>
              <button
                type="button"
                onClick={() => onOpenEditor?.(mergeConflictState.worktreePath)}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-amber-600 px-4 text-[11px] font-medium text-white transition-colors hover:bg-amber-500"
              >
                <FileEdit size={12} />
                在编辑器打开
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

export const GitPanel = memo(GitPanelComponent, areGitPanelPropsEqual)
