# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog 2.0.0](https://keepachangelog.com/en/2.0.0/),
and this project adheres to [Semantic Versioning 2.0.0](https://semver.org/spec/v2.0.0.html).

## [0.8.1] - 2026-12-05

### Fixed
- Планировщик больше не оставляет открытой консоль: задача «Task Board» запускает сервер через скрытый PowerShell-лончер (`-WindowStyle Hidden` + `&` в переднем плане), окно консоли не появляется. Обновлён `scripts/register-scheduler.ps1`.

## [0.8.0] - 2026-12-04

### Changed
- Доступ из локальной сети включён по умолчанию и управляется настройкой `lanAccess` в конфиге. Переключается в окне настроек (вкладка «Lan»); применяется после перезапуска. При `lanAccess=false` сервер слушает только `127.0.0.1`, при `true` (дефолт) — все интерфейсы и принимает LAN-хосты. Не-локальные клиенты защищены PIN-гейтом.

## [0.7.2] - 2026-12-04

### Added
- scripts/register-scheduler.ps1: регистрирует Windows Scheduled Task, который запускает release\latest\task-board-cli.exe при входе пользователя (консольный сервер без окна); задача task-board.exe явно не используется, чтобы при входе не открывалось окно.
- Иконка приложения в оконной версии task-board.exe: web/favicon.ico генерируется из web/favicon.svg скриптом scripts/generate-icon.py и встраивается в exe при сборке (scripts/build-release.ps1 + rsrc); окно WebView2 показывает её в заголовке и на панели задач.
- Удалён флаг --headless: он не имел эффекта ни в оконном, ни в консольном бинарнике.
- Версия 0.5.3.

### Changed
- Оконный бинарник task-board.exe запускается в окне по умолчанию; консольный сервер теперь в task-board-cli.exe.
- Экран выбора адреса: локальная доска или удалённый адрес (включая другой ПК).
- Версия 0.5.0. Поведение запуска по умолчанию изменилось.
- server.Serve разделён на New, Start, Wait, Shutdown. Окно может запустить сервер и узнать адрес перед открытием.
- scripts/build-release.ps1 собирает task-board.exe (окно) и task-board-cli.exe (консоль) в release/vX.Y.Z/ и release/latest/.
- start-server.bat и restart-server.bat запускают task-board-cli.exe.
- Удалён флаг --headless: он не имел эффекта ни в оконном, ни в консольном бинарнике.
- Версия 0.4.6.
- Removed stats counters (Total, Backlog, In Progress, Done, Stash) from header
- Neutralized harness-specific coupling in agent instructions (detool pass)
- Renamed instruction directory from .opencode/ to docs/ for portability
- Fixed data directory path in AGENTS.md to match config default ~/agent-task-board

### Fixed
- Restart server button no longer fails when the server runs with the --port flag. The port field is now locked for --port the same way it is for PORT, and the restart probe checks the port the server actually returns to.
- e2e.py flaky click checks (click cycles, sort button, double-click): clicks now wait for the TODO file to reflect the change and retry when the frontend's mutation blocker swallows a click, so the scripts/test.ps1 gate no longer drops a flaky suite.
- Renamed agent-instructions/ to docs/ and updated all references in AGENTS.md and CHANGELOG.md.
- POST /api/config no longer writes the port to config.json when the port is locked by PORT env or --port flag; the locked port comes from env/flag, not from the saved config.
- Settings port hint now shows both the PORT env and --port flag messages when both are set, instead of only the env hint.
- Skill test: SKIP_SKILL_DRIFT_CHECK=1 skips the installed skill drift check (for MCP users).
- Removed /skill/ from .gitignore so skill/task-board/ (SKILL.md + scripts/board.py) is tracked in the repository.

[Unreleased]: https://github.com/Rocaccel/agent-task-board-go/compare/v0.6.0...HEAD
[0.6.0]: https://github.com/Rocaccel/agent-task-board-go/releases/tag/v0.6.0

### Added
- Иконка приложения в оконной версии `task-board.exe`: `web/favicon.ico` генерируется из `web/favicon.svg` скриптом `scripts/generate-icon.py` и встраивается в exe при сборке (`scripts/build-release.ps1` + `rsrc`); окно WebView2 показывает её в заголовке и на панели задач.

## [Unreleased]

### Added
- Окно настроек: в футер слева добавлена версия сервера (например, Task Board v0.8.4), чтобы была видна версия запущенного экземпляра.
- Отчёт аудита legacy-кода, сборки, доков и скриптов: `docs/audit-2026-12-05.md` с планом исправлений и привязкой к карточкам доски.

### Fixed
- Все скрипты запуска и планировщика ссылаются на task-board-cli.exe (консольный сервер), а не на task-board.exe (окно): start-server.bat, restart-server.bat, register-scheduler.ps1. Тестовые раннеры server_binary.py и test/test/speed.js строят task-board-cli.exe для Windows вместо оконного task-board.exe, иначе сервер с флагом serve не стартует.

### Changed
- docs/build-release.md: в секции Launch Scripts указано, что все скрипты используют release\latest\task-board-cli.exe вместо task-board.exe.
- Search field in header replaces task count chips. Matching cards are highlighted while the search field holds text.
- CLI flags `--lan` and `--dir` (replaces `--base-dir`) for `task-board`.
- AGENTS.md with progressive disclosure structure
- docs/ directory with focused guidelines:
  - Go conventions
  - Build & release process
  - Testing procedures
  - Architecture overview
  - Git workflow
  - Configuration reference
- Пакет `internal/desktop`: интерфейс окна, заглушка для платформ без окна и
  реализация WebView2 для Windows.
- `NormalizeAddress`, `ProbeLocalURL`, `ProbeRemote` — проверка адреса доски.
- `~/.task-board-desktop/window.json` — последний адрес окна, отдельно от консольного `~/.task-board/config.json`.
- Версия 0.4.7.

### Changed
- Оконный бинарник `task-board.exe` запускается в окне по умолчанию; консольный
  сервер теперь в `task-board-cli.exe`.
- Экран выбора адреса: локальная доска или удалённый адрес (включая другой ПК).
- Версия 0.5.0. Поведение запуска по умолчанию изменилось.
- `server.Serve` разделён на `New`, `Start`, `Wait`, `Shutdown`. Окно может
  запустить сервер и узнать адрес перед открытием.
- `scripts/build-release.ps1` собирает `task-board.exe` (окно) и
  `task-board-cli.exe` (консоль) в `release/vX.Y.Z/` и `release/latest/`.
- `start-server.bat` и `restart-server.bat` запускают
  `task-board-cli.exe`.
- Удалён флаг `--headless`: он не имел эффекта ни в оконном, ни в консольном
  бинарнике.
- Версия 0.5.3.

### Changed
- README: сборка двух бинарников, режимы окна и консоли, требование WebView2.
- AGENTS.md: команды для `task-board.exe` и `task-board-cli.exe`, запуск по умолчанию — окно.
- docs/architecture.md: пакет `internal/desktop`, жизненный цикл окна, правило владения сервером.
- Версия 0.5.2.
- `/api/state` возвращает `"app": "task-board"` — окно отличает свою доску от
  чужого процесса на порту.
- `SetLogFile` пишет ошибки в `~/.task-board/task-board.log` (окно не имеет
  консоли). Ротация при 1 MiB.
- `SetRestartArgs` и `restartArgs` сохраняют аргументы перезапуска и удаляют
  устаревший `--connect`.
- Версия 0.4.6.
- Removed stats counters (Total, Backlog, In Progress, Done, Stash) from header
- Neutralized harness-specific coupling in agent instructions (detool pass)
- Renamed instruction directory from .opencode/ to docs/ for portability
- Fixed data directory path in AGENTS.md to match config default `~/agent-task-board`

### Fixed
- Restart server button no longer fails when the server runs with the `--port` flag. The port field is now locked for `--port` the same way it is for `PORT`, and the restart probe checks the port the server actually returns to.
- Подсказка порта в настройках показывает оба ограничения сразу, когда заданы и `PORT`, и `--port`. Правило затемнения перетаскиваемой вкладки вернулось в рабочий CSS. Мёртвые дубли фронтенда в `web/` удалены.
- Сборка с тегом `desktop` работает вне Windows: для не-Windows добавлен стаб `MessageBox`, CI собирает этот тег на Linux.
- Удалён мёртвый код: `Store.Port`, `IsNotExist`, поле `headless`, метод `Window.Close`, недостижимые `return` после `os.Exit`.
- Документы приведены к коду: README (ссылка, версия, `--headless`, счётчик проверок, устаревший блок про e2e-flakiness после прогона 136/136), `docs/testing.md`, `docs/build-release.md` (оба бинарника, `-tags desktop`), `docs/configuration.md` (`--dir`, `TB_RESTART_WAIT`), `docs/go.md` (context).
- e2e.py flaky click checks (click cycles, sort button, double-click): clicks now wait for the TODO file to reflect the change and retry when the frontend's mutation blocker swallows a click, so the `scripts/test.ps1` gate no longer drops a flaky suite.
- Renamed `agent-instructions/` to `docs/` and updated all references in AGENTS.md and CHANGELOG.md.
- POST /api/config no longer writes the port to config.json when the port is locked by `PORT` env or `--port` flag; the locked port comes from env/flag, not from the saved config.
- Settings port hint now shows both the `PORT` env and `--port` flag messages when both are set, instead of only the env hint.
- Skill test: `SKIP_SKILL_DRIFT_CHECK=1` skips the installed skill drift check (for MCP users).
- Removed `/skill/` from `.gitignore` so `skill/task-board/` (SKILL.md + scripts/board.py) is tracked in the repository.
- Оконное приложение больше не хранит настройки в папке консольного сервера: `~/.task-board-desktop/window.json` (последний адрес) отдельно от `~/.task-board/config.json`.

[Unreleased]: https://github.com/Rocaccel/agent-task-board-go/compare/v0.6.0...HEAD
[0.6.0]: https://github.com/Rocaccel/agent-task-board-go/releases/tag/v0.6.0