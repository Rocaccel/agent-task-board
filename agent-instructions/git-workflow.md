# Git Workflow

## Branches

- **Main branch:** `main` (not `master`)
- **Remote:** `origin`
- Work directly on `main` for small changes; feature branches for larger work

## Commits

- **One fix = one commit** — commit immediately after test passes
- **Version bump in every commit** — update `const version` in `main.go`
- **Conventional commit messages**:
  - `fix: ...` — bug fix
  - `feat: ...` — new feature
  - `build: ...` — build/script changes
  - `test: ...` — test changes
  - `docs: ...` — documentation
  - `refactor: ...` — code restructure
- **No tool names in commit messages** — describe the change, not the tool

## CHANGELOG

- Update `CHANGELOG.md` after each change
- Follow Keep a Changelog 2.0.0 format
- Entry under `## [Unreleased]` with type: `Added`, `Changed`, `Fixed`, `Removed`, `Security`, `Deprecated`

## Push

- **Never push automatically** — only on explicit user request
- Failed push (no `origin` remote) is expected; do not "fix" it

## Tags

- Tag every release: `git tag vX.Y.Z`
- Push tags with `git push origin vX.Y.Z`

## Pre-Commit Checks

1. Self-review the changes
2. Fresh-context review (cold read)
3. `go test ./...` passes
4. `go build` succeeds
5. Version bumped in `main.go`
6. CHANGELOG updated