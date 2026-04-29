"use client"

import { useEffect } from "react"

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  useEffect(() => {
    console.error(error)
  }, [error])

  return (
    <html lang="zh-CN" className="dark">
      <body className="bg-[#1c1c1c] text-zinc-100 antialiased">
        <div className="flex min-h-screen items-center justify-center px-6">
          <div className="w-full max-w-md rounded-2xl border border-zinc-800 bg-[#181818] p-6 shadow-2xl">
            <p className="text-sm font-medium text-red-400">应用初始化失败</p>
            <p className="mt-2 text-sm text-zinc-300">
              {error.message || "发生了未知错误"}
            </p>
            <button
              onClick={reset}
              className="mt-4 rounded-lg bg-blue-600 px-4 py-2 text-sm text-white hover:bg-blue-500"
            >
              重试
            </button>
          </div>
        </div>
      </body>
    </html>
  )
}
