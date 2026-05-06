import type { AppGitSettings, ChatEvent, ChatMessage, CreateProjectInput, CreateTaskInput, FileChange, Project, ServiceProcessStatus, Task, TaskStatus, TerminalCommand } from "@/types"

export type ProjectListItem = Project & {
  task_count: number
  running_count: number
  completed_count: number
  failed_count: number
}

export type ScannedRepo = {
  name: string
  directory: string
}

export type RepoValidationResult = {
  valid: boolean
  error?: string
}

export type GitBranchInfo = {
  name: string
  upstream: string
  isCurrent: boolean
  lastCommitUnix?: number
  scope: "local" | "remote"
}

export type GitCommitInfo = {
  hash: string
  message: string
}

export type GitSuggestions = {
  commitMessage: string
  prTitle: string
  prBody: string
}

export type GitStatusPayload = {
  currentBranch: string
  baseBranch: string
  mergeInProgress?: boolean
  shortStat: string
  committedFiles?: Array<{ status: string; path: string; addedLines: number; removedLines: number }>
  workingFiles?: Array<{ status: string; path: string; addedLines: number; removedLines: number }>
  stagedFiles?: Array<{ status: string; path: string; addedLines: number; removedLines: number }>
  commits?: GitCommitInfo[]
  recentBranches: GitBranchInfo[]
  localBranches: GitBranchInfo[]
  remoteBranches: GitBranchInfo[]
}

export type ProjectFileSearchItem = {
  name: string
  path: string
  kind: "file" | "directory"
}

export type SkillSearchItem = {
  name: string
  path: string
  source: string
  description?: string | null
}

export type SkillAgentLinkStatus = {
  agentType: string
  enabled: boolean
  mode: string
  targetPath: string
  sourcePath?: string | null
}

export type MessageCursor = {
  createdAt: string
  id: string
}

export type MessageFeedResponse = {
  messages: ChatMessage[]
  hasMore: boolean
  cursors: {
    oldest: MessageCursor | null
    newest: MessageCursor | null
  }
}

export type FileTreeItem = {
  name: string
  path: string
  kind: "directory" | "file"
  size: number | null
  modifiedAt: string
}

export type FileListResponse = {
  rootName: string
  rootPath: string
  path: string
  items: FileTreeItem[]
}

export type FileReadResponse = {
  path: string
  size: number
  extension: string
  mimeType: string
  previewKind: "text" | "image" | "video" | "audio" | "pdf" | "binary"
  binary: boolean
  truncated: boolean
  content: string | null
}

export type SendChatMessageResult =
  | { mode: "tauri"; ok: boolean }
  | { mode: "web"; response: Response }

export type TerminalExecuteResult = {
  cwd: string
  output: string
  exitCode: number | null
  error?: string
}

export type TerminalCompletionResult = {
  line: string
  suggestions: string[]
  truncated?: boolean
  error?: string
}

export class BackendError extends Error {
  status: number
  code?: string
  payload?: unknown

  constructor(message: string, status = 500, code?: string, payload?: unknown) {
    super(message)
    this.name = "BackendError"
    this.status = status
    this.code = code
    this.payload = payload
  }
}

type JsonInit = {
  method?: string
  body?: unknown
}

type TauriInvoke = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>
type TauriConvertFileSrc = (filePath: string, protocol?: string) => string
type TauriUnlisten = () => void
type TauriListen = <T>(event: string, handler: (event: { payload: T }) => void) => Promise<TauriUnlisten>

type LiveFeedHandlers = {
  onProjects?: (projects: ProjectListItem[]) => void
  onTasks?: (tasks: Task[]) => void
  onTask?: (task: Task | null) => void
}

let tauriCorePromise: Promise<{ invoke: TauriInvoke; convertFileSrc: TauriConvertFileSrc } | null> | null = null
let tauriEventPromise: Promise<{ listen: TauriListen } | null> | null = null

export type RuntimeStreamEvent =
  | { type: "thinking"; text: string }
  | { type: "delta"; text: string }
  | { type: "progress"; text: string }
  | { type: "command"; command: TerminalCommand }
  | { type: "command_result"; command: TerminalCommand }
  | { type: "file"; file_change: FileChange }
  | { type: "file_result"; file_change: FileChange }
  | { type: "timeline"; event: ChatEvent }
  | { type: "error"; text: string }
  | { type: "done"; interrupted: boolean }

export type RuntimeStreamPayload = {
  taskId: string
  assistantMessageId: string
  seq: number
  event: RuntimeStreamEvent
}

export type TerminalOutputPayload = {
  terminalId: string
  data: string
}

export type TerminalExitPayload = {
  terminalId: string
}

function isTauriRuntime() {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window
}

function toCamelCase(value: string) {
  return value.replace(/_([a-z])/g, (_, char: string) => char.toUpperCase())
}

function readValue<T>(value: Record<string, unknown> | null | undefined, snakeKey: string, camelKey: string) {
  if (!value) return undefined
  return (value[snakeKey] ?? value[camelKey]) as T | undefined
}

function toRecord(value: unknown) {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function recordDebugSnapshot(label: string, value: unknown) {
  if (typeof window === "undefined") return
  try {
    const serialized = typeof value === "string" ? value : JSON.stringify(value)
    window.localStorage.setItem(`vibe-debug:${label}`, serialized.slice(0, 4000))
  } catch {
    // Ignore debug persistence failures.
  }
}

function camelizeTopLevelKeys(value: Record<string, unknown> | undefined) {
  if (!value) return undefined
  return Object.fromEntries(
    Object.entries(value).map(([key, entryValue]) => [toCamelCase(key), entryValue]),
  )
}

function mapGitSettingsPayload(value: unknown): AppGitSettings {
  const record = toRecord(value)
  return {
    branchPrefix: readValue<string>(record, "branch_prefix", "branchPrefix") ?? "task",
    deleteTaskBranchOnDelete: readValue<boolean>(record, "delete_task_branch_on_delete", "deleteTaskBranchOnDelete") ?? true,
    deleteLocalBranchAfterMerge: readValue<boolean>(record, "delete_local_branch_after_merge", "deleteLocalBranchAfterMerge") ?? false,
    gitIgnorePatterns: readValue<string[]>(record, "git_ignore_patterns", "gitIgnorePatterns")
      ?.filter((item) => typeof item === "string")
      .map((item) => item.trim())
      .filter(Boolean) ?? [],
    bypassGitHooks: readValue<boolean>(record, "bypass_git_hooks", "bypassGitHooks") ?? false,
    autoGenerateCommitMessage: readValue<boolean>(record, "auto_generate_commit_message", "autoGenerateCommitMessage") ?? true,
    useCustomCommitPrompt: readValue<boolean>(record, "use_custom_commit_prompt", "useCustomCommitPrompt") ?? false,
    customCommitPrompt: readValue<string>(record, "custom_commit_prompt", "customCommitPrompt") ?? "",
    autoGeneratePrDescription: readValue<boolean>(record, "auto_generate_pr_description", "autoGeneratePrDescription") ?? true,
    useCustomPrPrompt: readValue<boolean>(record, "use_custom_pr_prompt", "useCustomPrPrompt") ?? false,
    customPrPrompt: readValue<string>(record, "custom_pr_prompt", "customPrPrompt") ?? "",
  }
}

function mapScannedRepo(value: unknown): ScannedRepo | null {
  const record = toRecord(value)
  const directory = readValue<string>(record, "directory", "directory")?.trim() ?? ""
  if (!directory) return null

  const name = readValue<string>(record, "name", "name")?.trim() ?? directory.split(/[\\/]/).filter(Boolean).at(-1) ?? "repo"
  return { name, directory }
}

function mapRepoValidationResult(value: unknown): RepoValidationResult {
  const record = toRecord(value)
  return {
    valid: readValue<boolean>(record, "valid", "valid") ?? false,
    error: readValue<string | undefined>(record, "error", "error"),
  }
}

function mapMessageCursor(value: unknown): MessageCursor | null {
  const record = toRecord(value)
  if (!record) return null

  const createdAt = readValue<string>(record, "created_at", "createdAt")
  const id = readValue<string>(record, "id", "id")
  if (!createdAt || !id) return null

  return { createdAt, id }
}

function mapMessageFeedPayload(value: unknown): MessageFeedResponse {
  const record = toRecord(value)
  const cursors = toRecord(record?.cursors)
  return {
    messages: Array.isArray(record?.messages) ? record.messages as ChatMessage[] : [],
    hasMore: readValue<boolean>(record, "has_more", "hasMore") ?? false,
    cursors: {
      oldest: mapMessageCursor(cursors?.oldest),
      newest: mapMessageCursor(cursors?.newest),
    },
  }
}

function mapFileListPayload(value: unknown): FileListResponse {
  const record = toRecord(value)
  const rawItems = Array.isArray(record?.items) ? record.items : []
  return {
    rootName: readValue<string>(record, "root_name", "rootName") ?? "",
    rootPath: readValue<string>(record, "root_path", "rootPath") ?? "",
    path: readValue<string>(record, "path", "path") ?? "",
    items: rawItems.map((item) => {
      const entry = toRecord(item)
      return {
        name: readValue<string>(entry, "name", "name") ?? "",
        path: readValue<string>(entry, "path", "path") ?? "",
        kind: (readValue<string>(entry, "kind", "kind") ?? "file") as FileTreeItem["kind"],
        size: readValue<number | null>(entry, "size", "size") ?? null,
        modifiedAt: readValue<string>(entry, "modified_at", "modifiedAt") ?? "",
      }
    }),
  }
}

function mapFileReadPayload(value: unknown): FileReadResponse {
  const record = toRecord(value)
  return {
    path: readValue<string>(record, "path", "path") ?? "",
    size: readValue<number>(record, "size", "size") ?? 0,
    extension: readValue<string>(record, "extension", "extension") ?? "",
    mimeType: readValue<string>(record, "mime_type", "mimeType") ?? "application/octet-stream",
    previewKind: (readValue<string>(record, "preview_kind", "previewKind") ?? "binary") as FileReadResponse["previewKind"],
    binary: readValue<boolean>(record, "binary", "binary") ?? false,
    truncated: readValue<boolean>(record, "truncated", "truncated") ?? false,
    content: readValue<string | null>(record, "content", "content") ?? null,
  }
}

function mapTerminalExecutePayload(value: unknown): TerminalExecuteResult {
  const record = toRecord(value)
  return {
    cwd: readValue<string>(record, "cwd", "cwd") ?? "",
    output: readValue<string>(record, "output", "output") ?? "",
    exitCode: readValue<number | null>(record, "exit_code", "exitCode") ?? null,
    error: readValue<string | undefined>(record, "error", "error"),
  }
}

function mapTerminalCompletionPayload(value: unknown): TerminalCompletionResult {
  const record = toRecord(value)
  return {
    line: readValue<string>(record, "line", "line") ?? "",
    suggestions: Array.isArray(record?.suggestions)
      ? record.suggestions.filter((entry): entry is string => typeof entry === "string")
      : [],
    truncated: readValue<boolean | undefined>(record, "truncated", "truncated"),
    error: readValue<string | undefined>(record, "error", "error"),
  }
}

function mapServiceProcessStatusPayload(value: unknown): ServiceProcessStatus {
  const record = toRecord(value)
  return {
    directory: readValue<string>(record, "directory", "directory") ?? "",
    command: readValue<string>(record, "command", "command") ?? "",
    status: (readValue<string>(record, "status", "status") ?? "idle") as ServiceProcessStatus["status"],
    pid: readValue<number | null>(record, "pid", "pid") ?? null,
    startedAt: readValue<string | null>(record, "started_at", "startedAt") ?? null,
    exitCode: readValue<number | null>(record, "exit_code", "exitCode") ?? null,
    output: readValue<string>(record, "output", "output") ?? "",
    updatedAt: readValue<string>(record, "updated_at", "updatedAt") ?? "",
  }
}

function mapGitBranchInfo(value: unknown): GitBranchInfo {
  const record = toRecord(value)
  return {
    name: readValue<string>(record, "name", "name") ?? "",
    upstream: readValue<string>(record, "upstream", "upstream") ?? "",
    isCurrent: readValue<boolean>(record, "is_current", "isCurrent") ?? false,
    lastCommitUnix: readValue<number | undefined>(record, "last_commit_unix", "lastCommitUnix"),
    scope: (readValue<string>(record, "scope", "scope") ?? "local") as GitBranchInfo["scope"],
  }
}

function mapGitStatusPayload(value: unknown): GitStatusPayload {
  const record = toRecord(value)
  const mapFiles = (input: unknown) => (
    Array.isArray(input)
      ? input.map((item) => {
        const entry = toRecord(item)
        return {
          status: readValue<string>(entry, "status", "status") ?? "",
          path: readValue<string>(entry, "path", "path") ?? "",
          addedLines: readValue<number>(entry, "added_lines", "addedLines") ?? 0,
          removedLines: readValue<number>(entry, "removed_lines", "removedLines") ?? 0,
        }
      })
      : []
  )
  const mapBranches = (input: unknown) => (Array.isArray(input) ? input.map((item) => mapGitBranchInfo(item)) : [])

  return {
    currentBranch: readValue<string>(record, "current_branch", "currentBranch") ?? "",
    baseBranch: readValue<string>(record, "base_branch", "baseBranch") ?? "",
    mergeInProgress: readValue<boolean>(record, "merge_in_progress", "mergeInProgress") ?? false,
    shortStat: readValue<string>(record, "short_stat", "shortStat") ?? "",
    committedFiles: mapFiles(record?.committed_files ?? record?.committedFiles),
    workingFiles: mapFiles(record?.working_files ?? record?.workingFiles),
    stagedFiles: mapFiles(record?.staged_files ?? record?.stagedFiles),
    commits: Array.isArray(record?.commits)
      ? record.commits.map((item) => {
        const entry = toRecord(item)
        return {
          hash: readValue<string>(entry, "hash", "hash") ?? "",
          message: readValue<string>(entry, "message", "message") ?? "",
        }
      })
      : [],
    recentBranches: mapBranches(record?.recent_branches ?? record?.recentBranches),
    localBranches: mapBranches(record?.local_branches ?? record?.localBranches),
    remoteBranches: mapBranches(record?.remote_branches ?? record?.remoteBranches),
  }
}

function mapGitSuggestionsPayload(value: unknown): GitSuggestions {
  const record = toRecord(value)
  return {
    commitMessage: readValue<string>(record, "commit_message", "commitMessage") ?? "",
    prTitle: readValue<string>(record, "pr_title", "prTitle") ?? "",
    prBody: readValue<string>(record, "pr_body", "prBody") ?? "",
  }
}

function mapGitActionPayload(value: unknown) {
  const record = toRecord(value)
  return {
    ...mapGitStatusPayload(value),
    nextDirectory: readValue<string | null>(record, "next_directory", "nextDirectory") ?? null,
    worktreeRemoved: readValue<boolean>(record, "worktree_removed", "worktreeRemoved") ?? false,
    error_code: readValue<string | undefined>(record, "error_code", "error_code"),
    conflicts: Array.isArray(record?.conflicts) ? record.conflicts.filter((entry): entry is string => typeof entry === "string") : [],
    worktreePath: readValue<string | undefined>(record, "worktree_path", "worktreePath"),
    currentBranch: readValue<string>(record, "current_branch", "currentBranch") ?? "",
    targetBranch: readValue<string | undefined>(record, "target_branch", "targetBranch"),
  }
}

async function loadTauriCore() {
  if (!isTauriRuntime()) return null
  if (!tauriCorePromise) {
    tauriCorePromise = import("@tauri-apps/api/core")
      .then(({ invoke, convertFileSrc }) => ({ invoke, convertFileSrc }))
      .catch(() => null)
  }
  return tauriCorePromise
}

async function requireTauriCore(fallbackMessage = "当前仅支持桌面端 Tauri 后端") {
  const tauriCore = await loadTauriCore()
  if (!tauriCore) {
    throw new BackendError(fallbackMessage, 500, "tauri_backend_required")
  }
  return tauriCore
}

async function loadTauriEventApi() {
  if (!isTauriRuntime()) return null
  if (!tauriEventPromise) {
    tauriEventPromise = import("@tauri-apps/api/event")
      .then(({ listen }) => ({ listen }))
      .catch(() => null)
  }
  return tauriEventPromise
}

function createSafeUnlisten(unlisten: TauriUnlisten): TauriUnlisten {
  let released = false
  return () => {
    if (released) return
    released = true
    try {
      unlisten()
    } catch (error) {
      console.warn("tauri event unlisten failed", error)
    }
  }
}

function parseInvokeError(error: unknown, fallbackMessage: string) {
  if (error && typeof error === "object") {
    const payload = error as { message?: string; code?: string; payload?: unknown }
    return new BackendError(
      payload.message?.trim() || fallbackMessage,
      500,
      payload.code,
      payload.payload ?? error,
    )
  }

  if (typeof error === "string") {
    return new BackendError(error.trim() || fallbackMessage, 500, undefined, error)
  }

  return new BackendError(fallbackMessage, 500, undefined, error)
}

async function requestBackend<T>(
  tauriCommand: string,
  tauriArgs: Record<string, unknown> | undefined,
  fallbackMessage = "请求失败",
): Promise<T> {
  const tauriCore = await requireTauriCore(fallbackMessage)
  try {
    return await tauriCore.invoke<T>(tauriCommand, camelizeTopLevelKeys(tauriArgs))
  } catch (error) {
    throw parseInvokeError(error, fallbackMessage)
  }
}

export async function copyTextToSystemClipboard(text: string) {
  const payload = await requestBackend<{ ok: boolean }>(
    "copy_text_to_clipboard",
    { text },
    "复制失败",
  )
  return payload.ok
}

function buildGitQuery(input: { directory: string; targetBranch?: string | null; taskId?: string | null }, action: string) {
  const params = new URLSearchParams({
    action,
    directory: input.directory,
  })
  if (input.targetBranch) params.set("targetBranch", input.targetBranch)
  if (input.taskId) params.set("task_id", input.taskId)
  return params
}

function mergeTaskSignatures(task: Task | null) {
  if (!task) return "null"
  return [
    task.id,
    task.status,
    task.started_at ?? "",
    task.completed_at ?? "",
    task.output ?? "",
    task.worktree_path ?? "",
    task.worktree_branch ?? "",
  ].join(":")
}

function mergeTasksSignature(tasks: Task[]) {
  return tasks
    .map((task) => [
      task.id,
      task.status,
      task.started_at ?? "",
      task.completed_at ?? "",
      task.title,
    ].join(":"))
    .join("|")
}

function mergeProjectsSignature(projects: ProjectListItem[]) {
  return projects
    .map((project) => [
      project.id,
      project.updated_at,
      project.task_count,
      project.running_count,
      project.completed_count,
      project.failed_count,
    ].join(":"))
    .join("|")
}

export function getGitSettings() {
  return requestBackend<{ git?: unknown }>(
    "get_git_settings",
    undefined,
    "读取 Git 设置失败",
  ).then((payload) => ({
    git: payload.git ? mapGitSettingsPayload(payload.git) : undefined,
  }))
}

export function updateGitSettings(git: AppGitSettings) {
  return requestBackend<{ git?: unknown }>(
    "update_git_settings",
    { git },
    "保存 Git 设置失败",
  ).then((payload) => ({
    git: payload.git ? mapGitSettingsPayload(payload.git) : undefined,
  }))
}

export function applyGitIgnoreSettings(directory: string) {
  return requestBackend<{ applied?: boolean; exclude_path?: string }>(
    "apply_git_ignore_settings",
    { directory },
    "同步 Git 忽略规则失败",
  ).then((payload) => ({
    applied: payload.applied ?? false,
    excludePath: payload.exclude_path,
  }))
}

export function listProjects() {
  return requestBackend<ProjectListItem[]>(
    "list_projects",
    undefined,
    "读取项目列表失败",
  )
}

export function listTasks(projectId: string) {
  return requestBackend<Task[]>(
    "list_tasks",
    { project_id: projectId },
    "读取任务列表失败",
  )
}

export function getTask(taskId: string) {
  return requestBackend<Task>(
    "get_task",
    { task_id: taskId },
    "读取任务详情失败",
  )
}

export function createProject(data: CreateProjectInput) {
  return requestBackend<Project>(
    "create_project",
    { data },
    "创建项目失败",
  )
}

export function updateProject(projectId: string, data: CreateProjectInput) {
  return requestBackend<Project>(
    "update_project",
    { project_id: projectId, data },
    "更新项目失败",
  )
}

export function deleteProject(projectId: string) {
  return requestBackend<{ ok: boolean }>(
    "delete_project",
    { project_id: projectId },
    "删除项目失败",
  )
}

export function createTask(data: CreateTaskInput) {
  return requestBackend<Task>(
    "create_task",
    { data },
    "创建任务失败",
  )
}

export function updateTask(taskId: string, data: object) {
  return requestBackend<Task>(
    "update_task",
    { task_id: taskId, data },
    "更新任务失败",
  )
}

export function deleteTask(taskId: string) {
  return requestBackend<{ ok: boolean }>(
    "delete_task",
    { task_id: taskId },
    "删除任务失败",
  )
}

export function runTask(taskId: string) {
  return requestBackend<Task>(
    "run_task",
    { task_id: taskId },
    "启动任务失败",
  )
}

export function updateTaskStatus(taskId: string, status: TaskStatus) {
  return updateTask(taskId, { status })
}

export function stopTaskForReview(taskId: string) {
  return updateTask(taskId, { action: "stop-review" })
}

export function openFolder(input: string | { directory: string; path?: string; reveal?: boolean }) {
  const payload = typeof input === "string" ? { directory: input } : input
  return requestBackend<unknown>(
    "open_folder",
    { input: payload },
    payload.reveal ? "无法定位文件" : "打开目录失败",
  )
}

export function revealInFolder(directory: string, path: string) {
  return openFolder({ directory, path, reveal: true })
}

export function openEditor(input: { directory: string; editor: string; custom_editor: string }) {
  return requestBackend<unknown>(
    "open_editor",
    { input },
    "无法打开编辑器",
  )
}

export function scanRepos() {
  return requestBackend<unknown>(
    "scan_repos",
    undefined,
    "扫描本地仓库失败",
  ).then((payload) => {
    recordDebugSnapshot("scan-repos-raw", {
      isArray: Array.isArray(payload),
      length: Array.isArray(payload) ? payload.length : null,
      first: Array.isArray(payload) ? payload[0] : payload,
    })
    const normalized = Array.isArray(payload)
      ? payload
        .map((item) => mapScannedRepo(item))
        .filter((item): item is ScannedRepo => item !== null)
      : []
    recordDebugSnapshot("scan-repos-normalized", {
      length: normalized.length,
      first: normalized[0] ?? null,
    })
    return normalized
  })
}

export function validateRepo(directory: string) {
  return requestBackend<unknown>(
    "validate_repo",
    { directory },
    "校验仓库失败",
  ).then((payload) => {
    recordDebugSnapshot("validate-repo-raw", payload)
    return mapRepoValidationResult(payload)
  })
}

export function getGitStatus(input: { directory: string; targetBranch?: string | null; taskId?: string | null }) {
  const params = buildGitQuery(input, "status")
  return requestBackend<unknown>(
    "get_git_status",
    {
      input: {
        directory: input.directory,
        target_branch: input.targetBranch ?? undefined,
        task_id: input.taskId ?? undefined,
      },
    },
    "读取 Git 状态失败",
  ).then((payload) => mapGitStatusPayload(payload))
}

export function getGitBranches(directory: string) {
  return requestBackend<unknown>(
    "get_git_branches",
    { directory },
    "读取 Git 分支失败",
  ).then((payload) => {
    const record = toRecord(payload)
    const mapBranches = (input: unknown) => (Array.isArray(input) ? input.map((item) => mapGitBranchInfo(item)) : [])
    return {
      currentBranch: readValue<string>(record, "current_branch", "currentBranch") ?? "",
      recentBranches: mapBranches(record?.recent_branches ?? record?.recentBranches),
      localBranches: mapBranches(record?.local_branches ?? record?.localBranches),
      remoteBranches: mapBranches(record?.remote_branches ?? record?.remoteBranches),
    }
  })
}

export function runGitAction(input: {
  directory: string
  action: string
  file?: string | null
  message?: string | null
  branch?: string | null
  scope?: "local" | "remote"
  taskId?: string | null
}) {
  return requestBackend<unknown>(
    "run_git_action",
    { input },
    "Git 操作失败",
  ).then((payload) => mapGitActionPayload(payload) as GitStatusPayload & {
    nextDirectory?: string | null
    worktreeRemoved?: boolean
    error_code?: string
    conflicts?: string[]
    worktreePath?: string
    currentBranch?: string
    targetBranch?: string
  })
}

export function getGitDiff(input: {
  directory: string
  section: "working" | "staged" | "committed" | "commit"
  file?: string | null
  ref?: string | null
  targetBranch?: string | null
}) {
  const params = new URLSearchParams({
    action: "diff",
    directory: input.directory,
    section: input.section,
  })
  if (input.file) params.set("file", input.file)
  if (input.ref) params.set("ref", input.ref)
  if (input.targetBranch) params.set("targetBranch", input.targetBranch)
  return requestBackend<{ diff: string }>(
    "get_git_diff",
    {
      input: {
        directory: input.directory,
        section: input.section,
        file: input.file ?? undefined,
        ref_field: input.ref ?? undefined,
        target_branch: input.targetBranch ?? undefined,
      },
    },
    "读取 Git Diff 失败",
  )
}

export function getGitSuggestions(input: {
  directory: string
  taskId: string
  targetBranch?: string | null
}) {
  const params = new URLSearchParams({
    action: "suggestions",
    directory: input.directory,
    task_id: input.taskId,
  })
  if (input.targetBranch) params.set("targetBranch", input.targetBranch)
  return requestBackend<unknown>(
    "get_git_suggestions",
    {
      input: {
        directory: input.directory,
        task_id: input.taskId,
        target_branch: input.targetBranch ?? undefined,
      },
    },
    "读取 Git 建议失败",
  ).then((payload) => mapGitSuggestionsPayload(payload))
}

export function searchProjectFiles(directory: string, query = "") {
  return requestBackend<{ items: ProjectFileSearchItem[] }>(
    "search_project_files",
    { input: { directory, query } },
    "搜索项目文件失败",
  )
}

export function searchSkills(directory: string, query = "") {
  return requestBackend<{ items: SkillSearchItem[] }>(
    "search_skills",
    { input: { directory, query } },
    "搜索技能失败",
  )
}

export function listMessages(input: {
  taskId: string
  limit?: number
  beforeCreatedAt?: string | null
  beforeId?: string | null
  afterCreatedAt?: string | null
  afterId?: string | null
}) {
  return requestBackend<unknown>(
    "list_messages",
    {
      input: {
        task_id: input.taskId,
        limit: input.limit,
        before_created_at: input.beforeCreatedAt ?? undefined,
        before_id: input.beforeId ?? undefined,
        after_created_at: input.afterCreatedAt ?? undefined,
        after_id: input.afterId ?? undefined,
      },
    },
    "无法读取消息",
  ).then((payload) => mapMessageFeedPayload(payload))
}

export function listProjectFiles(directory: string, path = "") {
  return requestBackend<unknown>(
    "list_file_entries",
    { input: { directory, path } },
    "无法读取目录",
  ).then((payload) => mapFileListPayload(payload))
}

export function readProjectFile(directory: string, path: string) {
  return requestBackend<unknown>(
    "read_project_file",
    { input: { directory, path } },
    "无法读取文件",
  ).then((payload) => mapFileReadPayload(payload))
}

export function readSkillFile(directory: string, path: string) {
  return requestBackend<unknown>(
    "read_skill_file",
    { input: { directory, path } },
    "无法读取技能文件",
  ).then((payload) => mapFileReadPayload(payload))
}

function mapSkillAgentLinkStatus(value: unknown): SkillAgentLinkStatus {
  const record = toRecord(value)
  return {
    agentType: readValue<string>(record, "agent_type", "agentType") ?? "",
    enabled: readValue<boolean>(record, "enabled", "enabled") ?? false,
    mode: readValue<string>(record, "mode", "mode") ?? "disabled",
    targetPath: readValue<string>(record, "target_path", "targetPath") ?? "",
    sourcePath: readValue<string | undefined>(record, "source_path", "sourcePath"),
  }
}

export function getSkillAgentLinks(directory: string, path: string) {
  return requestBackend<unknown[]>(
    "get_skill_agent_links",
    { input: { directory, path, agent_type: "codex-cli" } },
    "读取技能启用状态失败",
  ).then((payload) => Array.isArray(payload) ? payload.map(mapSkillAgentLinkStatus) : [])
}

export function enableSkillForAgent(directory: string, path: string, agentType: string) {
  return requestBackend<unknown>(
    "enable_skill_for_agent",
    { input: { directory, path, agent_type: agentType } },
    "启用技能失败",
  ).then((payload) => mapSkillAgentLinkStatus(payload))
}

export function disableSkillForAgent(directory: string, path: string, agentType: string) {
  return requestBackend<unknown>(
    "disable_skill_for_agent",
    { input: { directory, path, agent_type: agentType } },
    "移除技能失败",
  ).then((payload) => mapSkillAgentLinkStatus(payload))
}

export function executeTerminalCommand(input: { command: string; cwd: string }) {
  return requestBackend<unknown>(
    "execute_terminal_command",
    { input: { command: input.command, cwd: input.cwd } },
    "终端命令执行失败",
  ).then((payload) => mapTerminalExecutePayload(payload))
}

export function completeTerminalCommand(input: { line: string; cwd: string }) {
  return requestBackend<unknown>(
    "complete_terminal_command",
    { input: { line: input.line, cwd: input.cwd } },
    "终端补全失败",
  ).then((payload) => mapTerminalCompletionPayload(payload))
}

export function terminalSpawn(input: { terminalId: string; cwd: string; initialCommand?: string }) {
  return requestBackend<{ terminal_id?: string; terminalId?: string }>(
    "terminal_spawn",
    { input: { terminal_id: input.terminalId, cwd: input.cwd, initial_command: input.initialCommand ?? undefined } },
    "终端启动失败",
  ).then((payload) => payload.terminal_id ?? payload.terminalId ?? input.terminalId)
}

export function terminalWrite(input: { terminalId: string; data: string }) {
  return requestBackend<unknown>(
    "terminal_write",
    { input: { terminal_id: input.terminalId, data: input.data } },
    "终端写入失败",
  )
}

export function terminalResize(input: { terminalId: string; cols: number; rows: number }) {
  return requestBackend<unknown>(
    "terminal_resize",
    { input: { terminal_id: input.terminalId, cols: input.cols, rows: input.rows } },
    "终端尺寸同步失败",
  )
}

export function terminalKill(terminalId: string) {
  return requestBackend<unknown>(
    "terminal_kill",
    { input: { terminal_id: terminalId } },
    "终端关闭失败",
  )
}

export function startServiceProcess(input: { directory: string; command: string }) {
  return requestBackend<unknown>(
    "start_service_process",
    { input: { directory: input.directory, command: input.command } },
    "启动服务失败",
  ).then((payload) => mapServiceProcessStatusPayload(payload))
}

export function stopServiceProcess(directory: string) {
  return requestBackend<unknown>(
    "stop_service_process",
    { input: { directory } },
    "停止服务失败",
  ).then((payload) => mapServiceProcessStatusPayload(payload))
}

export function restartServiceProcess(input: { directory: string; command: string }) {
  return requestBackend<unknown>(
    "restart_service_process",
    { input: { directory: input.directory, command: input.command } },
    "重启服务失败",
  ).then((payload) => mapServiceProcessStatusPayload(payload))
}

export function getServiceProcessStatus(directory: string) {
  return requestBackend<unknown>(
    "get_service_process_status",
    { input: { directory } },
    "读取服务状态失败",
  ).then((payload) => mapServiceProcessStatusPayload(payload))
}

export async function getAssetUrlForPath(filePath: string) {
  const tauriCore = await requireTauriCore("当前仅支持桌面端文件资源访问")
  return tauriCore.convertFileSrc(filePath)
}

export function getChatAttachmentAsset(path: string) {
  return requestBackend<{ data_url?: string; dataUrl?: string }>(
    "get_chat_attachment_asset",
    { input: { path } },
    "读取附件预览失败",
  ).then((payload) => payload.data_url ?? payload.dataUrl ?? "")
}

export async function getProjectFileAssetUrl(directory: string, path: string) {
  const tauriCore = await requireTauriCore("当前仅支持桌面端文件资源访问")
  const normalizedDirectory = directory.replace(/[\\/]+$/, "")
  const normalizedPath = path.replace(/\\/g, "/")
  return tauriCore.convertFileSrc(normalizedPath ? `${normalizedDirectory}/${normalizedPath}` : normalizedDirectory)
}

export async function sendChatMessage(input: {
  taskId: string
  message: string
  agentType: string
  model: string
  permissionMode: string
  usePlan: boolean
  cwd?: string
  attachments?: string[]
  attachmentMeta?: Array<{
    path: string
    name?: string
    mimeType?: string
    size?: number
  }>
}) {
  const tauriCore = await requireTauriCore("当前仅支持桌面端对话发送")
  try {
    const payload = await tauriCore.invoke<{ ok: boolean }>("send_chat_message", camelizeTopLevelKeys({
      input: {
        task_id: input.taskId,
        message: input.message,
        agent_type: input.agentType,
        model: input.model,
        permission_mode: input.permissionMode,
        use_plan: input.usePlan,
        cwd: input.cwd,
        attachments: input.attachments,
        attachment_meta: input.attachmentMeta,
      },
    }))
    return { mode: "tauri", ok: !!payload.ok } as const
  } catch (error) {
    throw parseInvokeError(error, "发送消息失败")
  }
}

export async function respondRuntimePermission(input: {
  taskId: string
  requestId: string
  action: "approve" | "deny"
}) {
  const tauriCore = await requireTauriCore("当前仅支持桌面端权限响应")
  try {
    const payload = await tauriCore.invoke<{ ok: boolean }>("respond_runtime_permission", camelizeTopLevelKeys({
      input: {
        task_id: input.taskId,
        request_id: input.requestId,
        action: input.action,
      },
    }))
    return { ok: !!payload.ok }
  } catch (error) {
    throw parseInvokeError(error, "响应权限请求失败")
  }
}

function arrayBufferToBase64(buffer: ArrayBuffer) {
  const bytes = new Uint8Array(buffer)
  let binary = ""
  const chunkSize = 0x8000
  for (let index = 0; index < bytes.length; index += chunkSize) {
    const chunk = bytes.subarray(index, index + chunkSize)
    binary += String.fromCharCode(...chunk)
  }
  return btoa(binary)
}

export async function uploadChatAttachments(files: File[]) {
  const tauriCore = await requireTauriCore("当前仅支持桌面端附件上传")
  try {
    return await Promise.all(files.map(async (file) => {
      const payload = await tauriCore.invoke<{
        path: string
        name: string
        mime_type?: string
        mimeType?: string
        size: number
      }>("upload_chat_attachment", camelizeTopLevelKeys({
        input: {
          name: file.name || "附件",
          mime_type: file.type || undefined,
          base64: arrayBufferToBase64(await file.arrayBuffer()),
        },
      }))

      return {
        path: payload.path,
        name: payload.name || file.name || "附件",
        mimeType: payload.mime_type || payload.mimeType || file.type || undefined,
        size: payload.size || file.size,
      }
    }))
  } catch (error) {
    throw parseInvokeError(error, "附件上传失败")
  }
}

export function subscribeLiveFeed(
  input: { projectId: string; taskId?: string | null; includeProjects?: boolean },
  handlers: LiveFeedHandlers,
) {
  let disposed = false
  let projectsSignature = ""
  let tasksSignature = ""
  let taskSignature = ""

  const tick = async () => {
    if (disposed) return
    try {
      if (input.includeProjects) {
        const projects = await listProjects()
        const nextSignature = mergeProjectsSignature(projects)
        if (nextSignature !== projectsSignature) {
          projectsSignature = nextSignature
          handlers.onProjects?.(projects)
        }
      }

      const tasks = await listTasks(input.projectId)
      const nextTasksSignature = mergeTasksSignature(tasks)
      if (nextTasksSignature !== tasksSignature) {
        tasksSignature = nextTasksSignature
        handlers.onTasks?.(tasks)
      }

      if (input.taskId) {
        try {
          const task = await getTask(input.taskId)
          const nextTaskSignature = mergeTaskSignatures(task)
          if (nextTaskSignature !== taskSignature) {
            taskSignature = nextTaskSignature
            handlers.onTask?.(task)
          }
        } catch (error) {
          if (error instanceof BackendError && error.message.includes("任务不存在")) {
            if (taskSignature !== "deleted") {
              taskSignature = "deleted"
              handlers.onTask?.(null)
            }
          }
        }
      }
    } catch {
      // Ignore polling failures and retry on next cycle.
    }
  }

  void tick()
  const timer = window.setInterval(() => {
    void tick()
  }, 1500)

  return () => {
    disposed = true
    window.clearInterval(timer)
  }
}

export async function subscribeRuntimeStream(
  taskId: string,
  handler: (payload: RuntimeStreamPayload) => void,
) {
  const tauriEventApi = await loadTauriEventApi()
  if (!tauriEventApi) {
    return () => {}
  }

  const unlisten = createSafeUnlisten(await tauriEventApi.listen<RuntimeStreamPayload>("vibe://runtime-event", (event) => {
    const payload = event.payload
    if (!payload || payload.taskId !== taskId) return
    handler(payload)
  }))

  return () => {
    unlisten()
  }
}

export async function subscribeTerminalSession(
  terminalId: string,
  handlers: {
    onOutput?: (payload: TerminalOutputPayload) => void
    onExit?: (payload: TerminalExitPayload) => void
  },
) {
  const tauriEventApi = await loadTauriEventApi()
  if (!tauriEventApi) {
    return () => {}
  }

  const unlistenOutput = createSafeUnlisten(await tauriEventApi.listen<{ terminal_id?: string; terminalId?: string; data?: string }>("vibe://terminal-output", (event) => {
    const payload = event.payload
    const nextTerminalId = payload?.terminal_id ?? payload?.terminalId
    if (!nextTerminalId || nextTerminalId !== terminalId) return
    handlers.onOutput?.({
      terminalId: nextTerminalId,
      data: payload?.data ?? "",
    })
  }))

  const unlistenExit = createSafeUnlisten(await tauriEventApi.listen<{ terminal_id?: string; terminalId?: string }>("vibe://terminal-exit", (event) => {
    const payload = event.payload
    const nextTerminalId = payload?.terminal_id ?? payload?.terminalId
    if (!nextTerminalId || nextTerminalId !== terminalId) return
    handlers.onExit?.({
      terminalId: nextTerminalId,
    })
  }))

  return () => {
    unlistenOutput()
    unlistenExit()
  }
}
