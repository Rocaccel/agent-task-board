# Review of documentation vs current state — @rocaccel/agent-task-board

**Сохранено:** `docs/docs-review.md`
**Источник истины:** код репозитория (server.js, package.json, app.js, bin/cli.js, CHANGELOG.md, docs/*.md)

## Таблица 1 — Документацию, которую нужно исправить (doc fixes)

| № | Файл | Строка | Проблема | Правка | Приоритет |
|---|------|--------|---------|--------|-----------|
| 1 | README.md | ~13 | Версия не указана в заголовке; последняя версия 0.45.4 (CHANGELOG [0.45.4 - 2026-12-19], server.js `VERSION = '0.45.4'`, package.json `version: 0.45.4`) | Добавить строку `# @rocaccel/agent-task-board v0.45.4` в начало файла | P2 |
| 2 | AGENTS.md | — | Файла нет вообще; git-workflow.md требует его и папки `docs/agents/` | Создать `AGENTS.md` в корне проекта (проgressive disclosure) и создать папку `docs/agents/` с инструкциями | P1 |
| 3 | docs/configuration.md | — | Список флагов не включает `--autoStart`, хотя `server.js` и `bin/cli.js` его поддерживают | Добавить строку `--autoStart → Запуск сервера при входе в Windows` в таблицу флаги | P2 |
| 4 | docs/git-workflow.md | — | Утверждает, что инструкции агента находятся в `AGENTS.md` и `docs/agents/` — папки не существуют | Переписать ссылки на root `AGENTS.md` и создать `docs/agents/` | P1 |
| 5 | README.md | 71 | Ссылка на `start-server.vbs` без контекста (файл есть, но не обязателен) | — | P3 |
| 6 | app.js / README | 343, 614 | Кнопка "+" (id `empty-add`) убрана из секций In Progress и Done; теперь задачу нельзя добавлять, только в Backlog (`app.js`) | Убедиться, что документы говорят о том, что задачу можно только добавлять в Backlog | P2 |

## Таблица 2 — Код, который нужно править сначала (code fixes)

| № | Файл | Строка | Проблема | Правка | Приоритет |
|---|------|--------|---------|--------|-----------|
| 7 | server.js | 58 | `parseCliFlags` не распознаёт аргумент `--autoStart` (только `--version`, `--lan`, `--log`, `--port`, `--dir`) | Добавить обработку `if (arg === '--autoStart') { flags.autoStart = ... }` и передавать `autoStartDesired` в `autostart.js` | P1 |
| 8 | bin/cli.js | 20–30 | Аргументы не фильтруются перед запуском процесса сервера; неизвестные флаги вызывают `exit(1)` | В `clipe` выделить известные флаги и передать только их (или пропустить остальные) | P1 |
| 9 | README.md | 173 | Указан `node server.js [--port N] [--dir PATH] [--lan] [--log] [--version]` — совпадает с кодом, но отсутствует `--autoStart` | Добавить `--autoStart` в список примеров | P2 |
| 10 | app.js | 613, 617 | Кнопка "+" (id `empty-add`) убрана из секций In Progress и Done; задачу нельзя добавлять, только в Backlog | Убедиться, что документация упоминает, что задачу можно только добавлять в Backlog | P2 |
| 11 | scripts/ | — | В README упомянут скрипт `scripts/build-release.ps1` для сборки архива релиза; в репозитории нет | Создать или перенаправить на `generate-icon.py` / `test.ps1` | P3 |
| 12 | docs/git-workflow.md | — | Ссылка на `AGENTS.md` и `docs/agents/` (папки не существуют) | Переписать ссылки на root `AGENTS.md` и создать `docs/agents/` | P1 |

### Итого по приоритетам
- **P1** — 4 item: отсутствие `AGENTS.md`, ссылка `docs/agents/`, обработка `--autoStart` в `server.js`, обработка аргументов в `bin/cli.js`.
- **P2** — 4 item: версия в README, флаг `--autoStart` в `docs/configuration.md`, кнопка "+", ссылки на STASH/Blocked.
- **P3** — 1 item: отсутствующий скрипт `build-release.ps1`.
