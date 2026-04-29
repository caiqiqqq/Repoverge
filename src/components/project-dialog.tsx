"use client"

import { useState, useEffect, useRef } from "react"
import { FolderGit2, FolderOpen, FolderPlus, X, ChevronDown, Loader2, Search } from "lucide-react"
import type { Project, CreateProjectInput } from "@/types"
import { EDITOR_OPTIONS } from "@/lib/editors"
import { scanRepos, validateRepo, type ScannedRepo } from "@/lib/backend/client"
import { EditorIcon } from "@/components/editor-icon"

async function pickDirectory(): Promise<string | null> {
  const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window
  if (!isTauri) return null
  try {
    const { open } = await import("@tauri-apps/plugin-dialog")
    const result = await open({
      directory: true,
      multiple: false,
      title: "选择项目目录",
      canCreateDirectories: true,
    })
    if (typeof result === "string") return result
    return null
  } catch (err) {
    console.error("Tauri dialog error:", err)
    return null
  }
}

function setProjectDialogDebugState(value: string) {
  if (typeof window === "undefined") return
  try {
    window.localStorage.setItem("vibe-debug:project-dialog", value)
  } catch {
    // Ignore debug persistence failures.
  }
}

interface Props {
  project?: Project
  onSave: (data: CreateProjectInput) => void
  onClose: () => void
}

function getFolderName(dir: string) {
  const parts = dir.split(/[\\/]/).filter(Boolean)
  return parts.at(-1) ?? ""
}

export function ProjectDialog({ project, onSave, onClose }: Props) {
  const [step, setStep] = useState<"choice" | "repos" | "form">(project ? "form" : "choice")
  const [mode, setMode] = useState<"import" | "create">("import")
  const [repos, setRepos] = useState<ScannedRepo[]>([])
  const [scanning, setScanning] = useState(false)
  const [showAll, setShowAll] = useState(false)
  const [repoSearch, setRepoSearch] = useState("")
  const [pathError, setPathError] = useState("")
  const [editorOpen, setEditorOpen] = useState(false)
  const editorRef = useRef<HTMLDivElement>(null)
  const [form, setForm] = useState<CreateProjectInput>({
    name: project?.name ?? "",
    description: project?.description ?? "",
    directory: project?.directory ?? "",
    default_agent: project?.default_agent ?? "claude-code",
    preferred_editor: project?.preferred_editor ?? "vscode",
    custom_editor: project?.custom_editor ?? "",
    initialize_git: false,
  })

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose()
    }
    window.addEventListener("keydown", handler)
    return () => window.removeEventListener("keydown", handler)
  }, [onClose])

  useEffect(() => {
    if (step === "repos") {
      setProjectDialogDebugState("repos:enter")
      setScanning(true)
      setPathError("")
      scanRepos()
        .then((data) => {
          setProjectDialogDebugState(`repos:loaded:${Array.isArray(data) ? data.length : -1}`)
          setRepos(Array.isArray(data) ? data.filter((repo) => repo && repo.directory) : [])
          setScanning(false)
        })
        .catch((error) => {
          console.error("scan repos failed:", error)
          setProjectDialogDebugState(`repos:error:${error instanceof Error ? error.message : String(error)}`)
          setRepos([])
          setPathError(error instanceof Error ? error.message : "扫描本地仓库失败")
          setScanning(false)
        })
    }
  }, [step])

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (editorRef.current && !editorRef.current.contains(event.target as Node)) {
        setEditorOpen(false)
      }
    }
    window.addEventListener("mousedown", handleClickOutside)
    return () => window.removeEventListener("mousedown", handleClickOutside)
  }, [])

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!form.name.trim() || !form.directory.trim()) return
    onSave(form)
  }

  const selectedEditor = EDITOR_OPTIONS.find((option) => option.value === form.preferred_editor) ?? EDITOR_OPTIONS[0]
  const safeRepos = Array.isArray(repos) ? repos : []

  const handleImportRepo = async () => {
    setProjectDialogDebugState("manual-import:pick-directory")
    const dir = await pickDirectory()
    if (!dir) return
    setPathError("")
    const { valid, error } = await validateRepo(dir)
    if (!valid) {
      setProjectDialogDebugState(`manual-import:invalid:${error || "invalid"}`)
      setPathError(error || "所选目录不是 Git 仓库")
      return
    }
    setProjectDialogDebugState(`manual-import:valid:${dir}`)
    setMode("import")
    setForm((f) => ({
      ...f,
      directory: dir,
      name: f.name || getFolderName(dir),
      initialize_git: false,
    }))
    setStep("form")
  }

  const selectRepo = (repo: ScannedRepo) => {
    if (!repo?.directory) return
    setProjectDialogDebugState(`repos:selected:${repo.directory}`)
    setMode("import")
    setForm((f) => ({
      ...f,
      directory: repo.directory,
      name: f.name || repo.name || getFolderName(repo.directory),
      initialize_git: false,
    }))
    setStep("form")
  }

  const visibleRepos = (showAll
    ? safeRepos.filter((repo) => {
        const name = repo?.name ?? ""
        const directory = repo?.directory ?? ""
        if (!name && !directory) return false
        if (!repoSearch) return true
        const q = repoSearch.toLowerCase()
        return name.toLowerCase().includes(q) || directory.toLowerCase().includes(q)
      })
    : safeRepos.slice(0, 4)
  ).filter((repo) => !!repo?.directory)

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm" onClick={onClose}>
      <div
        className="w-full max-w-[400px] rounded-2xl border border-[var(--vibe-border-strong)] bg-[var(--vibe-surface-elevated)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {step === "choice" ? (
          <div className="p-6">
            <div className="mb-5 flex items-start justify-between gap-4">
              <div>
                <h2 className="text-[28px] font-semibold leading-none text-[var(--vibe-text-primary)]">创建项目</h2>
                <p className="mt-2 text-sm text-[var(--vibe-text-muted)]">为项目选择或创建一个或多个仓库</p>
              </div>
              <button onClick={onClose} className="rounded p-1 text-[var(--vibe-text-dim)] hover:bg-[var(--vibe-surface-soft)] hover:text-[var(--vibe-text-secondary)]">
                <X size={18} />
              </button>
            </div>

            <div className="space-y-4">
              <button
                type="button"
                onClick={() => setStep("repos")}
                className="w-full rounded-xl border border-[var(--vibe-border)] bg-[var(--vibe-surface)] px-5 py-5 text-left transition-colors hover:border-[var(--vibe-border-strong)] hover:bg-[var(--vibe-surface-soft)]"
              >
                <div className="flex items-start gap-4">
                  <div className="mt-0.5 text-[var(--vibe-text-muted)]">
                    <FolderGit2 size={22} />
                  </div>
                  <div>
                    <div className="text-[18px] font-semibold text-[var(--vibe-text-primary)]">从 Git 仓库导入</div>
                    <div className="mt-2 text-sm text-[var(--vibe-text-muted)]">从你的系统中选择一个已有仓库</div>
                  </div>
                </div>
              </button>

              <button
                type="button"
                onClick={() => {
                  setMode("create")
                  setForm((f) => ({ ...f, initialize_git: true }))
                  setStep("form")
                }}
                className="w-full rounded-xl border border-[var(--vibe-border)] bg-[var(--vibe-surface)] px-5 py-5 text-left transition-colors hover:border-[var(--vibe-border-strong)] hover:bg-[var(--vibe-surface-soft)]"
              >
                <div className="flex items-start gap-4">
                  <div className="mt-0.5 text-[var(--vibe-text-muted)]">
                    <FolderPlus size={22} />
                  </div>
                  <div>
                    <div className="text-[18px] font-semibold text-[var(--vibe-text-primary)]">创建新仓库</div>
                    <div className="mt-2 text-sm text-[var(--vibe-text-muted)]">初始化一个新的 git 仓库</div>
                  </div>
                </div>
              </button>
            </div>
          </div>
        ) : step === "repos" ? (
          <div className="p-6">
            <div className="mb-4 flex items-center justify-between gap-4">
              <h2 className="text-lg font-semibold text-[var(--vibe-text-primary)]">从 Git 仓库导入</h2>
              <button onClick={onClose} className="rounded p-1 text-[var(--vibe-text-dim)] hover:bg-[var(--vibe-surface-soft)] hover:text-[var(--vibe-text-secondary)]">
                <X size={16} />
              </button>
            </div>

            {scanning ? (
              <div className="flex items-center justify-center gap-2 py-8 text-[var(--vibe-text-dim)]">
                <Loader2 size={16} className="animate-spin" />
                <span className="text-sm">正在扫描本地仓库...</span>
              </div>
            ) : safeRepos.length === 0 ? (
              <p className="py-6 text-center text-sm text-[var(--vibe-text-dim)]">未找到本地 Git 仓库</p>
            ) : (
              <div className="space-y-1.5">
                {showAll && safeRepos.length > 4 && (
                  <div className="relative mb-2">
                    <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--vibe-text-dim)]" />
                    <input
                      className="w-full rounded-lg border border-[var(--vibe-border-strong)] bg-[var(--vibe-surface-canvas)] pl-8 pr-3 py-1.5 text-sm text-[var(--vibe-text-primary)] placeholder:text-[var(--vibe-text-dim)] focus:outline-none focus:border-[var(--vibe-accent)] focus:ring-1 focus:ring-[var(--vibe-accent)]"
                      placeholder="搜索仓库..."
                      value={repoSearch}
                      onChange={(e) => setRepoSearch(e.target.value)}
                      autoFocus
                    />
                  </div>
                )}
                <div className="max-h-[240px] overflow-y-auto space-y-1.5">
                  {visibleRepos.map((repo) => (
                    <button
                      key={repo.directory}
                      type="button"
                      onClick={() => selectRepo(repo)}
                      className="w-full flex items-center gap-3 rounded-lg border border-[var(--vibe-border)] bg-[var(--vibe-surface)] px-3 py-2.5 text-left transition-colors hover:border-[var(--vibe-border-strong)] hover:bg-[var(--vibe-surface-soft)]"
                    >
                      <FolderGit2 size={15} className="shrink-0 text-[var(--vibe-text-dim)]" />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm text-[var(--vibe-text-primary)]">{repo.name || getFolderName(repo.directory)}</div>
                        <div className="truncate text-[11px] text-[var(--vibe-text-dim)]">{repo.directory}</div>
                      </div>
                    </button>
                  ))}
                </div>
                {!showAll && safeRepos.length > 4 && (
                  <button
                    type="button"
                    onClick={() => setShowAll(true)}
                    className="flex w-full items-center justify-center gap-1.5 py-2 text-xs text-[var(--vibe-accent)] hover:brightness-110"
                  >
                    <ChevronDown size={13} />
                    显示更多（共 {safeRepos.length} 个）
                  </button>
                )}
              </div>
            )}

            <div className="mt-4 border-t border-[var(--vibe-border)] pt-4">
              <button
                type="button"
                onClick={handleImportRepo}
                className="flex w-full items-center gap-2 rounded-lg border border-dashed border-[var(--vibe-border-strong)] px-3 py-2.5 text-left text-sm text-[var(--vibe-text-muted)] transition-colors hover:border-[var(--vibe-accent)] hover:text-[var(--vibe-text-secondary)]"
              >
                <FolderOpen size={14} className="shrink-0" />
                手动选择路径...
              </button>
              {pathError && (
                <p className="mt-2 text-xs text-red-400">{pathError}</p>
              )}
            </div>
          </div>
        ) : (
          <div className="p-6">
            <div className="mb-4 flex items-center justify-between gap-4">
              <h2 className="text-lg font-semibold text-[var(--vibe-text-primary)]">{project ? "编辑项目" : mode === "create" ? "创建新仓库" : "新增项目"}</h2>
              <button onClick={onClose} className="rounded p-1 text-[var(--vibe-text-dim)] hover:bg-[var(--vibe-surface-soft)] hover:text-[var(--vibe-text-secondary)]">
                <X size={16} />
              </button>
            </div>

            <form onSubmit={handleSubmit} className="space-y-4">
              <label className="block">
                <span className="text-sm text-[var(--vibe-text-muted)]">项目名称 *</span>
                <input
                  className="mt-1 w-full rounded-lg border border-[var(--vibe-border-strong)] bg-[var(--vibe-surface-canvas)] px-3 py-2 text-sm text-[var(--vibe-text-primary)] focus:outline-none focus:border-[var(--vibe-accent)] focus:ring-1 focus:ring-[var(--vibe-accent)]"
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  placeholder="我的项目"
                  required
                />
              </label>

              <div className="block">
                <span className="text-sm text-[var(--vibe-text-muted)]">项目目录 *</span>
                <div className="mt-1 flex gap-2">
                  <input
                    className="min-w-0 flex-1 rounded-lg border border-[var(--vibe-border-strong)] bg-[var(--vibe-surface-canvas)] px-3 py-2 font-mono text-sm text-[var(--vibe-text-primary)] focus:outline-none focus:border-[var(--vibe-accent)] focus:ring-1 focus:ring-[var(--vibe-accent)]"
                    value={form.directory}
                    onChange={(e) => setForm({ ...form, directory: e.target.value })}
                    placeholder="/path/to/project"
                    required
                  />
                  <button
                    type="button"
                    onClick={async () => {
                      const dir = await pickDirectory()
                      if (dir) setForm((f) => ({ ...f, directory: dir, name: f.name || getFolderName(dir) }))
                    }}
                    className="flex shrink-0 items-center gap-1.5 rounded-lg border border-[var(--vibe-border)] bg-[var(--vibe-surface)] px-3 py-2 text-sm text-[var(--vibe-text-secondary)] transition-colors hover:bg-[var(--vibe-surface-soft)]"
                    title="选择文件夹"
                  >
                    <FolderOpen size={14} />
                    浏览
                  </button>
                </div>
              </div>

              <label className="block">
                <span className="text-sm text-[var(--vibe-text-muted)]">描述</span>
                <input
                  className="mt-1 w-full rounded-lg border border-[var(--vibe-border-strong)] bg-[var(--vibe-surface-canvas)] px-3 py-2 text-sm text-[var(--vibe-text-primary)] focus:outline-none focus:border-[var(--vibe-accent)] focus:ring-1 focus:ring-[var(--vibe-accent)]"
                  value={form.description}
                  onChange={(e) => setForm({ ...form, description: e.target.value })}
                  placeholder="项目描述（可选）"
                />
              </label>

              <label className="block">
                <span className="text-sm text-[var(--vibe-text-muted)]">默认编辑器</span>
                <div ref={editorRef} className="relative mt-1">
                  <button
                    type="button"
                    onClick={() => setEditorOpen((value) => !value)}
                    className="flex w-full items-center gap-3 rounded-lg border border-[var(--vibe-border-strong)] bg-[var(--vibe-surface-canvas)] px-3 py-2 text-sm text-[var(--vibe-text-primary)] focus:outline-none focus:border-[var(--vibe-accent)] focus:ring-1 focus:ring-[var(--vibe-accent)]"
                  >
                    <EditorIcon editor={selectedEditor.value} className="h-6 w-6 rounded-lg" />
                    <span className="flex-1 text-left">{selectedEditor.label}</span>
                    <ChevronDown size={14} className="text-[var(--vibe-text-dim)]" />
                  </button>
                  {editorOpen && (
                    <div className="absolute left-0 top-[calc(100%+6px)] z-50 max-h-72 w-full overflow-y-auto rounded-xl border border-[var(--vibe-border-strong)] bg-[var(--vibe-surface-elevated)] py-1 shadow-xl">
                      {EDITOR_OPTIONS.map((option) => (
                        <button
                          key={option.value}
                          type="button"
                          onClick={() => {
                            setForm({ ...form, preferred_editor: option.value })
                            setEditorOpen(false)
                          }}
                          className="flex w-full items-center gap-3 px-3 py-2 text-left text-sm text-[var(--vibe-text-primary)] transition-colors hover:bg-[var(--vibe-surface-soft)]"
                        >
                          <EditorIcon editor={option.value} className="h-6 w-6 rounded-lg" />
                          <span className="flex-1">{option.label}</span>
                          {form.preferred_editor === option.value && <span className="text-xs text-amber-400">✓</span>}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </label>

              {form.preferred_editor === "custom" && (
                <label className="block">
                  <span className="text-sm text-[var(--vibe-text-muted)]">自定义编辑器</span>
                  <input
                    className="mt-1 w-full rounded-lg border border-[var(--vibe-border-strong)] bg-[var(--vibe-surface-canvas)] px-3 py-2 text-sm text-[var(--vibe-text-primary)] focus:outline-none focus:border-[var(--vibe-accent)] focus:ring-1 focus:ring-[var(--vibe-accent)]"
                    value={form.custom_editor}
                    onChange={(e) => setForm({ ...form, custom_editor: e.target.value })}
                    placeholder="输入应用名称或命令"
                  />
                </label>
              )}

              <div className="flex justify-end gap-3 pt-2">
                <button type="button" onClick={onClose} className="px-4 py-2 text-sm text-[var(--vibe-text-muted)] hover:text-[var(--vibe-text-secondary)]">
                  取消
                </button>
                <button type="submit" className="rounded-lg bg-[var(--vibe-accent)] px-4 py-2 text-sm font-medium text-white hover:brightness-110">
                  {project ? "保存" : "创建"}
                </button>
              </div>
            </form>
          </div>
        )}
      </div>
    </div>
  )
}
