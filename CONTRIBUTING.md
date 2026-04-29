# Contributing to Repoverge

Thanks for your interest in contributing.

## Before You Start

- Search existing issues before opening a new one
- Keep bug reports focused and reproducible
- Keep pull requests small and easy to review
- Avoid mixing refactors, style changes, and feature work in one PR

## Development Setup

Requirements:

- Node.js 20+
- pnpm 10+
- Rust toolchain
- Tauri build dependencies for your platform

Install dependencies:

```bash
pnpm install
```

Run the desktop app in development:

```bash
pnpm tauri:dev
```

Useful commands:

```bash
pnpm tauri:stop
pnpm tauri:status
pnpm exec tsc --noEmit
cargo check --manifest-path src-tauri/Cargo.toml
```

## Pull Request Guidelines

- Describe the user-facing change clearly
- Explain why the change is needed
- Include validation steps
- Add screenshots for UI changes when possible
- Do not commit build outputs, release bundles, runtime logs, or local caches

## Coding Notes

- Frontend is built with Next.js, React, and TypeScript
- Desktop shell and backend logic are built with Tauri and Rust
- Preserve backward compatibility for local storage and local data paths when renaming app-level identifiers
- Prefer small, targeted changes over broad rewrites

## Reporting Bugs

When opening a bug report, include:

- Platform and OS version
- App version or commit
- Steps to reproduce
- Expected behavior
- Actual behavior
- Logs or screenshots if relevant

## Security

Please do not open public issues for sensitive vulnerabilities. See [SECURITY.md](./SECURITY.md).
