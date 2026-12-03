# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog 2.0.0](https://keepachangelog.com/en/2.0.0/),
and this project adheres to [Semantic Versioning 2.0.0](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- Search field in header replaces task count chips. Matching cards are highlighted for 2 seconds.
- AGENTS.md with progressive disclosure structure
- agent-instructions/ directory with focused guidelines:
  - Go conventions
  - Build & release process
  - Testing procedures
  - Architecture overview
  - Git workflow
  - Configuration reference

### Changed
- Removed stats counters (Total, Backlog, In Progress, Done, Stash) from header
- Neutralized harness-specific coupling in agent instructions (detool pass)
- Renamed instruction directory from .opencode/ to agent-instructions/ for portability
- Fixed data directory path in AGENTS.md to match config default `~/agent-task-board`