export function getCodeLanguage(extension?: string) {
  if (!extension) return "text"
  const map: Record<string, string> = {
    ts: "typescript",
    tsx: "tsx",
    js: "javascript",
    jsx: "jsx",
    json: "json",
    html: "html",
    css: "css",
    scss: "scss",
    md: "markdown",
    yml: "yaml",
    yaml: "yaml",
    sh: "bash",
    bash: "bash",
    zsh: "bash",
    py: "python",
    rs: "rust",
    go: "go",
    java: "java",
    kt: "kotlin",
    swift: "swift",
    xml: "xml",
    sql: "sql",
    toml: "toml",
  }
  return map[extension] ?? extension
}

export function getCodeLanguageFromPath(filePath?: string | null) {
  if (!filePath) return "text"
  const cleaned = filePath.split("?")[0]?.split("#")[0] ?? filePath
  const extension = cleaned.split(".").pop()?.toLowerCase()
  return getCodeLanguage(extension)
}

export const vibeCodeHighlightStyle = {
  'code[class*="language-"]': { background: "transparent" },
  'pre[class*="language-"]': { background: "transparent" },
  comment: { color: "var(--vibe-code-comment)" },
  punctuation: { color: "var(--vibe-code-punctuation)" },
  property: { color: "var(--vibe-text-body)" },
  keyword: { color: "var(--vibe-message-accent)" },
  string: { color: "var(--vibe-code-string)" },
  number: { color: "var(--vibe-code-number)" },
  function: { color: "var(--vibe-text-primary)" },
  operator: { color: "var(--vibe-text-dim)" },
  boolean: { color: "var(--vibe-message-accent)" },
  tag: { color: "var(--vibe-message-accent)" },
  "attr-name": { color: "var(--vibe-code-string)" },
  "attr-value": { color: "var(--vibe-text-body)" },
} as const

export function getDiffCodeHighlightStyle(tone: "context" | "add" | "remove" = "context") {
  if (tone === "add") {
    return {
      ...vibeCodeHighlightStyle,
      comment: { color: "#86efac" },
      punctuation: { color: "#dcfce7" },
      property: { color: "#f0fdf4" },
      keyword: { color: "#bbf7d0" },
      string: { color: "#d9f99d" },
      number: { color: "#fde68a" },
      function: { color: "#f0fdf4" },
      operator: { color: "#dcfce7" },
      boolean: { color: "#bbf7d0" },
      tag: { color: "#bbf7d0" },
      "attr-name": { color: "#d9f99d" },
      "attr-value": { color: "#f0fdf4" },
    } as const
  }

  if (tone === "remove") {
    return {
      ...vibeCodeHighlightStyle,
      comment: { color: "#fca5a5" },
      punctuation: { color: "#fee2e2" },
      property: { color: "#fff1f2" },
      keyword: { color: "#fecdd3" },
      string: { color: "#fdba74" },
      number: { color: "#fde68a" },
      function: { color: "#fff1f2" },
      operator: { color: "#fee2e2" },
      boolean: { color: "#fecdd3" },
      tag: { color: "#fecdd3" },
      "attr-name": { color: "#fdba74" },
      "attr-value": { color: "#fff1f2" },
    } as const
  }

  return vibeCodeHighlightStyle
}
