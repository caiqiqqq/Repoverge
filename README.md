# Repoverge

Repoverge is a desktop client for AI coding workflows. It brings project management, task execution, chat messages, terminal activity, file changes, and Git review and merge flows into one interface.

Repoverge 是一个面向 AI Coding 工作流的桌面客户端。它把项目管理、任务执行、消息流、终端过程、文件改动和 Git 审查合并流程整合到同一个界面中。

## Screenshots

### Chat Workspace

![Repoverge chat workspace](./docs/images/overview-chat.png)

### Git Review Flow

![Repoverge git review flow](./docs/images/overview-git.png)

### Desktop Settings

![Repoverge desktop settings](./docs/images/overview-settings.png)

## 界面预览

- 聊天工作区：任务消息、上下文、终端过程和操作入口统一放在同一窗口中
- Git 审查流程：在任务维度查看改动、生成提交说明、确认合并
- 桌面设置页：统一管理主题、字体、缩放和 Git 策略

## What It Does

- Manage multiple projects and multiple AI coding tasks in one desktop app
- Run tasks with different agents and models from a unified interface
- Isolate task work with Git branches and worktree-based workflows
- Show streaming chat messages, tool calls, file changes, and runtime events
- Review task output before merging changes back to the target branch
- Package the app as a native desktop client with Tauri

## 主要功能

- 多项目、多任务统一管理
- 支持不同 Agent / Model 的统一任务入口
- 基于 Git 分支和 Worktree 的任务隔离
- 展示流式消息、工具调用、文件修改和运行事件
- 提供任务审查与确认合并流程
- 通过 Tauri 打包为桌面客户端

## Tech Stack

- Next.js 15
- React 19
- TypeScript
- Tailwind CSS 4
- Tauri 2
- Rust
- SQLite

## Development

### Requirements

- Node.js 20+
- pnpm 10+
- Rust toolchain
- Tauri build dependencies for your platform

### Install

```bash
pnpm install
```

### Run Desktop App in Development

```bash
pnpm tauri:dev
```

### Stop Detached Dev Processes

```bash
pnpm tauri:stop
```

### Check Dev Process Status

```bash
pnpm tauri:status
```

### Build Desktop Bundles

```bash
pnpm tauri:build
```

## Project Scripts

- `pnpm tauri:dev`: start the desktop app in development mode
- `pnpm tauri:stop`: stop detached Tauri dev processes
- `pnpm tauri:status`: inspect current detached dev processes
- `pnpm tauri:build`: build desktop bundles
- `pnpm build`: build the frontend

## Open Source Notes

- Do not commit runtime artifacts, packaged releases, logs, caches, or local environment files
- The repository should keep build output such as `out/`, `release/`, `.next/`, and `src-tauri/target/` out of version control
- If generated files were committed before, remove them from Git tracking before the first public push

## Open Source Readiness

Already prepared in this repository:

- README, MIT license, contribution guide, and security policy
- GitHub issue templates and pull request template
- GitHub Actions CI for TypeScript and Rust checks
- Desktop screenshots for the public repository page
- Ignore rules for logs, build artifacts, runtime files, and local environment data

Still recommended before the first public release:

- Publish one tagged release with packaged desktop artifacts in GitHub Releases
- Configure GitHub About text, topics, and social preview image
- Recheck that no local database files, logs, API keys, or machine-specific config files are tracked
- Add a short roadmap / FAQ if you want to guide outside contributors

## 开源准备情况

仓库里已经具备：

- 基础说明文档、许可证、贡献说明和安全策略
- Issue / PR 模板
- TypeScript / Rust 基础 CI 检查
- README 展示截图
- 运行日志、构建产物和本地环境文件的忽略规则

正式公开前还建议补齐：

- 首个带安装包的 Release
- GitHub About、Topics 和仓库社交预览图
- 再检查一遍是否还有本地数据库、日志、密钥或机器相关配置被 Git 跟踪
- 如果准备长期维护，可以补一个 Roadmap 或 FAQ

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md) for development setup and pull request guidance.

## Security

See [SECURITY.md](./SECURITY.md) for vulnerability reporting guidance.

## Suggested GitHub About

`Desktop client for AI coding workflows with task management, worktree isolation, chat timeline, and Git review/merge flow.`

## License

MIT
