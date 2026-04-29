"use client"

import { startTransition, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { BookOpen, FileCode2, FolderTree, GitCommitHorizontal, Loader2 } from "lucide-react"
import { getGitStatus, searchProjectFiles, searchSkills, type ProjectFileSearchItem, type SkillSearchItem } from "@/lib/backend/client"
import { cn } from "@/lib/utils"

type MentionOption =
  | {
      id: string
      kind: "file" | "directory"
      label: string
      description: string
      value: string
    }
  | {
      id: string
      kind: "skill"
      label: string
      description: string
      value: string
    }
  | {
      id: "diff"
      kind: "diff"
      label: string
      description: string
      value: string
    }

type ContextMentionTextareaProps = {
  value: string
  onChange: (value: string) => void
  projectDirectory?: string
  placeholder?: string
  disabled?: boolean
  rows?: number
  minHeight?: number
  maxHeight?: number
  textareaClassName?: string
  panelClassName?: string
  textareaRef?: { current: HTMLTextAreaElement | null }
  onKeyDown?: (event: React.KeyboardEvent<HTMLTextAreaElement>) => void
  onPaste?: (event: React.ClipboardEvent<HTMLTextAreaElement>) => void
}

type MentionState = {
  trigger: "@" | "$"
  start: number
  end: number
  query: string
}

function resolveMentionState(value: string, caret: number): MentionState | null {
  if (caret < 0 || caret > value.length) return null

  let start = caret - 1
  while (start >= 0) {
    const char = value[start]
    if (char === "\n" || char === "\r" || char === "\t" || char === " ") break
    start -= 1
  }

  const tokenStart = start + 1
  const token = value.slice(tokenStart, caret)
  const trigger = token[0]
  if (trigger !== "@" && trigger !== "$") return null
  if (token.length > 1 && /\s/.test(token)) return null

  return {
    trigger: trigger as "@" | "$",
    start: tokenStart,
    end: caret,
    query: token.slice(1),
  }
}

function formatMentionValue(item: MentionOption) {
  if (item.kind === "diff") return "@diff"
  if (item.kind === "skill") return `$${item.value}`
  if (item.kind === "directory") return `@${item.value}/`
  return `@${item.value}`
}

function mapSearchItem(item: ProjectFileSearchItem): MentionOption {
  return {
    id: `${item.kind}:${item.path}`,
    kind: item.kind,
    label: item.path,
    description: item.kind === "directory" ? "文件夹范围" : "项目文件",
    value: item.path,
  }
}

function mapSkillItem(item: SkillSearchItem): MentionOption {
  return {
    id: `skill:${item.path}`,
    kind: "skill",
    label: item.name,
    description: item.description?.trim() || item.source || "技能",
    value: item.name,
  }
}

export function ContextMentionTextarea({
  value,
  onChange,
  projectDirectory,
  placeholder,
  disabled,
  rows = 1,
  minHeight,
  maxHeight,
  textareaClassName,
  panelClassName,
  textareaRef,
  onKeyDown,
  onPaste,
}: ContextMentionTextareaProps) {
  const localRef = useRef<HTMLTextAreaElement | null>(null)
  const mentionRef = useRef<MentionState | null>(null)
  const searchTimerRef = useRef<number | null>(null)
  const draftValueRef = useRef(value)
  const [mentionState, setMentionState] = useState<MentionState | null>(null)
  const [loading, setLoading] = useState(false)
  const [options, setOptions] = useState<MentionOption[]>([])
  const [selectedIndex, setSelectedIndex] = useState(0)
  const [draftValue, setDraftValue] = useState(value)
  const [isComposing, setIsComposing] = useState(false)

  useEffect(() => {
    if (value === draftValueRef.current) return
    draftValueRef.current = value
    setDraftValue(value)
  }, [value])

  const assignTextareaRef = useCallback((node: HTMLTextAreaElement | null) => {
    localRef.current = node
    if (textareaRef) {
      textareaRef.current = node
    }
  }, [textareaRef])

  const clearMentionUi = useCallback(() => {
    mentionRef.current = null
    setMentionState((current) => current ? null : current)
    setOptions((current) => current.length > 0 ? [] : current)
    setLoading((current) => current ? false : current)
    setSelectedIndex(0)
  }, [])

  const syncMentionState = useCallback((nextValue: string, caret: number | null | undefined) => {
    if (!projectDirectory || typeof caret !== "number") {
      clearMentionUi()
      return
    }

    const nextMention = resolveMentionState(nextValue, caret)
    const previousMention = mentionRef.current
    mentionRef.current = nextMention
    const isSameMention =
      previousMention?.start === nextMention?.start &&
      previousMention?.end === nextMention?.end &&
      previousMention?.query === nextMention?.query

    if (!isSameMention) {
      setMentionState(nextMention)
    }

    if (!nextMention) {
      setOptions((current) => current.length > 0 ? [] : current)
      setLoading((current) => current ? false : current)
    }
  }, [clearMentionUi, projectDirectory])

  useEffect(() => {
    if (!mentionState || !projectDirectory) return

    if (mentionState.trigger === "$") {
      if (searchTimerRef.current) {
        window.clearTimeout(searchTimerRef.current)
      }

      let cancelled = false
      searchTimerRef.current = window.setTimeout(() => {
        const loadSkills = async () => {
          setLoading(true)
          try {
            const result = await searchSkills(projectDirectory, mentionState.query)
            if (cancelled) return
            setOptions(result.items.map(mapSkillItem))
            setSelectedIndex(0)
          } catch {
            if (cancelled) return
            setOptions([])
            setSelectedIndex(0)
          } finally {
            if (!cancelled) {
              setLoading(false)
            }
          }
        }

        void loadSkills()
      }, 120)

      return () => {
        cancelled = true
        if (searchTimerRef.current) {
          window.clearTimeout(searchTimerRef.current)
          searchTimerRef.current = null
        }
      }
    }

    const normalizedQuery = mentionState.query.trim().toLowerCase()
    const shouldIncludeDiff =
      normalizedQuery === "" ||
      "diff".includes(normalizedQuery) ||
      "recent".includes(normalizedQuery) ||
      "改动".includes(normalizedQuery)

    if (searchTimerRef.current) {
      window.clearTimeout(searchTimerRef.current)
    }

    let cancelled = false

    searchTimerRef.current = window.setTimeout(() => {
      const loadOptions = async () => {
        setLoading(true)
        try {
          const [searchResult, gitStatus] = await Promise.all([
            searchProjectFiles(projectDirectory, mentionState.query),
            shouldIncludeDiff ? getGitStatus({ directory: projectDirectory }).catch(() => null) : Promise.resolve(null),
          ])

          if (cancelled) return

          const nextOptions = searchResult.items.map(mapSearchItem)
          const changeCount =
            (gitStatus?.workingFiles?.length ?? 0) +
            (gitStatus?.stagedFiles?.length ?? 0) +
            (gitStatus?.committedFiles?.length ?? 0)

          if (shouldIncludeDiff) {
            nextOptions.unshift({
              id: "diff",
              kind: "diff",
              label: "@diff",
              description: changeCount > 0 ? `最近改动 ${changeCount} 项` : "最近改动",
              value: "diff",
            })
          }

          setOptions(nextOptions)
          setSelectedIndex(0)
        } catch {
          if (cancelled) return
          setOptions(shouldIncludeDiff ? [{
            id: "diff",
            kind: "diff",
            label: "@diff",
            description: "最近改动",
            value: "diff",
          }] : [])
          setSelectedIndex(0)
        } finally {
          if (!cancelled) {
            setLoading(false)
          }
        }
      }

      void loadOptions()
    }, 120)

    return () => {
      cancelled = true
      if (searchTimerRef.current) {
        window.clearTimeout(searchTimerRef.current)
        searchTimerRef.current = null
      }
    }
  }, [mentionState, projectDirectory])

  const open = !!mentionState && !disabled

  const currentOptions = useMemo(() => options.slice(0, 12), [options])

  const applyMention = useCallback((item: MentionOption) => {
    const target = localRef.current
    const currentMention = mentionRef.current
    if (!target || !currentMention) return

    const inserted = `${formatMentionValue(item)} `
    const nextValue = `${draftValueRef.current.slice(0, currentMention.start)}${inserted}${draftValueRef.current.slice(currentMention.end)}`
    const nextCaret = currentMention.start + inserted.length

    draftValueRef.current = nextValue
    setDraftValue(nextValue)
    startTransition(() => onChange(nextValue))
    clearMentionUi()

    requestAnimationFrame(() => {
      target.focus()
      target.selectionStart = nextCaret
      target.selectionEnd = nextCaret
    })
  }, [clearMentionUi, onChange])

  const handleKeyDown = useCallback((event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (isComposing || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
      onKeyDown?.(event)
      return
    }

    if (open && currentOptions.length > 0) {
      if (event.key === "ArrowDown") {
        event.preventDefault()
        setSelectedIndex((current) => (current + 1) % currentOptions.length)
        return
      }
      if (event.key === "ArrowUp") {
        event.preventDefault()
        setSelectedIndex((current) => (current - 1 + currentOptions.length) % currentOptions.length)
        return
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault()
        applyMention(currentOptions[selectedIndex] ?? currentOptions[0])
        return
      }
    }

    if (open && event.key === "Escape") {
      event.preventDefault()
      clearMentionUi()
      return
    }

    onKeyDown?.(event)
  }, [applyMention, clearMentionUi, currentOptions, isComposing, onKeyDown, open, selectedIndex])

  return (
    <div className="relative">
      {open && (
        <div
          className={cn(
            "vibe-composer-menu absolute bottom-[calc(100%+8px)] left-3 right-3 z-50 overflow-hidden rounded-xl border shadow-2xl",
            panelClassName
          )}
        >
          <div className="vibe-composer-divider border-b px-3 py-2 text-[11px] text-[var(--vibe-text-faint)]">
            {mentionState?.trigger === "$"
              ? "输入 `$` 后可显式启用技能"
              : "输入 `@` 后可引用文件、文件夹或最近改动"}
          </div>
          <div className="max-h-64 overflow-y-auto py-1">
            {loading ? (
              <div className="flex items-center gap-2 px-3 py-3 text-[12px] text-[var(--vibe-text-dim)]">
                <Loader2 size={13} className="animate-spin" />
                <span>{mentionState?.trigger === "$" ? "正在搜索技能..." : "正在搜索项目上下文..."}</span>
              </div>
            ) : currentOptions.length === 0 ? (
              <div className="px-3 py-3 text-[12px] text-[var(--vibe-text-dim)]">
                {mentionState?.trigger === "$" ? "没有匹配的技能" : "没有匹配项，继续输入关键字搜索"}
              </div>
            ) : currentOptions.map((item, index) => (
              <button
                key={item.id}
                type="button"
                onMouseDown={(event) => {
                  event.preventDefault()
                  applyMention(item)
                }}
                className={cn(
                  "vibe-composer-menu-option flex w-full items-start gap-2 px-3 py-2 text-left transition-colors",
                  index === selectedIndex
                    ? "text-[var(--vibe-composer-option-active-text)]"
                    : "text-[var(--vibe-text-secondary)] hover:bg-[var(--vibe-surface-chip)]"
                )}
                data-active={index === selectedIndex}
              >
                <span
                  className={cn(
                    "mt-0.5 shrink-0",
                    index === selectedIndex ? "text-[var(--vibe-composer-option-active-text)]/80" : "text-[var(--vibe-text-faint)]"
                  )}
                >
                  {item.kind === "directory"
                    ? <FolderTree size={13} />
                    : item.kind === "diff"
                    ? <GitCommitHorizontal size={13} />
                    : item.kind === "skill"
                    ? <BookOpen size={13} />
                    : <FileCode2 size={13} />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[12px]">{item.label}</span>
                  <span
                    className={cn(
                      "block truncate text-[10px]",
                      index === selectedIndex ? "text-[var(--vibe-composer-option-active-text)]/75" : "text-[var(--vibe-text-faint)]"
                    )}
                  >
                    {item.description}
                  </span>
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      <textarea
        ref={assignTextareaRef}
        className={textareaClassName}
        placeholder={placeholder}
        value={draftValue}
        onChange={(event) => {
          const nextValue = event.target.value
          draftValueRef.current = nextValue
          setDraftValue(nextValue)
          startTransition(() => onChange(nextValue))
          syncMentionState(nextValue, event.target.selectionStart)
        }}
        onSelect={(event) => {
          const target = event.target as HTMLTextAreaElement
          syncMentionState(target.value, target.selectionStart)
        }}
        onClick={(event) => {
          const target = event.target as HTMLTextAreaElement
          syncMentionState(target.value, target.selectionStart)
        }}
        onCompositionStart={() => {
          setIsComposing(true)
        }}
        onCompositionEnd={(event) => {
          setIsComposing(false)
          const target = event.target as HTMLTextAreaElement
          syncMentionState(target.value, target.selectionStart)
        }}
        onKeyDown={handleKeyDown}
        onPaste={onPaste}
        rows={rows}
        disabled={disabled}
        style={{
          minHeight,
          maxHeight,
        }}
      />
    </div>
  )
}
