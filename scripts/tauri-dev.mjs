import { spawn } from "node:child_process"
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import net from "node:net"
import path from "node:path"

const pnpm = process.platform === "win32" ? "pnpm.cmd" : "pnpm"
const devServerCandidates = [
  { label: "127.0.0.1:3000", host: "127.0.0.1", port: 3000 },
  { label: "localhost:3000", host: "localhost", port: 3000 },
]
const devServerTimeoutMs = 30_000
const frontendWarmupTimeoutMs = 120_000
const pollIntervalMs = 500
const runtimeDir = path.join(process.cwd(), ".vibe-runtime")
const files = {
  frontendPid: path.join(runtimeDir, "frontend.pid"),
  tauriPid: path.join(runtimeDir, "tauri.pid"),
  frontendLog: path.join(runtimeDir, "frontend-dev.log"),
  tauriLog: path.join(runtimeDir, "tauri-dev.log"),
}

function ensureRuntimeDir() {
  if (!existsSync(runtimeDir)) mkdirSync(runtimeDir, { recursive: true })
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function readPid(file) {
  if (!existsSync(file)) return null
  const value = readFileSync(file, "utf8").trim()
  if (!value) return null
  const pid = Number.parseInt(value, 10)
  return Number.isFinite(pid) ? pid : null
}

function writePid(file, pid) {
  writeFileSync(file, `${pid}\n`, "utf8")
}

function clearPid(file) {
  rmSync(file, { force: true })
}

function isRunning(pid) {
  if (!pid || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function getManagedProcess(name) {
  const pidFile = name === "frontend" ? files.frontendPid : files.tauriPid
  const pid = readPid(pidFile)

  if (pid && isRunning(pid)) {
    return { pid, fresh: false }
  }

  clearPid(pidFile)
  return { pid: null, fresh: true }
}

function openLogFile(logFile) {
  return openSync(logFile, "a")
}

function canConnectTcp(host, port, timeoutMs = 1_500) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port })
    let settled = false

    const finish = (value) => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve(value)
    }

    socket.setTimeout(timeoutMs)
    socket.once("connect", () => finish(true))
    socket.once("timeout", () => finish(false))
    socket.once("error", () => finish(false))
  })
}

function spawnDetached(command, args, logFile, pidFile) {
  const output = openLogFile(logFile)
  const child = spawn(command, args, {
    cwd: process.cwd(),
    env: process.env,
    detached: true,
    stdio: ["ignore", output, output],
  })

  child.unref()
  writePid(pidFile, child.pid)
  return child.pid
}

async function waitForDevServer() {
  const deadline = Date.now() + devServerTimeoutMs

  while (Date.now() < deadline) {
    for (const candidate of devServerCandidates) {
      if (await canConnectTcp(candidate.host, candidate.port)) {
        return `http://${candidate.label}`
      }
    }

    await sleep(pollIntervalMs)
  }

  throw new Error(
    `Timed out waiting for dev server at ${devServerCandidates.map((candidate) => candidate.label).join(" or ")}`
  )
}

async function detectExistingDevServer() {
  for (const candidate of devServerCandidates) {
    if (await canConnectTcp(candidate.host, candidate.port, 750)) {
      return `http://${candidate.label}`
    }
  }

  return null
}

async function warmupFrontendPage(devServerUrl) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), frontendWarmupTimeoutMs)

  try {
    const response = await fetch(`${devServerUrl}/`, {
      signal: controller.signal,
      headers: {
        accept: "text/html",
        "x-vibe-prewarm": "1",
      },
    })

    if (!response.ok) {
      throw new Error(`Frontend warmup failed with status ${response.status}`)
    }

    const html = await response.text()
    if (!html.includes("<body") || !html.includes("Repoverge")) {
      throw new Error("Frontend warmup returned unexpected HTML")
    }
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error(`Timed out warming up frontend page after ${frontendWarmupTimeoutMs}ms`)
    }
    throw error
  } finally {
    clearTimeout(timer)
  }
}

async function printStatus() {
  const frontend = getManagedProcess("frontend")
  const tauri = getManagedProcess("tauri")
  const externalDevServerUrl = frontend.pid ? null : await detectExistingDevServer()

  console.log(
    `Frontend: ${
      frontend.pid
        ? `running (pid ${frontend.pid})`
        : externalDevServerUrl
          ? `running (external ${externalDevServerUrl})`
          : "stopped"
    }`
  )
  console.log(`Tauri: ${tauri.pid ? `running (pid ${tauri.pid})` : "stopped"}`)
  console.log(`Frontend log: ${files.frontendLog}`)
  console.log(`Tauri log: ${files.tauriLog}`)
}

async function stopPidFile(file, label) {
  const pid = readPid(file)
  if (!pid || !isRunning(pid)) {
    clearPid(file)
    return
  }

  try {
    if (process.platform === "win32") {
      const taskkill = spawn("taskkill", ["/pid", String(pid), "/t", "/f"], {
        stdio: "ignore",
      })
      await new Promise((resolve) => taskkill.on("exit", resolve))
    } else {
      process.kill(-pid, "SIGTERM")
      for (let attempt = 0; attempt < 20 && isRunning(pid); attempt += 1) {
        await sleep(250)
      }
      if (isRunning(pid)) process.kill(-pid, "SIGKILL")
    }
  } catch (error) {
    console.error(`Failed to stop ${label}: ${error instanceof Error ? error.message : String(error)}`)
  }

  clearPid(file)
}

async function start() {
  ensureRuntimeDir()

  const existingDevServerUrl = await detectExistingDevServer()
  const frontend = getManagedProcess("frontend")
  if (!frontend.pid) {
    if (existingDevServerUrl) {
      console.log(`Reusing frontend dev server (${existingDevServerUrl})`)
    } else {
      const pid = spawnDetached(pnpm, ["frontend:dev"], files.frontendLog, files.frontendPid)
      console.log(`Started frontend dev server (pid ${pid})`)
    }
  } else {
    console.log(`Reusing frontend dev server (pid ${frontend.pid})`)
  }

  const readyDevServerUrl = await waitForDevServer()
  console.log("Warming up frontend page...")
  await warmupFrontendPage(readyDevServerUrl)

  const tauri = getManagedProcess("tauri")
  if (!tauri.pid) {
    const pid = spawnDetached(
      pnpm,
      ["tauri", "dev", "--config", "{\"build\":{\"beforeDevCommand\":\"\"}}"],
      files.tauriLog,
      files.tauriPid
    )
    console.log(`Started Tauri dev host (pid ${pid})`)
  } else {
    console.log(`Reusing Tauri dev host (pid ${tauri.pid})`)
  }

  console.log(`Dev server: ${readyDevServerUrl}`)
  console.log(`Frontend log: ${files.frontendLog}`)
  console.log(`Tauri log: ${files.tauriLog}`)
}

async function stop() {
  await stopPidFile(files.tauriPid, "Tauri dev host")
  await stopPidFile(files.frontendPid, "Frontend dev server")
  console.log("Stopped detached dev processes")
}

const command = process.argv[2] ?? "start"

if (command === "start") {
  try {
    await start()
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  }
} else if (command === "stop") {
  await stop()
} else if (command === "status") {
  ensureRuntimeDir()
  await printStatus()
} else {
  console.error(`Unknown command: ${command}`)
  process.exit(1)
}
