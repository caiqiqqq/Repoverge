"use client"

import type { ProjectEditor } from "@/types"
import { cn } from "@/lib/utils"

interface Props {
  editor?: ProjectEditor | string | null
  className?: string
}

const BOX_STYLES: Record<string, string> = {
  vscode: "bg-[#1f9cf0]",
  vscodium: "bg-[#2a63d8]",
  cursor: "bg-[#111111]",
  windsurf: "bg-[#0d2330]",
  "code-server": "bg-[#1c4ed8]",
  antigravity: "bg-[#1b1026]",
  webstorm: "bg-[#111111]",
  pycharm: "bg-[#111111]",
  intellij: "bg-[#111111]",
  zed: "bg-[#242424]",
  xcode: "bg-[#0b1f34]",
  "sublime-text": "bg-[#2a1d15]",
  custom: "bg-[#52525b]",
}

function JetBrainsBadge({ text }: { text: string }) {
  return (
    <>
      <span className="absolute inset-0 bg-[radial-gradient(circle_at_20%_20%,rgba(255,255,255,0.18),transparent_45%),linear-gradient(135deg,#22d3ee_0%,#a855f7_58%,#f97316_100%)] opacity-95" />
      <span className="absolute inset-[2px] rounded-[5px] bg-black" />
      <span className="relative z-[1] font-mono text-[8px] font-bold leading-none text-white">{text}</span>
    </>
  )
}

function IconGlyph({ editor }: { editor: string }) {
  switch (editor) {
    case "vscode":
      return (
        <svg viewBox="0 0 24 24" className="h-4 w-4" aria-hidden="true">
          <path fill="#0E70C0" d="m17.9 2.9-7.6 7.3 4.7 3.6 7.6-6.7V4.6c0-1.1-.8-1.6-1.7-1.7Z" />
          <path fill="#38A8FF" d="m17.9 21.1-7.6-7.3 4.7-3.6 7.6 6.7v2.5c0 1.1-.8 1.6-1.7 1.7Z" />
          <path fill="#1791F2" d="M22.6 6.4 16.8 9.2 9.7 4.1c-.5-.4-1.2-.3-1.7.1L3.5 8.3c-.5.4-.5 1.2 0 1.6l3.6 2.8-3.6 2.8c-.5.4-.5 1.2 0 1.6L8 21.2c.5.4 1.2.5 1.7.1l7.1-5.1 5.8 2.8c.8.4 1.4-.2 1.4-1V7.4c0-.8-.6-1.4-1.4-1Z" />
          <path fill="#A6DBFF" d="m9 12.7-2.8 2.1-1.3-1.1L6.8 12 4.9 10.3l1.3-1.1L9 11.3 16.8 6v12z" />
        </svg>
      )
    case "vscodium":
      return (
        <svg viewBox="0 0 24 24" className="h-4 w-4" aria-hidden="true">
          <path fill="#2159D6" d="m17.8 2.9-7.3 7.2 4.5 3.5 7.3-6.4V4.6c0-1-.8-1.6-1.6-1.7Z" />
          <path fill="#3F86FF" d="m17.8 21.1-7.3-7.2 4.5-3.5 7.3 6.4v2.6c0 1-.8 1.6-1.6 1.7Z" />
          <path fill="#2F73F6" d="M22.3 6.4 16.8 9.1 9.9 4.2c-.5-.4-1.2-.3-1.6.1l-4.2 3.8c-.5.4-.5 1.1 0 1.5l3.5 2.8-3.5 2.8c-.5.4-.5 1.1 0 1.5l4.2 3.8c.4.4 1.1.5 1.6.1l6.9-4.9 5.5 2.7c.8.4 1.4-.2 1.4-1V7.4c0-.8-.6-1.4-1.4-1Z" />
          <path fill="#D8E5FF" d="m9.2 12.7-2.7 2.1-1.2-1.1L7.1 12 5.3 10.3l1.2-1.1 2.7 2.1L16.8 6v12z" />
        </svg>
      )
    case "cursor":
      return (
        <svg viewBox="0 0 24 24" className="h-4 w-4" aria-hidden="true">
          <path fill="white" d="M8 5h8l3 3v8l-3 3H8l-3-3V8z" opacity="0.2" />
          <path fill="white" d="m7 6 10 10" stroke="white" strokeWidth="2" strokeLinecap="round" />
          <circle cx="9" cy="9" r="2.3" fill="white" />
          <circle cx="15" cy="15" r="2.3" fill="white" opacity="0.9" />
        </svg>
      )
    case "windsurf":
      return (
        <svg viewBox="0 0 24 24" className="h-4 w-4" aria-hidden="true">
          <path
            d="M4 15.5c2.4-4.4 5.4-6.6 8.9-6.6 2.5 0 4.9 1 7.1 3-2.1-.5-3.8-.4-5 .2-1.1.6-2.2 1.8-3.2 3.7 1.8-.6 3.6-.6 5.4 0-3.1 2.2-6.3 2.8-9.6 1.8-1.3-.5-2.5-1.1-3.6-2.1Z"
            fill="#34D399"
            opacity="0.95"
          />
          <path d="M5.5 13.4c2.2-3.4 4.8-5.1 7.7-5.1 2 0 4 1 6 2.8" stroke="#7DD3FC" strokeWidth="1.8" strokeLinecap="round" fill="none" />
        </svg>
      )
    case "code-server":
      return (
        <svg viewBox="0 0 24 24" className="h-4 w-4" aria-hidden="true">
          <path fill="#DCE9FF" d="M8 6 4 12l4 6h2.2l-4-6 4-6zM16 6h-2.2l4 6-4 6H16l4-6z" />
          <circle cx="12" cy="12" r="2.2" fill="#93C5FD" />
        </svg>
      )
    case "antigravity":
      return (
        <svg viewBox="0 0 24 24" className="h-4 w-4" aria-hidden="true">
          <circle cx="12" cy="12" r="3" fill="#F59E0B" />
          <path d="M5 14c2.2-5 5-7.5 8.5-7.5 2.1 0 4 .8 5.5 2.4" stroke="#E879F9" strokeWidth="2" strokeLinecap="round" fill="none" />
          <path d="M19 10c-2.2 5-5 7.5-8.5 7.5-2.1 0-4-.8-5.5-2.4" stroke="#FB7185" strokeWidth="2" strokeLinecap="round" fill="none" />
        </svg>
      )
    case "webstorm":
      return <JetBrainsBadge text="WS" />
    case "pycharm":
      return <JetBrainsBadge text="PC" />
    case "intellij":
      return <JetBrainsBadge text="IJ" />
    case "zed":
      return (
        <svg viewBox="0 0 24 24" className="h-4 w-4" aria-hidden="true">
          <path fill="#FAFAFA" d="M6 7h12v2H10.3l7.7 6.1V17H6v-2h7.7L6 8.9z" />
        </svg>
      )
    case "xcode":
      return (
        <svg viewBox="0 0 24 24" className="h-4 w-4" aria-hidden="true">
          <path fill="#CDE8FF" d="M7 17.5 16.5 8l1.5 1.5L8.5 19z" />
          <path fill="#9ED0FF" d="m14.8 5.4 1.1-1.1 3.9 3.9-1.1 1.1z" />
          <path fill="#EAF5FF" d="M5 19.2 7.6 18l-1.4-1.4z" />
        </svg>
      )
    case "sublime-text":
      return (
        <svg viewBox="0 0 24 24" className="h-4 w-4" aria-hidden="true">
          <path fill="#FFB56B" d="M6 8.2 17.4 6 18 7.8 8.5 9.6c-.7.1-1 .5-.8 1l.2.6c.2.4.7.6 1.4.5l7-1.3.6 1.9-8.5 1.7c-.7.1-1 .5-.8 1l.2.6c.2.4.7.6 1.4.5l8.4-1.6.6 1.9L6.6 19c-1.4.2-2.4-.4-2.8-1.7l-.6-2c-.4-1.3.2-2.1 1.7-2.5-.8-.3-1.3-.8-1.5-1.6l-.3-1.1c-.4-1.2.4-1.9 2.1-2.2Z" />
        </svg>
      )
    case "custom":
      return <span className="font-mono text-[10px] font-semibold text-white">··</span>
    default:
      return <span className="font-mono text-[10px] font-semibold text-white">VS</span>
  }
}

export function EditorIcon({ editor, className }: Props) {
  const iconKey = editor ?? "vscode"
  const boxClassName = BOX_STYLES[iconKey] ?? BOX_STYLES.vscode

  return (
    <span
      className={cn(
        "relative inline-flex h-5 w-5 shrink-0 items-center justify-center overflow-hidden rounded-md border border-white/10 shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]",
        boxClassName,
        className
      )}
    >
      <IconGlyph editor={iconKey} />
    </span>
  )
}
