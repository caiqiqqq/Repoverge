export type AgentType = "claude-code" | "codex-cli" | "gemini-cli"

export type TaskStatus = "pending" | "queued" | "running" | "reviewing" | "completed" | "cancelled"

export type ExecutionMode = "sequential" | "parallel"

export type PermissionMode = string

export type ModelType = string

export type ProjectEditor =
  | "vscode"
  | "vscodium"
  | "cursor"
  | "windsurf"
  | "code-server"
  | "antigravity"
  | "webstorm"
  | "pycharm"
  | "intellij"
  | "zed"
  | "xcode"
  | "sublime-text"
  | "custom"

export interface Project {
  id: string
  name: string
  description: string
  directory: string
  default_agent: AgentType
  preferred_editor: ProjectEditor
  custom_editor: string
  created_at: string
  updated_at: string
}

export interface Task {
  id: string
  project_id: string
  title: string
  prompt: string
  agent_type: AgentType
  status: TaskStatus
  execution_mode: ExecutionMode
  permission_mode: PermissionMode
  model: ModelType
  use_plan: boolean
  use_worktree: boolean
  attachments: string[]
  output: string
  target_branch: string | null
  worktree_branch: string | null
  worktree_path: string | null
  created_at: string
  started_at: string | null
  completed_at: string | null
}

export interface TerminalCommand {
  id: string
  command: string
  description?: string
  stdout?: string
  stderr?: string
  exitCode?: number | null
  status: "pending" | "completed" | "error"
}

export interface ServiceProcessStatus {
  directory: string
  command: string
  status: "idle" | "running" | "stopped" | "error"
  pid?: number | null
  startedAt?: string | null
  exitCode?: number | null
  output: string
  updatedAt: string
}

export interface FileChange {
  id: string
  tool: string
  filePath: string
  summary: string
  oldText?: string
  newText?: string
  addedLines?: number
  removedLines?: number
  status: "pending" | "completed" | "error"
}

export interface ChatEvent {
  id: string
  kind:
    | "text"
    | "thinking"
    | "progress"
    | "command"
    | "file"
    | "tool"
    | "tool_use"
    | "tool_result"
    | "permission"
    | "completion"
    | "status"
    | "error"
    | "skill"
  title: string
  summary?: string
  status: "pending" | "completed" | "error"
  commandId?: string
  fileChangeId?: string
  text?: string
  detail?: string
  output?: string
  toolCallId?: string
  parentToolCallId?: string
  toolName?: string
  toolKind?: string
  source?: string
}

export interface ChatRunStats {
  durationMs?: number
  estimatedTokens?: number
  tokensPerSecond?: number
}

export interface ChatAttachment {
  path: string
  name?: string
  mimeType?: string
  size?: number
  previewUrl?: string
}

export interface ChatContextReference {
  id: string
  kind: "file" | "directory" | "snippet"
  path: string
  label: string
  description?: string
  content?: string
  lineStart?: number
  lineEnd?: number
}

export interface ChatMessageMeta {
  thinking?: string
  progress?: string[]
  commands?: TerminalCommand[]
  fileChanges?: FileChange[]
  events?: ChatEvent[]
  stats?: ChatRunStats
  attachments?: ChatAttachment[]
  interrupted?: boolean
}

export interface ChatMessage {
  id: string
  task_id: string
  role: "user" | "assistant"
  content: string
  created_at: string
  meta?: ChatMessageMeta | null
}

export interface ProjectStats {
  total: number
  pending: number
  running: number
  completed: number
  failed: number
}

export interface AppGitSettings {
  branchPrefix: string
  deleteTaskBranchOnDelete: boolean
  deleteLocalBranchAfterMerge: boolean
  gitIgnorePatterns: string[]
  bypassGitHooks: boolean
  autoGenerateCommitMessage: boolean
  useCustomCommitPrompt: boolean
  customCommitPrompt: string
  autoGeneratePrDescription: boolean
  useCustomPrPrompt: boolean
  customPrPrompt: string
}

export interface CreateProjectInput {
  name: string
  description: string
  directory: string
  default_agent: AgentType
  preferred_editor: ProjectEditor
  custom_editor: string
  initialize_git?: boolean
}

export interface CreateTaskInput {
  project_id: string
  title: string
  prompt: string
  base_branch?: string
  target_branch?: string
  agent_type?: AgentType
  execution_mode?: ExecutionMode
  permission_mode?: PermissionMode
  model?: ModelType
  use_plan?: boolean
  use_worktree?: boolean
  attachments?: string[]
  auto_initialize_repo?: boolean
}
