import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs"
import path from "node:path"

const rootDir = process.cwd()
const nextDir = path.join(rootDir, ".next")
const appDir = path.join(nextDir, "server", "app")
const outDir = path.join(rootDir, "out")

function assertExists(target, label) {
  if (!existsSync(target)) {
    throw new Error(`${label} not found: ${target}`)
  }
}

function ensureDir(target) {
  mkdirSync(target, { recursive: true })
}

assertExists(nextDir, "Next build output")
assertExists(path.join(appDir, "index.html"), "Next app index")
assertExists(path.join(nextDir, "static"), "Next static assets")

rmSync(outDir, { recursive: true, force: true })
ensureDir(outDir)

cpSync(path.join(appDir, "index.html"), path.join(outDir, "index.html"))

const notFoundPage = path.join(appDir, "_not-found.html")
if (existsSync(notFoundPage)) {
  cpSync(notFoundPage, path.join(outDir, "404.html"))
}

ensureDir(path.join(outDir, "_next"))
cpSync(path.join(nextDir, "static"), path.join(outDir, "_next", "static"), {
  recursive: true,
})

console.log(`Prepared Tauri frontend assets at ${outDir}`)
