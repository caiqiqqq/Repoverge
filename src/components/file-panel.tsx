"use client"

import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react"
import { Prism as SyntaxHighlighter } from "react-syntax-highlighter"
import {
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FileCode2,
  FileText,
  Folder,
  FolderOpen,
  Loader2,
  Plus,
  RefreshCw,
  Search,
} from "lucide-react"
import { toast } from "sonner"
import type { ChatContextReference } from "@/types"
import {
  getProjectFileAssetUrl,
  listProjectFiles,
  readProjectFile,
  revealInFolder,
} from "@/lib/backend/client"
import { cn } from "@/lib/utils"

type FileTreeItem = Awaited<ReturnType<typeof listProjectFiles>>["items"][number]
type FileListResponse = Awaited<ReturnType<typeof listProjectFiles>>
type FileReadResponse = Awaited<ReturnType<typeof readProjectFile>>

interface Props {
  directory: string
  taskPrompt?: string
  onOpenInFolder: (directory: string) => void
  onAskChatContext?: (context: ChatContextReference) => void
  targetFileRequest?: {
    path: string
    nonce: number
  } | null
}

interface FileContextMenuState {
  x: number
  y: number
  item: FileTreeItem
}

interface FileSelectionActionState {
  x: number
  y: number
  text: string
  lineStart: number
  lineEnd: number
}

function formatBytes(size: number | null) {
  if (size === null) return ""
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / (1024 * 1024)).toFixed(1)} MB`
}

function fileLabel(filePath: string) {
  const parts = filePath.split("/")
  return parts[parts.length - 1] ?? filePath
}

function fileParent(filePath: string) {
  const parts = filePath.split("/")
  return parts.slice(0, -1).join("/")
}

function getFileIcon(filePath: string) {
  const lower = filePath.toLowerCase()
  if (
    lower.endsWith(".ts") ||
    lower.endsWith(".tsx") ||
    lower.endsWith(".js") ||
    lower.endsWith(".jsx") ||
    lower.endsWith(".json") ||
    lower.endsWith(".mjs") ||
    lower.endsWith(".cjs")
  ) {
    return { Icon: FileCode2, iconClass: "text-sky-400" }
  }

  if (
    lower.endsWith(".md") ||
    lower.endsWith(".txt") ||
    lower.endsWith(".css") ||
    lower.endsWith(".html") ||
    lower.endsWith(".yml") ||
    lower.endsWith(".yaml") ||
    lower.endsWith(".toml")
  ) {
    return { Icon: FileText, iconClass: "text-emerald-400" }
  }

  return { Icon: FileText, iconClass: "text-[#7a7a74]" }
}

function formatModifiedAt(value?: string) {
  if (!value) return ""
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ""
  return date.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  })
}

function countLines(text?: string | null) {
  if (!text) return 1
  return text.split("\n").length
}

function shouldUseFastTextPreview(filePreview: FileReadResponse | null) {
  if (!filePreview || filePreview.previewKind !== "text") return false
  return filePreview.size > 24 * 1024 || countLines(filePreview.content) > 400
}

function getCodeLanguage(extension?: string) {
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

function resolveTargetPath(root: string, relativePath: string) {
  if (!relativePath) return root
  const normalizedRoot = root.endsWith("/") ? root.slice(0, -1) : root
  return `${normalizedRoot}/${relativePath}`
}

function normalizePathLike(value: string) {
  return value.replace(/\\/g, "/").replace(/\/+/g, "/")
}

function normalizeRelativeFilePath(directory: string, filePath: string) {
  const normalizedDirectory = normalizePathLike(directory).replace(/\/$/, "")
  const normalizedFilePath = normalizePathLike(filePath)

  if (!normalizedFilePath) return ""
  if (!normalizedDirectory) return normalizedFilePath.replace(/^\/+/, "")
  if (normalizedFilePath === normalizedDirectory) return ""
  if (normalizedFilePath.startsWith(`${normalizedDirectory}/`)) {
    return normalizedFilePath.slice(normalizedDirectory.length + 1)
  }

  return normalizedFilePath.replace(/^\/+/, "")
}

function createChatContextId(prefix: string, path: string, suffix = "") {
  return `${prefix}:${path}:${suffix || Date.now().toString(36)}`
}

function areFilePanelPropsEqual(prev: Props, next: Props) {
  return prev.directory === next.directory
    && prev.taskPrompt === next.taskPrompt
    && prev.targetFileRequest?.path === next.targetFileRequest?.path
    && prev.targetFileRequest?.nonce === next.targetFileRequest?.nonce
}

function FilePanelComponent({ directory, taskPrompt, onOpenInFolder, onAskChatContext, targetFileRequest }: Props) {
  const [tree, setTree] = useState<Record<string, FileTreeItem[]>>({})
  const treeRef = useRef<Record<string, FileTreeItem[]>>({})
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(new Set([""]))
  const [loadingDirs, setLoadingDirs] = useState<Set<string>>(new Set())
  const [refreshing, setRefreshing] = useState(false)
  const [selectedFile, setSelectedFile] = useState<FileTreeItem | null>(null)
  const [filePreview, setFilePreview] = useState<FileReadResponse | null>(null)
  const [fileLoading, setFileLoading] = useState(false)
  const [rootName, setRootName] = useState("")
  const [rootPath, setRootPath] = useState("")
  const [query, setQuery] = useState("")
  const [contextMenu, setContextMenu] = useState<FileContextMenuState | null>(null)
  const [selectionAction, setSelectionAction] = useState<FileSelectionActionState | null>(null)
  const [assetUrl, setAssetUrl] = useState("")
  const previewTextContainerRef = useRef<HTMLDivElement | null>(null)

  const deferredQuery = useDeferredValue(query)
  const normalizedQuery = deferredQuery.trim().toLowerCase()

  const loadDirectory = useCallback(async (targetPath = "", force = false, silent = false) => {
    if (!directory) return
    if (!force && treeRef.current[targetPath]) return

    setLoadingDirs((prev) => new Set(prev).add(targetPath))
    try {
      const payload = await listProjectFiles(directory, targetPath) as FileListResponse
      setRootName(payload.rootName)
      setRootPath(payload.rootPath)
      setTree((prev) => {
        const next = { ...prev, [targetPath]: payload.items }
        treeRef.current = next
        return next
      })
    } catch (error) {
      if (!silent) {
        toast.error(error instanceof Error ? error.message : "无法读取目录")
      }
    } finally {
      setLoadingDirs((prev) => {
        const next = new Set(prev)
        next.delete(targetPath)
        return next
      })
    }
  }, [directory])

  const loadFile = useCallback(async (file: FileTreeItem, silent = false) => {
    if (!directory) return

    setSelectedFile(file)
    setFileLoading(true)
    try {
      const data = await readProjectFile(directory, file.path) as FileReadResponse
      setFilePreview(data)
      if (data.previewKind !== "text") {
        setAssetUrl(await getProjectFileAssetUrl(directory, file.path))
      } else {
        setAssetUrl("")
      }
    } catch (error) {
      if (!silent) {
        toast.error(error instanceof Error ? error.message : "无法读取文件")
      }
      setFilePreview(null)
      setAssetUrl("")
    } finally {
      setFileLoading(false)
    }
  }, [directory])

  useEffect(() => {
    treeRef.current = {}
    setTree({})
    setExpandedDirs(new Set([""]))
    setSelectedFile(null)
    setFilePreview(null)
    setAssetUrl("")
    setRootName("")
    setRootPath("")
    setQuery("")
    if (directory) {
      loadDirectory("", true)
    }
  }, [directory, loadDirectory])

  useEffect(() => {
    if (!directory || !targetFileRequest?.path) return

    let cancelled = false

    const revealTargetFile = async () => {
      const normalizedPath = normalizeRelativeFilePath(directory, targetFileRequest.path)
      if (!normalizedPath) return

      const parentDir = fileParent(normalizedPath)
      const directoriesToExpand = parentDir
        ? parentDir.split("/").filter(Boolean).reduce<string[]>((list, segment) => {
            const currentPath = list[list.length - 1]
            return [...list, currentPath ? `${currentPath}/${segment}` : segment]
          }, [])
        : []

      setQuery("")
      setExpandedDirs((prev) => {
        const next = new Set(prev)
        next.add("")
        directoriesToExpand.forEach((dirPath) => next.add(dirPath))
        return next
      })

      await loadDirectory("", false, true)
      for (const dirPath of directoriesToExpand) {
        if (cancelled) return
        await loadDirectory(dirPath, false, true)
      }

      let targetItem = (treeRef.current[parentDir] ?? []).find(
        (item) => item.kind === "file" && item.path === normalizedPath
      )

      if (!targetItem) {
        await loadDirectory(parentDir, true, true)
        targetItem = (treeRef.current[parentDir] ?? []).find(
          (item) => item.kind === "file" && item.path === normalizedPath
        )
      }

      if (!targetItem) {
        targetItem = {
          name: fileLabel(normalizedPath),
          path: normalizedPath,
          kind: "file",
          size: null,
          modifiedAt: "",
        }
      }

      if (cancelled) return
      await loadFile(targetItem, true)
    }

    void revealTargetFile()

    return () => {
      cancelled = true
    }
  }, [directory, loadDirectory, loadFile, targetFileRequest])

  useEffect(() => {
    if (!contextMenu) return

    const handleClose = () => setContextMenu(null)
    window.addEventListener("click", handleClose)
    window.addEventListener("blur", handleClose)
    window.addEventListener("resize", handleClose)
    return () => {
      window.removeEventListener("click", handleClose)
      window.removeEventListener("blur", handleClose)
      window.removeEventListener("resize", handleClose)
    }
  }, [contextMenu])

  useEffect(() => {
    setSelectionAction(null)
  }, [directory, filePreview?.content, selectedFile?.path])

  useEffect(() => {
    if (!selectionAction) return

    const handleClose = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null
      if (target?.closest("[data-file-selection-action='true']")) return
      if (target && previewTextContainerRef.current?.contains(target)) return
      setSelectionAction(null)
    }

    const handleWindowChange = () => setSelectionAction(null)
    window.addEventListener("mousedown", handleClose)
    window.addEventListener("resize", handleWindowChange)
    window.addEventListener("blur", handleWindowChange)
    return () => {
      window.removeEventListener("mousedown", handleClose)
      window.removeEventListener("resize", handleWindowChange)
      window.removeEventListener("blur", handleWindowChange)
    }
  }, [selectionAction])

  const toggleDirectory = async (dirPath: string) => {
    const isExpanded = expandedDirs.has(dirPath)
    setExpandedDirs((prev) => {
      const next = new Set(prev)
      if (isExpanded) next.delete(dirPath)
      else next.add(dirPath)
      return next
    })

    if (!isExpanded) {
      await loadDirectory(dirPath)
    }
  }

  const refreshTree = async () => {
    if (!directory) return
    setRefreshing(true)
    try {
      const expanded = Array.from(expandedDirs)
      await Promise.all(expanded.map((dirPath) => loadDirectory(dirPath, true)))
      if (selectedFile) {
        await loadFile(selectedFile)
      }
    } finally {
      setRefreshing(false)
    }
  }

  const visiblePathSet = useMemo(() => {
    if (!normalizedQuery) return null

    const visible = new Set<string>()
    const cache = new Map<string, boolean>()

    const visit = (item: FileTreeItem): boolean => {
      if (cache.has(item.path)) return cache.get(item.path) ?? false

      const selfMatch =
        item.name.toLowerCase().includes(normalizedQuery) ||
        item.path.toLowerCase().includes(normalizedQuery)

      let matched = selfMatch

      if (item.kind === "directory") {
        const children = tree[item.path] ?? []
        for (const child of children) {
          if (visit(child)) {
            matched = true
          }
        }
      }

      if (matched) visible.add(item.path)
      cache.set(item.path, matched)
      return matched
    }

    for (const item of tree[""] ?? []) {
      visit(item)
    }

    return visible
  }, [normalizedQuery, tree])

  const handleContextMenu = useCallback((event: React.MouseEvent, item: FileTreeItem) => {
    event.preventDefault()
    setContextMenu({
      x: event.clientX,
      y: event.clientY,
      item,
    })
  }, [])

  const handleAskItemContext = useCallback((item: FileTreeItem) => {
    onAskChatContext?.({
      id: createChatContextId(item.kind, item.path),
      kind: item.kind === "directory" ? "directory" : "file",
      path: item.path,
      label: item.path,
      description: item.kind === "directory" ? "引用文件夹上下文" : "引用文件上下文",
    })
    setContextMenu(null)
  }, [onAskChatContext])

  const updateSelectionAction = useCallback(() => {
    if (!selectedFile || filePreview?.previewKind !== "text") {
      setSelectionAction(null)
      return
    }

    const container = previewTextContainerRef.current
    const selection = window.getSelection()
    if (!container || !selection || selection.rangeCount === 0 || selection.isCollapsed) {
      setSelectionAction(null)
      return
    }

    const range = selection.getRangeAt(0)
    if (!container.contains(range.commonAncestorContainer)) {
      setSelectionAction(null)
      return
    }

    const selectedText = selection.toString()
    const trimmedText = selectedText.trim()
    if (!trimmedText) {
      setSelectionAction(null)
      return
    }

    const preRange = range.cloneRange()
    preRange.selectNodeContents(container)
    preRange.setEnd(range.startContainer, range.startOffset)

    const startOffset = preRange.toString().length
    const endOffset = startOffset + selectedText.length
    const content = filePreview.content ?? ""
    const lineStart = content.slice(0, startOffset).split("\n").length
    const lineEnd = content.slice(0, endOffset).split("\n").length
    const rect = range.getBoundingClientRect()

    if (rect.width === 0 && rect.height === 0) {
      setSelectionAction(null)
      return
    }

    setSelectionAction({
      x: Math.max(12, Math.min(window.innerWidth - 44, rect.right - 10)),
      y: Math.max(12, rect.top - 38),
      text: trimmedText,
      lineStart,
      lineEnd,
    })
  }, [filePreview, selectedFile])

  const handleAskSelectionContext = useCallback(() => {
    if (!selectedFile || !selectionAction) return

    onAskChatContext?.({
      id: createChatContextId("snippet", selectedFile.path, `${selectionAction.lineStart}-${selectionAction.lineEnd}`),
      kind: "snippet",
      path: selectedFile.path,
      label: `${selectedFile.path}:${selectionAction.lineStart}-${selectionAction.lineEnd}`,
      description: "引用选中的代码片段",
      content: selectionAction.text,
      lineStart: selectionAction.lineStart,
      lineEnd: selectionAction.lineEnd,
    })
    setSelectionAction(null)
    window.getSelection()?.removeAllRanges()
  }, [onAskChatContext, selectedFile, selectionAction])

  const handleRevealInFolder = useCallback(async (item: FileTreeItem) => {
    if (!directory) return

    const absolutePath = resolveTargetPath(directory, item.path)
    try {
      await revealInFolder(directory, absolutePath)
      setContextMenu(null)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "无法在文件夹中显示")
    }
  }, [directory])

  const renderItems = useCallback((dirPath: string, depth: number) => {
    const items = tree[dirPath] ?? []
    const visibleItems = visiblePathSet ? items.filter((item) => visiblePathSet.has(item.path)) : items

    return visibleItems.map((item) => {
      const isExpanded = item.kind === "directory" && expandedDirs.has(item.path)
      const isSelected = selectedFile?.path === item.path

      if (item.kind === "directory") {
        const showChildren = isExpanded || normalizedQuery.length > 0
        return (
          <div key={item.path}>
            <button
              onClick={() => toggleDirectory(item.path)}
              onContextMenu={(event) => handleContextMenu(event, item)}
              className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-[11px] text-[var(--vibe-text-muted)] transition-colors hover:bg-[var(--vibe-surface-soft)] hover:text-[var(--vibe-text-primary)]"
              style={{ paddingLeft: 10 + depth * 14 }}
            >
              {showChildren ? (
                <ChevronDown size={12} className="shrink-0 text-[var(--vibe-text-faint)]" />
              ) : (
                <ChevronRight size={12} className="shrink-0 text-[var(--vibe-text-faint)]" />
              )}
              {showChildren ? (
                <FolderOpen size={13} className="shrink-0 text-[var(--vibe-text-dim)]" />
              ) : (
                <Folder size={13} className="shrink-0 text-[var(--vibe-text-dim)]" />
              )}
              <span className="min-w-0 flex-1 truncate">{item.name}</span>
              {loadingDirs.has(item.path) && (
                <Loader2 size={11} className="shrink-0 animate-spin text-[var(--vibe-text-faint)]" />
              )}
            </button>
            {showChildren && <div>{renderItems(item.path, depth + 1)}</div>}
          </div>
        )
      }

      const { Icon, iconClass } = getFileIcon(item.name)
      return (
        <button
          key={item.path}
          onClick={() => loadFile(item)}
          onContextMenu={(event) => handleContextMenu(event, item)}
          className={cn(
            "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[11px] transition-colors",
            isSelected
              ? "bg-[var(--vibe-surface-soft)] text-[var(--vibe-text-primary)]"
              : "text-[var(--vibe-text-muted)] hover:bg-[var(--vibe-surface-soft)] hover:text-[var(--vibe-text-primary)]"
          )}
          style={{ paddingLeft: 24 + depth * 14 }}
        >
          <Icon size={13} className={cn("shrink-0", iconClass)} />
          <span className="min-w-0 flex-1 truncate">{item.name}</span>
          <span className="shrink-0 text-[10px] text-[var(--vibe-text-faint)]">{formatBytes(item.size)}</span>
        </button>
      )
    })
  }, [expandedDirs, loadFile, loadingDirs, normalizedQuery.length, selectedFile?.path, tree, visiblePathSet])

  const rootItems = useMemo(() => renderItems("", 1), [renderItems])
  const codeLanguage = useMemo(() => getCodeLanguage(filePreview?.extension), [filePreview?.extension])
  const previewContent = useMemo(() => {
    if (!selectedFile) {
      return (
        <div className="flex flex-1 items-center justify-center text-[var(--vibe-text-ghost)]">
          <div className="text-center">
            <FileCode2 size={32} className="mx-auto mb-3 opacity-30" />
            <p className="text-[12px] text-[var(--vibe-text-faint)]">从左侧选择文件查看内容</p>
            {taskPrompt && (
              <p className="mx-auto mt-3 max-w-lg whitespace-pre-wrap text-[11px] leading-6 text-[var(--vibe-text-dim)]">
                {taskPrompt}
              </p>
            )}
          </div>
        </div>
      )
    }

    if (fileLoading) {
      return (
        <div className="flex flex-1 items-center justify-center text-[var(--vibe-text-dim)]">
          <Loader2 size={14} className="mr-2 animate-spin" />
          <span className="text-[12px]">读取文件…</span>
        </div>
      )
    }

    const activeMeta = getFileIcon(selectedFile.name)

    return (
      <>
        <div className="flex shrink-0 items-center gap-2 border-b border-[var(--vibe-border)] bg-[var(--vibe-surface-canvas)] px-4 py-2">
          <activeMeta.Icon size={12} className={cn("shrink-0", activeMeta.iconClass)} />
          <div className="min-w-0 flex-1">
            <p className="truncate font-mono text-[11px] text-[var(--vibe-text-secondary)]">{selectedFile.path}</p>
            <p className="text-[10px] text-[var(--vibe-text-faint)]">
              {formatBytes(filePreview?.size ?? selectedFile.size)} · {formatModifiedAt(selectedFile.modifiedAt)}
            </p>
          </div>
        </div>

        {filePreview?.previewKind === "image" ? (
          <div className="flex flex-1 items-center justify-center overflow-auto bg-[var(--vibe-surface)] p-6">
            <img
              src={assetUrl}
              alt={selectedFile.path}
              className="max-h-full max-w-full rounded-lg border border-[var(--vibe-border-soft)] bg-[var(--vibe-surface-elevated)] shadow-[0_0_0_1px_rgba(255,255,255,0.02)]"
            />
          </div>
        ) : filePreview?.previewKind === "pdf" ? (
          <iframe
            title={selectedFile.path}
            src={assetUrl}
            className="h-full w-full bg-[var(--vibe-surface)]"
          />
        ) : filePreview?.previewKind === "video" ? (
          <div className="flex flex-1 items-center justify-center bg-[var(--vibe-surface)] p-6">
            <video
              src={assetUrl}
              controls
              className="max-h-full max-w-full rounded-lg border border-[var(--vibe-border-soft)] bg-black"
            />
          </div>
        ) : filePreview?.previewKind === "audio" ? (
          <div className="flex flex-1 items-center justify-center bg-[var(--vibe-surface)] p-6">
            <audio src={assetUrl} controls className="w-full max-w-xl" />
          </div>
        ) : filePreview?.previewKind === "binary" ? (
          <div className="flex flex-1 items-center justify-center">
            <p className="text-[12px] text-[var(--vibe-text-faint)]">二进制文件暂不支持预览</p>
          </div>
        ) : (
          <>
            <div className="shrink-0 border-b border-[var(--vibe-border-soft)] bg-[var(--vibe-surface-chip)] px-4 py-2">
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-[10px] uppercase tracking-[0.16em] text-[var(--vibe-text-faint)]">
                  {fileParent(selectedFile.path) || rootName || fileLabel(directory)}
                </span>
                <span className="text-[10px] text-[var(--vibe-text-ghost)]">
                  {countLines(filePreview?.content)} 行 · {codeLanguage}
                </span>
              </div>
            </div>

            <div
              className="flex-1 overflow-auto bg-[var(--vibe-surface)]"
              onScroll={() => {
                if (selectionAction) setSelectionAction(null)
              }}
            >
              <div
                ref={previewTextContainerRef}
                onMouseUp={updateSelectionAction}
                onKeyUp={updateSelectionAction}
              >
                {shouldUseFastTextPreview(filePreview) ? (
                  <pre className="m-0 overflow-auto whitespace-pre px-4 py-4 font-mono text-[12px] leading-7 text-[var(--vibe-text-body)]">
                    {filePreview?.content ?? ""}
                  </pre>
                ) : (
                  <SyntaxHighlighter
                    language={codeLanguage}
                    showLineNumbers={true}
                    wrapLongLines={false}
                    useInlineStyles={true}
                    customStyle={{
                      margin: 0,
                      minHeight: "100%",
                      padding: "14px 0",
                      background: "var(--vibe-surface)",
                      color: "var(--vibe-text-body)",
                      fontSize: "12px",
                      lineHeight: "1.7",
                      fontFamily: "JetBrains Mono, ui-monospace, monospace",
                    }}
                    lineNumberStyle={{
                      minWidth: "3.2em",
                      paddingRight: "1em",
                      color: "var(--vibe-text-ghost)",
                      borderRight: "1px solid var(--vibe-border-soft)",
                      marginRight: "1em",
                      textAlign: "right",
                      userSelect: "none",
                    }}
                    style={{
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
                    }}
                  >
                    {filePreview?.content ?? ""}
                  </SyntaxHighlighter>
                )}
              </div>
            </div>

            {filePreview?.truncated && (
              <div className="shrink-0 border-t border-[var(--vibe-border-soft)] bg-[var(--vibe-surface-soft)] px-4 py-2 text-[10px] text-[var(--vibe-text-dim)]">
                预览已截断，只显示前 128 KB。
              </div>
            )}
          </>
        )}
      </>
    )
  }, [assetUrl, codeLanguage, directory, fileLoading, filePreview, rootName, selectedFile, taskPrompt])

  return (
    <div className="flex h-full flex-col bg-[var(--vibe-surface-elevated)]">
      <div className="flex shrink-0 items-center gap-2 border-b border-[var(--vibe-border-soft)] bg-[var(--vibe-surface)] px-4 py-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 text-[11px] text-[var(--vibe-text-muted)]">
            <FolderOpen size={11} className="shrink-0 text-[var(--vibe-text-dim)]" />
            <span className="font-mono truncate">{rootName || fileLabel(directory) || "…"}</span>
            {rootPath && (
              <span className="truncate text-[10px] text-[var(--vibe-text-faint)]">{rootPath}</span>
            )}
          </div>
        </div>
        <button
          onClick={refreshTree}
          disabled={refreshing}
          className="rounded p-1 text-[var(--vibe-text-faint)] transition-colors hover:bg-[var(--vibe-border)] hover:text-[var(--vibe-text-secondary)] disabled:opacity-50"
          title="刷新"
        >
          <RefreshCw size={12} className={cn(refreshing && "animate-spin")} />
        </button>
        <button
          onClick={() => onOpenInFolder(directory)}
          disabled={!directory}
          className="rounded p-1 text-[var(--vibe-text-faint)] transition-colors hover:bg-[var(--vibe-border)] hover:text-[var(--vibe-text-secondary)] disabled:opacity-50"
          title="在文件夹中查看"
        >
          <ExternalLink size={12} />
        </button>
      </div>

      <div className="flex min-h-0 flex-1">
        <div className="flex w-[280px] shrink-0 flex-col border-r border-[var(--vibe-border-soft)] bg-[var(--vibe-surface)]">
          <div className="shrink-0 border-b border-[var(--vibe-border-soft)] bg-[var(--vibe-surface)] px-3 py-3">
            <div className="flex items-center gap-2 rounded-md border border-[var(--vibe-border-soft)] bg-[var(--vibe-surface)] px-2.5 py-2">
              <Search size={12} className="shrink-0 text-[var(--vibe-text-faint)]" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索文件..."
                className="w-full bg-transparent text-[11px] text-[var(--vibe-text-body)] outline-none placeholder:text-[var(--vibe-text-ghost)]"
              />
            </div>
          </div>

          <div className="shrink-0 border-b border-[var(--vibe-border-soft)] bg-[var(--vibe-surface)] px-3 py-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] font-medium uppercase tracking-[0.16em] text-[var(--vibe-text-faint)]">Explorer</span>
              <span className="truncate text-[10px] text-[var(--vibe-text-ghost)]">{rootName || fileLabel(directory)}</span>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto bg-[var(--vibe-surface)] py-1">
            {!directory ? (
              <p className="px-4 py-6 text-center text-[11px] text-[var(--vibe-text-ghost)]">没有可用目录</p>
            ) : loadingDirs.has("") && !tree[""] ? (
              <div className="flex items-center justify-center py-8 text-[var(--vibe-text-faint)]">
                <Loader2 size={14} className="mr-2 animate-spin" />
                <span className="text-[11px]">加载文件树…</span>
              </div>
            ) : (
              <div>
                <button
                  onClick={() => toggleDirectory("")}
                  className="flex w-full items-center gap-1.5 px-3 py-1.5 text-left text-[11px] font-medium text-[var(--vibe-text-secondary)] transition-colors hover:bg-[var(--vibe-surface)]"
                >
                  {expandedDirs.has("") || normalizedQuery ? (
                    <ChevronDown size={12} className="shrink-0 text-[var(--vibe-text-faint)]" />
                  ) : (
                    <ChevronRight size={12} className="shrink-0 text-[var(--vibe-text-faint)]" />
                  )}
                  {expandedDirs.has("") || normalizedQuery ? (
                    <FolderOpen size={13} className="shrink-0 text-[var(--vibe-text-dim)]" />
                  ) : (
                    <Folder size={13} className="shrink-0 text-[var(--vibe-text-dim)]" />
                  )}
                  <span className="min-w-0 flex-1 truncate">{rootName || fileLabel(directory)}</span>
                  {loadingDirs.has("") && <Loader2 size={11} className="shrink-0 animate-spin text-[var(--vibe-text-faint)]" />}
                </button>
                {(expandedDirs.has("") || normalizedQuery) && <div className="mt-1">{rootItems}</div>}
              </div>
            )}
          </div>
        </div>

        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">{previewContent}</div>
      </div>

      {onAskChatContext && selectionAction && selectedFile && filePreview?.previewKind === "text" && (
        <button
          type="button"
          data-file-selection-action="true"
          onMouseDown={(event) => event.preventDefault()}
          onClick={handleAskSelectionContext}
          className="fixed z-50 inline-flex items-center gap-1.5 rounded-full border border-[var(--vibe-border)] bg-[var(--vibe-surface-elevated)] px-2.5 py-1.5 text-[11px] text-[var(--vibe-text-secondary)] shadow-2xl transition-colors hover:bg-[var(--vibe-surface-chip-hover)]"
          style={{ left: selectionAction.x, top: selectionAction.y }}
        >
          <Plus size={12} className="text-[var(--vibe-text-dim)]" />
          <span>提问</span>
        </button>
      )}

      {contextMenu && (
        <div
          className="fixed z-50 min-w-[180px] overflow-hidden rounded-lg border border-[var(--vibe-border)] bg-[var(--vibe-surface-canvas)] py-1 shadow-2xl"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onClick={(event) => event.stopPropagation()}
        >
          {onAskChatContext && (
            <button
              onClick={() => handleAskItemContext(contextMenu.item)}
              className="flex w-full items-center gap-2 px-3 py-2 text-left text-[11px] text-[var(--vibe-text-secondary)] transition-colors hover:bg-[var(--vibe-surface)]"
            >
              <Plus size={12} className="shrink-0 text-[var(--vibe-text-dim)]" />
              <span>{contextMenu.item.kind === "directory" ? "提问这个文件夹" : "提问这个文件"}</span>
            </button>
          )}
          <button
            onClick={() => {
              if (contextMenu.item.kind === "directory") {
                onOpenInFolder(resolveTargetPath(directory, contextMenu.item.path))
                setContextMenu(null)
                return
              }
              void handleRevealInFolder(contextMenu.item)
            }}
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-[11px] text-[var(--vibe-text-secondary)] transition-colors hover:bg-[var(--vibe-surface)]"
          >
            <ExternalLink size={12} className="shrink-0 text-[var(--vibe-text-dim)]" />
            <span>{contextMenu.item.kind === "directory" ? "打开文件夹" : "在文件夹中显示"}</span>
          </button>
        </div>
      )}
    </div>
  )
}

export const FilePanel = memo(FilePanelComponent, areFilePanelPropsEqual)
