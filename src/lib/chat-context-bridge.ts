import type { ChatContextReference } from "@/types"

const CHAT_CONTEXT_REQUEST_CHANNEL = "vibe-chat-context-request"
const CHAT_CONTEXT_REQUEST_STORAGE_KEY = "vibe-chat-context-request:payload"

function getBridgeWindow() {
  if (typeof globalThis !== "object" || !("window" in globalThis)) return null
  return globalThis.window as Window
}

export interface ChatContextBridgeRequest {
  taskId: string
  context: ChatContextReference
  nonce: number
}

export function publishChatContextRequest(request: ChatContextBridgeRequest) {
  const currentWindow = getBridgeWindow()
  if (!currentWindow) return

  if ("BroadcastChannel" in currentWindow) {
    const channel = new BroadcastChannel(CHAT_CONTEXT_REQUEST_CHANNEL)
    channel.postMessage(request)
    channel.close()
    return
  }

  currentWindow.dispatchEvent(new CustomEvent(CHAT_CONTEXT_REQUEST_CHANNEL, {
    detail: request,
  }))

  try {
    currentWindow.localStorage.setItem(CHAT_CONTEXT_REQUEST_STORAGE_KEY, JSON.stringify(request))
    currentWindow.localStorage.removeItem(CHAT_CONTEXT_REQUEST_STORAGE_KEY)
  } catch {
    // Ignore storage bridge failures.
  }
}

export function subscribeChatContextRequests(
  listener: (request: ChatContextBridgeRequest) => void
) {
  const currentWindow = getBridgeWindow()
  if (!currentWindow) return () => {}

  let channel: BroadcastChannel | null = null

  const handleCustomEvent = (event: Event) => {
    const detail = (event as CustomEvent<ChatContextBridgeRequest>).detail
    if (!detail) return
    listener(detail)
  }

  const handleStorage = (event: StorageEvent) => {
    if (event.key !== CHAT_CONTEXT_REQUEST_STORAGE_KEY || !event.newValue) return
    try {
      const request = JSON.parse(event.newValue) as ChatContextBridgeRequest
      listener(request)
    } catch {
      // Ignore invalid bridge payloads.
    }
  }

  currentWindow.addEventListener(CHAT_CONTEXT_REQUEST_CHANNEL, handleCustomEvent as EventListener)
  currentWindow.addEventListener("storage", handleStorage)

  if ("BroadcastChannel" in currentWindow) {
    channel = new BroadcastChannel(CHAT_CONTEXT_REQUEST_CHANNEL)
    channel.onmessage = (event) => {
      if (!event.data) return
      listener(event.data as ChatContextBridgeRequest)
    }
  }

  return () => {
    currentWindow.removeEventListener(CHAT_CONTEXT_REQUEST_CHANNEL, handleCustomEvent as EventListener)
    currentWindow.removeEventListener("storage", handleStorage)
    channel?.close()
  }
}
