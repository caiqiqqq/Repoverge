"use client"

import { useEffect } from "react"

export default function Error({
  error,
  reset,
}: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  const debugEntries = typeof window === "undefined"
    ? []
    : [
      ["project-dialog", window.localStorage.getItem("vibe-debug:project-dialog")],
      ["scan-repos-raw", window.localStorage.getItem("vibe-debug:scan-repos-raw")],
      ["scan-repos-normalized", window.localStorage.getItem("vibe-debug:scan-repos-normalized")],
      ["validate-repo-raw", window.localStorage.getItem("vibe-debug:validate-repo-raw")],
    ].filter((entry): entry is [string, string] => Boolean(entry[1]))

  const stackPreview = error.stack
    ?.split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 8)
    .join("\n")

  const errorPreview = (() => {
    try {
      return JSON.stringify(error, Object.getOwnPropertyNames(error), 2)
    } catch {
      return ""
    }
  })()

  useEffect(() => {
    console.error(error)
  }, [error])

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#1c1c1c] px-6 text-zinc-100">
      <div className="w-full max-w-md rounded-2xl border border-zinc-800 bg-[#181818] p-6 shadow-2xl">
        <p className="text-sm font-medium text-red-400">页面运行出错</p>
        <p className="mt-2 text-sm text-zinc-300">
          {error.message || "发生了未知错误"}
        </p>
        {stackPreview && (
          <pre className="mt-4 max-h-64 overflow-auto rounded-lg border border-zinc-800 bg-[#111111] p-3 text-[11px] leading-5 text-zinc-400 whitespace-pre-wrap">
            {stackPreview}
          </pre>
        )}
        {errorPreview && !stackPreview && (
          <pre className="mt-4 max-h-64 overflow-auto rounded-lg border border-zinc-800 bg-[#111111] p-3 text-[11px] leading-5 text-zinc-400 whitespace-pre-wrap">
            {errorPreview}
          </pre>
        )}
        {debugEntries.length > 0 && (
          <div className="mt-4 space-y-2">
            {debugEntries.map(([label, value]) => (
              <div key={label}>
                <p className="mb-1 text-[11px] font-medium text-amber-300">{label}</p>
                <pre className="max-h-40 overflow-auto rounded-lg border border-zinc-800 bg-[#111111] p-3 text-[11px] leading-5 text-zinc-400 whitespace-pre-wrap">
                  {value}
                </pre>
              </div>
            ))}
          </div>
        )}
        <button
          onClick={reset}
          className="mt-4 rounded-lg bg-blue-600 px-4 py-2 text-sm text-white hover:bg-blue-500"
        >
          重新加载
        </button>
      </div>
    </div>
  )
}
