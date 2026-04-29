import type { ChatAttachment, ChatEvent, ChatMessageMeta, ChatRunStats, FileChange, TerminalCommand } from "@/types"

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined
}

function normalizeCommand(value: unknown): TerminalCommand | null {
  if (!value || typeof value !== "object") return null

  const input = value as Record<string, unknown>
  const id = asString(input.id)
  const command = typeof input.command === "string" ? input.command : ""
  if (!id) return null

  const status = input.status === "completed" || input.status === "error" ? input.status : "pending"

  return {
    id,
    command,
    description: asString(input.description),
    stdout: typeof input.stdout === "string" ? input.stdout : undefined,
    stderr: typeof input.stderr === "string" ? input.stderr : undefined,
    exitCode: typeof input.exitCode === "number" ? input.exitCode : null,
    status,
  }
}

function normalizeFileChange(value: unknown): FileChange | null {
  if (!value || typeof value !== "object") return null

  const input = value as Record<string, unknown>
  const id = asString(input.id)
  if (!id) return null

  const status = input.status === "completed" || input.status === "error" ? input.status : "pending"

  return {
    id,
    tool: typeof input.tool === "string" ? input.tool : "Edit",
    filePath: typeof input.filePath === "string" ? input.filePath : "",
    summary: typeof input.summary === "string" ? input.summary : "修改文件",
    oldText: typeof input.oldText === "string" ? input.oldText : undefined,
    newText: typeof input.newText === "string" ? input.newText : undefined,
    addedLines: typeof input.addedLines === "number" ? input.addedLines : undefined,
    removedLines: typeof input.removedLines === "number" ? input.removedLines : undefined,
    status,
  }
}

function normalizeProgress(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string" && !!item.trim())
  if (typeof value === "string" && value.trim()) return [value]
  return []
}

function normalizeEvent(value: unknown): ChatEvent | null {
  if (!value || typeof value !== "object") return null

  const input = value as Record<string, unknown>
  const id = asString(input.id)
  const kind = input.kind
  const title = asString(input.title)
  if (!id || !title) return null
  if (
    kind !== "text" &&
    kind !== "thinking" &&
    kind !== "progress" &&
    kind !== "command" &&
    kind !== "file" &&
    kind !== "tool" &&
    kind !== "tool_use" &&
    kind !== "tool_result" &&
    kind !== "skill"
  ) return null

  const status = input.status === "completed" || input.status === "error" ? input.status : "pending"

  return {
    id,
    kind,
    title,
    summary: asString(input.summary),
    status,
    commandId: asString(input.commandId),
    fileChangeId: asString(input.fileChangeId),
    text: asString(input.text),
    detail: asString(input.detail),
    output: asString(input.output),
    toolCallId: asString(input.toolCallId),
    parentToolCallId: asString(input.parentToolCallId),
    toolName: asString(input.toolName),
    toolKind: asString(input.toolKind),
    source: asString(input.source),
  }
}

function normalizeStats(value: unknown): ChatRunStats | undefined {
  if (!value || typeof value !== "object") return undefined

  const input = value as Record<string, unknown>
  const durationMs = typeof input.durationMs === "number" ? input.durationMs : undefined
  const estimatedTokens = typeof input.estimatedTokens === "number" ? input.estimatedTokens : undefined
  const tokensPerSecond = typeof input.tokensPerSecond === "number" ? input.tokensPerSecond : undefined

  if (
    durationMs === undefined &&
    estimatedTokens === undefined &&
    tokensPerSecond === undefined
  ) {
    return undefined
  }

  return {
    durationMs,
    estimatedTokens,
    tokensPerSecond,
  }
}

function normalizeAttachment(value: unknown): ChatAttachment | null {
  if (!value || typeof value !== "object") return null

  const input = value as Record<string, unknown>
  const path = asString(input.path)
  if (!path) return null

  return {
    path,
    name: asString(input.name),
    mimeType: asString(input.mimeType),
    size: typeof input.size === "number" ? input.size : undefined,
    previewUrl: asString(input.previewUrl),
  }
}

export function normalizeChatMessageMeta(value: unknown): ChatMessageMeta | null {
  if (!value || typeof value !== "object") return null

  const input = value as Record<string, unknown>
  const thinking = typeof input.thinking === "string" ? input.thinking : undefined
  const progress = normalizeProgress(input.progress)
  const commands = Array.isArray(input.commands)
    ? input.commands.map(normalizeCommand).filter((item): item is TerminalCommand => !!item)
    : []
  const fileChanges = Array.isArray(input.fileChanges)
    ? input.fileChanges.map(normalizeFileChange).filter((item): item is FileChange => !!item)
    : []
  const events = Array.isArray(input.events)
    ? input.events.map(normalizeEvent).filter((item): item is ChatEvent => !!item)
    : []
  const stats = normalizeStats(input.stats)
  const attachments = Array.isArray(input.attachments)
    ? input.attachments.map(normalizeAttachment).filter((item): item is ChatAttachment => !!item)
    : []
  const interrupted = input.interrupted === true

  if (
    !thinking &&
    progress.length === 0 &&
    commands.length === 0 &&
    fileChanges.length === 0 &&
    events.length === 0 &&
    attachments.length === 0 &&
    !stats &&
    !interrupted
  ) {
    return null
  }

  return {
    thinking,
    progress,
    commands,
    fileChanges,
    events,
    stats,
    attachments,
    interrupted,
  }
}
