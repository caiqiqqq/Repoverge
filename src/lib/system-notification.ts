"use client"

export async function sendSystemNotification(title: string, body: string) {
  if (typeof window === "undefined") return

  try {
    const {
      isPermissionGranted,
      requestPermission,
      sendNotification,
    } = await import("@tauri-apps/plugin-notification")
    const granted = await isPermissionGranted()
    const permission = granted ? "granted" : await requestPermission()
    if (permission !== "granted") return
    await sendNotification({ title, body })
  } catch {
    // Ignore notification failures in non-Tauri environments.
  }
}

export async function notifyTaskReviewReady(taskTitle: string) {
  await sendSystemNotification(
    "任务进入审查中",
    taskTitle || "任务执行结束，等待审查",
  )
}

export async function notifyTaskCompleted(taskTitle: string) {
  await sendSystemNotification(
    "任务已完成",
    taskTitle || "任务已成功合并并标记完成",
  )
}
