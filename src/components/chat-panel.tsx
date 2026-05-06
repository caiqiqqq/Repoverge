"use client"

import { memo, useState, useEffect, useRef, useCallback, useMemo, isValidElement, type ReactNode } from "react"
import Ansi from "ansi-to-react"
import { Prism as SyntaxHighlighter } from "react-syntax-highlighter"
import {
  Send,
  Loader2,
  Bot,
  User,
  FileCode2,
  Paperclip,
  Clock3,
  CornerDownLeft,
  ChevronDown,
  ChevronRight,
  CheckCircle2,
  XCircle,
  Copy,
  Check,
  Terminal,
  FilePen,
  CircleDot,
  Brain,
  GitBranch,
  FolderOpen,
  Shield,
  Cpu,
  ExternalLink,
  Map as MapIcon,
  X,
  Square,
} from "lucide-react"
import { toast } from "sonner"
import { CodeBlock, Streamdown } from "streamdown"
import type { Components as StreamdownComponents, ControlsConfig as StreamdownControlsConfig } from "streamdown"
import type { AgentType, ChatAttachment, ChatContextReference, ChatEvent, ChatMessage, ChatMessageMeta, ChatRunStats, FileChange, Task, TerminalCommand } from "@/types"
import { AGENT_CONFIG, normalizePermissionMode } from "@/lib/agent-config"
import {
  getAssetUrlForPath,
  getChatAttachmentAsset,
  copyTextToSystemClipboard,
  listMessages,
  respondRuntimePermission,
  sendChatMessage,
  stopTaskForReview,
  subscribeRuntimeStream,
  type RuntimeStreamEvent,
  type RuntimeStreamPayload,
  uploadChatAttachments,
  updateTask,
} from "@/lib/backend/client"
import { normalizeChatMessageMeta } from "@/lib/chat-meta"
import { getCodeLanguageFromPath, getDiffCodeHighlightStyle } from "@/lib/code-highlighting"
import { ContextMentionTextarea } from "@/components/context-mention-textarea"
import { cn } from "@/lib/utils"

const REVIEW_SUMMARY_EVENT = "vibe:chat-review-summary"
const INITIAL_MESSAGE_PAGE_SIZE = 10
const HISTORY_MESSAGE_PAGE_SIZE = 20
const MESSAGE_ROW_GAP = 24
const VIRTUAL_OVERSCAN_PX = 960
const CHAT_COMPOSER_DRAFT_PREFIX = "repoverge-chat-composer-draft:"
const LEGACY_CHAT_COMPOSER_DRAFT_PREFIX = "vibe-chat-composer-draft:"
const RUNTIME_WAITING_EVENT_DELAY_MS = 12_000

let graphemeSegmenter: Intl.Segmenter | null | undefined

function splitIntoGraphemes(text: string): string[] {
  if (!text) return []

  if (typeof Intl !== "undefined" && "Segmenter" in Intl) {
    graphemeSegmenter ??= new Intl.Segmenter("zh-CN", { granularity: "grapheme" })
    return Array.from(graphemeSegmenter.segment(text), (entry) => entry.segment)
  }

  return Array.from(text)
}

function extractCodeBlockText(children: ReactNode): string {
  if (typeof children === "string") return children
  if (typeof children === "number" || typeof children === "bigint") return String(children)
  if (Array.isArray(children)) return children.map(extractCodeBlockText).join("")
  if (isValidElement<{ children?: ReactNode }>(children)) return extractCodeBlockText(children.props.children)
  return ""
}

async function copyTextToClipboard(text: string): Promise<void> {
  let clipboardError: unknown

  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return
    } catch (error) {
      clipboardError = error
    }
  }

  try {
    await copyTextToSystemClipboard(text)
    return
  } catch {
    // Fall back to the legacy browser copy path below.
  }

  const textarea = document.createElement("textarea")
  textarea.value = text
  textarea.setAttribute("readonly", "")
  textarea.style.position = "fixed"
  textarea.style.top = "-9999px"
  textarea.style.left = "-9999px"
  document.body.appendChild(textarea)
  textarea.focus()
  textarea.select()

  try {
    if (document.execCommand("copy")) return
  } finally {
    document.body.removeChild(textarea)
  }

  if (clipboardError instanceof Error) throw clipboardError
  throw new Error("Clipboard copy failed")
}

function MarkdownCodeCopyButton({ code }: { code: string }) {
  const [copied, setCopied] = useState(false)
  const resetTimerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (resetTimerRef.current !== null) window.clearTimeout(resetTimerRef.current)
    }
  }, [])

  const handleCopy = useCallback(async () => {
    try {
      await copyTextToClipboard(code)
      setCopied(true)
      toast.success("已复制")
      if (resetTimerRef.current !== null) window.clearTimeout(resetTimerRef.current)
      resetTimerRef.current = window.setTimeout(() => setCopied(false), 1600)
    } catch {
      toast.error("复制失败")
    }
  }, [code])

  const Icon = copied ? Check : Copy

  return (
    <button
      className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-md border border-[var(--vibe-border)] bg-[var(--vibe-surface-elevated)] text-[var(--vibe-text-muted)] shadow-sm transition-all hover:bg-[var(--vibe-surface-soft)] hover:text-[var(--vibe-text-primary)]"
      data-streamdown="code-block-copy-button"
      onClick={handleCopy}
      title="复制代码"
      type="button"
    >
      <Icon size={14} />
    </button>
  )
}

const markdownComponents: StreamdownComponents = {
  inlineCode: ({ children, className, ...props }) => (
    <code
      className={cn("rounded bg-[var(--vibe-surface-soft)] px-1.5 py-0.5 font-mono text-[12px] text-[var(--vibe-message-accent)]", className)}
      {...props}
    >
      {children}
    </code>
  ),
  code: ({ children, className, ...props }) => {
    if (!("data-block" in props)) {
      return (
        <code
          className={cn("rounded bg-[var(--vibe-surface-soft)] px-1.5 py-0.5 font-mono text-[12px] text-[var(--vibe-message-accent)]", className)}
          {...props}
        >
          {children}
        </code>
      )
    }

    const language = typeof className === "string" ? className.match(/language-([^\s]+)/)?.[1] ?? "" : ""
    const code = extractCodeBlockText(children)

    return (
      <div className="relative">
        <CodeBlock className={className} code={code} language={language} />
        <div className="absolute right-3 top-3 z-20">
          <MarkdownCodeCopyButton code={code} />
        </div>
      </div>
    )
  },
  h1: ({ children }) => <h1 className="mb-3 mt-5 text-[16px] font-semibold text-[var(--vibe-text-primary)] first:mt-0">{children}</h1>,
  h2: ({ children }) => <h2 className="mb-2 mt-4 text-[14px] font-semibold text-[var(--vibe-text-primary)] first:mt-0">{children}</h2>,
  h3: ({ children }) => <h3 className="mb-1.5 mt-3 text-[13px] font-semibold text-[var(--vibe-text-body)] first:mt-0">{children}</h3>,
  p: ({ children }) => <p className="mb-2 last:mb-0 leading-7 text-[13px] text-[var(--vibe-text-secondary)]">{children}</p>,
  ul: ({ children }) => <ul className="my-2 space-y-1 pl-5 text-[13px] text-[var(--vibe-text-secondary)]" style={{ listStyleType: "disc" }}>{children}</ul>,
  ol: ({ children }) => <ol className="my-2 space-y-1 pl-5 text-[13px] text-[var(--vibe-text-secondary)]" style={{ listStyleType: "decimal" }}>{children}</ol>,
  li: ({ children }) => <li className="leading-6">{children}</li>,
  blockquote: ({ children }) => (
    <blockquote className="my-2 border-l-2 border-[var(--vibe-text-faint)] pl-3 text-[13px] italic text-[var(--vibe-text-dim)]">
      {children}
    </blockquote>
  ),
  a: ({ children }) => (
    <span
      className="underline underline-offset-2"
      style={{
        color: "var(--vibe-message-accent)",
        textDecorationColor: "color-mix(in srgb, var(--vibe-message-accent) 70%, transparent)",
      }}
    >
      {children}
    </span>
  ),
  strong: ({ children }) => <strong className="font-semibold text-[var(--vibe-text-primary)]">{children}</strong>,
  em: ({ children }) => <em className="italic text-[var(--vibe-text-secondary)]">{children}</em>,
  hr: () => <hr className="my-4 border-[var(--vibe-border)]" />,
  table: ({ children }) => (
    <div className="my-3 overflow-x-auto">
      <table className="w-full border-collapse text-[12px]">{children}</table>
    </div>
  ),
  th: ({ children }) => (
    <th className="border border-[var(--vibe-border)] bg-[var(--vibe-surface-soft)] px-3 py-1.5 text-left font-semibold text-[var(--vibe-text-secondary)]">
      {children}
    </th>
  ),
  td: ({ children }) => (
    <td className="border border-[var(--vibe-border)] px-3 py-1.5 text-[var(--vibe-text-muted)]">{children}</td>
  ),
}

const markdownControls: StreamdownControlsConfig = {
  code: {
    copy: true,
    download: false,
  },
  table: {
    copy: true,
    download: false,
  },
  mermaid: {
    copy: true,
    download: false,
  },
}

function MarkdownContent({
  content,
  streaming,
}: {
  content: string
  streaming?: boolean
}) {
  return (
    <Streamdown
      className="vibe-markdown min-w-0"
      mode={streaming ? "streaming" : "static"}
      isAnimating={!!streaming}
      caret="block"
      parseIncompleteMarkdown
      components={markdownComponents}
      controls={markdownControls}
    >
      {content}
    </Streamdown>
  )
}

const MemoizedMarkdownContent = memo(
  MarkdownContent,
  (prev, next) => prev.content === next.content && prev.streaming === next.streaming
)

function normalizeAnsiOutput(output: string): string {
  if (!output) return output

  const hasEscapedAnsi =
    output.includes("\\u001b") ||
    output.includes("\\u001B") ||
    output.includes("\\x1b") ||
    output.includes("\\x1B") ||
    output.includes("\\u009b") ||
    output.includes("\\u009B")

  if (!hasEscapedAnsi) return output

  return output
    .replace(/\\u001b/gi, "\u001b")
    .replace(/\\x1b/gi, "\u001b")
    .replace(/\\u009b/gi, "\u009b")
}

function AnsiOutputBlock({
  output,
  containerClassName,
  preClassName,
}: {
  output: string
  containerClassName?: string
  preClassName?: string
}) {
  const normalizedOutput = useMemo(() => normalizeAnsiOutput(output), [output])

  return (
    <div className={containerClassName}>
      <pre className={cn("whitespace-pre-wrap break-words", preClassName)}>
        <Ansi>{normalizedOutput}</Ansi>
      </pre>
    </div>
  )
}

function parseAttachments(val: unknown): string[] {
  if (Array.isArray(val)) return val
  if (typeof val === "string") {
    try {
      const parsed = JSON.parse(val)
      return Array.isArray(parsed) ? parsed : []
    } catch {
      return []
    }
  }
  return []
}

function getChatComposerDraftKey(projectId: string): string {
  return `${CHAT_COMPOSER_DRAFT_PREFIX}${projectId}`
}

function loadChatComposerDraft(projectId: string): string {
  if (typeof window === "undefined" || !projectId) return ""
  try {
    return window.localStorage.getItem(getChatComposerDraftKey(projectId))
      ?? window.localStorage.getItem(`${LEGACY_CHAT_COMPOSER_DRAFT_PREFIX}${projectId}`)
      ?? ""
  } catch {
    return ""
  }
}

function saveChatComposerDraft(projectId: string, value: string) {
  if (typeof window === "undefined" || !projectId) return
  try {
    const key = getChatComposerDraftKey(projectId)
    if (value) {
      window.localStorage.setItem(key, value)
    } else {
      window.localStorage.removeItem(key)
    }
  } catch {
    // Ignore localStorage failures and keep the in-memory draft usable.
  }
}

function createEmptyMeta(): ChatMessageMeta {
  return {
    thinking: "",
    progress: [],
    commands: [],
    fileChanges: [],
    events: [],
    interrupted: false,
  }
}

function createDraft(taskId: string, messageId = `stream-${taskId}`): ChatMessage {
  return {
    id: messageId,
    task_id: taskId,
    role: "assistant",
    content: "",
    created_at: new Date().toISOString(),
    meta: createEmptyMeta(),
  }
}

function truncatePreview(text?: string, limit = 600): string | undefined {
  if (!text) return undefined
  return text.length > limit ? `${text.slice(0, limit)}\n…` : text
}

function truncateMiddle(text: string, limit: number): string {
  const normalized = text.trim()
  if (!normalized) return ""

  const chars = splitIntoGraphemes(normalized)
  if (chars.length <= limit) return normalized
  if (limit <= 1) return "…"

  const head = Math.max(1, Math.ceil((limit - 1) / 2))
  const tail = Math.max(1, Math.floor((limit - 1) / 2))
  return `${chars.slice(0, head).join("")}…${chars.slice(chars.length - tail).join("")}`
}

function upsertCommand(list: TerminalCommand[] = [], command: TerminalCommand): TerminalCommand[] {
  const index = list.findIndex((item) => item.id === command.id)
  if (index < 0) return [...list, command]
  return list.map((item, idx) => idx === index ? { ...item, ...command } : item)
}

function upsertFileChange(list: FileChange[] = [], fileChange: FileChange): FileChange[] {
  const index = list.findIndex((item) => item.id === fileChange.id)
  if (index < 0) return [...list, fileChange]
  return list.map((item, idx) => idx === index ? { ...item, ...fileChange } : item)
}

function upsertEvent(list: ChatEvent[] = [], event: ChatEvent): ChatEvent[] {
  const index = list.findIndex((item) => item.id === event.id)
  if (index < 0) return [...list, event]
  return list.map((item, idx) => idx === index ? { ...item, ...event } : item)
}

function serializeMessages(messages: ChatMessage[]): string {
  return JSON.stringify(messages)
}

type MessageCursor = {
  createdAt: string
  id: string
}

type MessageFeedResponse = {
  messages: ChatMessage[]
  hasMore: boolean
  cursors: {
    oldest: MessageCursor | null
    newest: MessageCursor | null
  }
}

type MessageFeedInfo = {
  total: number
  latestId: string | null
  latestCreatedAt: string | null
  latestSignature: string | null
}

type CachedMessageFeed = {
  messages: ChatMessage[]
  streamMessage: ChatMessage | null
  hasMoreMessages: boolean
  oldestCursor: MessageCursor | null
  newestCursor: MessageCursor | null
  latestFeedInfo: MessageFeedInfo | null
}

const messageFeedCache = new Map<string, CachedMessageFeed>()

async function fetchLatestMessagesPlaceholder() {
  return
}

function getMessageCursor(message: ChatMessage | null | undefined): MessageCursor | null {
  if (!message) return null
  return {
    createdAt: message.created_at,
    id: message.id,
  }
}

function getHydratedCachedFeed(feed: CachedMessageFeed): CachedMessageFeed {
  if (feed.messages.length <= INITIAL_MESSAGE_PAGE_SIZE) {
    return feed
  }

  const visibleMessages = feed.messages.slice(-INITIAL_MESSAGE_PAGE_SIZE)
  return {
    ...feed,
    messages: visibleMessages,
    hasMoreMessages: true,
    oldestCursor: getMessageCursor(visibleMessages[0]) ?? feed.oldestCursor,
    newestCursor: getMessageCursor(visibleMessages[visibleMessages.length - 1]) ?? feed.newestCursor,
  }
}

type TodoStatus = "pending" | "in_progress" | "completed"

type ParsedTodoItem = {
  id: string
  text: string
  status: TodoStatus
}

function compareMessages(a: ChatMessage, b: ChatMessage) {
  if (a.created_at !== b.created_at) {
    return a.created_at.localeCompare(b.created_at)
  }
  return a.id.localeCompare(b.id)
}

function mergeMessages(existing: ChatMessage[], incoming: ChatMessage[]) {
  const byId = new Map<string, ChatMessage>()

  for (const message of existing) {
    byId.set(message.id, message)
  }

  for (const message of incoming) {
    byId.set(message.id, message)
  }

  const merged = Array.from(byId.values()).sort(compareMessages)
  const persistedUserMessages = merged.filter((message) => !message.id.startsWith("temp-") && message.role === "user")

  return merged.filter((message) => {
    if (!message.id.startsWith("temp-") || message.role !== "user") return true

    return !persistedUserMessages.some((persisted) => {
      if (persisted.content !== message.content) return false
      const timeDiff = Math.abs(
        new Date(persisted.created_at).getTime() - new Date(message.created_at).getTime()
      )
      return timeDiff <= 30_000
    })
  })
}

function splitStreamingAssistant(messages: ChatMessage[], taskBusy: boolean) {
  if (!taskBusy || messages.length === 0) {
    return {
      persistedMessages: messages,
      streamingMessage: null as ChatMessage | null,
    }
  }

  const latest = messages[messages.length - 1]
  if (!latest || latest.role !== "assistant") {
    return {
      persistedMessages: messages,
      streamingMessage: null as ChatMessage | null,
    }
  }

  return {
    persistedMessages: messages.slice(0, -1),
    streamingMessage: latest,
  }
}

function normalizeTodoText(text: string): string {
  return text.trim().replace(/\s+/g, " ")
}

function parseTodoStatus(marker: string): TodoStatus {
  const normalized = marker.trim().toLowerCase()
  if (normalized === "x") return "completed"
  if (normalized === "-" || normalized === "~" || normalized === ">") return "in_progress"
  return "pending"
}

function parseTodoItemsFromText(text?: string): ParsedTodoItem[] {
  if (!text) return []

  const items: ParsedTodoItem[] = []
  const lines = text.split("\n")
  const todoPattern = /^\s*(?:[-*+]|\d+\.)\s+\[([ xX~>\-])\]\s+(.+?)\s*$/

  for (const line of lines) {
    const match = line.match(todoPattern)
    if (!match) continue

    const itemText = normalizeTodoText(match[2] ?? "")
    if (!itemText) continue

    items.push({
      id: itemText.toLowerCase(),
      text: itemText,
      status: parseTodoStatus(match[1] ?? ""),
    })
  }

  return items
}

function collectTodoItems(message: ChatMessage, events: ChatEvent[]): ParsedTodoItem[] {
  const sources = [
    message.content,
    ...events
      .filter((event) => event.kind === "text" || event.kind === "thinking")
      .map((event) => event.text ?? event.title),
  ]

  const merged = new Map<string, ParsedTodoItem>()
  for (const source of sources) {
    for (const item of parseTodoItemsFromText(source)) {
      merged.set(item.id, item)
    }
  }

  return Array.from(merged.values())
}

function softenInternalToolErrors(text?: string): string {
  if (!text) return ""

  const lines = text.split("\n")
  const softened: string[] = []

  for (let index = 0; index < lines.length; index += 1) {
    const currentLine = lines[index] ?? ""
    const normalized = currentLine.trim()
    const isInternalApplyPatchError =
      normalized.includes("codex_core::tools::router") &&
      normalized.includes("apply_patch verification failed")

    if (!isInternalApplyPatchError) {
      softened.push(currentLine)
      continue
    }

    softened.push("`内部工具提示：自动补丁未能匹配当前文件内容，已省略底层错误细节。`")

    let cursor = index + 1
    while (cursor < lines.length) {
      const nextLine = lines[cursor] ?? ""
      const nextNormalized = nextLine.trim()

      if (!nextNormalized) {
        cursor += 1
        break
      }

      const looksLikePatchContext =
        nextNormalized.startsWith("/") ||
        nextNormalized.startsWith("{") ||
        nextNormalized.startsWith("}") ||
        nextNormalized.startsWith("return ") ||
        nextNormalized.startsWith("if ") ||
        nextNormalized.startsWith("for ") ||
        nextNormalized.startsWith("while ") ||
        nextNormalized.includes(");")

      if (!looksLikePatchContext) {
        break
      }

      cursor += 1
    }

    index = cursor - 1
  }

  return softened.join("\n")
}

function stripTodoLines(text?: string): string {
  if (!text) return ""
  const todoPattern = /^\s*(?:[-*+]|\d+\.)\s+\[([ xX~>\-])\]\s+(.+?)\s*$/
  return softenInternalToolErrors(text)
    .split("\n")
    .filter((line) => !todoPattern.test(line))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}

function getTodoStatusLabel(status: TodoStatus): string {
  if (status === "completed") return "已完成"
  if (status === "in_progress") return "进行中"
  return "待处理"
}

function getTodoStatusIcon(status: TodoStatus) {
  if (status === "completed") return <CheckCircle2 size={14} className="text-emerald-400" />
  if (status === "in_progress") return <Loader2 size={14} className="animate-spin text-sky-400" />
  return <CircleDot size={14} className="text-[var(--vibe-text-dim)]" />
}

function getTodoStatusClass(status: TodoStatus): string {
  if (status === "completed") return "border-emerald-400/20 bg-emerald-400/10 text-emerald-200"
  if (status === "in_progress") return "border-sky-400/20 bg-sky-400/10 text-sky-200"
  return "border-[var(--vibe-border)] bg-[var(--vibe-surface-chip)] text-[var(--vibe-text-muted)]"
}

function TodoListCard({
  items,
  streaming = false,
}: {
  items: ParsedTodoItem[]
  streaming?: boolean
}) {
  const completedCount = items.filter((item) => item.status === "completed").length

  return (
    <div className="mb-3 overflow-hidden rounded-xl border border-[var(--vibe-border)] bg-[var(--vibe-surface-elevated)]">
      <div className="flex items-center justify-between gap-3 border-b border-[var(--vibe-border)] px-3 py-2">
        <div className="flex items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg border border-[var(--vibe-border)] bg-[var(--vibe-surface-chip)] text-[var(--vibe-text-secondary)]">
            <MapIcon size={14} />
          </div>
          <div>
            <p className="text-[12px] font-medium text-[var(--vibe-text-body)]">代办事项</p>
            <p className="text-[10px] text-[var(--vibe-text-ghost)]">
              {completedCount}/{items.length} 已完成
              {streaming ? " · 实时更新中" : ""}
            </p>
          </div>
        </div>
      </div>
      <div className="space-y-2 px-3 py-3">
        {items.map((item) => (
          <div key={item.id} className="flex items-start gap-2.5">
            <div className="mt-0.5 shrink-0">
              {getTodoStatusIcon(item.status)}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <p className={cn(
                  "text-[12.5px] leading-5",
                  item.status === "completed"
                    ? "text-[var(--vibe-text-muted)] line-through"
                    : "text-[var(--vibe-text-secondary)]"
                )}>
                  {item.text}
                </p>
                <span className={cn(
                  "inline-flex shrink-0 items-center rounded-md border px-1.5 py-0.5 text-[10px]",
                  getTodoStatusClass(item.status)
                )}>
                  {getTodoStatusLabel(item.status)}
                </span>
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

function appendProgress(list: string[] = [], text: string): string[] {
  const normalized = text.trim()
  if (!normalized) return list
  if (list[list.length - 1] === normalized) return list
  return [...list, normalized]
}

function formatDurationCompact(durationMs?: number) {
  if (!durationMs || durationMs <= 0) return "0s"
  const totalSeconds = Math.max(1, Math.round(durationMs / 1000))
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  if (minutes <= 0) return `${seconds}s`
  if (seconds === 0) return `${minutes}m`
  return `${minutes}m${seconds}s`
}

function formatCompactTokenCount(value?: number) {
  if (!value || value <= 0) return "0"
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`
  return String(Math.round(value))
}

function estimateRuntimeTokenCount(message?: ChatMessage | null) {
  if (!message) return 0

  const meta = normalizeChatMessageMeta(message.meta) ?? createEmptyMeta()
  const samples = [
    message.content,
    meta.thinking ?? "",
    (meta.progress ?? []).join("\n"),
    (meta.commands ?? []).map((command) => `${command.command}\n${command.stdout ?? ""}\n${command.stderr ?? ""}`).join("\n"),
    (meta.fileChanges ?? []).map((fileChange) => `${fileChange.filePath}\n${fileChange.summary}`).join("\n"),
  ].join("\n")

  const normalizedLength = samples.trim().length
  if (!normalizedLength) return 0

  return Math.max(1, Math.round(normalizedLength / 2.6))
}

function hasStructuredContent(meta?: ChatMessageMeta | null): boolean {
  return !!(
    meta?.thinking ||
    meta?.progress?.length ||
    meta?.commands?.length ||
    meta?.fileChanges?.length ||
    meta?.events?.length ||
    meta?.interrupted
  )
}

function isInterruptedMessage(message?: ChatMessage | null) {
  return !!normalizeChatMessageMeta(message?.meta)?.interrupted
}

function formatMessageTime(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ""
  return date.toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
  })
}

function extractCommitSuggestion(content: string): string {
  const firstLine = content.split("\n")[0]?.trim() ?? ""
  const match = firstLine.match(/^Commit:\s*(.+)$/i)
  return match?.[1]?.trim() ?? ""
}

function estimateMessageHeight(message: ChatMessage, includeReviewSummary = false) {
  const base = message.role === "user" ? 104 : 132
  const contentCost = Math.min(420, Math.ceil((message.content?.length ?? 0) / 120) * 24)
  const meta = normalizeChatMessageMeta(message.meta)
  const eventCost = Math.min(480, ((meta?.events?.length ?? 0) + (meta?.fileChanges?.length ?? 0) + (meta?.commands?.length ?? 0)) * 34)
  const userAttachmentCount = meta?.attachments?.length ?? 0
  const attachmentRows = userAttachmentCount > 0 ? Math.ceil(userAttachmentCount / 2) : 0
  const attachmentCost = message.role === "user" ? (attachmentRows > 0 ? 112 + (attachmentRows - 1) * 96 : 0) : 0
  const reviewSummaryCost = includeReviewSummary ? 96 : 0
  return base + contentCost + eventCost + attachmentCost + reviewSummaryCost
}

function splitFilePath(filePath?: string): { name: string; directory: string } {
  if (!filePath) return { name: "未命名修改", directory: "" }
  const normalized = filePath.replace(/\\/g, "/")
  const parts = normalized.split("/").filter(Boolean)
  const name = parts[parts.length - 1] || filePath
  const directory = parts.slice(0, -1).join("/")
  return { name, directory }
}

function getFileChangeStatusLabel(status: FileChange["status"]): string {
  if (status === "pending") return "修改中"
  if (status === "completed") return "已写入"
  return "失败"
}

function getFileChangeStatusClass(status: FileChange["status"]): string {
  if (status === "pending") return "border-amber-400/20 bg-amber-400/10 text-amber-300"
  if (status === "completed") return "border-emerald-400/20 bg-emerald-400/10 text-emerald-300"
  return "border-red-400/20 bg-red-400/10 text-red-300"
}

function compactInlineText(text?: string) {
  if (!text) return ""
  return text.replace(/\s+/g, " ").trim()
}

function getCommandInlineSummary(command?: TerminalCommand) {
  return truncateMiddle(compactInlineText(command?.command || command?.description), 72)
}

function getCommandRowLabel(eventTitle: string, command?: TerminalCommand) {
  const summary = getCommandInlineSummary(command)
  return summary ? `${eventTitle} ${summary}` : eventTitle
}

function getFileRowLabel(filePath?: string) {
  const { name, directory } = splitFilePath(filePath)
  const compactName = truncateMiddle(name, 28)
  const compactDirectory = truncateMiddle(directory, 42)
  return compactDirectory ? `${compactName} · ${compactDirectory}` : compactName
}

const TOOL_NAME_ALIASES: Record<string, string> = {
  exec_command: "bash",
  shell_command: "bash",
  bash: "bash",
  read_file: "read",
  readfile: "read",
  read: "read",
  edit_file: "edit",
  update_file: "edit",
  edit: "edit",
  apply_patch: "edit",
  write_file: "write",
  writefile: "write",
  write: "write",
  search_files: "grep",
  grep: "grep",
  glob: "glob",
  web_search: "websearch",
  websearch: "websearch",
  web_search_preview: "websearch",
  web_fetch: "webfetch",
  webfetch: "webfetch",
  task_create: "task",
  task_update: "task",
  task_list: "task",
  taskcreate: "task",
  taskupdate: "task",
  tasklist: "task",
  todowrite: "todo",
  todo_write: "todo",
  usermessage: "usermessage",
  imageview: "imageview",
  spawn_agent: "agent",
  agent: "agent",
  wait_agent: "task",
  close_agent: "task",
  update_plan: "task",
  request_user_input: "question",
  enter_plan_mode: "plan",
  exit_plan_mode: "plan",
  switch_mode: "plan",
}

function canonicalizeToolToken(value: string) {
  return value.trim().toLowerCase().replace(/[().]/g, "_").replace(/[\s-]+/g, "_")
}

function normalizeToolDisplayName(...samples: Array<string | undefined>) {
  for (const sample of samples) {
    if (!sample) continue
    const normalized = canonicalizeToolToken(sample)
    if (!normalized) continue
    if (normalized.startsWith("mcp__")) {
      if (normalized.includes("__read")) return "read"
      if (normalized.includes("__edit")) return "edit"
      if (normalized.includes("__write")) return "write"
      return "mcp"
    }
    if (normalized.startsWith("lsp_") || normalized === "lsp") return "lsp"
    if (TOOL_NAME_ALIASES[normalized]) return TOOL_NAME_ALIASES[normalized]
    if (normalized.includes("websearch")) return "websearch"
    if (normalized.includes("webfetch")) return "webfetch"
    if (normalized.includes("question")) return "question"
    if (normalized.includes("task")) return "task"
    if (normalized.includes("plan")) return "plan"
    if (normalized.includes("agent")) return "agent"
    return normalized
  }
  return "tool"
}

function getRawToolToken(...samples: Array<string | undefined>) {
  for (const sample of samples) {
    if (!sample) continue
    const normalized = canonicalizeToolToken(sample)
    if (normalized) return normalized
  }
  return ""
}

function isToolLikeEvent(kind: ChatEvent["kind"]) {
  return kind === "tool" || kind === "tool_use" || kind === "tool_result"
}

function getToolEventInfo(event: ChatEvent) {
  const rawToolName = getRawToolToken(event.toolName, event.toolKind, event.title)
  const normalizedName = normalizeToolDisplayName(event.toolName, event.toolKind, event.title)
  const isToolUse = event.kind === "tool_use"
  const isToolResult = event.kind === "tool_result"
  const isLegacyTool = event.kind === "tool"
  const isUserMessage = normalizedName === "usermessage"
  const isImageView = normalizedName === "imageview"
  const isWebSearch = normalizedName === "websearch"
  const isWebFetch = normalizedName === "webfetch"
  const isAgent = normalizedName === "agent"
  const isTask = normalizedName === "task"
  const isQuestion = normalizedName === "question"
  const isPlan = normalizedName === "plan"
  const isLsp = normalizedName === "lsp"
  const isSpawnAgentCall = rawToolName === "spawn_agent"
  const isWaitAgentCall = rawToolName === "wait_agent"
  const isCloseAgentCall = rawToolName === "close_agent"
  const isMcp =
    normalizedName === "mcp" ||
    `${event.toolName ?? ""} ${event.toolKind ?? ""}`.toLowerCase().includes("mcp__") ||
    event.title.includes(" / ")

  let title = event.title
  if (isWebSearch) {
    title = isToolResult ? "网页搜索结果" : "网页搜索"
  } else if (isWebFetch) {
    title = isToolResult ? "网页抓取结果" : "网页抓取"
  } else if (isUserMessage) {
    title = "用户消息"
  } else if (isImageView) {
    title = "图片查看"
  } else if (isAgent) {
    title = isToolResult ? "代理结果" : "代理调用"
  } else if (isTask) {
    title = isToolResult ? "任务结果" : "任务调用"
  } else if (isQuestion) {
    title = "用户确认"
  } else if (isPlan) {
    title = "计划模式"
  } else if (isLsp) {
    title = isToolResult ? "代码分析结果" : "代码分析"
  } else if (isMcp) {
    title = isToolResult ? "MCP 结果" : "MCP 调用"
  } else if (isLegacyTool && !event.toolName && !event.toolKind) {
    title = event.title
  } else if (isToolResult) {
    title = `${event.title} 结果`
  }

  return {
    rawToolName,
    normalizedName,
    title,
    isToolUse,
    isToolResult,
    isLegacyTool,
    isUserMessage,
    isImageView,
    isWebSearch,
    isWebFetch,
    isAgent,
    isTask,
    isQuestion,
    isPlan,
    isLsp,
    isSpawnAgentCall,
    isWaitAgentCall,
    isCloseAgentCall,
    isMcp,
    isNeutralTool: isUserMessage || isImageView,
  }
}

function parseToolPayloadRecord(text?: string): Record<string, unknown> | null {
  if (!text) return null
  try {
    const parsed = JSON.parse(text)
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null
  } catch {
    return null
  }
}

function pickStringField(value: unknown, maxDepth = 3): string | null {
  if (typeof value === "string" && value.trim()) return value.trim()
  if (!value || typeof value !== "object" || Array.isArray(value) || maxDepth <= 0) return null
  for (const entry of Object.values(value as Record<string, unknown>)) {
    const nested = pickStringField(entry, maxDepth - 1)
    if (nested) return nested
  }
  return null
}

function findToolField(record: Record<string, unknown> | null, keys: string[]): string | null {
  if (!record) return null
  for (const key of keys) {
    if (!(key in record)) continue
    const value = pickStringField(record[key])
    if (value) return value
  }
  return null
}

function truncateToolValue(value: string, limit = 64) {
  return truncateMiddle(value.replace(/\s+/g, " ").trim(), limit)
}

function getToolStructuredFields(
  event: ChatEvent,
  toolInfo: ReturnType<typeof getToolEventInfo>,
): Array<{ label: string; value: string }> {
  const detailRecord = parseToolPayloadRecord(event.detail)
  const outputRecord = parseToolPayloadRecord(event.output)
  const record = detailRecord ?? outputRecord
  const fields: Array<{ label: string; value: string }> = []

  const pushField = (label: string, value: string | null, limit = 120) => {
    if (!value) return
    fields.push({ label, value: truncateToolValue(value, limit) })
  }

  if (toolInfo.isWebSearch) {
    pushField("查询", findToolField(record, ["query", "request", "input", "prompt"]))
  } else if (toolInfo.isWebFetch) {
    pushField("地址", findToolField(record, ["url", "uri"]))
  } else if (toolInfo.normalizedName === "bash") {
    pushField("命令", findToolField(record, ["command", "cmd", "script"]))
  } else if (
    toolInfo.normalizedName === "read" ||
    toolInfo.normalizedName === "edit" ||
    toolInfo.normalizedName === "write"
  ) {
    pushField("文件", findToolField(record, ["file_path", "filePath", "path", "notebook_path"]))
  } else if (toolInfo.isAgent) {
    pushField("类型", findToolField(record, ["subagent_type", "name"]))
    pushField("描述", findToolField(record, ["description", "prompt", "subject"]), 72)
  } else if (toolInfo.isTask) {
    pushField("任务", findToolField(record, ["subject", "taskId", "task_id"]), 72)
    pushField("状态", findToolField(record, ["status"]))
  } else if (toolInfo.isQuestion) {
    pushField("问题", findToolField(record, ["question", "prompt"]), 72)
  } else if (toolInfo.isPlan) {
    pushField("计划", findToolField(record, ["title", "plan"]), 72)
  } else if (toolInfo.isLsp) {
    pushField("符号", findToolField(record, ["symbol", "name"]), 72)
    pushField("文件", findToolField(record, ["path", "file_path", "filePath"]), 72)
  } else if (toolInfo.isMcp) {
    pushField("服务", findToolField(record, ["server"]))
    pushField("工具", findToolField(record, ["tool", "name"]))
  }

  return fields
}

function getToolInlineSummary(
  event: ChatEvent,
  toolInfo: ReturnType<typeof getToolEventInfo>,
): string {
  const structuredFields = getToolStructuredFields(event, toolInfo)
  if (structuredFields.length > 0) {
    return structuredFields.map((field) => `${field.label}: ${field.value}`).join(" · ")
  }
  if (toolInfo.isAgent && event.output?.trim()) {
    const outputRecord = parseToolPayloadRecord(event.output)
    const resultText = findToolField(outputRecord, ["completed", "result", "output", "text", "content"])
    if (resultText) return truncateToolValue(resultText, 96)
    if (!outputRecord) return truncateToolValue(event.output, 96)
  }
  if (toolInfo.isWebSearch || toolInfo.isWebFetch) {
    const urls = getEventUrls(event)
    const hostSummary = summarizeEventHosts(urls)
    if (hostSummary) return hostSummary
  }
  if (event.summary?.trim()) return event.summary.trim()
  if (event.detail?.trim() && event.detail.trim().length <= 80) return truncateToolValue(event.detail, 80)
  return ""
}

function getCommandStatusLabel(command?: TerminalCommand) {
  if (!command) return ""
  if (command.status === "pending") return "执行中"
  if (command.exitCode === 0 || command.exitCode == null) return "已完成"
  return `退出 ${command.exitCode}`
}

function getCommandStatusClass(command?: TerminalCommand) {
  if (!command) return "border-[var(--vibe-border)] text-[var(--vibe-text-ghost)]"
  if (command.status === "pending") return "border-amber-400/20 bg-amber-400/10 text-amber-300"
  if (command.status === "completed" && (command.exitCode === 0 || command.exitCode == null)) {
    return "border-emerald-400/20 bg-emerald-400/10 text-emerald-300"
  }
  return "border-red-400/20 bg-red-400/10 text-red-300"
}

function CompactStatusIcon({
  label,
  tone,
}: {
  label: string
  tone: "pending" | "success" | "error"
}) {
  const className =
    tone === "pending"
      ? "bg-amber-500 text-white"
      : tone === "success"
        ? "bg-emerald-500 text-white"
        : "bg-red-500 text-white"

  return (
    <span
      title={label}
      aria-label={label}
      className={cn(
        "inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full",
        className
      )}
    >
      {tone === "pending"
        ? <Loader2 size={7} strokeWidth={2.5} className="animate-spin" />
        : tone === "success"
          ? <Check size={7} strokeWidth={3} />
          : <X size={7} strokeWidth={3} />}
    </span>
  )
}

function renderCommandStatusIndicator(command?: TerminalCommand) {
  const label = getCommandStatusLabel(command)
  if (!label || !command) return null

  if (command.status === "pending") {
    return <CompactStatusIcon label={label} tone="pending" />
  }

  if (command.exitCode === 0 || command.exitCode == null) {
    return <CompactStatusIcon label={label} tone="success" />
  }

  return <CompactStatusIcon label={label} tone="error" />
}

function renderFileStatusIndicator(fileChange?: FileChange) {
  const label = fileChange ? getFileChangeStatusLabel(fileChange.status) : ""
  if (!label || !fileChange) return null

  if (fileChange.status === "pending") {
    return <CompactStatusIcon label={label} tone="pending" />
  }

  if (fileChange.status === "completed") {
    return <CompactStatusIcon label={label} tone="success" />
  }

  return <CompactStatusIcon label={label} tone="error" />
}

function getMessageEvents(meta: ChatMessageMeta): ChatEvent[] {
  const filterDuplicateProgressEvents = (events: ChatEvent[]) => {
    const commandSummaries = new Set(
      (meta.commands ?? [])
        .map((command) => command.command?.trim())
        .filter((value): value is string => !!value)
        .map((value) => `执行命令: ${value}`)
    )
    const fileSummaries = new Set(
      (meta.fileChanges ?? [])
        .map((fileChange) => fileChange.filePath?.trim())
        .filter((value): value is string => !!value)
        .map((value) => `修改文件: ${value}`)
    )

    return events.filter((event) => {
      if (event.kind !== "progress") return true
      const title = event.title.trim()
      if (title.startsWith("执行命令:") && commandSummaries.has(title)) return false
      if (title.startsWith("修改文件:") && fileSummaries.has(title)) return false
      return true
    })
  }

  if (meta.events && meta.events.length > 0) return filterDuplicateProgressEvents(meta.events)

  const legacyEvents: ChatEvent[] = []

  if (meta.thinking) {
    legacyEvents.push({
      id: "legacy-thinking",
      kind: "thinking",
      title: "思考过程",
      summary: "历史消息未保存事件顺序",
      status: "completed",
      text: meta.thinking,
    })
  }

  for (const [index, item] of (meta.progress ?? []).entries()) {
    legacyEvents.push({
      id: `legacy-progress-${index}`,
      kind: "progress",
      title: item,
      status: "completed",
    })
  }

  for (const command of meta.commands ?? []) {
    legacyEvents.push({
      id: `legacy-command-${command.id}`,
      kind: "command",
      title: command.description || "终端执行",
      summary: command.command,
      status: command.status,
      commandId: command.id,
    })
  }

  for (const fileChange of meta.fileChanges ?? []) {
    legacyEvents.push({
      id: `legacy-file-${fileChange.id}`,
      kind: "file",
      title: fileChange.filePath || fileChange.tool,
      summary: fileChange.summary,
      status: fileChange.status,
      fileChangeId: fileChange.id,
    })
  }

  return filterDuplicateProgressEvents(legacyEvents)
}

function hasTextEvents(events: ChatEvent[]): boolean {
  return events.some((event) => event.kind === "text")
}

function shouldHideTimelineEvent(event: ChatEvent): boolean {
  if (!isToolLikeEvent(event.kind)) return false
  return getToolEventInfo(event).isUserMessage
}

function shouldMarkCompletedToolRound(event: ChatEvent): boolean {
  if (event.kind === "tool_result") {
    return event.status === "completed" || event.status === "error"
  }
  if (event.kind === "tool") {
    return event.status === "completed" || event.status === "error"
  }
  return false
}

type AgentLifecycleAggregation = {
  hiddenEventIds: Set<string>
  outputOverrideByEventId: Map<string, string>
}

function getNestedRecord(
  record: Record<string, unknown> | null,
  key: string,
): Record<string, unknown> | null {
  if (!record || !(key in record)) return null
  const value = record[key]
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function extractSpawnAgentId(event: ChatEvent) {
  const detailRecord = parseToolPayloadRecord(event.detail)
  const outputRecord = parseToolPayloadRecord(event.output)
  return (
    findToolField(outputRecord, ["agent_id", "agentId"]) ??
    findToolField(detailRecord, ["agent_id", "agentId"])
  )
}

function extractWaitAgentResults(event: ChatEvent): Array<{ agentId: string; output: string }> {
  const outputRecord = parseToolPayloadRecord(event.output)
  const statusRecord = getNestedRecord(outputRecord, "status")
  if (!statusRecord) return []

  const results: Array<{ agentId: string; output: string }> = []
  for (const [agentId, value] of Object.entries(statusRecord)) {
    if (!agentId.trim() || !value || typeof value !== "object" || Array.isArray(value)) continue
    const resultText = findToolField(value as Record<string, unknown>, ["completed", "result", "output", "text"])
    if (resultText) {
      results.push({ agentId, output: resultText })
    }
  }
  return results
}

function extractCloseAgentResult(event: ChatEvent): { agentId: string; output: string } | null {
  const detailRecord = parseToolPayloadRecord(event.detail)
  const outputRecord = parseToolPayloadRecord(event.output)
  const agentId =
    findToolField(detailRecord, ["target", "agent_id", "agentId"]) ??
    findToolField(outputRecord, ["target", "agent_id", "agentId"])
  const previousStatusRecord = getNestedRecord(outputRecord, "previous_status")
  const output =
    findToolField(previousStatusRecord, ["completed", "result", "output", "text"]) ??
    findToolField(outputRecord, ["completed", "result", "output", "text"])

  if (!agentId || !output) return null
  return { agentId, output }
}

function buildAgentLifecycleAggregation(events: ChatEvent[]): AgentLifecycleAggregation {
  const hiddenEventIds = new Set<string>()
  const spawnToolCallIdByAgentId = new Map<string, string>()
  const spawnResultEventByToolCallId = new Map<string, ChatEvent>()
  const finalOutputByToolCallId = new Map<string, string>()

  const keepMoreUsefulOutput = (toolCallId: string, output: string) => {
    const trimmed = output.trim()
    if (!trimmed) return
    const existing = finalOutputByToolCallId.get(toolCallId)
    if (!existing || trimmed.length >= existing.length) {
      finalOutputByToolCallId.set(toolCallId, trimmed)
    }
  }

  for (const event of events) {
    if (!isToolLikeEvent(event.kind)) continue
    const toolInfo = getToolEventInfo(event)

    if (toolInfo.isWaitAgentCall || toolInfo.isCloseAgentCall) {
      hiddenEventIds.add(event.id)
    }

    if (!toolInfo.isSpawnAgentCall) continue

    if (event.toolCallId && event.kind === "tool_result") {
      spawnResultEventByToolCallId.set(event.toolCallId, event)
    }

    const agentId = extractSpawnAgentId(event)
    if (event.toolCallId && agentId) {
      spawnToolCallIdByAgentId.set(agentId, event.toolCallId)
    }
  }

  for (const event of events) {
    if (!isToolLikeEvent(event.kind)) continue
    const toolInfo = getToolEventInfo(event)

    if (toolInfo.isWaitAgentCall) {
      for (const result of extractWaitAgentResults(event)) {
        const toolCallId = spawnToolCallIdByAgentId.get(result.agentId)
        if (toolCallId) keepMoreUsefulOutput(toolCallId, result.output)
      }
      continue
    }

    if (toolInfo.isCloseAgentCall) {
      const result = extractCloseAgentResult(event)
      if (!result) continue
      const toolCallId = spawnToolCallIdByAgentId.get(result.agentId)
      if (toolCallId) keepMoreUsefulOutput(toolCallId, result.output)
    }
  }

  const outputOverrideByEventId = new Map<string, string>()
  for (const [toolCallId, output] of finalOutputByToolCallId) {
    const spawnResultEvent = spawnResultEventByToolCallId.get(toolCallId)
    if (spawnResultEvent) {
      outputOverrideByEventId.set(spawnResultEvent.id, output)
    }
  }

  return { hiddenEventIds, outputOverrideByEventId }
}

function groupTimelineEvents(events: ChatEvent[]): ChatEvent[][] {
  if (events.length === 0) return []

  const groups: ChatEvent[][] = [[]]
  let currentGroupHasCompletedTool = false

  for (const event of events) {
    const isContentBlock = event.kind === "text" || event.kind === "thinking"

    if (isContentBlock && currentGroupHasCompletedTool && groups[groups.length - 1].length > 0) {
      groups.push([])
      currentGroupHasCompletedTool = false
    }

    groups[groups.length - 1].push(event)

    if (shouldMarkCompletedToolRound(event)) {
      currentGroupHasCompletedTool = true
    }
  }

  return groups.filter((group) => group.length > 0)
}

type NestedTimelineEvent = {
  event: ChatEvent
  depth: number
  childCount: number
  childSummary: string
}

function flattenNestedTimelineEvents(
  events: ChatEvent[],
  hiddenEventIds: Set<string> = new Set(),
): NestedTimelineEvent[] {
  if (events.length === 0) return []

  const eventByToolCallId = new Map<string, ChatEvent>()
  const childrenByParentToolCallId = new Map<string, ChatEvent[]>()
  for (const event of events) {
    if (event.toolCallId) {
      eventByToolCallId.set(event.toolCallId, event)
    }
    if (event.parentToolCallId) {
      const list = childrenByParentToolCallId.get(event.parentToolCallId) ?? []
      list.push(event)
      childrenByParentToolCallId.set(event.parentToolCallId, list)
    }
  }

  const depthMemo = new Map<string, number>()
  const resolveDepth = (event: ChatEvent, trail = new Set<string>()): number => {
    const callId = event.toolCallId
    if (!callId) return 0
    const cached = depthMemo.get(callId)
    if (cached !== undefined) return cached

    const parentId = event.parentToolCallId
    if (!parentId || trail.has(callId)) {
      depthMemo.set(callId, 0)
      return 0
    }

    const parent = eventByToolCallId.get(parentId)
    if (!parent) {
      depthMemo.set(callId, 0)
      return 0
    }

    const nextTrail = new Set(trail)
    nextTrail.add(callId)
    const depth = Math.min(resolveDepth(parent, nextTrail) + 1, 4)
    depthMemo.set(callId, depth)
    return depth
  }

  return events.map((event) => ({
    event,
    depth: resolveDepth(event),
    childCount: event.toolCallId
      ? (childrenByParentToolCallId.get(event.toolCallId) ?? [])
        .filter((child) => !hiddenEventIds.has(child.id))
        .length
      : 0,
    childSummary: event.toolCallId
      ? (() => {
          const children = (childrenByParentToolCallId.get(event.toolCallId) ?? [])
            .filter((child) => !hiddenEventIds.has(child.id))
          if (children.length === 0) return ""
          const labels = Array.from(new Set(
            children
              .map((child) => getToolEventInfo(child).title)
              .filter((label) => !!label.trim())
          ))
          const labelSummary =
            labels.length <= 3
              ? labels.join(" · ")
              : `${labels.slice(0, 3).join(" · ")} +${labels.length - 3}`
          return labelSummary ? `${children.length} 个子调用 · ${labelSummary}` : `${children.length} 个子调用`
        })()
      : "",
  }))
}

type UnifiedDiffLine = {
  id: string
  kind: "hunk" | "remove" | "add"
  oldLineNumber?: number
  newLineNumber?: number
  text: string
}

function splitPreviewLines(text?: string) {
  if (!text) return []
  return text.split("\n")
}

function buildUnifiedDiffPreview(fileChange: FileChange): {
  lines: UnifiedDiffLine[]
  addedCount: number
  removedCount: number
} {
  const oldLines = splitPreviewLines(fileChange.oldText)
  const newLines = splitPreviewLines(fileChange.newText)

  let prefix = 0
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) {
    prefix += 1
  }

  let oldSuffixIndex = oldLines.length - 1
  let newSuffixIndex = newLines.length - 1
  while (
    oldSuffixIndex >= prefix &&
    newSuffixIndex >= prefix &&
    oldLines[oldSuffixIndex] === newLines[newSuffixIndex]
  ) {
    oldSuffixIndex -= 1
    newSuffixIndex -= 1
  }

  const removedLines = oldSuffixIndex >= prefix ? oldLines.slice(prefix, oldSuffixIndex + 1) : []
  const addedLines = newSuffixIndex >= prefix ? newLines.slice(prefix, newSuffixIndex + 1) : []
  const oldStartLine = removedLines.length > 0 ? prefix + 1 : Math.min(prefix + 1, oldLines.length + 1)
  const newStartLine = addedLines.length > 0 ? prefix + 1 : Math.min(prefix + 1, newLines.length + 1)

  const lines: UnifiedDiffLine[] = [
    {
      id: `${fileChange.id}-hunk`,
      kind: "hunk",
      text: `@@ -${oldStartLine},${removedLines.length || 0} +${newStartLine},${addedLines.length || 0} @@`,
    },
  ]

  let oldLineNumber = oldStartLine
  let newLineNumber = newStartLine

  for (const line of removedLines) {
    lines.push({
      id: `${fileChange.id}-old-${oldLineNumber}`,
      kind: "remove",
      oldLineNumber,
      text: line,
    })
    oldLineNumber += 1
  }

  for (const line of addedLines) {
    lines.push({
      id: `${fileChange.id}-new-${newLineNumber}`,
      kind: "add",
      newLineNumber,
      text: line,
    })
    newLineNumber += 1
  }

  if (lines.length === 1) {
    lines.push({
      id: `${fileChange.id}-no-change`,
      kind: "add",
      newLineNumber: newStartLine,
      text: "没有可预览的文本差异",
    })
  }

  const addedCount = fileChange.addedLines ?? addedLines.length
  const removedCount = fileChange.removedLines ?? removedLines.length

  if (lines.length === 2 && lines[1]?.id === `${fileChange.id}-no-change` && (addedCount > 0 || removedCount > 0)) {
    lines[1] = {
      id: `${fileChange.id}-summary`,
      kind: addedCount >= removedCount ? "add" : "remove",
      text: "本次变更未保存可预览文本，已保留行数统计",
    }
  }

  return {
    lines,
    addedCount,
    removedCount,
  }
}

type StreamMessageEvent =
  | { type: "thinking"; text: string }
  | { type: "delta"; text: string }
  | { type: "progress"; text: string }
  | { type: "command"; command: TerminalCommand }
  | { type: "command_result"; command: TerminalCommand }
  | { type: "file"; fileChange: FileChange }
  | { type: "file_result"; fileChange: FileChange }
  | { type: "timeline"; event: ChatEvent }
  | { type: "error"; text: string }
  | { type: "done" }

function mapRuntimeEventToStreamEvents(event: RuntimeStreamEvent): StreamMessageEvent[] {
  switch (event.type) {
    case "thinking":
      return [{ type: "thinking", text: event.text }]
    case "delta":
      return [{ type: "delta", text: event.text }]
    case "progress":
      return [{ type: "progress", text: event.text }]
    case "command":
      return [{ type: "command", command: event.command }]
    case "command_result":
      return [{ type: "command_result", command: event.command }]
    case "file":
      return [{ type: "file", fileChange: event.file_change }]
    case "file_result":
      return [{ type: "file_result", fileChange: event.file_change }]
    case "timeline":
      return [{ type: "timeline", event: event.event }]
    case "error":
      return [{ type: "error", text: event.text }]
    default:
      return []
  }
}

function isNewerStreamingMessage(nextMessage: ChatMessage, currentMessage: ChatMessage | null) {
  if (!currentMessage) return true

  const nextMeta = normalizeChatMessageMeta(nextMessage.meta) ?? createEmptyMeta()
  const currentMeta = normalizeChatMessageMeta(currentMessage.meta) ?? createEmptyMeta()
  const nextSignal =
    nextMessage.content.length +
    (nextMeta.events?.length ?? 0) * 200 +
    (nextMeta.commands?.length ?? 0) * 160 +
    (nextMeta.fileChanges?.length ?? 0) * 160 +
    (nextMeta.thinking?.length ?? 0)
  const currentSignal =
    currentMessage.content.length +
    (currentMeta.events?.length ?? 0) * 200 +
    (currentMeta.commands?.length ?? 0) * 160 +
    (currentMeta.fileChanges?.length ?? 0) * 160 +
    (currentMeta.thinking?.length ?? 0)

  return nextSignal >= currentSignal
}

function applyStreamEventsToMessage(current: ChatMessage, events: StreamMessageEvent[]): ChatMessage {
  let nextContent = current.content
  let nextMeta = current.meta ?? createEmptyMeta()
  let metaChanged = false

  for (const event of events) {
    if (event.type === "thinking") {
      metaChanged = true
      nextMeta = {
        ...nextMeta,
        thinking: `${nextMeta.thinking ?? ""}${event.text}`,
      }
      continue
    }

    if (event.type === "delta") {
      nextContent = `${nextContent}${event.text}`
      continue
    }

    if (event.type === "progress") {
      metaChanged = true
      nextMeta = {
        ...nextMeta,
        progress: appendProgress(nextMeta.progress, event.text),
        commands: nextMeta.commands ?? [],
        fileChanges: nextMeta.fileChanges ?? [],
        thinking: nextMeta.thinking ?? "",
        events: nextMeta.events ?? [],
      }
      continue
    }

    if (event.type === "command" || event.type === "command_result") {
      metaChanged = true
      nextMeta = {
        ...nextMeta,
        commands: upsertCommand(nextMeta.commands, event.command),
        fileChanges: nextMeta.fileChanges ?? [],
        progress: nextMeta.progress ?? [],
        thinking: nextMeta.thinking ?? "",
        events: nextMeta.events ?? [],
      }
      continue
    }

    if (event.type === "file" || event.type === "file_result") {
      metaChanged = true
      nextMeta = {
        ...nextMeta,
        fileChanges: upsertFileChange(nextMeta.fileChanges, event.fileChange),
        commands: nextMeta.commands ?? [],
        progress: nextMeta.progress ?? [],
        thinking: nextMeta.thinking ?? "",
        events: nextMeta.events ?? [],
      }
      continue
    }

    if (event.type === "timeline") {
      metaChanged = true
      nextMeta = {
        ...nextMeta,
        events: upsertEvent(nextMeta.events, event.event),
        fileChanges: nextMeta.fileChanges ?? [],
        commands: nextMeta.commands ?? [],
        progress: nextMeta.progress ?? [],
        thinking: nextMeta.thinking ?? "",
      }
      continue
    }

    if (event.type === "error") {
      nextContent = nextContent ? `${nextContent}\n${event.text}` : event.text
    }
  }

  if (nextContent === current.content && !metaChanged) return current

  return {
    ...current,
    content: nextContent,
    meta: metaChanged ? nextMeta : current.meta,
  }
}

function UnifiedDiffPreview({
  fileChange,
  onOpenFile,
}: {
  fileChange: FileChange
  onOpenFile?: (filePath: string) => void
}) {
  const { lines, addedCount, removedCount } = buildUnifiedDiffPreview(fileChange)
  const isPending = fileChange.status === "pending"
  const canOpenFile = !!fileChange.filePath && !!onOpenFile
  const codeLanguage = useMemo(() => getCodeLanguageFromPath(fileChange.filePath), [fileChange.filePath])
  const renderHighlightedLine = useCallback((content: string, tone: "context" | "add" | "remove" = "context") => {
    if (!codeLanguage || codeLanguage === "text" || !content.trim()) {
      return <span className="whitespace-pre-wrap break-words">{content || " "}</span>
    }

    return (
      <SyntaxHighlighter
        language={codeLanguage}
        PreTag="div"
        CodeTag="span"
        useInlineStyles={true}
        wrapLongLines={false}
        customStyle={{
          margin: 0,
          padding: 0,
          background: "transparent",
          color: "inherit",
          fontSize: "inherit",
          lineHeight: "inherit",
          fontFamily: "JetBrains Mono, ui-monospace, monospace",
          whiteSpace: "pre-wrap",
          wordBreak: "break-word",
        }}
        codeTagProps={{
          style: {
            fontFamily: "inherit",
            whiteSpace: "inherit",
          },
        }}
        style={getDiffCodeHighlightStyle(tone)}
      >
        {content}
      </SyntaxHighlighter>
    )
  }, [codeLanguage])

  return (
    <div className={cn(
      "overflow-hidden rounded-xl border bg-[var(--vibe-surface-elevated)] transition-colors",
      isPending
        ? "border-sky-500/30 shadow-[0_0_0_1px_rgba(56,189,248,0.08)]"
        : "border-[var(--vibe-border)]"
    )}>
      {isPending && (
        <div className="border-b border-sky-500/20 bg-sky-500/8 px-3 py-2">
          <div className="flex items-center gap-2 text-[11px] text-sky-200">
            <Loader2 size={12} className="animate-spin" />
            <span className="font-medium">正在修改文件...</span>
            <span className="text-sky-200/70">文件已进入写入阶段，正在等待模型后续校验完成</span>
          </div>
        </div>
      )}
      <div className="border-b border-[var(--vibe-border)] px-3 py-2">
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2">
            {canOpenFile ? (
              <button
                type="button"
                onClick={() => onOpenFile?.(fileChange.filePath!)}
                className="truncate font-mono text-[11px] text-[var(--vibe-text-secondary)] transition-colors hover:text-amber-300"
              >
                {fileChange.filePath || fileChange.tool}
              </button>
            ) : (
              <div className="truncate font-mono text-[11px] text-[var(--vibe-text-secondary)]">{fileChange.filePath || fileChange.tool}</div>
            )}
            <div className="flex shrink-0 items-center gap-2">
              <span className="font-mono text-[10px] text-emerald-300">+{addedCount}</span>
              <span className="font-mono text-[10px] text-red-300">-{removedCount}</span>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <span className={cn(
              "shrink-0 rounded-full border px-2 py-0.5 text-[10px] uppercase tracking-[0.14em]",
              getFileChangeStatusClass(fileChange.status)
            )}>
              {getFileChangeStatusLabel(fileChange.status)}
            </span>
          </div>
        </div>
      </div>
      <div className="max-h-[320px] overflow-y-auto font-mono text-[11px] leading-6">
        {isPending && (
          <div className="border-b border-sky-500/10 bg-sky-500/[0.03] px-3 py-2">
            <div className="h-1.5 overflow-hidden rounded-full bg-sky-500/10">
              <div className="h-full w-1/3 animate-[pulse_1.2s_ease-in-out_infinite] rounded-full bg-sky-400/50" />
            </div>
          </div>
        )}
        {lines.filter((line) => line.kind !== "hunk").map((line) => (
          <div
            key={line.id}
            className={cn(
              "grid grid-cols-[52px_52px_16px_minmax(0,1fr)] gap-2 px-3",
              line.kind === "remove" && "bg-[#241416] text-red-100",
              line.kind === "add" && "bg-[#102019] text-emerald-100"
            )}
          >
            <span className="text-[var(--vibe-text-dim)]">{line.oldLineNumber ?? ""}</span>
            <span className="text-[var(--vibe-text-dim)]">{line.newLineNumber ?? ""}</span>
            <span className={cn(
              line.kind === "remove" && "text-red-300/75",
              line.kind === "add" && "text-emerald-300/75"
            )}>
              {line.kind === "remove" ? "-" : "+"}
            </span>
            <span className="whitespace-pre-wrap break-words">{renderHighlightedLine(line.text || " ", line.kind === "add" ? "add" : "remove")}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

function getFileChangeCounts(fileChange?: FileChange) {
  if (!fileChange) return null
  const { addedCount, removedCount } = buildUnifiedDiffPreview(fileChange)
  if (addedCount === 0 && removedCount === 0) return null
  return { addedCount, removedCount }
}

function mergeFileChangeSummaryEntry(previous: FileChange, next: FileChange): FileChange {
  const previousCounts = getFileChangeCounts(previous)
  const nextCounts = getFileChangeCounts(next)
  const shouldPreservePreviousCounts = !!previousCounts && !nextCounts

  return {
    ...previous,
    ...next,
    tool: next.tool || previous.tool,
    filePath: next.filePath || previous.filePath,
    summary: next.summary || previous.summary,
    oldText: next.oldText ?? previous.oldText,
    newText: next.newText ?? previous.newText,
    addedLines: shouldPreservePreviousCounts
      ? (typeof previous.addedLines === "number" ? previous.addedLines : previousCounts.addedCount)
      : (next.addedLines ?? previous.addedLines),
    removedLines: shouldPreservePreviousCounts
      ? (typeof previous.removedLines === "number" ? previous.removedLines : previousCounts.removedCount)
      : (next.removedLines ?? previous.removedLines),
  }
}

function hasFileChangePreview(fileChange?: FileChange) {
  if (!fileChange) return false
  if (getFileChangeCounts(fileChange)) return true
  return splitPreviewLines(fileChange.oldText).length > 0 || splitPreviewLines(fileChange.newText).length > 0
}

function getFileChangeContentPreview(fileChange?: FileChange): string {
  if (!fileChange) return ""

  const { lines } = buildUnifiedDiffPreview(fileChange)
  const changedLine = lines.find((line) => line.kind === "add" || line.kind === "remove")?.text?.trim()
  if (changedLine) {
    return changedLine.length > 120 ? `${changedLine.slice(0, 120)}...` : changedLine
  }

  const source = fileChange.newText || fileChange.oldText || ""
  if (!source) return ""
  const firstMeaningfulLine = source
      .split("\n")
      .map((line) => line.trim())
      .find(Boolean) ?? ""

  if (!firstMeaningfulLine) return ""
  return firstMeaningfulLine.length > 120 ? `${firstMeaningfulLine.slice(0, 120)}...` : firstMeaningfulLine
}

function CommitSummaryCard({ message }: { message: string }) {
  const [copied, setCopied] = useState(false)

  const handleCopy = async () => {
    await navigator.clipboard.writeText(message)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 2000)
  }

  return (
    <div className="mt-3 rounded-xl border border-amber-500/20 bg-amber-500/8 px-3 py-3">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[10px] uppercase tracking-[0.16em] text-amber-300/80">提交说明</div>
          <div className="mt-1 break-words font-mono text-[12px] leading-6 text-amber-100">{message}</div>
        </div>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-amber-400/20 bg-black/10 px-2.5 text-[11px] text-amber-100 transition-colors hover:bg-black/20"
        >
          {copied ? <Check size={12} /> : <Copy size={12} />}
          {copied ? "已复制" : "复制"}
        </button>
      </div>
    </div>
  )
}

function ChatRuntimeStats({ stats }: { stats: ChatRunStats }) {
  const durationLabel = formatDurationCompact(stats.durationMs)
  const tokenLabel = formatCompactTokenCount(stats.estimatedTokens)
  const speedLabel = typeof stats.tokensPerSecond === "number" ? `${stats.tokensPerSecond.toFixed(1)} tok/s` : "0 tok/s"

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="inline-flex items-center rounded-md border border-[var(--vibe-border)] bg-[var(--vibe-surface-chip)] px-3 py-1 text-[11px] text-[var(--vibe-text-dim)]">
        总用时 {durationLabel}
      </div>
      <div className="inline-flex items-center rounded-md border border-[var(--vibe-border)] bg-[var(--vibe-surface-chip)] px-3 py-1 text-[11px] text-[var(--vibe-text-dim)]">
        Token {tokenLabel} · 本轮 {speedLabel}
      </div>
    </div>
  )
}

function summarizeFileChanges(fileChanges: FileChange[] = []) {
  const latestByPath = new Map<string, FileChange>()

  for (const fileChange of fileChanges) {
    const key = (fileChange.filePath || fileChange.id || fileChange.tool).trim()
    if (!key) continue
    const previous = latestByPath.get(key)
    latestByPath.set(key, previous ? mergeFileChangeSummaryEntry(previous, fileChange) : fileChange)
  }

  const summary = Array.from(latestByPath.values()).reduce(
    (result, fileChange) => {
      const counts = getFileChangeCounts(fileChange)
      result.files += 1
      result.added += counts?.addedCount ?? 0
      result.removed += counts?.removedCount ?? 0
      return result
    },
    { files: 0, added: 0, removed: 0 }
  )

  return summary
}

function ReviewSummaryBar({
  fileChanges,
  worktreePath,
  onOpenGit,
  onOpenEditor,
}: {
  fileChanges: FileChange[]
  worktreePath?: string
  onOpenGit?: () => void
  onOpenEditor?: () => void
}) {
  const [copiedPath, setCopiedPath] = useState(false)
  const { files, added, removed } = summarizeFileChanges(fileChanges)

  const handleCopyPath = async () => {
    if (!worktreePath) return
    try {
      await navigator.clipboard.writeText(worktreePath)
      setCopiedPath(true)
      window.setTimeout(() => setCopiedPath(false), 2000)
    } catch {
      toast.error("复制路径失败")
    }
  }

  return (
    <div className="mb-3 rounded-2xl border border-[var(--vibe-border)] bg-[var(--vibe-surface-elevated)] px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[10px] uppercase tracking-[0.16em] text-[var(--vibe-text-faint)]">本轮变更</div>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-[var(--vibe-text-secondary)]">
            <span>修改 {files} 个文件</span>
            <span className="font-mono text-emerald-300">+{added}</span>
            <span className="font-mono text-red-300">-{removed}</span>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onOpenGit}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--vibe-border-soft)] bg-[var(--vibe-surface)] px-3 text-[11px] text-[var(--vibe-text-secondary)] transition-colors hover:border-[var(--vibe-border)] hover:bg-[var(--vibe-surface-soft)] hover:text-[var(--vibe-text-primary)]"
          >
            <GitBranch size={12} />
            Git 操作
          </button>
          <button
            type="button"
            onClick={handleCopyPath}
            disabled={!worktreePath}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--vibe-border-soft)] bg-[var(--vibe-surface)] px-3 text-[11px] text-[var(--vibe-text-secondary)] transition-colors hover:border-[var(--vibe-border)] hover:bg-[var(--vibe-surface-soft)] hover:text-[var(--vibe-text-primary)] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {copiedPath ? <Check size={12} /> : <Copy size={12} />}
            {copiedPath ? "已复制路径" : "复制工作树路径"}
          </button>
          <button
            type="button"
            onClick={onOpenEditor}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--vibe-border-soft)] bg-[var(--vibe-surface)] px-3 text-[11px] text-[var(--vibe-text-secondary)] transition-colors hover:border-[var(--vibe-border)] hover:bg-[var(--vibe-surface-soft)] hover:text-[var(--vibe-text-primary)]"
          >
            <FolderOpen size={12} />
            在编辑器打开
          </button>
        </div>
      </div>
    </div>
  )
}

function getEventIcon(kind: ChatEvent["kind"], status: ChatEvent["status"]) {
  if (status === "pending") return <Loader2 size={13} className="animate-spin text-[var(--vibe-text-dim)]" />
  if (status === "error") return <XCircle size={13} className="text-red-400" />
  switch (kind) {
    case "command": return <Terminal size={13} className="text-amber-400" />
    case "file": return <FilePen size={13} className="text-sky-400" />
    case "permission": return <Shield size={13} className="text-amber-300" />
    case "completion": return <CheckCircle2 size={13} className="text-emerald-400" />
    case "status": return <CircleDot size={13} className="text-slate-400" />
    case "error": return <XCircle size={13} className="text-red-400" />
    case "tool":
    case "tool_use":
    case "tool_result":
      return <Shield size={13} className="text-cyan-400" />
    case "skill": return <Cpu size={13} className="text-fuchsia-400" />
    case "thinking": return <Brain size={13} className="text-purple-400" />
    case "progress": return <CircleDot size={13} className="text-[var(--vibe-text-dim)]" />
    default: return <CheckCircle2 size={13} className="text-emerald-400" />
  }
}

type EventUrlItem = {
  href: string
  host: string
}

function extractUrlsFromText(text?: string): EventUrlItem[] {
  if (!text) return []

  const matches = text.match(/https?:\/\/[^\s<>"'`)\]}]+/gi) ?? []
  const seen = new Set<string>()
  const urls: EventUrlItem[] = []

  for (const rawMatch of matches) {
    const normalized = rawMatch.replace(/[.,;:!?]+$/g, "")
    try {
      const parsed = new URL(normalized)
      const href = parsed.toString()
      if (seen.has(href)) continue
      seen.add(href)
      urls.push({
        href,
        host: parsed.hostname.replace(/^www\./i, ""),
      })
    } catch {
      continue
    }
  }

  return urls
}

function getEventUrls(event: ChatEvent): EventUrlItem[] {
  const sources = [event.detail, event.output, event.title, event.summary]
  const seen = new Set<string>()
  const urls: EventUrlItem[] = []

  for (const source of sources) {
    for (const item of extractUrlsFromText(source)) {
      if (seen.has(item.href)) continue
      seen.add(item.href)
      urls.push(item)
    }
  }

  return urls
}

function summarizeEventHosts(urls: EventUrlItem[]) {
  if (urls.length === 0) return ""
  const hosts = Array.from(new Set(urls.map((item) => item.host).filter(Boolean)))
  if (hosts.length <= 2) return hosts.join(" · ")
  return `${hosts.slice(0, 2).join(" · ")} +${hosts.length - 2}`
}

function isAssistantPlaceholderContent(content: string) {
  const normalized = content.trim()
  return normalized === "正在执行任务..." || normalized === "正在思考..."
}

function ProcessEventRow({
  event,
  command,
  fileChange,
  isLast,
  depth = 0,
  childCount = 0,
  childSummary = "",
  streaming,
  outputOverride,
  onOpenFile,
  onRespondPermission,
}: {
  event: ChatEvent
  command?: TerminalCommand
  fileChange?: FileChange
  isLast?: boolean
  depth?: number
  childCount?: number
  childSummary?: string
  streaming?: boolean
  outputOverride?: string
  onOpenFile?: (filePath: string) => void
  onRespondPermission?: (requestId: string, action: "approve" | "deny") => Promise<void> | void
}) {
  const [open, setOpen] = useState(false)
  const [permissionAction, setPermissionAction] = useState<"approve" | "deny" | null>(null)
  const displayEvent = outputOverride != null ? { ...event, output: outputOverride } : event
  const isToolRow = isToolLikeEvent(event.kind)
  const isEventDetailRow =
    isToolRow ||
    event.kind === "skill" ||
    event.kind === "permission" ||
    event.kind === "completion" ||
    event.kind === "status" ||
    event.kind === "error"
  const effectiveOutput = displayEvent.output
  const hasDetails =
    (event.kind === "thinking" && !!event.text) ||
    !!command ||
    (event.kind === "file" ? hasFileChangePreview(fileChange) : !!fileChange) ||
    (isEventDetailRow && (!!event.detail || !!effectiveOutput))
  const fileCounts = event.kind === "file" ? getFileChangeCounts(fileChange) : null
  const canOpenFile = event.kind === "file" && !!fileChange?.filePath && !!onOpenFile
  const cleanedTextContent = event.kind === "text" ? stripTodoLines(event.title) : event.title
  const isCommandRow = event.kind === "command" && !!command
  const isFileRow = event.kind === "file" && !!fileChange
  const isSkillRow = event.kind === "skill"
  const isPermissionRow = event.kind === "permission"
  const isCompletionRow = event.kind === "completion"
  const isStatusRow = event.kind === "status"
  const isErrorRow = event.kind === "error"
  const eventUrls = getEventUrls(displayEvent)
  const permissionRequestId = isPermissionRow
    ? (event.toolCallId || event.id.replace(/^permission-/, ""))
    : ""
  const canRespondPermission =
    isPermissionRow &&
    event.status === "pending" &&
    !!onRespondPermission &&
    !!permissionRequestId
  const toolInfo = getToolEventInfo(displayEvent)
  const toolStructuredFields = isToolRow ? getToolStructuredFields(displayEvent, toolInfo) : []
  const toolRowTitle = toolInfo.title
  const toolRowUrlSummary = (toolInfo.isWebSearch || toolInfo.isWebFetch) ? summarizeEventHosts(eventUrls) : ""
  const toolInlineSummary = isToolRow ? getToolInlineSummary(displayEvent, toolInfo) : ""
  const toolRowMetaSummary =
    toolInfo.isNeutralTool
      ? ""
      : (toolInfo.isWebSearch || toolInfo.isWebFetch) && toolRowUrlSummary
      ? (event.summary && event.summary !== toolRowUrlSummary ? event.summary : "")
      : toolInfo.isAgent && childSummary
      ? childSummary
      : (toolInlineSummary || event.summary || "")
  const commandStatusIndicator = renderCommandStatusIndicator(command)
  const fileStatusIndicator = renderFileStatusIndicator(fileChange)
  const commandRowLabel = getCommandRowLabel(event.title, command)
  const fileRowLabel = getFileRowLabel(fileChange?.filePath)

  const handlePermissionResponse = useCallback(async (action: "approve" | "deny") => {
    if (!onRespondPermission || !permissionRequestId || permissionAction) return
    setPermissionAction(action)
    try {
      await onRespondPermission(permissionRequestId, action)
    } finally {
      setPermissionAction(null)
    }
  }, [onRespondPermission, permissionAction, permissionRequestId])

  if (event.kind === "text") {
    if (!cleanedTextContent.trim()) return null
    return (
      <div className="relative pb-2.5 pl-[19px]">
        <div className="absolute bottom-0 left-[5px] top-0 w-px bg-[var(--vibe-border)]" />
        <MarkdownContent
          content={cleanedTextContent}
          streaming={streaming && isLast}
        />
      </div>
    )
  }

  return (
    <div className="relative flex gap-2.5" style={{ marginLeft: depth > 0 ? depth * 18 : 0 }}>
      {/* Vertical timeline connector */}
      {!isLast && (
        <div className="absolute bottom-0 left-[5px] top-[18px] w-px bg-[var(--vibe-border)]" />
      )}

      {/* Status icon */}
      <div className="mt-[3px] flex h-[11px] w-[11px] shrink-0 items-center justify-center">
        {getEventIcon(event.kind, event.status)}
      </div>

      {/* Row content */}
      <div className="min-w-0 flex-1 pb-2.5">
        <div className="flex w-full items-start gap-2">
          <button
            type="button"
            disabled={event.kind === "file" ? !canOpenFile : !hasDetails}
            onClick={() => {
              if (event.kind === "file") {
                if (fileChange?.filePath) {
                  onOpenFile?.(fileChange.filePath)
                  if (hasDetails) {
                    setOpen(true)
                  }
                }
                return
              }
              setOpen((value) => !value)
            }}
            className={cn(
              "min-w-0 flex-1 overflow-hidden text-left",
              event.kind === "file"
                ? canOpenFile
                  ? "cursor-pointer"
                  : "cursor-default"
                : hasDetails
                  ? "cursor-pointer"
                  : "cursor-default"
            )}
          >
            {isCommandRow ? (
              <span className="flex min-w-0 items-center gap-2 text-[12.5px] leading-5">
                <span className="min-w-0 truncate font-mono text-[var(--vibe-text-secondary)]">
                  {commandRowLabel}
                </span>
                {commandStatusIndicator}
              </span>
            ) : isFileRow ? (
              <span className="flex min-w-0 items-center gap-2 text-[12.5px] leading-5">
                <span className={cn(
                  "min-w-0 truncate",
                  event.status === "pending"
                    ? "text-sky-200 animate-pulse"
                    : "text-[var(--vibe-text-secondary)] transition-colors hover:text-amber-300"
                )}>
                  {fileRowLabel}
                </span>
                {fileCounts && (
                  <span className="shrink-0 inline-flex items-center gap-2 align-middle">
                    <span className="font-mono text-[10px] text-emerald-300">+{fileCounts.addedCount}</span>
                    <span className="font-mono text-[10px] text-red-300">-{fileCounts.removedCount}</span>
                  </span>
                )}
                {fileStatusIndicator}
              </span>
            ) : isToolRow ? (
              <span className="flex min-w-0 items-center gap-2 text-[12.5px] leading-5">
                <span className={cn(
                  "min-w-0 truncate font-mono",
                  toolInfo.isNeutralTool
                    ? event.status === "pending"
                      ? "text-slate-200 animate-pulse"
                      : "text-[var(--vibe-text-primary)]"
                    : toolInfo.isWebSearch || toolInfo.isWebFetch
                    ? cn(
                        "text-[var(--vibe-tool-web-title)]",
                        event.status === "pending" && "animate-pulse"
                      )
                    : event.status === "pending"
                    ? "text-cyan-200 animate-pulse"
                    : "text-cyan-100"
                )}>
                  {toolRowTitle}
                </span>
                {toolRowUrlSummary && !open && (
                  <span
                    className={cn(
                      "min-w-0 truncate text-[11px]",
                      toolInfo.isWebSearch || toolInfo.isWebFetch
                        ? "text-[var(--vibe-tool-web-meta)]"
                        : "text-cyan-300/80"
                    )}
                  >
                    {toolRowUrlSummary}
                  </span>
                )}
                {toolRowMetaSummary && !open && (
                  <span className="shrink-0 text-[11px] text-[var(--vibe-text-ghost)]">{toolRowMetaSummary}</span>
                )}
              </span>
            ) : isSkillRow || isPermissionRow || isCompletionRow || isStatusRow || isErrorRow ? (
              <span className="flex min-w-0 items-center gap-2 text-[12.5px] leading-5">
                <span className={cn(
                  "min-w-0 truncate",
                  isPermissionRow ? "text-amber-100" :
                  isCompletionRow ? "text-emerald-100" :
                  isStatusRow ? "text-slate-200" :
                  isErrorRow ? "text-red-300" :
                  "text-fuchsia-100"
                )}>
                  {event.title}
                </span>
                {event.summary && !open && (
                  <span className="shrink-0 text-[11px] text-[var(--vibe-text-ghost)]">{event.summary}</span>
                )}
              </span>
            ) : (
              <span className={cn(
                "text-[12.5px] leading-5 break-words",
                event.status === "error" ? "text-red-400" :
                event.kind === "command" ? "font-mono text-[var(--vibe-text-secondary)]" :
                isToolRow ? "font-mono text-cyan-100" :
                event.kind === "skill" ? "text-fuchsia-100" :
                event.kind === "file" && event.status === "pending" ? "text-sky-200 animate-pulse" :
                event.kind === "file" ? "text-[var(--vibe-text-secondary)] transition-colors hover:text-amber-300" :
                event.status === "pending" ? "text-[var(--vibe-text-dim)] italic" :
                "text-[var(--vibe-text-muted)]"
              )}>
                {event.title}
                {fileCounts && (
                  <span className="ml-2 inline-flex items-center gap-2 align-middle">
                    <span className="font-mono text-[10px] text-emerald-300">+{fileCounts.addedCount}</span>
                    <span className="font-mono text-[10px] text-red-300">-{fileCounts.removedCount}</span>
                  </span>
                )}
                {event.kind !== "file" && event.summary && !open && (
                  <span className="ml-2 text-[11px] text-[var(--vibe-text-ghost)]">{event.summary}</span>
                )}
              </span>
            )}
          </button>
          {hasDetails && (
            <button
              type="button"
              onClick={() => setOpen((value) => !value)}
              className="mt-0.5 shrink-0 text-[var(--vibe-text-ghost)] transition-colors hover:text-[var(--vibe-text-secondary)]"
              aria-label={open ? "收起详情" : "展开详情"}
            >
              {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            </button>
          )}
        </div>

        {canRespondPermission && (
          <div className="mt-2 flex items-center gap-2">
            <button
              type="button"
              onClick={() => { void handlePermissionResponse("approve") }}
              disabled={permissionAction !== null}
              className="inline-flex h-7 items-center rounded-md border border-emerald-500/40 bg-emerald-500/10 px-2.5 text-[11px] text-emerald-200 transition-colors hover:bg-emerald-500/20 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {permissionAction === "approve" ? <Loader2 size={11} className="animate-spin" /> : "批准"}
            </button>
            <button
              type="button"
              onClick={() => { void handlePermissionResponse("deny") }}
              disabled={permissionAction !== null}
              className="inline-flex h-7 items-center rounded-md border border-red-500/40 bg-red-500/10 px-2.5 text-[11px] text-red-200 transition-colors hover:bg-red-500/20 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {permissionAction === "deny" ? <Loader2 size={11} className="animate-spin" /> : "拒绝"}
            </button>
          </div>
        )}

        {open && hasDetails && (
          <div className="mt-2 space-y-2">
            {event.kind === "thinking" && event.text && (
              <div className="rounded-lg border border-[var(--vibe-border)] bg-[var(--vibe-surface-chip)] px-3 py-2.5">
                <p className="mb-1 text-[10px] font-medium uppercase tracking-wider text-purple-500/60">思考过程</p>
                <pre className="whitespace-pre-wrap break-words font-sans text-[12px] leading-6 text-[var(--vibe-text-muted)]">
                  {event.text}
                </pre>
              </div>
            )}
            {command && (
              <div className="space-y-1.5">
                <pre className="whitespace-pre-wrap break-words rounded-lg border border-[var(--vibe-border)] bg-[var(--vibe-surface-canvas)] px-3 py-2 font-mono text-[12px] leading-6 text-[var(--vibe-text-primary)]">
                  {command.command}
                </pre>
                {(command.stdout || command.stderr) && (
                  <AnsiOutputBlock
                    output={`${command.stdout ?? ""}${command.stdout && command.stderr ? "\n" : ""}${command.stderr ?? ""}`}
                    containerClassName="max-h-[200px] overflow-y-auto rounded-lg border border-[var(--vibe-border)] bg-[var(--vibe-surface-canvas)] px-3 py-2"
                    preClassName="font-mono text-[11px] leading-5 text-[var(--vibe-text-muted)]"
                  />
                )}
              </div>
            )}
            {(isToolRow || event.kind === "skill" || isPermissionRow || isCompletionRow || isStatusRow || isErrorRow) && (
              <div className="space-y-1.5">
                {isToolRow && eventUrls.length > 0 && (
                  <div className="rounded-lg border border-[var(--vibe-border)] bg-[var(--vibe-surface-canvas)] px-3 py-2">
                    <p className="mb-2 text-[10px] font-medium uppercase tracking-wider text-[var(--vibe-text-ghost)]">
                      {toolInfo.isWebSearch || toolInfo.isWebFetch ? "搜索链接" : "相关链接"}
                    </p>
                    <div className="space-y-1.5">
                      {eventUrls.map((item) => (
                        <button
                          key={item.href}
                          type="button"
                          onClick={() => window.open(item.href, "_blank", "noopener,noreferrer")}
                          className="flex w-full items-center justify-between gap-3 rounded-lg border border-[var(--vibe-border)] bg-[var(--vibe-surface)] px-3 py-2 text-left transition-colors hover:border-[var(--vibe-border-strong)] hover:bg-[var(--vibe-surface-soft)]"
                        >
                          <span className="min-w-0 flex-1">
                            <span
                              className={cn(
                                "block truncate text-[11px] font-medium",
                                toolInfo.isWebSearch || toolInfo.isWebFetch
                                  ? "text-[var(--vibe-tool-web-link)]"
                                  : "text-cyan-200"
                              )}
                            >
                              {item.host}
                            </span>
                            <span className="block truncate font-mono text-[10px] text-[var(--vibe-text-ghost)]">{item.href}</span>
                          </span>
                          <ExternalLink size={12} className="shrink-0 text-[var(--vibe-text-ghost)]" />
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                {event.detail && (
                  <div className="rounded-lg border border-[var(--vibe-border)] bg-[var(--vibe-surface-canvas)] px-3 py-2">
                    <p className="mb-1 text-[10px] font-medium uppercase tracking-wider text-[var(--vibe-text-ghost)]">
                      {isToolRow
                        ? toolInfo.isToolResult
                          ? "调用上下文"
                          : "调用参数"
                        : isPermissionRow
                        ? "权限详情"
                        : isCompletionRow
                        ? "完成详情"
                        : isStatusRow
                        ? "状态详情"
                        : isErrorRow
                        ? "错误详情"
                        : "技能信息"}
                    </p>
                    <pre className="whitespace-pre-wrap break-words font-mono text-[11px] leading-5 text-[var(--vibe-text-muted)]">
                      {event.detail}
                    </pre>
                  </div>
                )}
                {isToolRow && toolStructuredFields.length > 0 && (
                  <div className="rounded-lg border border-[var(--vibe-border)] bg-[var(--vibe-surface-canvas)] px-3 py-2">
                    <p className="mb-2 text-[10px] font-medium uppercase tracking-wider text-[var(--vibe-text-ghost)]">
                      {toolInfo.isToolResult ? "结果摘要" : "参数摘要"}
                    </p>
                    <div className="space-y-1.5">
                      {toolStructuredFields.map((field) => (
                        <div key={`${field.label}-${field.value}`} className="flex items-start gap-2 text-[11px] leading-5">
                          <span className="shrink-0 text-[var(--vibe-text-ghost)]">{field.label}</span>
                          <span className="min-w-0 break-words font-mono text-[var(--vibe-text-secondary)]">{field.value}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                {isToolRow && toolInfo.isAgent && childCount > 0 && (
                  <div className="rounded-lg border border-[var(--vibe-border)] bg-[var(--vibe-surface-canvas)] px-3 py-2">
                    <p className="mb-1 text-[10px] font-medium uppercase tracking-wider text-[var(--vibe-text-ghost)]">
                      子调用概览
                    </p>
                    <p className="text-[11px] leading-5 text-[var(--vibe-text-secondary)]">
                      {childSummary || `${childCount} 个子调用`}
                    </p>
                  </div>
                )}
                {isToolRow && effectiveOutput && (
                  <div className="rounded-lg border border-[var(--vibe-border)] bg-[var(--vibe-surface-canvas)] px-3 py-2">
                    <p className="mb-1 text-[10px] font-medium uppercase tracking-wider text-[var(--vibe-text-ghost)]">
                      {toolInfo.isToolResult ? "调用结果" : "实时输出"}
                    </p>
                    <AnsiOutputBlock
                      output={effectiveOutput}
                      preClassName="font-mono text-[11px] leading-5 text-[var(--vibe-text-muted)]"
                    />
                  </div>
                )}
                {!isToolRow && effectiveOutput && (
                  <div className="rounded-lg border border-[var(--vibe-border)] bg-[var(--vibe-surface-canvas)] px-3 py-2">
                    <p className="mb-1 text-[10px] font-medium uppercase tracking-wider text-[var(--vibe-text-ghost)]">工具输出</p>
                    <AnsiOutputBlock
                      output={effectiveOutput}
                      containerClassName="max-h-[220px] overflow-y-auto"
                      preClassName="font-mono text-[11px] leading-5 text-[var(--vibe-text-muted)]"
                    />
                  </div>
                )}
              </div>
            )}
            {fileChange && <UnifiedDiffPreview fileChange={fileChange} onOpenFile={onOpenFile} />}
          </div>
        )}
      </div>
    </div>
  )
}

function AssistantMessageCard({
  message,
  streaming = false,
  runtimeQuietMs = 0,
  showCommitSummary = false,
  onOpenFile,
  onRespondPermission,
}: {
  message: ChatMessage
  streaming?: boolean
  runtimeQuietMs?: number
  showCommitSummary?: boolean
  onOpenFile?: (filePath: string) => void
  onRespondPermission?: (taskId: string, requestId: string, action: "approve" | "deny") => Promise<void> | void
}) {
  const meta = normalizeChatMessageMeta(message.meta) ?? createEmptyMeta()
  const baseEvents = getMessageEvents(meta)
  const waitingEvent: ChatEvent | null = streaming && runtimeQuietMs >= RUNTIME_WAITING_EVENT_DELAY_MS
    ? {
        id: "runtime-waiting",
        kind: "status",
        title: "仍在运行，正在等待模型返回...",
        summary: `${Math.max(1, Math.floor(runtimeQuietMs / 1000))} 秒无新事件`,
        status: "pending",
        source: "runtime",
      }
    : null
  const events = waitingEvent ? [...baseEvents, waitingEvent] : baseEvents
  const commands = meta.commands ?? []
  const fileChanges = meta.fileChanges ?? []
  const todoItems = collectTodoItems(message, events)
  const cleanedContent = stripTodoLines(message.content)
  const agentLifecycleAggregation = buildAgentLifecycleAggregation(events)
  const visibleEvents = events.filter((event) => {
    if (agentLifecycleAggregation.hiddenEventIds.has(event.id)) return false
    if (shouldHideTimelineEvent(event)) return false
    return event.kind !== "text" || !!stripTodoLines(event.title)
  })
  const groupedVisibleEvents = groupTimelineEvents(visibleEvents)
  const nestedGroupedVisibleEvents = groupedVisibleEvents.map((group) =>
    flattenNestedTimelineEvents(group, agentLifecycleAggregation.hiddenEventIds)
  )
  const hasInlineTextEvents = hasTextEvents(visibleEvents)
  const timeLabel = formatMessageTime(message.created_at)
  const interrupted = !!meta.interrupted
  const commitSuggestion = interrupted ? "" : extractCommitSuggestion(message.content)
  const shouldHidePlaceholderContent =
    streaming &&
    visibleEvents.length > 0 &&
    !hasInlineTextEvents &&
    isAssistantPlaceholderContent(cleanedContent || message.content)

  return (
    <article className="relative pl-10">
      {/* Bot avatar */}
        <div className="absolute left-0 top-0">
          <div className={cn(
            "flex h-7 w-7 items-center justify-center rounded-lg border",
            streaming
              ? "border-sky-800 bg-sky-950/50 text-sky-300"
            : "border-[var(--vibe-border)] bg-[var(--vibe-surface)] text-[var(--vibe-text-muted)]"
        )}>
          <Bot size={14} className={cn(streaming && "animate-pulse")} />
        </div>
      </div>

      <div>
        {/* Header */}
        <div className="flex items-baseline gap-2 mb-2">
          <span className="text-[12px] font-semibold text-[var(--vibe-text-body)]">Repoverge</span>
          {timeLabel && (
            <span className="text-[11px] text-[var(--vibe-text-ghost)]">{timeLabel}</span>
          )}
          {streaming && (
            <span className="text-[11px] text-sky-400/80">● 回复中</span>
          )}
          {!streaming && interrupted && (
            <span className="inline-flex items-center gap-1 rounded-full border border-[var(--vibe-border-strong)] bg-[var(--vibe-surface-elevated)] px-2 py-0.5 text-[10px] text-[var(--vibe-text-secondary)]">
              <Square size={8} className="shrink-0 fill-current stroke-current" />
              已中断
            </span>
          )}
        </div>

        {interrupted && (
          <div className="mb-3 rounded-xl border border-[var(--vibe-border-strong)] bg-[var(--vibe-surface-elevated)] px-3 py-2 text-[12px] leading-6 text-[var(--vibe-text-secondary)] shadow-sm">
            这条回复在生成过程中被手动结束，内容已保留，并会作为下一次继续对话的上下文。
          </div>
        )}

        {/* All events in order */}
        {todoItems.length > 0 && <TodoListCard items={todoItems} streaming={streaming} />}

        {nestedGroupedVisibleEvents.length > 0 && (
          <div className="space-y-3">
            {nestedGroupedVisibleEvents.map((group, groupIndex) => (
              <div
                key={`group-${groupIndex}-${group[0]?.event.id ?? "empty"}`}
                className={cn(groupIndex > 0 && "pt-1")}
              >
                {group.map(({ event, depth, childCount, childSummary }, index) => (
                  <ProcessEventRow
                    key={event.id}
                    event={event}
                    command={commands.find(c => c.id === event.commandId)}
                    fileChange={fileChanges.find(f => f.id === event.fileChangeId)}
                    depth={depth}
                    childCount={childCount}
                    childSummary={childSummary}
                    outputOverride={agentLifecycleAggregation.outputOverrideByEventId.get(event.id)}
                    isLast={index === group.length - 1}
                    streaming={streaming}
                    onOpenFile={onOpenFile}
                    onRespondPermission={onRespondPermission
                      ? (requestId, action) => onRespondPermission(message.task_id, requestId, action)
                      : undefined}
                  />
                ))}
              </div>
            ))}
          </div>
        )}

        {!shouldHidePlaceholderContent && !hasInlineTextEvents && (cleanedContent || (!todoItems.length && message.content) || streaming) && (
          cleanedContent ? (
            <MemoizedMarkdownContent content={cleanedContent} streaming={streaming} />
          ) : (
            <div className="inline-flex items-center gap-2 rounded-lg border border-[var(--vibe-border)] bg-[var(--vibe-surface-chip)] px-3 py-2 text-[12px] text-[var(--vibe-text-dim)]">
              <Loader2 size={12} className="animate-spin" />
              <span>正在思考...</span>
            </div>
          )
        )}

        {showCommitSummary && commitSuggestion && <CommitSummaryCard message={commitSuggestion} />}
      </div>
    </article>
  )
}

const MemoizedAssistantMessageCard = memo(
  AssistantMessageCard,
  (prev, next) =>
    prev.message === next.message &&
    prev.streaming === next.streaming &&
    prev.runtimeQuietMs === next.runtimeQuietMs &&
    prev.showCommitSummary === next.showCommitSummary
)

function UserMessageBubble({ message }: { message: ChatMessage }) {
  const attachments = normalizeChatMessageMeta(message.meta)?.attachments ?? []

  return (
    <article className="flex justify-end">
      <div className="max-w-[82%] space-y-2">
        <div className="flex items-center justify-end gap-2 px-1">
          <span className="inline-flex items-center gap-1 text-[11px] text-[var(--vibe-text-dim)]">
            <Clock3 size={11} />
            {formatMessageTime(message.created_at)}
          </span>
          <div
            className="flex h-8 w-8 items-center justify-center rounded-xl border"
            style={{
              borderColor: "var(--vibe-user-avatar-border)",
              background: "var(--vibe-user-avatar-bg)",
              color: "var(--vibe-user-avatar-color)",
            }}
          >
            <User size={16} />
          </div>
        </div>
        <div
          className="rounded-2xl border px-4 py-3"
          style={{
            borderColor: "var(--vibe-user-bubble-border)",
            background: "var(--vibe-user-bubble-bg)",
          }}
        >
          <pre className="whitespace-pre-wrap break-words font-sans text-[13px] leading-7 text-[var(--vibe-text-primary)]">
            {message.content}
          </pre>
          <UserMessageAttachments attachments={attachments} />
        </div>
      </div>
    </article>
  )
}

const MemoizedUserMessageBubble = memo(
  UserMessageBubble,
  (prev, next) => prev.message === next.message
)

function VirtualizedMessageRow({
  message,
  showCommitSummary,
  reviewSummaryVisible,
  latestReviewFileChanges,
  worktreePath,
  projectDir,
  onOpenFile,
  onRespondPermission,
  onOpenGit,
  onOpenEditor,
  onHeightChange,
}: {
  message: ChatMessage
  showCommitSummary: boolean
  reviewSummaryVisible: boolean
  latestReviewFileChanges: FileChange[]
  worktreePath?: string
  projectDir: string
  onOpenFile?: (filePath: string) => void
  onRespondPermission?: (taskId: string, requestId: string, action: "approve" | "deny") => Promise<void> | void
  onOpenGit?: () => void
  onOpenEditor?: () => void
  onHeightChange: (messageId: string, height: number) => void
}) {
  const rowRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const element = rowRef.current
    if (!element) return

    const report = () => {
      const nextHeight = Math.ceil(element.getBoundingClientRect().height)
      if (nextHeight > 0) onHeightChange(message.id, nextHeight)
    }

    report()

    if (typeof ResizeObserver === "undefined") return

    const observer = new ResizeObserver(() => {
      report()
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [latestReviewFileChanges, message.id, onHeightChange, projectDir, reviewSummaryVisible, showCommitSummary, worktreePath])

  return (
    <div ref={rowRef}>
      {message.role === "user" ? (
        <MemoizedUserMessageBubble message={message} />
      ) : (
        <>
          <MemoizedAssistantMessageCard
            message={message}
            showCommitSummary={showCommitSummary}
            onOpenFile={onOpenFile}
            onRespondPermission={onRespondPermission}
          />
          {reviewSummaryVisible && (
            <div className="pl-10">
              <ReviewSummaryBar
                fileChanges={latestReviewFileChanges}
                worktreePath={worktreePath || projectDir}
                onOpenGit={onOpenGit}
                onOpenEditor={onOpenEditor}
              />
            </div>
          )}
        </>
      )}
    </div>
  )
}

const MemoizedVirtualizedMessageRow = memo(
  VirtualizedMessageRow,
  (prev, next) =>
    prev.message === next.message &&
    prev.showCommitSummary === next.showCommitSummary &&
    prev.reviewSummaryVisible === next.reviewSummaryVisible &&
    prev.latestReviewFileChanges === next.latestReviewFileChanges
)

function UserMessageAttachments({ attachments }: { attachments: ChatAttachment[] }) {
  const [resolvedAssetUrls, setResolvedAssetUrls] = useState<Record<string, string>>({})
  const [previewImage, setPreviewImage] = useState<{ url: string; name: string } | null>(null)
  const imageAttachments = attachments.filter(isImageAttachment)
  const fileAttachments = attachments.filter((attachment) => !isImageAttachment(attachment))

  useEffect(() => {
    let disposed = false

    const loadUrls = async () => {
      if (attachments.length === 0) {
        if (!disposed) setResolvedAssetUrls({})
        return
      }

      const entries = await Promise.all(
        attachments.map(async (attachment) => {
          if (!attachment.path) return [attachment.path, attachment.previewUrl || ""] as const
          try {
            if (isImageAttachment(attachment)) {
              return [attachment.path, await getChatAttachmentAsset(attachment.path)] as const
            }
            return [attachment.path, await getAssetUrlForPath(attachment.path)] as const
          } catch {
            return [attachment.path, attachment.previewUrl || buildAttachmentAssetUrl(attachment.path)] as const
          }
        })
      )

      if (disposed) return
      setResolvedAssetUrls(Object.fromEntries(entries.filter(([path, url]) => !!path && !!url)))
    }

    void loadUrls()
    return () => {
      disposed = true
    }
  }, [attachments])

  const resolveAttachmentUrl = useCallback((attachment: ChatAttachment) => {
    return resolvedAssetUrls[attachment.path] || attachment.previewUrl || buildAttachmentAssetUrl(attachment.path)
  }, [resolvedAssetUrls])

  useEffect(() => {
    if (!previewImage) return

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setPreviewImage(null)
      }
    }

    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [previewImage])

  if (imageAttachments.length === 0 && fileAttachments.length === 0) return null

  return (
    <>
      <div className="mt-3 space-y-2">
        {imageAttachments.length > 0 && (
          <div className="flex flex-wrap justify-end gap-2">
            {imageAttachments.map((attachment) => {
              const imageUrl = resolveAttachmentUrl(attachment)
              const imageName = attachment.name || fileNameFromPath(attachment.path)
              return (
                <button
                  key={`${attachment.path}-${attachment.name ?? ""}`}
                  type="button"
                  onClick={() => setPreviewImage({ url: imageUrl, name: imageName })}
                  className="overflow-hidden rounded-xl border border-sky-900/70 bg-black/10 transition-colors hover:border-sky-700"
                >
                  <img
                    src={imageUrl}
                    alt={imageName}
                    className="max-h-48 max-w-[240px] object-cover"
                  />
                </button>
              )
            })}
          </div>
        )}
        {fileAttachments.length > 0 && (
          <div className="flex flex-wrap justify-end gap-2">
            {fileAttachments.map((attachment) => (
              <a
                key={`${attachment.path}-${attachment.name ?? ""}`}
                href={resolveAttachmentUrl(attachment)}
                target="_blank"
                rel="noreferrer"
                className="inline-flex h-[52px] max-w-[280px] items-center gap-2 rounded-xl border border-sky-900/70 bg-sky-950/30 px-3 py-2 text-left transition-colors hover:border-sky-700"
              >
                <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-sky-900/40 text-sky-200">
                  <Paperclip size={14} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[12px] font-medium text-[var(--vibe-text-primary)]">
                    {attachment.name || fileNameFromPath(attachment.path)}
                  </span>
                  <span className="block truncate text-[10px] text-[var(--vibe-text-dim)]">
                    {formatBytes(attachment.size)}
                  </span>
                </span>
              </a>
            ))}
          </div>
        )}
      </div>

      {previewImage && (
        <div
          className="fixed inset-0 z-[140] flex items-center justify-center bg-black/78 px-6 py-6"
          onClick={() => setPreviewImage(null)}
        >
          <div
            className="relative flex max-h-full max-w-[min(92vw,1280px)] flex-col overflow-hidden rounded-2xl border border-[var(--vibe-border-strong)] bg-[var(--vibe-surface-elevated)] shadow-2xl"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-center gap-3 border-b border-[var(--vibe-border)] px-4 py-3">
              <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-[var(--vibe-text-primary)]">
                {previewImage.name}
              </span>
              <button
                type="button"
                onClick={() => setPreviewImage(null)}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--vibe-border)] bg-[var(--vibe-surface)] text-[var(--vibe-text-secondary)] transition-colors hover:bg-[var(--vibe-surface-chip-hover)]"
              >
                <X size={14} />
              </button>
            </div>
            <div className="flex items-center justify-center overflow-auto bg-black/30 p-4">
              <img
                src={previewImage.url}
                alt={previewImage.name}
                className="max-h-[80vh] w-auto max-w-full rounded-xl object-contain"
              />
            </div>
          </div>
        </div>
      )}
    </>
  )
}

type ChatRuntimeConfig = {
  agentType: AgentType
  model: string
  permissionMode: string
  usePlan: boolean
}

type ChatComposerAttachment = {
  id: string
  name: string
  path: string
  previewUrl?: string
  mimeType?: string
  size: number
}

type PendingGuidance = {
  id: string
  text: string
  attachments: ChatComposerAttachment[]
  createdAt: string
}

type ChatComposerContextRequest = {
  context: ChatContextReference
  nonce: number
}

function buildAttachmentAssetUrl(filePath: string) {
  if (typeof window !== "undefined") {
    const tauriInternals = (window as typeof window & {
      __TAURI_INTERNALS__?: { convertFileSrc?: (path: string, protocol?: string) => string }
    }).__TAURI_INTERNALS__
    const convertFileSrc = tauriInternals?.convertFileSrc
    if (typeof convertFileSrc === "function") {
      return convertFileSrc(filePath)
    }
  }
  return filePath
}

function fileNameFromPath(filePath: string) {
  const normalized = filePath.replace(/\\/g, "/")
  const slashIndex = normalized.lastIndexOf("/")
  return slashIndex >= 0 ? normalized.slice(slashIndex + 1) : normalized
}

function isImageAttachment(attachment: ChatAttachment) {
  if (attachment.mimeType?.startsWith("image/")) return true
  return /\.(png|jpe?g|gif|webp|bmp|svg|ico|avif)$/i.test(attachment.path)
}

function formatBytes(size?: number) {
  if (!size || size <= 0) return "未知大小"
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(size < 10 * 1024 ? 1 : 0)} KB`
  if (size < 1024 * 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(size < 10 * 1024 * 1024 ? 1 : 0)} MB`
  return `${(size / (1024 * 1024 * 1024)).toFixed(1)} GB`
}

function truncateContextContent(content: string, limit = 2400) {
  if (content.length <= limit) return content
  return `${content.slice(0, limit)}\n...`
}

function describeContextReference(context: ChatContextReference) {
  if (context.kind === "directory") return `文件夹 ${context.path}/`
  if (context.kind === "snippet") {
    const lineRange = context.lineStart && context.lineEnd
      ? `:${context.lineStart}-${context.lineEnd}`
      : ""
    return `代码片段 ${context.path}${lineRange}`
  }
  return `文件 ${context.path}`
}

function buildContextChipLabel(context: ChatContextReference) {
  if (context.kind === "directory") return `${context.path}/`
  if (context.kind === "snippet") {
    const lineRange = context.lineStart && context.lineEnd
      ? `:${context.lineStart}-${context.lineEnd}`
      : ""
    return `${context.path}${lineRange}`
  }
  return context.path
}

function buildMessageFromContexts(input: string, contexts: ChatContextReference[]) {
  const trimmedInput = input.trim()
  if (contexts.length === 0) return trimmedInput

  const contextBlocks = contexts.map((context) => {
    if (context.kind === "snippet") {
      const lineRange = context.lineStart && context.lineEnd
        ? `:${context.lineStart}-${context.lineEnd}`
        : ""
      const snippet = truncateContextContent(context.content?.trim() ?? "")
      return [
        `- ${describeContextReference(context)}`,
        `\`\`\``,
        snippet,
        `\`\`\``,
      ].join("\n")
    }

    return `- ${describeContextReference(context)}`
  })

  const questionBlock = trimmedInput || "请基于以上上下文继续分析并回答。"
  return [
    "请结合以下上下文处理这次请求：",
    ...contextBlocks,
    "",
    "用户问题：",
    questionBlock,
  ].join("\n")
}

function buildTaskRuntimeConfig(task: Task): ChatRuntimeConfig {
  const agentType = task.agent_type ?? "claude-code"
  const config = AGENT_CONFIG[agentType]

  return {
    agentType,
    model: task.model || config.defaultModel,
    permissionMode: normalizePermissionMode(agentType, task.permission_mode || config.defaultPermission),
    usePlan: config.hasPlan ? !!task.use_plan : false,
  }
}

function RuntimeSelect({
  icon,
  label,
  value,
  options,
  disabled,
  onChange,
}: {
  icon: React.ReactNode
  label: string
  value: string
  options: { value: string; label: string }[]
  disabled?: boolean
  onChange: (value: string) => void
}) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const selectedOption = options.find((option) => option.value === value) ?? options[0]

  useEffect(() => {
    if (disabled) setOpen(false)
  }, [disabled])

  useEffect(() => {
    const handlePointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false)
      }
    }

    document.addEventListener("mousedown", handlePointerDown)
    return () => document.removeEventListener("mousedown", handlePointerDown)
  }, [])

  return (
    <div ref={rootRef} className="relative min-w-[118px] flex-1">
      <button
        type="button"
        onClick={() => !disabled && setOpen((current) => !current)}
        disabled={disabled}
        className="vibe-composer-control w-full rounded-lg border px-2.5 py-1.5 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50"
      >
        <div className="flex items-center gap-2">
        <span className="shrink-0 text-[var(--vibe-text-dim)]">{icon}</span>
        <div className="min-w-0 flex-1">
          <div className="text-[9px] uppercase tracking-[0.12em] text-[var(--vibe-text-ghost)]">{label}</div>
          <div className="mt-0.5 truncate pr-4 text-[11px] font-mono text-[var(--vibe-text-secondary)]">
            {selectedOption?.label ?? value}
          </div>
        </div>
        <ChevronDown
          size={11}
          className={cn(
            "shrink-0 text-[var(--vibe-text-ghost)] transition-transform",
            open && "rotate-180"
          )}
        />
      </div>
      </button>

      {open && !disabled && (
        <div className="vibe-composer-menu absolute bottom-[calc(100%+6px)] left-0 z-30 min-w-full overflow-hidden rounded-xl border shadow-2xl">
          <div className="max-h-64 overflow-y-auto py-1">
            {options.map((option) => (
              <button
                key={option.value}
                type="button"
                onClick={() => {
                  onChange(option.value)
                  setOpen(false)
                }}
                className={cn(
                  "vibe-composer-menu-option flex w-full items-center px-3 py-2 text-left font-mono text-[11px] transition-colors",
                  option.value === value
                    ? "text-[var(--vibe-composer-option-active-text)]"
                    : "text-[var(--vibe-text-secondary)] hover:bg-[var(--vibe-surface-chip)]"
                )}
                data-active={option.value === value}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

function ChatComposer({
  busy,
  pendingGuidanceCount,
  onSend,
  onStop,
  resetKey,
  projectId,
  contextRequest,
  projectDirectory,
  runtimeConfig,
  onModelChange,
  onPermissionModeChange,
  onUsePlanChange,
}: {
  busy: boolean
  pendingGuidanceCount: number
  onSend: (text: string, attachments: ChatComposerAttachment[]) => void
  onStop: () => void
  resetKey: string
  projectId: string
  contextRequest?: ChatComposerContextRequest | null
  projectDirectory: string
  runtimeConfig: ChatRuntimeConfig
  onModelChange: (value: string) => void
  onPermissionModeChange: (value: string) => void
  onUsePlanChange: (value: boolean) => void
}) {
  const [input, setInput] = useState(() => loadChatComposerDraft(projectId))
  const [attachments, setAttachments] = useState<ChatComposerAttachment[]>([])
  const [contexts, setContexts] = useState<ChatContextReference[]>([])
  const [uploadingAttachments, setUploadingAttachments] = useState(false)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const attachmentsRef = useRef<ChatComposerAttachment[]>([])
  const runtimeAgentConfig = AGENT_CONFIG[runtimeConfig.agentType]
  const hasDraft = input.trim().length > 0 || attachments.length > 0 || contexts.length > 0

  useEffect(() => {
    attachmentsRef.current = attachments
  }, [attachments])

  useEffect(() => {
    setInput(loadChatComposerDraft(projectId))
    setContexts([])
    setAttachments((current) => {
      current.forEach((item) => {
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl)
      })
      return []
    })
  }, [projectId, resetKey])

  useEffect(() => {
    saveChatComposerDraft(projectId, input)
  }, [input, projectId])

  useEffect(() => {
    if (!contextRequest) return

    setContexts((current) => {
      const exists = current.some((item) => (
        item.kind === contextRequest.context.kind &&
        item.path === contextRequest.context.path &&
        item.lineStart === contextRequest.context.lineStart &&
        item.lineEnd === contextRequest.context.lineEnd &&
        (item.content ?? "") === (contextRequest.context.content ?? "")
      ))

      if (exists) return current
      return [...current, contextRequest.context]
    })

    requestAnimationFrame(() => {
      inputRef.current?.focus()
    })
  }, [contextRequest])

  useEffect(() => {
    return () => {
      attachmentsRef.current.forEach((item) => {
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl)
      })
    }
  }, [])

  const handleSend = useCallback(() => {
    const text = (inputRef.current?.value ?? input).trim()
    if ((!text && attachments.length === 0 && contexts.length === 0) || uploadingAttachments) return
    const finalMessage = buildMessageFromContexts(text, contexts)
    saveChatComposerDraft(projectId, "")
    setInput("")
    setContexts([])
    onSend(finalMessage, attachments)
    setAttachments((current) => {
      current.forEach((item) => {
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl)
      })
      return []
    })
  }, [attachments, contexts, input, onSend, projectId, uploadingAttachments])

  const handlePrimaryAction = useCallback(() => {
    if (uploadingAttachments) return
    if (busy) {
      if (hasDraft) {
        handleSend()
      } else {
        onStop()
      }
      return
    }
    handleSend()
  }, [busy, handleSend, hasDraft, onStop, uploadingAttachments])

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) {
      return
    }

    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault()
      handleSend()
    }
  }, [handleSend])

  const uploadAttachments = useCallback(async (files: File[]) => {
    if (files.length === 0) return

    setUploadingAttachments(true)
    try {
      const uploaded = await uploadChatAttachments(files)

      setAttachments((current) => [
        ...current,
        ...uploaded.map((file, index) => ({
          id: `${Date.now()}-${index}-${Math.random().toString(36).slice(2, 8)}`,
          name: file.name,
          path: file.path,
          previewUrl: files[index]?.type.startsWith("image/") ? URL.createObjectURL(files[index]!) : undefined,
          mimeType: file.mimeType,
          size: file.size,
        })),
      ])
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "附件上传失败")
    } finally {
      setUploadingAttachments(false)
    }
  }, [])

  const handlePaste = useCallback(async (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const clipboardData = event.clipboardData
    if (!clipboardData) return

    const imageFiles = Array.from(clipboardData.items)
      .filter((item) => item.type.startsWith("image/"))
      .map((item) => item.getAsFile())
      .filter((file): file is File => !!file)

    if (imageFiles.length === 0) return

    event.preventDefault()

    const pastedText = clipboardData.getData("text/plain")
    if (pastedText && inputRef.current) {
      const textarea = inputRef.current
      const start = textarea.selectionStart ?? input.length
      const end = textarea.selectionEnd ?? input.length
      const nextValue = `${input.slice(0, start)}${pastedText}${input.slice(end)}`
      setInput(nextValue)
      requestAnimationFrame(() => {
        const caret = start + pastedText.length
        textarea.selectionStart = caret
        textarea.selectionEnd = caret
      })
    }

    await uploadAttachments(imageFiles)
  }, [input, uploadAttachments])

  const handlePickAttachments = useCallback(() => {
    if (!busy && !uploadingAttachments) {
      fileInputRef.current?.click()
    }
  }, [busy, uploadingAttachments])

  const handleAttachmentInput = useCallback(async (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? [])
    event.target.value = ""
    await uploadAttachments(files)
  }, [uploadAttachments])

  const removeAttachment = useCallback((id: string) => {
    setAttachments((current) => {
      const target = current.find((item) => item.id === id)
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl)
      return current.filter((item) => item.id !== id)
    })
  }, [])

  const removeContext = useCallback((id: string) => {
    setContexts((current) => current.filter((item) => item.id !== id))
  }, [])

  return (
    <div className="vibe-composer-shell relative rounded-2xl border">
      <input
        ref={fileInputRef}
        type="file"
        className="hidden"
        multiple
        onChange={handleAttachmentInput}
      />
      {contexts.length > 0 && (
        <div className="vibe-composer-divider border-b px-3 pb-2 pt-3">
          <div className="mb-2 text-[10px] font-medium uppercase tracking-[0.12em] text-[var(--vibe-text-faint)]">
            已引用上下文
          </div>
          <div className="flex flex-wrap gap-2">
            {contexts.map((context) => {
              const Icon = context.kind === "directory" ? FolderOpen : context.kind === "snippet" ? FilePen : FileCode2
              return (
                <div
                  key={context.id}
                  className="vibe-composer-card inline-flex max-w-full items-center gap-2 rounded-xl border px-2.5 py-2 text-[11px] text-[var(--vibe-text-secondary)]"
                >
                  <Icon size={12} className="shrink-0 text-[var(--vibe-text-dim)]" />
                  <div className="min-w-0">
                    <div className="truncate font-mono">{buildContextChipLabel(context)}</div>
                    <div className="truncate text-[10px] text-[var(--vibe-text-faint)]">{describeContextReference(context)}</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => removeContext(context.id)}
                    className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-[var(--vibe-text-faint)] transition-colors hover:bg-[var(--vibe-surface-chip)] hover:text-[var(--vibe-text-secondary)]"
                    aria-label="移除上下文"
                  >
                    <X size={11} />
                  </button>
                </div>
              )
            })}
          </div>
        </div>
      )}
      {(attachments.length > 0 || uploadingAttachments) && (
        <div className="vibe-composer-divider border-b px-3 pb-2 pt-3">
          <div className="flex flex-wrap gap-2">
            {attachments.map((item) => (
              <div
                key={item.id}
                className="vibe-composer-card group relative overflow-hidden rounded-xl border"
              >
                {item.previewUrl ? (
                  <img
                    src={item.previewUrl}
                    alt={item.name}
                    className="h-16 w-16 object-cover"
                  />
                ) : (
                  <div className="vibe-composer-toolbar flex h-16 w-16 items-center justify-center text-[var(--vibe-text-dim)]">
                    <Paperclip size={16} />
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => removeAttachment(item.id)}
                  className="absolute right-1 top-1 inline-flex h-5 w-5 items-center justify-center rounded-full bg-black/55 text-white opacity-0 transition-opacity group-hover:opacity-100"
                  aria-label="移除附件"
                >
                  <X size={11} />
                </button>
                <div className="vibe-composer-divider w-28 border-t px-1.5 py-1">
                  <div className="truncate text-[10px] text-[var(--vibe-text-dim)]">
                    {item.name}
                  </div>
                  <div className="truncate text-[10px] text-[var(--vibe-text-faint)]">
                    {formatBytes(item.size)}
                  </div>
                </div>
              </div>
            ))}
            {uploadingAttachments && (
              <div className="vibe-composer-card inline-flex h-[92px] w-20 flex-col items-center justify-center rounded-xl border border-dashed text-[var(--vibe-text-dim)]">
                <Loader2 size={14} className="animate-spin" />
                <span className="mt-2 text-[10px]">上传中</span>
              </div>
            )}
          </div>
        </div>
      )}
      <div className="relative">
        <ContextMentionTextarea
          textareaRef={inputRef}
          textareaClassName={cn(
            "block w-full resize-none bg-transparent pl-4 pb-14 pt-4 text-[13.5px] leading-6 text-[var(--vibe-text-primary)] placeholder-[var(--vibe-text-faint)] focus:outline-none",
            busy && hasDraft ? "pr-28" : "pr-16"
          )}
          panelClassName="left-4 right-4"
          placeholder={busy
            ? "任务运行中，输入引导内容，将在当前轮结束后自动发送..."
            : "输入消息，支持 @文件、@文件夹、@diff、$技能、粘贴图片或添加附件..."}
          projectDirectory={projectDirectory}
          value={input}
          onChange={setInput}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          rows={1}
          minHeight={52}
          maxHeight={200}
          disabled={uploadingAttachments}
        />
        <div className="absolute bottom-3 right-3 flex items-center justify-end gap-2">
          {busy && hasDraft && (
            <button
              type="button"
              onClick={onStop}
              disabled={uploadingAttachments}
              className="flex h-8 w-8 items-center justify-center rounded-lg border border-red-600 bg-red-600 text-white transition-colors hover:bg-red-500 disabled:cursor-not-allowed disabled:opacity-50"
              title="停止当前任务"
              aria-label="停止当前任务"
            >
              <Square size={12} />
            </button>
          )}
          <button
            onClick={handlePrimaryAction}
            disabled={uploadingAttachments || (!hasDraft && !busy)}
            title={busy ? (hasDraft ? "排队引导" : "停止当前任务") : "发送消息"}
            aria-label={busy ? (hasDraft ? "排队引导" : "停止当前任务") : "发送消息"}
            className={cn(
              "flex h-8 w-8 items-center justify-center rounded-lg border transition-all",
              busy
                ? hasDraft
                  ? "vibe-composer-control text-[var(--vibe-text-primary)] hover:text-[var(--vibe-text-primary)]"
                  : "border-red-600 bg-red-600 text-white hover:bg-red-500"
                : hasDraft && !uploadingAttachments
                ? "vibe-composer-control text-[var(--vibe-text-primary)] hover:text-[var(--vibe-text-primary)]"
                : "cursor-not-allowed border-transparent bg-[var(--vibe-surface-soft)] text-[var(--vibe-text-faint)]"
            )}
          >
            {uploadingAttachments
              ? <Loader2 size={14} className="animate-spin" />
              : busy
              ? hasDraft ? <CornerDownLeft size={14} /> : <Square size={12} />
              : <Send size={14} />}
          </button>
        </div>
      </div>
      {busy && (
        <div className="vibe-composer-divider border-t px-3 py-2 text-[10px] text-[var(--vibe-text-faint)]">
          {pendingGuidanceCount > 0
            ? `已有 ${pendingGuidanceCount} 条引导排队，将在当前轮结束后自动发送。`
            : "当前任务运行中，发送的消息会作为引导排队。"}
        </div>
      )}
      <div className="vibe-composer-toolbar vibe-composer-divider border-t px-2.5 pb-2.5 pt-2">
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={handlePickAttachments}
            disabled={busy || uploadingAttachments}
            className="vibe-composer-control inline-flex h-[43px] w-[38px] items-center justify-center self-stretch rounded-lg border text-[var(--vibe-text-secondary)] transition-colors disabled:cursor-not-allowed disabled:opacity-50"
            aria-label="添加附件"
          >
            <Paperclip size={13} />
          </button>
          <RuntimeSelect
            icon={<Cpu size={12} />}
            label="Model"
            value={runtimeConfig.model}
            options={runtimeAgentConfig.models}
            disabled={busy}
            onChange={onModelChange}
          />
          <RuntimeSelect
            icon={<Shield size={12} />}
            label="Mode"
            value={runtimeConfig.permissionMode}
            options={runtimeAgentConfig.permissions}
            disabled={busy}
            onChange={onPermissionModeChange}
          />
          {runtimeAgentConfig.hasPlan && (
            <button
              type="button"
              onClick={() => onUsePlanChange(!runtimeConfig.usePlan)}
              disabled={busy}
              style={runtimeConfig.usePlan ? {
                borderColor: "var(--vibe-composer-option-active-bg)",
                background: "color-mix(in srgb, var(--vibe-composer-option-active-bg) 14%, transparent)",
              } : undefined}
              className={cn(
                "min-w-[118px] flex-1 rounded-lg border px-2.5 py-1.5 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50",
                runtimeConfig.usePlan
                  ? "text-[var(--vibe-text-primary)]"
                  : "vibe-composer-control text-[var(--vibe-text-secondary)]"
              )}
            >
              <div className="flex items-center gap-2">
                <MapIcon size={12} />
                <div className="min-w-0">
                  <div className="text-[9px] uppercase tracking-[0.12em] text-[var(--vibe-text-ghost)]">Plan</div>
                  <div className="mt-0.5 text-[11px] font-mono">{runtimeConfig.usePlan ? "ENABLED" : "DISABLED"}</div>
                </div>
              </div>
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

interface Props {
  task: Task
  projectDir: string
  isActive?: boolean
  contextRequest?: ChatComposerContextRequest | null
  onStatusChange?: (status?: Task["status"]) => void
  onRuntimeStatsChange?: (stats: ChatRunStats | null) => void
  onTaskMissing?: () => void
  onOpenFile?: (filePath: string) => void
  worktreePath?: string
  onOpenGit?: () => void
  onOpenEditor?: () => void
}

function areTaskPropsEqual(previous: Task, next: Task) {
  return previous.id === next.id
    && previous.status === next.status
    && previous.prompt === next.prompt
    && previous.agent_type === next.agent_type
    && previous.execution_mode === next.execution_mode
    && previous.permission_mode === next.permission_mode
    && previous.model === next.model
    && previous.use_plan === next.use_plan
    && previous.worktree_path === next.worktree_path
    && previous.target_branch === next.target_branch
}

function areChatPanelPropsEqual(prev: Props, next: Props) {
  return areTaskPropsEqual(prev.task, next.task)
    && prev.projectDir === next.projectDir
    && prev.isActive === next.isActive
    && prev.worktreePath === next.worktreePath
    && prev.contextRequest?.nonce === next.contextRequest?.nonce
}

function ChatPanelComponent({
  task,
  projectDir,
  isActive = true,
  contextRequest,
  onStatusChange,
  onRuntimeStatsChange,
  onTaskMissing,
  onOpenFile,
  worktreePath,
  onOpenGit,
  onOpenEditor,
}: Props) {
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [streaming, setStreaming] = useState(false)
  const [streamMessage, setStreamMessage] = useState<ChatMessage | null>(null)
  const [runtimeConfig, setRuntimeConfig] = useState<ChatRuntimeConfig>(() => buildTaskRuntimeConfig(task))
  const [loadingMessages, setLoadingMessages] = useState(true)
  const [loadingOlderMessages, setLoadingOlderMessages] = useState(false)
  const [showCommitSummary, setShowCommitSummary] = useState(false)
  const [reviewSummaryVisible, setReviewSummaryVisible] = useState(false)
  const [hasMoreMessages, setHasMoreMessages] = useState(false)
  const [pendingGuidance, setPendingGuidance] = useState<PendingGuidance[]>([])
  const [lastRuntimeDoneAt, setLastRuntimeDoneAt] = useState(0)
  const [lastRuntimeActivityAt, setLastRuntimeActivityAt] = useState(() => Date.now())
  const [runtimeNow, setRuntimeNow] = useState(() => Date.now())
  const [scrollTop, setScrollTop] = useState(0)
  const [viewportHeight, setViewportHeight] = useState(0)
  const [heightVersion, setHeightVersion] = useState(0)
  const [virtualizationReady, setVirtualizationReady] = useState(false)
  const scrollViewportRef = useRef<HTMLDivElement>(null)
  const scrollContentRef = useRef<HTMLDivElement>(null)
  const bottomRef = useRef<HTMLDivElement>(null)
  const shouldStickToBottomRef = useRef(true)
  const oldestCursorRef = useRef<MessageCursor | null>(null)
  const newestCursorRef = useRef<MessageCursor | null>(null)
  const latestFeedInfoRef = useRef<MessageFeedInfo | null>(null)
  const latestRuntimeStatsRef = useRef<ChatRunStats | null>(null)
  const lastReportedRuntimeStatsRef = useRef("null")
  const scrollTopRef = useRef(0)
  const scrollFrameRef = useRef<number | null>(null)
  const latestFetchLatestMessagesRef = useRef(fetchLatestMessagesPlaceholder)
  const latestFetchNewerMessagesRef = useRef(fetchLatestMessagesPlaceholder)
  const latestOnTaskMissingRef = useRef<Props["onTaskMissing"]>(onTaskMissing)
  const messagesCountRef = useRef(0)
  const hydratedFromCacheRef = useRef(false)
  const messageHeightsRef = useRef<Record<string, number>>({})
  const prependedScrollRef = useRef<{ height: number; top: number } | null>(null)
  const streamDraftRef = useRef<ChatMessage | null>(null)
  const streamEventQueueRef = useRef<RuntimeStreamPayload[]>([])
  const pendingGuidanceRef = useRef<PendingGuidance[]>([])
  const streamFlushFrameRef = useRef<number | null>(null)
  const scrollToBottomFrameRef = useRef<number | null>(null)
  const scrollToBottomBehaviorRef = useRef<ScrollBehavior>("auto")
  const jumpToBottomOnTaskLoadRef = useRef(true)
  const isTaskBusy = streaming || ["running", "queued"].includes(task.status)
  const runtimeQuietMs = isTaskBusy ? Math.max(0, runtimeNow - lastRuntimeActivityAt) : 0
  const lastAssistantMessage = [...messages].reverse().find((message) => message.role === "assistant") ?? null
  const lastAssistantMessageId = lastAssistantMessage?.id
  const latestCommitSuggestion = lastAssistantMessage && !isInterruptedMessage(lastAssistantMessage)
    ? extractCommitSuggestion(lastAssistantMessage.content)
    : ""
  const latestAssistantMeta = normalizeChatMessageMeta(lastAssistantMessage?.meta) ?? createEmptyMeta()
  const latestReviewFileChanges = latestAssistantMeta.fileChanges ?? []
  const latestRuntimeStats = latestAssistantMeta.stats
  const shouldShowReviewSummary = task.status === "reviewing" && !streaming && latestReviewFileChanges.length > 0
  const layoutMetrics = useMemo(() => {
    if (messages.length === 0) {
      return {
        items: [] as Array<{
          message: ChatMessage
          height: number
          index: number
          top: number
          bottom: number
        }>,
        totalHeight: 0,
      }
    }

    const layout = messages.map((message, index) => {
      const includeReviewSummary =
        reviewSummaryVisible &&
        message.role === "assistant" &&
        message.id === lastAssistantMessageId
      const measuredHeight = messageHeightsRef.current[message.id]
      const height = measuredHeight ?? estimateMessageHeight(message, includeReviewSummary)
      return {
        message,
        height,
        index,
      }
    })

    let offset = 0
    const metrics = layout.map((item) => {
      const top = offset
      offset += item.height
      if (item.index < layout.length - 1) {
        offset += MESSAGE_ROW_GAP
      }
      return {
        ...item,
        top,
        bottom: top + item.height,
      }
    })

    return {
      items: metrics,
      totalHeight: offset,
    }
  }, [heightVersion, lastAssistantMessageId, messages, reviewSummaryVisible])

  const virtualLayout = useMemo(() => {
    const items = layoutMetrics.items
    if (items.length === 0) {
      return {
        visibleMessages: [] as ChatMessage[],
        topSpacerHeight: 0,
        bottomSpacerHeight: 0,
      }
    }

    if (!virtualizationReady || viewportHeight <= 0) {
      return {
        visibleMessages: messages,
        topSpacerHeight: 0,
        bottomSpacerHeight: 0,
      }
    }

    const start = Math.max(0, scrollTop - VIRTUAL_OVERSCAN_PX)
    const end = scrollTop + viewportHeight + VIRTUAL_OVERSCAN_PX

    let firstVisibleIndex = items.findIndex((item) => item.bottom >= start)
    if (firstVisibleIndex < 0) firstVisibleIndex = 0

    let lastVisibleIndex = items.length - 1
    for (let index = firstVisibleIndex; index < items.length; index += 1) {
      if (items[index].top > end) {
        lastVisibleIndex = Math.max(firstVisibleIndex, index - 1)
        break
      }
    }

    const visibleItems = items.slice(firstVisibleIndex, lastVisibleIndex + 1)
    const firstItem = visibleItems[0] ?? items[0]
    const lastItem = visibleItems[visibleItems.length - 1] ?? items[items.length - 1]

    return {
      visibleMessages: visibleItems.map((item) => item.message),
      topSpacerHeight: firstItem.top,
      bottomSpacerHeight: Math.max(0, layoutMetrics.totalHeight - lastItem.bottom),
    }
  }, [layoutMetrics, messages, scrollTop, viewportHeight, virtualizationReady])

  useEffect(() => {
    latestRuntimeStatsRef.current = latestRuntimeStats ?? null
  }, [latestRuntimeStats])

  useEffect(() => {
    messagesCountRef.current = messages.length
  }, [messages.length])

  useEffect(() => {
    messageHeightsRef.current = {}
    setHeightVersion(0)
    setScrollTop(0)
    setViewportHeight(0)
    setVirtualizationReady(false)
    scrollTopRef.current = 0
  }, [task.id])

  const syncViewportMetrics = useCallback(() => {
    const viewport = scrollViewportRef.current
    if (!viewport) return

    const nextHeight = Math.ceil(viewport.clientHeight)
    const nextTop = viewport.scrollTop
    scrollTopRef.current = nextTop
    setViewportHeight((current) => (current === nextHeight ? current : nextHeight))
    setScrollTop((current) => (Math.abs(current - nextTop) < 1 ? current : nextTop))
  }, [])

  useEffect(() => {
    return () => {
      if (scrollFrameRef.current !== null) {
        cancelAnimationFrame(scrollFrameRef.current)
        scrollFrameRef.current = null
      }
      if (streamFlushFrameRef.current !== null) {
        cancelAnimationFrame(streamFlushFrameRef.current)
        streamFlushFrameRef.current = null
      }
      if (scrollToBottomFrameRef.current !== null) {
        cancelAnimationFrame(scrollToBottomFrameRef.current)
        scrollToBottomFrameRef.current = null
      }
    }
  }, [])

  useEffect(() => {
    const viewport = scrollViewportRef.current
    if (!viewport) return

    setViewportHeight(viewport.clientHeight)

    if (typeof ResizeObserver === "undefined") return

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (!entry) return
      setViewportHeight(Math.ceil(entry.contentRect.height))
    })
    observer.observe(viewport)
    return () => observer.disconnect()
  }, [task.id])

  useEffect(() => {
    if (!isActive) return

    const viewport = scrollViewportRef.current
    if (viewport) {
      viewport.scrollTop = 0
      scrollTopRef.current = 0
    }
    setScrollTop(0)
    setVirtualizationReady(false)

    let rafTwo = 0
    const rafOne = requestAnimationFrame(() => {
      syncViewportMetrics()
      rafTwo = requestAnimationFrame(() => {
        syncViewportMetrics()
        setVirtualizationReady(true)
      })
    })

    return () => {
      cancelAnimationFrame(rafOne)
      if (rafTwo) cancelAnimationFrame(rafTwo)
    }
  }, [isActive, syncViewportMetrics, task.id])

  const handleMessageHeightChange = useCallback((messageId: string, height: number) => {
    if (!height) return
    if (messageHeightsRef.current[messageId] === height) return
    messageHeightsRef.current[messageId] = height
    setHeightVersion((current) => current + 1)
  }, [])

  useEffect(() => {
    if (!isActive) return
    if (!streaming && !["running", "queued"].includes(task.status)) return

    setRuntimeNow(Date.now())
    const timer = window.setInterval(() => {
      setRuntimeNow(Date.now())
    }, 1000)

    return () => window.clearInterval(timer)
  }, [isActive, streaming, task.status])

  const runtimeStats: ChatRunStats | null = (() => {
    if (streaming || ["running", "queued"].includes(task.status)) {
      const startedAtMs = task.started_at ? new Date(task.started_at).getTime() : Date.now()
      const durationMs = Math.max(1, runtimeNow - startedAtMs)
      const estimatedTokens = estimateRuntimeTokenCount(streamMessage) || latestRuntimeStatsRef.current?.estimatedTokens || 0

      return {
        durationMs,
        estimatedTokens,
        tokensPerSecond: estimatedTokens > 0 ? Number((estimatedTokens / (durationMs / 1000)).toFixed(1)) : 0,
      }
    }

    return latestRuntimeStats ?? null
  })()

  const runtimeStatsSignature = runtimeStats
    ? `${runtimeStats.durationMs ?? 0}:${runtimeStats.estimatedTokens ?? 0}:${runtimeStats.tokensPerSecond ?? 0}`
    : "null"

  useEffect(() => {
    if (lastReportedRuntimeStatsRef.current === runtimeStatsSignature) return
    lastReportedRuntimeStatsRef.current = runtimeStatsSignature
    onRuntimeStatsChange?.(runtimeStats)
  }, [onRuntimeStatsChange, runtimeStats, runtimeStatsSignature])

  const updateStickToBottom = useCallback(() => {
    const viewport = scrollViewportRef.current
    if (!viewport) return
    const distanceToBottom = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight
    shouldStickToBottomRef.current = distanceToBottom <= 96
  }, [])

  const scrollToBottom = useCallback((behavior: ScrollBehavior = "auto") => {
    const viewport = scrollViewportRef.current
    if (!viewport) {
      bottomRef.current?.scrollIntoView({ behavior, block: "end" })
      return
    }

    const nextTop = Math.max(0, viewport.scrollHeight - viewport.clientHeight)
    viewport.scrollTo({ top: nextTop, behavior })
    scrollTopRef.current = nextTop
    setScrollTop((current) => (Math.abs(current - nextTop) < 1 ? current : nextTop))
  }, [])

  const scheduleScrollToBottom = useCallback((behavior: ScrollBehavior = "auto") => {
    scrollToBottomBehaviorRef.current = behavior
    if (scrollToBottomFrameRef.current !== null) return

    scrollToBottomFrameRef.current = requestAnimationFrame(() => {
      scrollToBottomFrameRef.current = null
      scrollToBottom(scrollToBottomBehaviorRef.current)
    })
  }, [scrollToBottom])

  const clearPendingRuntimeStream = useCallback(() => {
    streamDraftRef.current = null
    streamEventQueueRef.current = []
    if (streamFlushFrameRef.current !== null) {
      cancelAnimationFrame(streamFlushFrameRef.current)
      streamFlushFrameRef.current = null
    }
  }, [])

  useEffect(() => {
    if (!streaming) return
    if (["running", "queued"].includes(task.status)) return
    setStreaming(false)
    clearPendingRuntimeStream()
    setStreamMessage(null)
  }, [clearPendingRuntimeStream, streaming, task.status])

  const flushRuntimeStreamQueue = useCallback(() => {
    if (streamFlushFrameRef.current !== null) {
      cancelAnimationFrame(streamFlushFrameRef.current)
      streamFlushFrameRef.current = null
    }

    if (streamEventQueueRef.current.length === 0) return

    const queued = streamEventQueueRef.current
    streamEventQueueRef.current = []

    let draft = streamDraftRef.current
    let changed = false

    for (const payload of queued) {
      if (!draft || draft.id !== payload.assistantMessageId) {
        draft = createDraft(task.id, payload.assistantMessageId)
        changed = true
      }

      const streamEvents = mapRuntimeEventToStreamEvents(payload.event)
      if (streamEvents.length === 0) continue

      const nextDraft = applyStreamEventsToMessage(draft, streamEvents)
      if (nextDraft !== draft) {
        draft = nextDraft
        changed = true
      }
    }

    if (!draft) return

    streamDraftRef.current = draft
    if (changed) {
      setMessages((current) => current.filter((message) => message.id !== draft?.id))
      setStreamMessage(draft)
      scheduleScrollToBottom("auto")
    }
  }, [scheduleScrollToBottom, task.id])

  const scheduleRuntimeStreamFlush = useCallback(() => {
    if (streamFlushFrameRef.current !== null) return

    streamFlushFrameRef.current = requestAnimationFrame(() => {
      streamFlushFrameRef.current = null
      flushRuntimeStreamQueue()
    })
  }, [flushRuntimeStreamQueue])

  const loadMessagesPage = useCallback(async ({
    direction,
    cursor,
    limit,
  }: {
    direction: "latest" | "before" | "after"
    cursor?: MessageCursor | null
    limit?: number
  }) => {
    return listMessages({
      taskId: task.id,
      limit: limit ?? HISTORY_MESSAGE_PAGE_SIZE,
      beforeCreatedAt: direction === "before" ? cursor?.createdAt : undefined,
      beforeId: direction === "before" ? cursor?.id : undefined,
      afterCreatedAt: direction === "after" ? cursor?.createdAt : undefined,
      afterId: direction === "after" ? cursor?.id : undefined,
    }) as Promise<MessageFeedResponse>
  }, [task.id])

  useEffect(() => {
    clearPendingRuntimeStream()
    setRuntimeConfig(buildTaskRuntimeConfig(task))
    setShowCommitSummary(false)
    setReviewSummaryVisible(false)
    setPendingGuidance([])
    pendingGuidanceRef.current = []
    setLastRuntimeDoneAt(0)
    setLastRuntimeActivityAt(Date.now())
    prependedScrollRef.current = null
    shouldStickToBottomRef.current = true
    jumpToBottomOnTaskLoadRef.current = true
    const cachedFeed = messageFeedCache.get(task.id)

    if (cachedFeed) {
      const hydratedFeed = getHydratedCachedFeed(cachedFeed)
      hydratedFromCacheRef.current = hydratedFeed.messages.length > 0
      setLoadingMessages(false)
      setMessages(hydratedFeed.messages)
      setHasMoreMessages(hydratedFeed.hasMoreMessages)
      setStreamMessage(hydratedFeed.streamMessage)
      streamDraftRef.current = hydratedFeed.streamMessage
      oldestCursorRef.current = hydratedFeed.oldestCursor
      newestCursorRef.current = hydratedFeed.newestCursor
      latestFeedInfoRef.current = hydratedFeed.latestFeedInfo
      messagesCountRef.current = hydratedFeed.messages.length
      return
    }

    hydratedFromCacheRef.current = false
    setLoadingMessages(true)
    setMessages([])
    setHasMoreMessages(false)
    setStreamMessage(null)
    streamDraftRef.current = null
    oldestCursorRef.current = null
    newestCursorRef.current = null
    latestFeedInfoRef.current = null
    messagesCountRef.current = 0
  }, [clearPendingRuntimeStream, task.id])

  useEffect(() => {
    messageFeedCache.set(task.id, {
      messages,
      streamMessage,
      hasMoreMessages,
      oldestCursor: oldestCursorRef.current,
      newestCursor: newestCursorRef.current,
      latestFeedInfo: latestFeedInfoRef.current,
    })
  }, [hasMoreMessages, messages, streamMessage, task.id])

  useEffect(() => {
    pendingGuidanceRef.current = pendingGuidance
  }, [pendingGuidance])

  const persistRuntimeConfig = useCallback(async (nextConfig: ChatRuntimeConfig) => {
    try {
      await updateTask(task.id, {
        agent_type: nextConfig.agentType,
        model: nextConfig.model,
        permission_mode: nextConfig.permissionMode,
        use_plan: nextConfig.usePlan,
      })
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "保存运行配置失败")
    }
  }, [task.id])

  const updateRuntimeConfig = useCallback((updater: (current: ChatRuntimeConfig) => ChatRuntimeConfig) => {
    setRuntimeConfig((current) => {
      const nextConfig = updater(current)
      void persistRuntimeConfig(nextConfig)
      return nextConfig
    })
  }, [persistRuntimeConfig])

  const handleModelChange = useCallback((model: string) => {
    updateRuntimeConfig((current) => ({ ...current, model }))
  }, [updateRuntimeConfig])

  const handlePermissionModeChange = useCallback((permissionMode: string) => {
    updateRuntimeConfig((current) => ({ ...current, permissionMode }))
  }, [updateRuntimeConfig])

  const handleUsePlanChange = useCallback((usePlan: boolean) => {
    updateRuntimeConfig((current) => ({ ...current, usePlan }))
  }, [updateRuntimeConfig])

  const fetchLatestMessages = useCallback(async () => {
    const shouldShowLoading = messagesCountRef.current === 0
    if (shouldShowLoading) setLoadingMessages(true)
    try {
      const data = await loadMessagesPage({
        direction: "latest",
        limit: Math.max(INITIAL_MESSAGE_PAGE_SIZE, messagesCountRef.current || 0),
      })
      const split = splitStreamingAssistant(data.messages, streaming || ["running", "queued"].includes(task.status))
      oldestCursorRef.current = data.cursors.oldest
      newestCursorRef.current = data.cursors.newest
      setHasMoreMessages(data.hasMore)
      setMessages(split.persistedMessages)
      setStreamMessage((current) => {
        let nextMessage: ChatMessage | null
        if (split.streamingMessage) {
          nextMessage = isNewerStreamingMessage(split.streamingMessage, current) ? split.streamingMessage : current
        } else {
          nextMessage = streaming ? current : null
        }
        streamDraftRef.current = nextMessage
        return nextMessage
      })
      scheduleScrollToBottom("auto")
    } catch {
      // Ignore initial load failures here; empty state will remain.
    } finally {
      setLoadingMessages(false)
    }
  }, [loadMessagesPage, scheduleScrollToBottom, streaming, task.status])

  useEffect(() => {
    latestFetchLatestMessagesRef.current = fetchLatestMessages
  }, [fetchLatestMessages])

  const fetchOlderMessages = useCallback(async () => {
    if (loadingOlderMessages || loadingMessages || !hasMoreMessages || !oldestCursorRef.current) return

    const viewport = scrollViewportRef.current
    if (viewport) {
      prependedScrollRef.current = {
        height: viewport.scrollHeight,
        top: viewport.scrollTop,
      }
    }

    setLoadingOlderMessages(true)
    try {
      const data = await loadMessagesPage({
        direction: "before",
        cursor: oldestCursorRef.current,
        limit: HISTORY_MESSAGE_PAGE_SIZE,
      })

      oldestCursorRef.current = data.cursors.oldest ?? oldestCursorRef.current
      newestCursorRef.current = data.cursors.newest ?? newestCursorRef.current
      setHasMoreMessages(data.hasMore)
      setMessages((current) => mergeMessages(data.messages, current))
    } finally {
      setLoadingOlderMessages(false)
    }
  }, [hasMoreMessages, loadMessagesPage, loadingMessages, loadingOlderMessages])

  const handleScroll = useCallback(() => {
    updateStickToBottom()
    const viewport = scrollViewportRef.current
    if (!viewport) return

    scrollTopRef.current = viewport.scrollTop
    if (scrollFrameRef.current === null) {
      scrollFrameRef.current = requestAnimationFrame(() => {
        scrollFrameRef.current = null
        setScrollTop((current) => (
          Math.abs(current - scrollTopRef.current) < 1 ? current : scrollTopRef.current
        ))
      })
    }
  }, [updateStickToBottom])

  const fetchNewerMessages = useCallback(async (options?: { allowLatestFallback?: boolean }) => {
    const allowLatestFallback = options?.allowLatestFallback ?? true

    if (streaming || ["running", "queued"].includes(task.status)) {
      if (allowLatestFallback) {
        await fetchLatestMessages()
      }
      return
    }

    const cursor = newestCursorRef.current
    if (!cursor) {
      if (allowLatestFallback) {
        await fetchLatestMessages()
      }
      return
    }

    const data = await loadMessagesPage({
      direction: "after",
      cursor,
    })

    if (data.messages.length === 0) return

    newestCursorRef.current = data.cursors.newest ?? newestCursorRef.current
    oldestCursorRef.current = oldestCursorRef.current ?? data.cursors.oldest
    setMessages((current) => mergeMessages(current, data.messages))
  }, [fetchLatestMessages, loadMessagesPage, streaming, task.status])

  useEffect(() => {
    latestFetchNewerMessagesRef.current = fetchNewerMessages
  }, [fetchNewerMessages])

  useEffect(() => {
    if (!isActive) return
    let disposed = false
    let unsubscribe: (() => void) | null = null

    void subscribeRuntimeStream(task.id, (payload) => {
      if (disposed) return

      if (payload.event.type === "done") {
        flushRuntimeStreamQueue()
        setStreaming(false)
        onStatusChange?.("reviewing")
        void latestFetchLatestMessagesRef.current().finally(() => {
          setLastRuntimeDoneAt(Date.now())
        })
        return
      }

      setLastRuntimeDoneAt(0)
      setLastRuntimeActivityAt(Date.now())
      setStreaming(true)
      streamEventQueueRef.current.push(payload)
      scheduleRuntimeStreamFlush()
    }).then((off) => {
      if (disposed) {
        off()
        return
      }
      unsubscribe = off
    })

    return () => {
      disposed = true
      clearPendingRuntimeStream()
      unsubscribe?.()
    }
  }, [clearPendingRuntimeStream, flushRuntimeStreamQueue, isActive, onStatusChange, scheduleRuntimeStreamFlush, task.id])

  useEffect(() => {
    latestOnTaskMissingRef.current = onTaskMissing
  }, [onTaskMissing])

  useEffect(() => {
    if (streaming) {
      setShowCommitSummary(false)
      return
    }

    if (task.status === "reviewing" && latestCommitSuggestion) {
      setShowCommitSummary(true)
      return
    }

    setShowCommitSummary(false)
  }, [latestCommitSuggestion, streaming, task.status])

  useEffect(() => {
    if (!isActive) return
    if (!shouldStickToBottomRef.current) return
    scheduleScrollToBottom("auto")
  }, [isActive, messages, scheduleScrollToBottom, streamMessage, streaming])

  useEffect(() => {
    if (!isActive) return
    if (!jumpToBottomOnTaskLoadRef.current) return
    if (loadingMessages) return

    const timer = window.setTimeout(() => {
      shouldStickToBottomRef.current = true
      scheduleScrollToBottom("auto")
      jumpToBottomOnTaskLoadRef.current = false
    }, 0)

    return () => window.clearTimeout(timer)
  }, [isActive, loadingMessages, messages, scheduleScrollToBottom, streamMessage, task.id])

  useEffect(() => {
    if (!isActive) return
    if (loadingMessages) return

    const frame = requestAnimationFrame(() => {
      syncViewportMetrics()
    })

    return () => cancelAnimationFrame(frame)
  }, [isActive, loadingMessages, messages.length, syncViewportMetrics, task.id])

  useEffect(() => {
    if (!isActive) return
    const content = scrollContentRef.current
    if (!content || typeof ResizeObserver === "undefined") return

    const observer = new ResizeObserver(() => {
      if (!shouldStickToBottomRef.current) return
      if (!streaming) return
      scheduleScrollToBottom("auto")
    })

    observer.observe(content)
    return () => observer.disconnect()
  }, [isActive, scheduleScrollToBottom, streaming, task.id])

  useEffect(() => {
    if (!isActive) return
    const viewport = scrollViewportRef.current
    const adjustment = prependedScrollRef.current
    if (!viewport || !adjustment) return

    const nextTop = viewport.scrollHeight - adjustment.height + adjustment.top
    viewport.scrollTop = nextTop
    scrollTopRef.current = nextTop
    setScrollTop((current) => (Math.abs(current - nextTop) < 1 ? current : nextTop))
    prependedScrollRef.current = null
  }, [isActive, messages])

  useEffect(() => {
    if (!isActive) return
    if (!shouldStickToBottomRef.current) return
    const timer = window.setTimeout(() => scheduleScrollToBottom("auto"), 0)
    return () => window.clearTimeout(timer)
  }, [isActive, reviewSummaryVisible, scheduleScrollToBottom, showCommitSummary])

  useEffect(() => {
    if (!isActive) return
    if (task.status !== "reviewing" || streaming) return

    shouldStickToBottomRef.current = true
    const timer = window.setTimeout(() => {
      scheduleScrollToBottom("smooth")
    }, 0)

    return () => window.clearTimeout(timer)
  }, [isActive, lastAssistantMessageId, scheduleScrollToBottom, streaming, task.status])

  useEffect(() => {
    const handleReviewSummaryEvent = (event: Event) => {
      const detail = (event as CustomEvent<{ taskId?: string; visible?: boolean }>).detail
      if (!detail || detail.taskId !== task.id) return
      setReviewSummaryVisible(!!detail.visible)
    }

    window.addEventListener(REVIEW_SUMMARY_EVENT, handleReviewSummaryEvent as EventListener)
    return () => {
      window.removeEventListener(REVIEW_SUMMARY_EVENT, handleReviewSummaryEvent as EventListener)
    }
  }, [task.id])

  useEffect(() => {
    window.dispatchEvent(new CustomEvent(REVIEW_SUMMARY_EVENT, {
      detail: {
        taskId: task.id,
        visible: shouldShowReviewSummary,
      },
    }))
  }, [shouldShowReviewSummary, task.id])

  useEffect(() => {
    if (!isActive) return
    let refreshTimer: number | null = null

    if (hydratedFromCacheRef.current) {
      hydratedFromCacheRef.current = false
      refreshTimer = window.setTimeout(() => {
        void fetchNewerMessages({ allowLatestFallback: false })
      }, 120)
    } else {
      void fetchLatestMessages()
    }

    return () => {
      if (refreshTimer !== null) {
        window.clearTimeout(refreshTimer)
      }
    }
  }, [fetchLatestMessages, fetchNewerMessages, isActive, task.id])

  useEffect(() => {
    if (!isActive) return
    if (streaming) return

    let disposed = false
    let timer = 0

    const poll = async () => {
      try {
        const latest = await listMessages({
          taskId: task.id,
          limit: 1,
        })

        if (disposed) return

        setLoadingMessages(false)
        const newest = latest.cursors.newest
        const newestMessage = latest.messages[latest.messages.length - 1]
        const payload: MessageFeedInfo = {
          total: latest.messages.length,
          latestId: newest?.id ?? null,
          latestCreatedAt: newest?.createdAt ?? null,
          latestSignature: newestMessage
            ? JSON.stringify({
              id: newestMessage.id,
              content: newestMessage.content,
              meta: newestMessage.meta ?? null,
            })
            : null,
        }

        const previous = latestFeedInfoRef.current
        latestFeedInfoRef.current = payload
        const latestCursor = newestCursorRef.current

        if (!latestCursor || messagesCountRef.current === 0) {
          void latestFetchLatestMessagesRef.current()
        } else if (
          previous &&
          payload.latestId === previous.latestId &&
          payload.latestCreatedAt === previous.latestCreatedAt &&
          payload.latestSignature !== previous.latestSignature
        ) {
          void latestFetchLatestMessagesRef.current()
        } else if (
          !previous ||
          payload.latestId !== previous.latestId ||
          payload.latestCreatedAt !== previous.latestCreatedAt ||
          payload.latestSignature !== previous.latestSignature
        ) {
          void latestFetchNewerMessagesRef.current()
        }
      } catch (error) {
        if (disposed) return
        const message = error instanceof Error ? error.message : ""
        if (message.includes("任务不存在")) {
          setMessages([])
          clearPendingRuntimeStream()
          setStreamMessage(null)
          setStreaming(false)
          setLoadingMessages(false)
          latestOnTaskMissingRef.current?.()
        }
      }
    }

    void poll()
    timer = window.setInterval(() => {
      void poll()
    }, 1200)

    return () => {
      disposed = true
      window.clearInterval(timer)
    }
  }, [isActive, streaming, task.id])

  const updateStreamMessage = useCallback((updater: (current: ChatMessage) => ChatMessage) => {
    setStreamMessage((prev) => {
      const next = updater(prev ?? createDraft(task.id))
      streamDraftRef.current = next
      return next
    })
  }, [task.id])

  const enqueueGuidance = useCallback((text: string, attachments: ChatComposerAttachment[]) => {
    if (!text.trim() && attachments.length === 0) return

    const guidance: PendingGuidance = {
      id: `guidance-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      text,
      attachments,
      createdAt: new Date().toISOString(),
    }

    setPendingGuidance((current) => [...current, guidance])
    toast.success("引导已排队，当前轮结束后自动发送")
    shouldStickToBottomRef.current = true
    scheduleScrollToBottom("smooth")
  }, [scheduleScrollToBottom])

  const removePendingGuidance = useCallback((id: string) => {
    setPendingGuidance((current) => {
      const target = current.find((item) => item.id === id)
      target?.attachments.forEach((attachment) => {
        if (attachment.previewUrl) URL.revokeObjectURL(attachment.previewUrl)
      })
      return current.filter((item) => item.id !== id)
    })
  }, [])

  const sendMessageNow = useCallback(async (text: string, attachments: ChatComposerAttachment[]) => {
    if (!text.trim() && attachments.length === 0) return
    setShowCommitSummary(false)
    setReviewSummaryVisible(false)
    setLastRuntimeDoneAt(0)
    setLastRuntimeActivityAt(Date.now())
    onStatusChange?.("running")
    setStreaming(true)
    const draft = createDraft(task.id)
    streamDraftRef.current = draft
    setStreamMessage(draft)
    const userMessageContent = text || `已附加 ${attachments.length} 个附件`

    const tempMsg: ChatMessage = {
      id: `temp-${Date.now()}`,
      task_id: task.id,
      role: "user",
      content: userMessageContent,
      created_at: new Date().toISOString(),
      meta: attachments.length > 0 ? {
        attachments: attachments.map((attachment) => ({
          path: attachment.path,
          name: attachment.name,
          mimeType: attachment.mimeType,
          size: attachment.size,
          previewUrl: attachment.previewUrl,
        })),
      } : null,
    }
    setMessages((prev) => [...prev, tempMsg])

    try {
      await sendChatMessage({
        taskId: task.id,
        message: text,
        agentType: runtimeConfig.agentType,
        model: runtimeConfig.model,
        permissionMode: runtimeConfig.permissionMode,
        usePlan: runtimeConfig.usePlan,
        cwd: projectDir,
        attachments: [...parseAttachments(task.attachments), ...attachments.map((attachment) => attachment.path)],
        attachmentMeta: attachments.map((attachment) => ({
          path: attachment.path,
          name: attachment.name,
          mimeType: attachment.mimeType,
          size: attachment.size,
        })),
      })
      try {
        await fetchLatestMessages()
        setMessages((prev) => prev.filter((message) => message.id !== tempMsg.id))
      } catch {
        // Keep the optimistic message visible until the next refresh if immediate reload fails.
      }
      return
    } catch (err) {
      setMessages((prev) => prev.filter((message) => message.id !== tempMsg.id))
      updateStreamMessage((current) => ({
        ...current,
        content: `错误: ${err instanceof Error ? err.message : "未知错误"}`,
      }))
    }

    setStreaming(false)
  }, [
    onStatusChange,
    fetchLatestMessages,
    projectDir,
    runtimeConfig,
    task.attachments,
    task.id,
    updateStreamMessage,
  ])

  const sendMessage = useCallback((text: string, attachments: ChatComposerAttachment[]) => {
    if (isTaskBusy) {
      enqueueGuidance(text, attachments)
      return
    }
    void sendMessageNow(text, attachments)
  }, [enqueueGuidance, isTaskBusy, sendMessageNow])

  useEffect(() => {
    if (streaming || pendingGuidance.length === 0) return

    const taskStatusBusy = ["running", "queued"].includes(task.status)
    if (taskStatusBusy && lastRuntimeDoneAt === 0) return

    const timer = window.setTimeout(() => {
      const nextGuidance = pendingGuidanceRef.current[0]
      if (!nextGuidance) return

      setPendingGuidance((current) => current.slice(1))
      void sendMessageNow(nextGuidance.text, nextGuidance.attachments)
    }, taskStatusBusy ? 700 : 200)

    return () => window.clearTimeout(timer)
  }, [lastRuntimeDoneAt, pendingGuidance.length, sendMessageNow, streaming, task.status])

  const handleRespondPermission = useCallback(async (
    taskId: string,
    requestId: string,
    action: "approve" | "deny",
  ) => {
    try {
      await respondRuntimePermission({ taskId, requestId, action })
      toast.success(action === "approve" ? "已发送批准" : "已发送拒绝")
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "响应权限请求失败")
    }
  }, [])

  const stopTask = useCallback(async () => {
    try {
      await stopTaskForReview(task.id)
      setStreaming(false)
      clearPendingRuntimeStream()
      setStreamMessage(null)
      onStatusChange?.("reviewing")
      void fetchNewerMessages()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "结束任务失败")
    }
  }, [clearPendingRuntimeStream, fetchNewerMessages, onStatusChange, task.id])

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[var(--vibe-surface-elevated)]">
      <div
        ref={scrollViewportRef}
        onScroll={handleScroll}
        className="flex-1 overflow-y-auto px-4 py-5"
      >
        <div ref={scrollContentRef} className="mx-auto flex w-full max-w-4xl flex-col gap-6">
        {!loadingMessages && hasMoreMessages && (
          <div className="flex flex-col items-center gap-2 py-1">
            <button
              type="button"
              onClick={() => void fetchOlderMessages()}
              disabled={loadingOlderMessages}
              className="inline-flex items-center gap-2 rounded-full border border-[var(--vibe-border)] bg-[var(--vibe-surface-chip)] px-4 py-2 text-[11px] text-[var(--vibe-text-secondary)] transition-colors hover:border-[var(--vibe-border-strong)] hover:bg-[var(--vibe-surface-elevated)] disabled:cursor-not-allowed disabled:opacity-60"
            >
              {loadingOlderMessages ? <Loader2 size={12} className="animate-spin" /> : <ChevronDown size={12} />}
              <span>{loadingOlderMessages ? "正在加载历史消息..." : "查看更多历史消息"}</span>
            </button>
            <p className="text-[10px] text-[var(--vibe-text-faint)]">
              默认仅展示最近 {INITIAL_MESSAGE_PAGE_SIZE} 条消息，点击后继续加载更早记录
            </p>
          </div>
        )}
        {loadingMessages && !streamMessage && (
          <div className="rounded-2xl border border-[var(--vibe-border)] bg-[var(--vibe-surface-elevated)]/60 px-8 py-16">
            <div className="flex flex-col items-center justify-center text-center">
              <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border border-[var(--vibe-border)] bg-[var(--vibe-surface-canvas)] text-[var(--vibe-text-secondary)]">
                <Loader2 size={24} className="animate-spin" />
              </div>
              <p className="text-sm font-medium text-[var(--vibe-text-body)]">正在加载对话...</p>
            </div>
          </div>
        )}

        {!loadingMessages && messages.length === 0 && !streamMessage && (
          <div className="rounded-2xl border border-dashed border-[var(--vibe-border)] bg-[var(--vibe-surface-elevated)]/60 px-8 py-16">
            <div className="flex flex-col items-center justify-center text-center">
              <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border border-[var(--vibe-border)] bg-[var(--vibe-surface-canvas)] text-[var(--vibe-text-secondary)]">
                <Bot size={24} />
              </div>
              <p className="text-sm font-medium text-[var(--vibe-text-body)]">发送第一条消息开始对话</p>
              <p className="mt-2 max-w-md text-xs leading-6 text-[var(--vibe-text-dim)]">
                这里会流式展示思考过程、命令执行、文件修改和最终回复。
              </p>
            </div>
          </div>
        )}

        {virtualLayout.topSpacerHeight > 0 && <div style={{ height: virtualLayout.topSpacerHeight }} />}

        <div className="flex flex-col gap-6">
          {virtualLayout.visibleMessages.map((msg) => (
            <MemoizedVirtualizedMessageRow
              key={msg.id}
              message={msg}
              showCommitSummary={showCommitSummary && msg.id === lastAssistantMessageId}
              reviewSummaryVisible={msg.id === lastAssistantMessageId && reviewSummaryVisible}
              latestReviewFileChanges={latestReviewFileChanges}
              worktreePath={worktreePath}
              projectDir={projectDir}
              onOpenFile={onOpenFile}
              onRespondPermission={handleRespondPermission}
              onOpenGit={onOpenGit}
              onOpenEditor={onOpenEditor}
              onHeightChange={handleMessageHeightChange}
            />
          ))}
        </div>

        {virtualLayout.bottomSpacerHeight > 0 && <div style={{ height: virtualLayout.bottomSpacerHeight }} />}

        {streamMessage && (
          <MemoizedAssistantMessageCard
            message={streamMessage}
            streaming
            runtimeQuietMs={runtimeQuietMs}
            onOpenFile={onOpenFile}
            onRespondPermission={handleRespondPermission}
          />
        )}
        {streaming && !streamMessage && (
          <div className="pl-12">
            <div className="rounded-xl border border-[var(--vibe-border)] bg-[var(--vibe-surface-elevated)]/70 px-4 py-3 text-[var(--vibe-text-dim)]">
              <div className="flex items-center gap-2">
                <Loader2 size={14} className="animate-spin" />
                <span className="text-[12px]">
                  {runtimeQuietMs >= RUNTIME_WAITING_EVENT_DELAY_MS
                    ? `仍在运行，已等待 ${Math.max(1, Math.floor(runtimeQuietMs / 1000))} 秒`
                    : "正在接收消息..."}
                </span>
              </div>
            </div>
          </div>
        )}

        <div ref={bottomRef} />
        </div>
      </div>

      <div className="shrink-0 bg-[var(--vibe-surface-status)] px-4 pb-4 pt-3">
        <div className="mx-auto max-w-4xl">
          {pendingGuidance.length > 0 && (
            <div className="mb-2 rounded-xl border border-[var(--vibe-border)] bg-[var(--vibe-surface-canvas)] px-3 py-2">
              <div className="mb-1.5 flex items-center gap-2 text-[11px] text-[var(--vibe-text-secondary)]">
                <Clock3 size={12} className="text-[var(--vibe-text-dim)]" />
                <span>{pendingGuidance.length} 条引导已排队</span>
              </div>
              <div className="space-y-1">
                {pendingGuidance.slice(0, 3).map((guidance, index) => (
                  <div
                    key={guidance.id}
                    className="flex items-start gap-2 rounded-lg bg-[var(--vibe-surface-soft)] px-2.5 py-2 text-[11px] text-[var(--vibe-text-muted)]"
                  >
                    <span className="mt-0.5 shrink-0 font-mono text-[10px] text-[var(--vibe-text-ghost)]">#{index + 1}</span>
                    <span className="min-w-0 flex-1 line-clamp-2 whitespace-pre-wrap break-words">
                      {guidance.text || `已附加 ${guidance.attachments.length} 个附件`}
                    </span>
                    <button
                      type="button"
                      onClick={() => removePendingGuidance(guidance.id)}
                      className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-[var(--vibe-text-faint)] transition-colors hover:bg-[var(--vibe-surface-chip)] hover:text-[var(--vibe-text-secondary)]"
                      aria-label="取消这条引导"
                    >
                      <X size={11} />
                    </button>
                  </div>
                ))}
                {pendingGuidance.length > 3 && (
                  <p className="px-1 text-[10px] text-[var(--vibe-text-faint)]">
                    还有 {pendingGuidance.length - 3} 条会按顺序发送。
                  </p>
                )}
              </div>
            </div>
          )}
          <ChatComposer
            busy={isTaskBusy}
            pendingGuidanceCount={pendingGuidance.length}
            onSend={sendMessage}
            onStop={stopTask}
            resetKey={task.id}
            projectId={task.project_id}
            contextRequest={contextRequest}
            projectDirectory={projectDir}
            runtimeConfig={runtimeConfig}
            onModelChange={handleModelChange}
            onPermissionModeChange={handlePermissionModeChange}
            onUsePlanChange={handleUsePlanChange}
          />
        </div>
      </div>
    </div>
  )
}

export const ChatPanel = memo(ChatPanelComponent, areChatPanelPropsEqual)
