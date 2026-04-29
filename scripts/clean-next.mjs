import { rmSync } from "node:fs"
import { resolve } from "node:path"

rmSync(resolve(process.cwd(), ".next"), { recursive: true, force: true })
rmSync(resolve(process.cwd(), "tsconfig.tsbuildinfo"), { force: true })
