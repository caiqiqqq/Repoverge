"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import { BookOpen, ChevronRight, FolderOpen, RefreshCw, Search } from "lucide-react"
import { toast } from "sonner"
import {
  disableSkillForAgent,
  enableSkillForAgent,
  getSkillAgentLinks,
  openFolder,
  readSkillFile,
  searchSkills,
  type FileReadResponse,
  type SkillAgentLinkStatus,
  type SkillSearchItem,
} from "@/lib/backend/client"
import { cn } from "@/lib/utils"

type SkillEngine = "claude" | "codex" | "gemini" | "agents"
type NativeAgent = "codex-cli" | "claude-code" | "gemini-cli"
type DetailTab = "overview" | "preview"
type SkillScopeFilter = "all" | "project" | "global"

const ENGINE_OPTIONS: Array<{ id: SkillEngine; label: string; hint: string }> = [
  { id: "claude", label: "Claude", hint: ".claude/skills" },
  { id: "codex", label: "Codex", hint: ".codex/skills" },
  { id: "gemini", label: "Gemini", hint: ".gemini/skills" },
  { id: "agents", label: "Agents", hint: ".agents/skills" },
]

function normalizePath(value: string) {
  return value.replace(/\\/g, "/").toLowerCase()
}

function resolveSkillEngine(skill: SkillSearchItem): SkillEngine | null {
  const source = skill.source.toLowerCase()
  const path = normalizePath(skill.path)
  if (source.includes("claude") || path.includes("/.claude/skills/")) return "claude"
  if (source.includes("codex") || path.includes("/.codex/skills/")) return "codex"
  if (source.includes("gemini") || path.includes("/.gemini/skills/")) return "gemini"
  if (source.includes("agents") || path.includes("/.agents/skills/")) return "agents"
  return null
}

function sourceScopeValue(source: string): Exclude<SkillScopeFilter, "all"> | null {
  if (source.startsWith("project_")) return "project"
  if (source.startsWith("global_")) return "global"
  return null
}

function sourceScopeLabel(source: string) {
  const scope = sourceScopeValue(source)
  if (scope === "project") return "项目"
  if (scope === "global") return "全局"
  return "其他"
}

function sourceEngineLabel(skill: SkillSearchItem) {
  const resolved = resolveSkillEngine(skill)
  return ENGINE_OPTIONS.find((option) => option.id === resolved)?.label ?? "未知来源"
}

function formatSkillRoot(path: string) {
  const normalized = path.replace(/\\/g, "/")
  const index = normalized.lastIndexOf("/SKILL.md")
  if (index >= 0) return normalized.slice(0, index)
  return normalized
}

type Props = {
  projectDirectory?: string
  projectName?: string
}

const NATIVE_AGENT_OPTIONS: Array<{ id: NativeAgent; label: string }> = [
  { id: "codex-cli", label: "Codex" },
  { id: "claude-code", label: "Claude" },
  { id: "gemini-cli", label: "Gemini" },
]

const SCOPE_OPTIONS: Array<{ id: SkillScopeFilter; label: string }> = [
  { id: "all", label: "全部" },
  { id: "project", label: "项目" },
  { id: "global", label: "全局" },
]

export function SkillsSettingsPanel({ projectDirectory, projectName }: Props) {
  const [skills, setSkills] = useState<SkillSearchItem[]>([])
  const [loading, setLoading] = useState(false)
  const [query, setQuery] = useState("")
  const [engine, setEngine] = useState<SkillEngine>("codex")
  const [scopeFilter, setScopeFilter] = useState<SkillScopeFilter>("all")
  const [manageAgent, setManageAgent] = useState<NativeAgent>("codex-cli")
  const [selectedPath, setSelectedPath] = useState<string | null>(null)
  const [preview, setPreview] = useState<FileReadResponse | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [detailTab, setDetailTab] = useState<DetailTab>("overview")
  const [linkStatuses, setLinkStatuses] = useState<SkillAgentLinkStatus[]>([])
  const [linkLoading, setLinkLoading] = useState(false)
  const [busyAgentType, setBusyAgentType] = useState<string | null>(null)

  const refreshSkills = useCallback(async (options?: { preferredPath?: string | null; preferredName?: string | null }) => {
    if (!projectDirectory) return
    setLoading(true)
    try {
      const result = await searchSkills(projectDirectory, "")
      setSkills(result.items)
      setSelectedPath((current) => {
        const preferredPath = options?.preferredPath ?? current
        if (preferredPath && result.items.some((item) => item.path === preferredPath)) return preferredPath
        const preferredName = options?.preferredName?.trim().toLowerCase()
        if (preferredName) {
          const matched = result.items.find((item) => item.name.trim().toLowerCase() === preferredName)
          if (matched) return matched.path
        }
        return result.items[0]?.path ?? null
      })
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "读取技能失败")
    } finally {
      setLoading(false)
    }
  }, [projectDirectory])

  useEffect(() => {
    void refreshSkills()
  }, [refreshSkills])

  const filteredSkills = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase()
    return skills.filter((skill) => {
      if (resolveSkillEngine(skill) !== engine) return false
      if (scopeFilter !== "all" && sourceScopeValue(skill.source) !== scopeFilter) return false
      if (!normalizedQuery) return true
      return (
        skill.name.toLowerCase().includes(normalizedQuery) ||
        skill.path.toLowerCase().includes(normalizedQuery) ||
        (skill.description ?? "").toLowerCase().includes(normalizedQuery)
      )
    })
  }, [engine, query, scopeFilter, skills])

  const selectedSkill = useMemo(
    () => filteredSkills.find((item) => item.path === selectedPath) ?? filteredSkills[0] ?? null,
    [filteredSkills, selectedPath],
  )

  useEffect(() => {
    if (!projectDirectory) return

    const handleWindowFocus = () => {
      void refreshSkills({
        preferredPath: selectedPath,
        preferredName: selectedSkill?.name ?? null,
      })
    }

    window.addEventListener("focus", handleWindowFocus)
    return () => {
      window.removeEventListener("focus", handleWindowFocus)
    }
  }, [projectDirectory, refreshSkills, selectedPath, selectedSkill])

  useEffect(() => {
    if (!selectedSkill) {
      setPreview(null)
      setLinkStatuses([])
      return
    }
    if (!projectDirectory) return

    let cancelled = false
    setPreviewLoading(true)
    void readSkillFile(projectDirectory, selectedSkill.path)
      .then((result) => {
        if (!cancelled) {
          setPreview(result)
        }
      })
      .catch((error) => {
        if (!cancelled) {
          setPreview(null)
          toast.error(error instanceof Error ? error.message : "读取技能预览失败")
        }
      })
      .finally(() => {
        if (!cancelled) {
          setPreviewLoading(false)
        }
      })

    return () => {
      cancelled = true
    }
  }, [projectDirectory, selectedSkill])

  useEffect(() => {
    if (!selectedSkill || !projectDirectory) {
      setLinkStatuses([])
      return
    }
    let cancelled = false
    setLinkLoading(true)
    void getSkillAgentLinks(projectDirectory, selectedSkill.path)
      .then((items) => {
        if (!cancelled) {
          setLinkStatuses(items)
        }
      })
      .catch((error) => {
        if (!cancelled) {
          setLinkStatuses([])
          toast.error(error instanceof Error ? error.message : "读取技能启用状态失败")
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLinkLoading(false)
        }
      })
    return () => {
      cancelled = true
    }
  }, [projectDirectory, selectedSkill])

  useEffect(() => {
    if (!selectedSkill) return
    setSelectedPath(selectedSkill.path)
    setDetailTab("overview")
  }, [selectedSkill])

  const toggleAgentLink = useCallback(async (agentType: NativeAgent, enabled: boolean) => {
    if (!projectDirectory || !selectedSkill) return
    setBusyAgentType(agentType)
    try {
      const selectedName = selectedSkill.name
      const nextStatus = enabled
        ? await disableSkillForAgent(projectDirectory, selectedSkill.path, agentType)
        : await enableSkillForAgent(projectDirectory, selectedSkill.path, agentType)
      setLinkStatuses((current) => {
        const rest = current.filter((item) => item.agentType !== agentType)
        return [...rest, nextStatus].sort((left, right) => left.agentType.localeCompare(right.agentType))
      })
      await refreshSkills({
        preferredName: selectedName,
      })
      toast.success(enabled ? "已从原生技能目录移除" : "已同步到原生技能目录")
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "更新技能状态失败")
    } finally {
      setBusyAgentType(null)
    }
  }, [projectDirectory, refreshSkills, selectedSkill])

  const currentManageAgent = useMemo(
    () => NATIVE_AGENT_OPTIONS.find((option) => option.id === manageAgent) ?? NATIVE_AGENT_OPTIONS[0],
    [manageAgent],
  )

  const currentLinkStatus = useMemo(
    () => linkStatuses.find((item) => item.agentType === manageAgent) ?? null,
    [linkStatuses, manageAgent],
  )

  const currentLinkEnabled = currentLinkStatus?.enabled ?? false
  const currentLinkPending = busyAgentType === manageAgent
  const currentSourceEngineLabel = selectedSkill ? sourceEngineLabel(selectedSkill) : null

  return (
    <div className="max-w-5xl space-y-4">
      <div className="repo-settings-panel rounded-[24px] border border-[var(--vibe-border)] bg-[var(--vibe-surface-elevated)] p-6 shadow-[0_14px_34px_rgba(65,46,20,0.08)]">
        <div className="flex flex-wrap items-start justify-between gap-4 pb-5">
          <div>
            <h3 className="text-[24px] font-semibold tracking-[-0.02em] text-[var(--vibe-text-primary)]">Skills</h3>
            <p className="mt-2 text-[13px] leading-6 text-[var(--vibe-text-dim)]">
              统一查看当前项目可用的技能目录。这里展示的是软件实际会扫描到的技能，不是静态说明。
            </p>
          </div>
          <button
            type="button"
            onClick={() => void refreshSkills()}
            className="inline-flex items-center gap-2 rounded-xl border border-[var(--vibe-border)] bg-[var(--vibe-surface)] px-3 py-2 text-[12px] text-[var(--vibe-text-secondary)] transition-colors hover:bg-[var(--vibe-surface-soft)]"
          >
            <RefreshCw size={13} className={cn(loading && "animate-spin")} />
            刷新
          </button>
        </div>

        {!projectDirectory ? (
          <div className="repo-settings-note rounded-2xl border border-[var(--vibe-border)] bg-[var(--vibe-surface)] px-4 py-3 text-[12px] leading-6 text-[var(--vibe-text-dim)]">
            先选中一个项目，再打开设置页查看技能。这样才能同时识别项目级和全局级 skills。
          </div>
        ) : (
          <>
            <div className="mt-5 space-y-5">
              <div className="rounded-2xl border border-[var(--vibe-border)] bg-[var(--vibe-surface)] px-5 py-5">
                <div className="space-y-4">
                  <div className="grid gap-3 md:grid-cols-3">
                    <label className="space-y-2">
                      <div className="text-[12px] font-medium text-[var(--vibe-text-secondary)]">来源</div>
                      <div className="relative">
                        <select
                          value={engine}
                          onChange={(event) => setEngine(event.target.value as SkillEngine)}
                          className="h-11 w-full appearance-none rounded-xl border border-[var(--vibe-border-strong)] bg-[var(--vibe-surface-canvas)] px-4 pr-10 text-[13px] text-[var(--vibe-text-primary)] outline-none transition-colors focus:border-[var(--vibe-accent)]"
                        >
                          {ENGINE_OPTIONS.map((option) => (
                            <option key={option.id} value={option.id}>
                              {option.label}
                            </option>
                          ))}
                        </select>
                        <ChevronRight
                          size={16}
                          className="pointer-events-none absolute right-4 top-1/2 -translate-y-1/2 rotate-90 text-[var(--vibe-text-faint)]"
                        />
                      </div>
                    </label>

                  <label className="space-y-2">
                    <div className="text-[12px] font-medium text-[var(--vibe-text-secondary)]">范围</div>
                    <div className="relative">
                      <select
                        value={scopeFilter}
                        onChange={(event) => setScopeFilter(event.target.value as SkillScopeFilter)}
                        className="h-11 w-full appearance-none rounded-xl border border-[var(--vibe-border-strong)] bg-[var(--vibe-surface-canvas)] px-4 pr-10 text-[13px] text-[var(--vibe-text-primary)] outline-none transition-colors focus:border-[var(--vibe-accent)]"
                      >
                        {SCOPE_OPTIONS.map((option) => (
                          <option key={option.id} value={option.id}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                      <ChevronRight
                        size={16}
                        className="pointer-events-none absolute right-4 top-1/2 -translate-y-1/2 rotate-90 text-[var(--vibe-text-faint)]"
                      />
                    </div>
                  </label>

                  <label className="space-y-2">
                    <div className="text-[12px] font-medium text-[var(--vibe-text-secondary)]">同步到</div>
                    <div className="relative">
                      <select
                        value={manageAgent}
                        onChange={(event) => setManageAgent(event.target.value as NativeAgent)}
                        className="h-11 w-full appearance-none rounded-xl border border-[var(--vibe-border-strong)] bg-[var(--vibe-surface-canvas)] px-4 pr-10 text-[13px] text-[var(--vibe-text-primary)] outline-none transition-colors focus:border-[var(--vibe-accent)]"
                      >
                        {NATIVE_AGENT_OPTIONS.map((option) => (
                          <option key={option.id} value={option.id}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                      <ChevronRight
                        size={16}
                        className="pointer-events-none absolute right-4 top-1/2 -translate-y-1/2 rotate-90 text-[var(--vibe-text-faint)]"
                      />
                    </div>
                  </label>
                  </div>

                  <div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_auto] xl:items-end">
                    <label className="space-y-2">
                      <div className="text-[12px] font-medium text-[var(--vibe-text-secondary)]">搜索</div>
                      <div className="relative">
                        <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--vibe-text-faint)]" />
                        <input
                          value={query}
                          onChange={(event) => setQuery(event.target.value)}
                          placeholder="搜索技能名或路径"
                          className="h-11 w-full rounded-xl border border-[var(--vibe-border-strong)] bg-[var(--vibe-surface-canvas)] pl-9 pr-3 text-[13px] text-[var(--vibe-text-primary)] outline-none transition-colors focus:border-[var(--vibe-accent)]"
                        />
                      </div>
                    </label>

                    <div className="flex flex-wrap items-center justify-end gap-2 xl:flex-nowrap">
                      <button
                        type="button"
                        onClick={() => void refreshSkills()}
                        className="inline-flex h-11 shrink-0 items-center gap-2 rounded-xl border border-[var(--vibe-border)] bg-[var(--vibe-surface-canvas)] px-4 text-[12px] text-[var(--vibe-text-secondary)] transition-colors hover:bg-[var(--vibe-surface-soft)]"
                      >
                        <RefreshCw size={13} className={cn(loading && "animate-spin")} />
                        刷新
                      </button>
                      <button
                        type="button"
                        disabled={!selectedSkill}
                        onClick={() => {
                          if (!selectedSkill) return
                          void openFolder({ directory: formatSkillRoot(selectedSkill.path), reveal: false }).catch((error) => {
                            toast.error(error instanceof Error ? error.message : "打开目录失败")
                          })
                        }}
                        className="inline-flex h-11 shrink-0 items-center gap-2 rounded-xl border border-[var(--vibe-border)] bg-[var(--vibe-surface-canvas)] px-4 text-[12px] text-[var(--vibe-text-secondary)] transition-colors hover:bg-[var(--vibe-surface-soft)] disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        <FolderOpen size={13} />
                        打开目录
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              <div className="rounded-2xl border border-[var(--vibe-border)] bg-[var(--vibe-surface)] p-4">
                <div className="mb-4 flex flex-col gap-3 px-1 sm:flex-row sm:items-center sm:justify-between">
                  <div className="space-y-1">
                    <div className="text-[12px] text-[var(--vibe-text-dim)]">
                      {loading ? "正在扫描技能…" : `共 ${filteredSkills.length} 个技能`}
                    </div>
                    <div className="text-[11px] text-[var(--vibe-text-faint)]">
                      当前管理目标：{currentManageAgent.label}
                    </div>
                  </div>
                  <div className="inline-flex w-fit rounded-xl border border-[var(--vibe-border)] bg-[var(--vibe-surface-canvas)] p-1">
                    <button
                      type="button"
                      onClick={() => setDetailTab("overview")}
                      className={cn(
                        "rounded-lg px-3 py-1.5 text-[11px] transition-colors",
                        detailTab === "overview"
                          ? "bg-[var(--vibe-surface-soft)] text-[var(--vibe-text-primary)]"
                          : "text-[var(--vibe-text-dim)] hover:text-[var(--vibe-text-primary)]",
                      )}
                    >
                      概览
                    </button>
                    <button
                      type="button"
                      onClick={() => setDetailTab("preview")}
                      className={cn(
                        "rounded-lg px-3 py-1.5 text-[11px] transition-colors",
                        detailTab === "preview"
                          ? "bg-[var(--vibe-surface-soft)] text-[var(--vibe-text-primary)]"
                          : "text-[var(--vibe-text-dim)] hover:text-[var(--vibe-text-primary)]",
                      )}
                    >
                      预览
                    </button>
                  </div>
                </div>

                {filteredSkills.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-[var(--vibe-border)] bg-[var(--vibe-surface-canvas)] px-4 py-12 text-center text-[12px] text-[var(--vibe-text-dim)]">
                    当前筛选下没有技能。
                  </div>
                ) : (
                  <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
                    {filteredSkills.map((skill) => (
                      <button
                        key={skill.path}
                        type="button"
                        onClick={() => setSelectedPath(skill.path)}
                        className={cn(
                          "group flex min-h-[196px] flex-col rounded-2xl border bg-[var(--vibe-surface-canvas)] p-4 text-left transition-all",
                          selectedSkill?.path === skill.path
                            ? "border-[var(--vibe-accent)] shadow-[0_0_0_1px_var(--vibe-accent)]"
                            : "border-[var(--vibe-border)] hover:border-[var(--vibe-border-strong)] hover:bg-[var(--vibe-surface-soft)]",
                        )}
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex items-center gap-3">
                            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[var(--vibe-border)] bg-[var(--vibe-surface)] text-[var(--vibe-text-secondary)]">
                              <BookOpen size={15} />
                            </div>
                            <div className="min-w-0">
                              <div className="truncate text-[15px] font-semibold text-[var(--vibe-text-primary)]">
                                {skill.name}
                              </div>
                              <div className="mt-1 text-[11px] text-[var(--vibe-text-faint)]">
                                {sourceScopeLabel(skill.source)} · {sourceEngineLabel(skill)}
                              </div>
                            </div>
                          </div>
                          <ChevronRight size={16} className="shrink-0 text-[var(--vibe-text-faint)] transition-transform group-hover:translate-x-0.5" />
                        </div>

                        <div className="mt-4 line-clamp-3 text-[12px] leading-6 text-[var(--vibe-text-dim)]">
                          {skill.description || "暂无技能描述。"}
                        </div>

                        <div className="mt-4 flex flex-wrap gap-2">
                          <span className="rounded-full border border-[var(--vibe-border)] bg-[var(--vibe-surface)] px-2.5 py-1 text-[10px] font-medium text-[var(--vibe-text-secondary)]">
                            {sourceEngineLabel(skill)}
                          </span>
                          <span className="rounded-full border border-[var(--vibe-border)] bg-[var(--vibe-surface)] px-2.5 py-1 text-[10px] font-medium text-[var(--vibe-text-secondary)]">
                            {sourceScopeLabel(skill.source)}
                          </span>
                        </div>

                        {selectedSkill?.path === skill.path && detailTab === "overview" && (
                          <div className="mt-4 rounded-xl border border-[var(--vibe-border)] bg-[var(--vibe-surface)] p-3">
                            <div className="mb-2 flex items-center justify-between gap-3">
                              <div className="text-[11px] font-medium text-[var(--vibe-text-primary)]">
                                当前目标状态
                              </div>
                              <div className="text-[10px] text-[var(--vibe-text-faint)]">
                                {currentManageAgent.label}
                              </div>
                            </div>
                            <div className="space-y-2 rounded-lg border border-[var(--vibe-border)] bg-[var(--vibe-surface-canvas)] px-3 py-3">
                              <div className="flex items-center justify-between gap-3">
                                <div className="text-[11px] text-[var(--vibe-text-secondary)]">
                                  {currentLinkEnabled ? "已同步到当前目标" : "尚未同步到当前目标"}
                                </div>
                                {currentLinkPending && (
                                  <span className="text-[9px] text-[var(--vibe-text-faint)]">处理中</span>
                                )}
                              </div>
                              {currentLinkStatus?.targetPath && (
                                <div className="break-all text-[10px] leading-5 text-[var(--vibe-text-faint)]">
                                  {currentLinkStatus.targetPath}
                                </div>
                              )}
                              <button
                                type="button"
                                disabled={!selectedSkill || currentLinkPending || linkLoading}
                                onClick={(event) => {
                                  event.stopPropagation()
                                  void toggleAgentLink(manageAgent, currentLinkEnabled)
                                }}
                                className={cn(
                                  "inline-flex h-8 w-full items-center justify-center rounded-lg border px-3 text-[11px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-60",
                                  currentLinkEnabled
                                    ? "border-[var(--vibe-border)] bg-[var(--vibe-surface)] text-[var(--vibe-text-secondary)] hover:bg-[var(--vibe-surface-soft)]"
                                    : "border-[var(--vibe-accent)] bg-[var(--vibe-accent)]/10 text-[var(--vibe-accent)] hover:bg-[var(--vibe-accent)]/15",
                                )}
                              >
                                {currentLinkEnabled ? `从 ${currentManageAgent.label} 移除` : `同步到 ${currentManageAgent.label}`}
                              </button>
                            </div>
                          </div>
                        )}

                        <div className="mt-auto break-all pt-4 text-[11px] leading-5 text-[var(--vibe-text-faint)]">
                          {formatSkillRoot(skill.path)}
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {selectedSkill && (
                <div className="rounded-2xl border border-[var(--vibe-border)] bg-[var(--vibe-surface)] p-4">
                  {detailTab === "overview" ? (
                    <div className="space-y-4">
                      <div className="rounded-2xl border border-[var(--vibe-border)] bg-[var(--vibe-surface-canvas)]">
                        <div className="border-b border-[var(--vibe-border)] px-4 py-3 text-[12px] font-medium text-[var(--vibe-text-primary)]">
                          技能信息
                        </div>
                        <div className="grid grid-cols-[88px_minmax(0,1fr)] gap-x-4 gap-y-3 px-4 py-4 text-[12px] leading-6">
                          <div className="text-[var(--vibe-text-faint)]">名称</div>
                          <div className="text-[var(--vibe-text-primary)]">{selectedSkill.name}</div>
                          <div className="text-[var(--vibe-text-faint)]">来源</div>
                          <div className="text-[var(--vibe-text-primary)]">{sourceScopeLabel(selectedSkill.source)}</div>
                          <div className="text-[var(--vibe-text-faint)]">来源助手</div>
                          <div className="text-[var(--vibe-text-primary)]">{currentSourceEngineLabel}</div>
                          <div className="text-[var(--vibe-text-faint)]">当前目标</div>
                          <div className="text-[var(--vibe-text-primary)]">{currentManageAgent.label}</div>
                          <div className="text-[var(--vibe-text-faint)]">同步状态</div>
                          <div className="text-[var(--vibe-text-primary)]">{currentLinkEnabled ? "已同步" : "未同步"}</div>
                          <div className="text-[var(--vibe-text-faint)]">目标路径</div>
                          <div className="break-all text-[var(--vibe-text-dim)]">
                            {currentLinkStatus?.targetPath || "当前目标尚未生成同步目录"}
                          </div>
                          <div className="text-[var(--vibe-text-faint)]">目录</div>
                          <div className="break-all text-[var(--vibe-text-dim)]">{formatSkillRoot(selectedSkill.path)}</div>
                          <div className="text-[var(--vibe-text-faint)]">文件</div>
                          <div className="break-all text-[var(--vibe-text-dim)]">{selectedSkill.path}</div>
                          <div className="text-[var(--vibe-text-faint)]">描述</div>
                          <div className="text-[var(--vibe-text-primary)]">{selectedSkill.description || "暂无描述"}</div>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="rounded-2xl border border-[var(--vibe-border)] bg-[var(--vibe-surface-canvas)]">
                      <div className="border-b border-[var(--vibe-border)] px-4 py-3 text-[12px] font-medium text-[var(--vibe-text-primary)]">
                        SKILL.md 预览
                      </div>
                      <div className="max-h-[560px] overflow-auto px-4 py-4">
                        {previewLoading ? (
                          <div className="text-[12px] text-[var(--vibe-text-dim)]">正在读取技能内容…</div>
                        ) : preview?.content ? (
                          <>
                            <pre className="whitespace-pre-wrap break-words text-[12px] leading-6 text-[var(--vibe-text-secondary)]">
                              {preview.content}
                            </pre>
                            {preview.truncated && (
                              <div className="mt-3 text-[11px] text-[var(--vibe-text-faint)]">
                                内容较长，当前只显示前一部分。
                              </div>
                            )}
                          </>
                        ) : (
                          <div className="text-[12px] text-[var(--vibe-text-dim)]">选择左侧技能后查看内容。</div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
