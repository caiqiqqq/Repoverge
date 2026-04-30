import type { AgentType } from "@/types"

export interface AgentConfig {
  models: { value: string; label: string }[]
  defaultModel: string
  permissions: { value: string; label: string }[]
  defaultPermission: string
  hasPlan: boolean
}

export const AGENTS: { value: AgentType; label: string }[] = [
  { value: "claude-code", label: "CLAUDE_CODE" },
  { value: "codex-cli", label: "CODEX" },
  { value: "gemini-cli", label: "GEMINI" },
]

export function normalizePermissionMode(agent: AgentType, value: string | undefined): string {
  if (agent === "claude-code") {
    if (!value) return "acceptEdits"
    if (value === "approvals") return "default"
    if (value === "full-auto") return "bypassPermissions"
    return value
  }

  if (agent === "codex-cli") {
    if (!value) return "workspace-write"
    if (value === "suggest") return "workspace-write"
    if (value === "auto-edit") return "full-auto"
    return value
  }

  if (agent === "gemini-cli") {
    if (!value) return "default"
    if (value === "auto_edit") return "auto-edit"
    return value
  }

  return value ?? ""
}

export function formatFallbackLabel(value: string | undefined): string {
  return value ? value.replace(/[-_]+/g, " ").toUpperCase() : ""
}

export const AGENT_CONFIG: Record<AgentType, AgentConfig> = {
  "claude-code": {
    models: [
      { value: "default", label: "DEFAULT" },
      { value: "best", label: "BEST" },
      { value: "sonnet", label: "SONNET" },
      { value: "opus", label: "OPUS" },
      { value: "haiku", label: "HAIKU" },
      { value: "sonnet[1m]", label: "SONNET 1M" },
      { value: "opus[1m]", label: "OPUS 1M" },
      { value: "opusplan", label: "OPUSPLAN" },
    ],
    defaultModel: "sonnet",
    permissions: [
      { value: "default", label: "DEFAULT" },
      { value: "acceptEdits", label: "ACCEPT EDITS" },
      { value: "auto", label: "AUTO" },
      { value: "dontAsk", label: "DONT ASK" },
      { value: "bypassPermissions", label: "BYPASS" },
    ],
    defaultPermission: "acceptEdits",
    hasPlan: true,
  },
  "codex-cli": {
    models: [
      { value: "gpt-5.5", label: "GPT-5.5" },
      { value: "gpt-5.4", label: "GPT-5.4" },
      { value: "gpt-5.4-mini", label: "GPT-5.4-MINI" },
      { value: "gpt-5-codex", label: "GPT-5-CODEX" },
      { value: "gpt-5.3-codex", label: "GPT-5.3-CODEX" },
      { value: "gpt-5.2-codex", label: "GPT-5.2-CODEX" },
      { value: "gpt-5.1-codex-max", label: "GPT-5.1-CODEX-MAX" },
      { value: "gpt-5.1-codex", label: "GPT-5.1-CODEX" },
      { value: "gpt-5.1-codex-mini", label: "GPT-5.1-CODEX-MINI" },
    ],
    defaultModel: "gpt-5.5",
    permissions: [
      { value: "read-only", label: "READ ONLY" },
      { value: "workspace-write", label: "WORKSPACE WRITE" },
      { value: "full-auto", label: "FULL AUTO" },
      { value: "danger-full-access", label: "DANGER" },
    ],
    defaultPermission: "danger-full-access",
    hasPlan: false,
  },
  "gemini-cli": {
    models: [
      { value: "auto", label: "AUTO" },
      { value: "pro", label: "PRO" },
      { value: "flash", label: "FLASH" },
      { value: "flash-lite", label: "FLASH LITE" },
      { value: "gemini-3-pro-preview", label: "GEMINI 3 PRO" },
      { value: "gemini-3-flash-preview", label: "GEMINI 3 FLASH" },
      { value: "gemini-2.5-pro", label: "2.5 PRO" },
      { value: "gemini-2.5-flash", label: "2.5 FLASH" },
      { value: "gemini-2.5-flash-lite", label: "2.5 FLASH LITE" },
    ],
    defaultModel: "auto",
    permissions: [
      { value: "default", label: "DEFAULT" },
      { value: "auto-edit", label: "AUTO EDIT" },
      { value: "plan", label: "PLAN" },
      { value: "sandbox", label: "SANDBOX" },
      { value: "yolo", label: "YOLO" },
    ],
    defaultPermission: "default",
    hasPlan: false,
  },
}
