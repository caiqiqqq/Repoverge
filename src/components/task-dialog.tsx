"use client"

import { memo, useCallback, useState, useEffect, useRef } from "react"
import { X, Bot, GitBranch, ChevronDown, Paperclip, Shield, Cpu, Map as MapIcon, Loader2 } from "lucide-react"
import { toast } from "sonner"
import type { Task, AgentType, ChatAttachment, CreateTaskInput } from "@/types"
import { AGENTS, AGENT_CONFIG, formatFallbackLabel, normalizePermissionMode } from "@/lib/agent-config"
import { getGitBranches, uploadChatAttachments, type GitBranchInfo } from "@/lib/backend/client"
import { ContextMentionTextarea } from "@/components/context-mention-textarea"
import { cn } from "@/lib/utils"

interface Props {
  projectId: string
  projectDirectory: string
  defaultAgent: AgentType
  task?: Task
  onSave: (data: CreateTaskInput, runNow?: boolean) => Promise<boolean | void>
  onClose: () => void
}

type GitBranchOption = GitBranchInfo

type TaskDialogPreferences = {
  agent_type?: AgentType
  model?: string
  permission_mode?: string
  use_plan?: boolean
  base_branch?: string
}

type BranchCacheEntry = {
  branches: GitBranchOption[]
  currentBranch: string
}

const branchOptionsCache = new globalThis.Map<string, BranchCacheEntry>()
const TASK_DIALOG_PREFERENCES_KEY_PREFIX = "repoverge-task-dialog-preferences:"
const LEGACY_TASK_DIALOG_PREFERENCES_KEY_PREFIX = "vibe-task-dialog-preferences:"

function getTaskDialogPreferencesKey(projectId: string) {
  return `${TASK_DIALOG_PREFERENCES_KEY_PREFIX}${projectId}`
}

function loadTaskDialogPreferences(projectId: string): TaskDialogPreferences | null {
  if (typeof window === "undefined") return null
  try {
    const raw = window.localStorage.getItem(getTaskDialogPreferencesKey(projectId))
      ?? window.localStorage.getItem(`${LEGACY_TASK_DIALOG_PREFERENCES_KEY_PREFIX}${projectId}`)
    if (!raw) return null
    const parsed = JSON.parse(raw) as TaskDialogPreferences
    if (parsed.agent_type === "codex-cli" && parsed.model === "gpt-5.4") {
      return {
        ...parsed,
        model: "gpt-5.5",
      }
    }
    return parsed
  } catch {
    return null
  }
}

function saveTaskDialogPreferences(projectId: string, preferences: TaskDialogPreferences) {
  if (typeof window === "undefined") return
  try {
    window.localStorage.setItem(getTaskDialogPreferencesKey(projectId), JSON.stringify(preferences))
  } catch {
    // Ignore localStorage write failures.
  }
}

function resolveInitialPermission(
  task: Task | undefined,
  agent: AgentType,
  savedPreferences: TaskDialogPreferences | null,
  defaultPermission: string,
) {
  if (task?.permission_mode) return task.permission_mode
  if (savedPreferences?.agent_type !== agent) return defaultPermission

  const savedPermission = savedPreferences.permission_mode
  if (agent === "codex-cli" && savedPermission === "workspace-write") {
    return defaultPermission
  }

  return savedPermission ?? defaultPermission
}

function dedupeBranches(branches: GitBranchOption[]) {
  return branches.filter((branch, index, list) => list.findIndex((item) => item.name === branch.name) === index)
}

function getAttachmentName(path: string) {
  const normalized = path.replace(/\\/g, "/")
  return normalized.split("/").filter(Boolean).at(-1) || path
}

export const TaskDialog = memo(function TaskDialog({ projectId, projectDirectory, defaultAgent, task, onSave, onClose }: Props) {
  const savedPreferences = !task ? loadTaskDialogPreferences(projectId) : null
  const initialAgent = task?.agent_type ?? savedPreferences?.agent_type ?? defaultAgent
  const initialConfig = AGENT_CONFIG[initialAgent]
  const initialModel =
    task?.model ??
    (savedPreferences?.agent_type === initialAgent ? savedPreferences?.model : undefined) ??
    initialConfig.defaultModel
  const initialPermission = resolveInitialPermission(task, initialAgent, savedPreferences, initialConfig.defaultPermission)

  const [form, setForm] = useState<CreateTaskInput>({
    project_id: projectId,
    title: task?.title ?? "",
    prompt: task?.prompt ?? "",
    agent_type: initialAgent,
    execution_mode: task?.execution_mode ?? "sequential",
    permission_mode: normalizePermissionMode(initialAgent, initialPermission),
    model: initialModel,
    use_plan: task?.use_plan ?? savedPreferences?.use_plan ?? false,
    use_worktree: true,
    base_branch: task?.target_branch ?? savedPreferences?.base_branch,
    target_branch: task?.target_branch ?? savedPreferences?.base_branch,
  })
  const [agentOpen, setAgentOpen] = useState(false)
  const [modelOpen, setModelOpen] = useState(false)
  const [permOpen, setPermOpen] = useState(false)
  const [branchOpen, setBranchOpen] = useState(false)
  const [branchLoading, setBranchLoading] = useState(false)
  const [branches, setBranches] = useState<GitBranchOption[]>([])
  const [branchQuery, setBranchQuery] = useState("")
  const [attachments, setAttachments] = useState<ChatAttachment[]>(
    () => (task?.attachments ?? []).map((path) => ({ path, name: getAttachmentName(path) })),
  )
  const [uploadingAttachments, setUploadingAttachments] = useState(false)
  const [submitAction, setSubmitAction] = useState<"create" | "run" | null>(null)
  const agentRef = useRef<HTMLDivElement>(null)
  const modelRef = useRef<HTMLDivElement>(null)
  const permRef = useRef<HTMLDivElement>(null)
  const branchRef = useRef<HTMLDivElement>(null)
  const titleRef = useRef<HTMLInputElement>(null)
  const attachmentInputRef = useRef<HTMLInputElement>(null)
  const isMountedRef = useRef(true)

  useEffect(() => {
    return () => {
      isMountedRef.current = false
    }
  }, [])

  useEffect(() => {
    titleRef.current?.focus()
  }, [])

  useEffect(() => {
    const handler = (e: KeyboardEvent) => { if (e.key === "Escape") onClose() }
    window.addEventListener("keydown", handler)
    return () => window.removeEventListener("keydown", handler)
  }, [onClose])

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (agentRef.current && !agentRef.current.contains(e.target as Node)) setAgentOpen(false)
      if (modelRef.current && !modelRef.current.contains(e.target as Node)) setModelOpen(false)
      if (permRef.current && !permRef.current.contains(e.target as Node)) setPermOpen(false)
      if (branchRef.current && !branchRef.current.contains(e.target as Node)) setBranchOpen(false)
    }
    document.addEventListener("mousedown", handler)
    return () => document.removeEventListener("mousedown", handler)
  }, [])

  useEffect(() => {
    if (task) return
    saveTaskDialogPreferences(projectId, {
      agent_type: form.agent_type,
      model: form.model,
      permission_mode: form.permission_mode,
      use_plan: form.use_plan,
      base_branch: form.base_branch,
    })
  }, [form.agent_type, form.base_branch, form.model, form.permission_mode, form.use_plan, projectId, task])

  useEffect(() => {
    if (task || !projectDirectory) return

    let cancelled = false
    const cached = branchOptionsCache.get(projectDirectory)

    const applyBranchState = (nextBranches: GitBranchOption[], currentBranch: string) => {
      setBranches(nextBranches)
      setForm((prev) => ({
        ...prev,
        base_branch: prev.base_branch || currentBranch || nextBranches[0]?.name || "HEAD",
        target_branch: prev.target_branch || prev.base_branch || currentBranch || nextBranches[0]?.name || "HEAD",
      }))
    }

    if (cached) {
      applyBranchState(cached.branches, cached.currentBranch)
      setBranchLoading(false)
    } else {
      setBranchLoading(true)
    }

    const frameId = window.requestAnimationFrame(() => {
      void getGitBranches(projectDirectory)
        .then((data) => {
          if (cancelled) return
          const nextBranches = dedupeBranches([...(data.localBranches ?? []), ...(data.remoteBranches ?? [])])
          const currentBranch = data.currentBranch || nextBranches[0]?.name || "HEAD"
          branchOptionsCache.set(projectDirectory, {
            branches: nextBranches,
            currentBranch,
          })
          applyBranchState(nextBranches, currentBranch)
        })
        .catch(() => {
          if (cancelled || cached) return
          setBranches([])
          setForm((prev) => ({
            ...prev,
            base_branch: prev.base_branch || "HEAD",
            target_branch: prev.target_branch || prev.base_branch || "HEAD",
          }))
        })
        .finally(() => {
          if (!cancelled) setBranchLoading(false)
        })
    })

    return () => {
      cancelled = true
      window.cancelAnimationFrame(frameId)
    }
  }, [projectDirectory, task])

  const agentLabel = AGENTS.find((a) => a.value === form.agent_type)?.label ?? "CLAUDE_CODE"
  const config = AGENT_CONFIG[form.agent_type ?? "claude-code"]
  const modelLabel = config.models.find((m) => m.value === form.model)?.label
    ?? formatFallbackLabel(form.model)
    ?? config.models[0]?.label
    ?? ""
  const permLabel = config.permissions.find((p) => p.value === form.permission_mode)?.label
    ?? formatFallbackLabel(form.permission_mode)
    ?? config.permissions[0]?.label
    ?? ""
  const filteredBranches = branches.filter((branch) => {
    const normalizedQuery = branchQuery.trim().toLowerCase()
    if (!normalizedQuery) return true
    return (
      branch.name.toLowerCase().includes(normalizedQuery) ||
      branch.upstream.toLowerCase().includes(normalizedQuery)
    )
  })
  const branchLabel = form.base_branch || "HEAD"
  const attachFiles = useCallback(async (files: File[]) => {
    if (files.length === 0) return

    setUploadingAttachments(true)
    try {
      const uploaded = await uploadChatAttachments(files)
      setAttachments((prev) => [...prev, ...uploaded])
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "附件上传失败")
    } finally {
      setUploadingAttachments(false)
    }
  }, [])

  const handleFileAttach = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : []
    e.target.value = ""
    if (files.length === 0) return
    void attachFiles(files)
  }, [attachFiles])

  const handlePromptPaste = useCallback((event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(event.clipboardData.items)
      .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
      .map((item) => item.getAsFile())
      .filter((file): file is File => !!file)

    if (files.length === 0) return

    event.preventDefault()
    void attachFiles(files)
  }, [attachFiles])

  const handleAgentChange = (agent: AgentType) => {
    const cfg = AGENT_CONFIG[agent]
    setForm({
      ...form,
      agent_type: agent,
      model: cfg.defaultModel,
      permission_mode: normalizePermissionMode(agent, cfg.defaultPermission),
      use_plan: false,
    })
    setAgentOpen(false)
  }

  const submitting = submitAction !== null

  const waitForNextPaint = useCallback(() => new Promise<void>((resolve) => {
    window.requestAnimationFrame(() => resolve())
  }), [])

  const handleSubmit = useCallback(async (runNow: boolean) => {
    if (!form.title.trim() || submitting || uploadingAttachments) return
    const paths = attachments.map((attachment) => attachment.path).filter(Boolean)
    setSubmitAction(runNow ? "run" : "create")

    try {
      await waitForNextPaint()
      await onSave({
        ...form,
        target_branch: form.base_branch,
        use_worktree: true,
        attachments: paths.length > 0 ? paths : undefined,
      }, runNow)
    } finally {
      if (isMountedRef.current) {
        setSubmitAction(null)
      }
    }
  }, [attachments, form, onSave, submitting, uploadingAttachments, waitForNextPaint])

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm"
      onClick={submitting ? undefined : onClose}
    >
      <div
        className="relative w-full max-w-xl rounded-2xl border border-[var(--vibe-border-strong)] bg-[var(--vibe-surface-elevated)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {submitting && (
          <div className="absolute inset-0 z-10 flex items-center justify-center rounded-2xl bg-[color-mix(in_srgb,var(--vibe-surface-elevated)_78%,black)] backdrop-blur-sm">
            <div className="flex max-w-[320px] flex-col items-center gap-3 px-6 text-center">
              <div className="inline-flex h-12 w-12 items-center justify-center rounded-full border border-[var(--vibe-border-strong)] bg-[var(--vibe-surface)]">
                <Loader2 size={18} className="animate-spin text-[var(--vibe-accent)]" />
              </div>
              <div className="space-y-1">
                <div className="text-[13px] font-medium text-[var(--vibe-text-primary)]">
                  {submitAction === "run" ? "正在创建并启动任务" : "正在创建任务"}
                </div>
                <div className="text-[11px] leading-5 text-[var(--vibe-text-dim)]">
                  任务较多时，列表刷新可能需要一点时间，请稍候。
                </div>
              </div>
            </div>
          </div>
        )}
        {/* Close button */}
        <div className="flex justify-end px-4 pt-4 pb-0">
          <button
            onClick={onClose}
            disabled={submitting}
            className="rounded-full p-1 text-[var(--vibe-text-dim)] transition-colors hover:bg-[var(--vibe-surface-soft)] hover:text-[var(--vibe-text-secondary)]"
          >
            <X size={15} />
          </button>
        </div>

        <div className="px-5 pb-5 space-y-3">
          {/* Title input */}
          <input
            ref={titleRef}
            className="w-full rounded-xl border border-[var(--vibe-border-strong)] bg-[var(--vibe-surface-canvas)] px-4 py-3 text-[14px] text-[var(--vibe-text-primary)] placeholder:text-[var(--vibe-text-dim)] transition-all focus:border-[var(--vibe-accent)] focus:outline-none focus:ring-1 focus:ring-[var(--vibe-accent)]"
            placeholder="任务标题"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            value={form.title}
            onChange={(e) => setForm({ ...form, title: e.target.value })}
            disabled={submitting}
          />

          {/* Prompt textarea */}
          <div className="overflow-visible">
            <div className="overflow-visible rounded-t-xl border border-b-0 border-[var(--vibe-border-strong)] bg-[var(--vibe-surface-canvas)] transition-all focus-within:border-[var(--vibe-accent)] focus-within:ring-1 focus-within:ring-[var(--vibe-accent)] focus-within:ring-inset">
              <ContextMentionTextarea
                textareaClassName="min-h-[140px] w-full rounded-t-[11px] appearance-none resize-none bg-[var(--vibe-surface-canvas)] px-4 pt-3 pb-2 text-[13px] text-[var(--vibe-text-secondary)] placeholder:text-[var(--vibe-text-dim)] focus:outline-none"
                projectDirectory={projectDirectory}
                placeholder="输入任务描述，支持 @文件、@文件夹、@diff、$技能..."
                value={form.prompt}
                onChange={(nextValue) => setForm({ ...form, prompt: nextValue })}
                onPaste={handlePromptPaste}
                rows={6}
                minHeight={140}
                disabled={submitting}
              />
            </div>
            {/* Attachment icons */}
            <div className="rounded-b-xl border-x border-b border-[var(--vibe-border-strong)] bg-[var(--vibe-surface-canvas)] px-3 py-2">
              <div className="flex items-center gap-1 border-t border-[var(--vibe-border)] pt-2">
                <input
                  type="file"
                  id="task-attachment"
                  ref={attachmentInputRef}
                  className="hidden"
                  multiple
                  onChange={handleFileAttach}
                />
                <button
                  type="button"
                  onClick={() => attachmentInputRef.current?.click()}
                  disabled={submitting}
                  className="rounded p-1.5 text-[var(--vibe-text-dim)] transition-colors hover:bg-[var(--vibe-surface-soft)] hover:text-[var(--vibe-text-secondary)]"
                  title="附加文件"
                >
                  <Paperclip size={15} />
                </button>
                <div className="ml-1 text-[11px] text-[var(--vibe-text-dim)]">
                  可附加文件，也可直接粘贴图片
                </div>
                {uploadingAttachments && (
                  <div className="ml-2 inline-flex items-center gap-1.5 text-[11px] text-[var(--vibe-text-dim)]">
                    <Loader2 size={11} className="animate-spin" />
                    正在上传
                  </div>
                )}
                {attachments.length > 0 && (
                  <div className="ml-1 flex items-center gap-1.5 flex-wrap">
                    {attachments.map((attachment, i) => (
                      <span key={i} className="flex items-center gap-1 rounded bg-[var(--vibe-surface-soft)] px-2 py-0.5 text-[11px] text-[var(--vibe-text-secondary)]">
                        <Paperclip size={10} />
                        {attachment.name || getAttachmentName(attachment.path)}
                        <button type="button" disabled={submitting} onClick={() => setAttachments(prev => prev.filter((_, j) => j !== i))} className="text-[var(--vibe-text-dim)] hover:text-[var(--vibe-text-primary)]">
                          <X size={10} />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Selectors row */}
          <div className="flex items-center gap-2 flex-wrap">
            {/* Agent selector */}
            <div ref={agentRef} className="relative">
              <button
                type="button"
                onClick={() => setAgentOpen(!agentOpen)}
                disabled={submitting}
                className="flex items-center gap-1.5 rounded-lg border border-[var(--vibe-border)] px-3 py-1.5 text-[12px] text-[var(--vibe-text-secondary)] transition-colors hover:bg-[var(--vibe-surface-soft)] hover:border-[var(--vibe-border-strong)] hover:text-[var(--vibe-text-primary)]"
              >
                <Bot size={12} className="text-[var(--vibe-text-dim)]" />
                <span className="font-mono font-medium">{agentLabel}</span>
                <ChevronDown size={11} className="text-[var(--vibe-text-dim)]" />
              </button>
              {agentOpen && (
                <div className="absolute top-9 left-0 z-50 min-w-[160px] rounded-xl border border-[var(--vibe-border-strong)] bg-[var(--vibe-surface-elevated)] py-1 shadow-xl">
                  {AGENTS.map((a) => (
                    <button
                      key={a.value}
                      type="button"
                      onClick={() => handleAgentChange(a.value)}
                      className={cn(
                        "flex w-full items-center px-4 py-2 text-left font-mono text-[12px] transition-colors hover:bg-[var(--vibe-surface-soft)]",
                        form.agent_type === a.value ? "bg-[var(--vibe-surface-soft)] text-[var(--vibe-accent)]" : "text-[var(--vibe-text-secondary)]"
                      )}
                    >
                      {a.label}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Model selector */}
            <div ref={modelRef} className="relative">
              <button
                type="button"
                onClick={() => setModelOpen(!modelOpen)}
                disabled={submitting}
                className="flex items-center gap-1.5 rounded-lg border border-[var(--vibe-border)] px-3 py-1.5 text-[12px] text-[var(--vibe-text-secondary)] transition-colors hover:bg-[var(--vibe-surface-soft)] hover:border-[var(--vibe-border-strong)] hover:text-[var(--vibe-text-primary)]"
              >
                <Cpu size={12} className="text-[var(--vibe-text-dim)]" />
                <span className="font-mono font-medium">{modelLabel}</span>
                <ChevronDown size={11} className="text-[var(--vibe-text-dim)]" />
              </button>
              {modelOpen && (
                <div className="absolute top-9 left-0 z-50 min-w-[140px] rounded-xl border border-[var(--vibe-border-strong)] bg-[var(--vibe-surface-elevated)] py-1 shadow-xl">
                  {config.models.map((m) => (
                    <button
                      key={m.value}
                      type="button"
                      onClick={() => { setForm({ ...form, model: m.value }); setModelOpen(false) }}
                      className={cn(
                        "flex w-full items-center px-4 py-2 text-left font-mono text-[12px] transition-colors hover:bg-[var(--vibe-surface-soft)]",
                        form.model === m.value ? "bg-[var(--vibe-surface-soft)] text-[var(--vibe-accent)]" : "text-[var(--vibe-text-secondary)]"
                      )}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Permission mode selector */}
            <div ref={permRef} className="relative">
              <button
                type="button"
                onClick={() => setPermOpen(!permOpen)}
                disabled={submitting}
                className="flex items-center gap-1.5 rounded-lg border border-[var(--vibe-border)] px-3 py-1.5 text-[12px] text-[var(--vibe-text-secondary)] transition-colors hover:bg-[var(--vibe-surface-soft)] hover:border-[var(--vibe-border-strong)] hover:text-[var(--vibe-text-primary)]"
              >
                <Shield size={12} className="text-[var(--vibe-text-dim)]" />
                <span className="font-mono font-medium">{permLabel}</span>
                <ChevronDown size={11} className="text-[var(--vibe-text-dim)]" />
              </button>
              {permOpen && (
                <div className="absolute top-9 left-0 z-50 min-w-[150px] rounded-xl border border-[var(--vibe-border-strong)] bg-[var(--vibe-surface-elevated)] py-1 shadow-xl">
                  {config.permissions.map((p) => (
                    <button
                      key={p.value}
                      type="button"
                      onClick={() => { setForm({ ...form, permission_mode: p.value }); setPermOpen(false) }}
                      className={cn(
                        "flex w-full items-center px-4 py-2 text-left font-mono text-[12px] transition-colors hover:bg-[var(--vibe-surface-soft)]",
                        form.permission_mode === p.value ? "bg-[var(--vibe-surface-soft)] text-[var(--vibe-accent)]" : "text-[var(--vibe-text-secondary)]"
                      )}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Plan mode toggle */}
            {config.hasPlan && (
              <button
                type="button"
                onClick={() => setForm({ ...form, use_plan: !form.use_plan })}
                disabled={submitting}
                className={cn(
                  "flex items-center gap-1.5 px-3 py-1.5 border rounded-lg text-[12px] transition-colors",
                  form.use_plan
                    ? "border-purple-600/60 bg-purple-600/10 text-purple-400 hover:bg-purple-600/20"
                    : "border-[var(--vibe-border)] text-[var(--vibe-text-secondary)] hover:bg-[var(--vibe-surface-soft)] hover:border-[var(--vibe-border-strong)] hover:text-[var(--vibe-text-primary)]"
                )}
              >
                <MapIcon size={12} className={form.use_plan ? "text-purple-500" : "text-[var(--vibe-text-dim)]"} />
                <span>PLAN</span>
              </button>
            )}

          </div>

          {!task && (
            <div ref={branchRef} className="relative">
              <button
                type="button"
                onClick={() => setBranchOpen((value) => !value)}
                disabled={submitting}
                className="flex w-full items-center gap-3 rounded-xl border border-[var(--vibe-border)] bg-[var(--vibe-surface)] px-4 py-3 text-left text-[12px] text-[var(--vibe-text-secondary)] transition-colors hover:border-[var(--vibe-border-strong)] hover:bg-[var(--vibe-surface-soft)] hover:text-[var(--vibe-text-primary)]"
              >
                <div className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-amber-500/30 bg-amber-500/10">
                  {branchLoading ? (
                    <Loader2 size={14} className="animate-spin text-amber-400" />
                  ) : (
                    <GitBranch size={14} className="text-amber-400" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-[11px] text-[var(--vibe-text-dim)]">任务分支</div>
                  <div className="truncate font-mono text-[13px] text-[var(--vibe-text-primary)]">{branchLabel}</div>
                </div>
                <ChevronDown size={14} className="shrink-0 text-[var(--vibe-text-dim)]" />
              </button>
              {branchOpen && (
                <div className="absolute top-[calc(100%+8px)] left-0 z-50 w-full overflow-hidden rounded-xl border border-[var(--vibe-border-strong)] bg-[var(--vibe-surface-elevated)] shadow-xl">
                  <div className="border-b border-[var(--vibe-border)] px-3 py-2">
                    <input
                      value={branchQuery}
                      onChange={(e) => setBranchQuery(e.target.value)}
                      disabled={submitting}
                      placeholder="搜索分支..."
                      className="w-full rounded-lg border border-[var(--vibe-border-strong)] bg-[var(--vibe-surface-canvas)] px-3 py-2 text-[12px] text-[var(--vibe-text-primary)] outline-none placeholder:text-[var(--vibe-text-dim)] focus:border-[var(--vibe-accent)]"
                    />
                  </div>
                  <div className="max-h-72 overflow-y-auto py-1">
                    {branchLoading ? (
                      <div className="flex items-center justify-center gap-2 px-3 py-6 text-[12px] text-[var(--vibe-text-dim)]">
                        <Loader2 size={12} className="animate-spin" />
                        加载分支...
                      </div>
                    ) : filteredBranches.length === 0 ? (
                      <div className="px-3 py-6 text-center text-[12px] text-[var(--vibe-text-dim)]">没有匹配的分支</div>
                    ) : (
                      filteredBranches.map((branch) => (
                        <button
                          key={`${branch.scope}:${branch.name}`}
                          type="button"
                          onClick={() => {
                            setForm((prev) => ({ ...prev, base_branch: branch.name }))
                            setBranchOpen(false)
                            setBranchQuery("")
                          }}
                          className={cn(
                            "flex w-full items-center gap-3 px-3 py-2.5 text-left text-[12px] transition-colors hover:bg-[var(--vibe-surface-soft)]",
                            form.base_branch === branch.name ? "bg-[var(--vibe-surface-soft)] text-amber-400" : "text-[var(--vibe-text-primary)]"
                          )}
                        >
                          <GitBranch size={13} className={branch.isCurrent ? "text-amber-400" : "text-[#7a7a74]"} />
                          <div className="min-w-0 flex-1">
                            <div className="truncate font-mono">{branch.name}</div>
                            {branch.upstream && (
                              <div className="truncate text-[10px] text-[var(--vibe-text-dim)]">{branch.upstream}</div>
                            )}
                          </div>
                          {branch.isCurrent && <span className="text-[10px] text-emerald-400">当前</span>}
                        </button>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Action buttons */}
          <div className="flex items-center justify-end gap-3 pt-1">
            <button
              type="button"
              onClick={() => void handleSubmit(false)}
              disabled={!form.title.trim() || uploadingAttachments || submitting}
              className="px-4 py-2 text-[13px] text-[var(--vibe-text-dim)] transition-colors hover:text-[var(--vibe-text-secondary)] disabled:opacity-40"
            >
              <span className="inline-flex items-center gap-1.5">
                {submitAction === "create" ? <Loader2 size={13} className="animate-spin" /> : null}
                仅创建
              </span>
            </button>
            <button
              type="button"
              onClick={() => void handleSubmit(true)}
              disabled={!form.title.trim() || uploadingAttachments || submitting}
              className="rounded-lg bg-[var(--vibe-accent)] px-5 py-2 text-[13px] font-medium text-white shadow-sm transition-colors hover:brightness-110 disabled:opacity-40"
            >
              <span className="inline-flex items-center gap-1.5">
                {submitAction === "run" ? <Loader2 size={13} className="animate-spin" /> : null}
                创建并开始
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  )
})
