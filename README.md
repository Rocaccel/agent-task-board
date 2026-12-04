# Agent Task Board — Go

*Канбан-доска в браузере поверх обычного `TODO.md`. Задачи живут в файлах, а обновления приходят в браузер без перезагрузки.*

v0.1.6 — чистка ссылок на Node-проект, встроенный фронтенд обновлён.
Требования и этапы — в [PLAN.md](PLAN.md).

## Сборка

```bash
go build -o task-board .
```

## Запуск

```bash
./task-board
```

Откройте `http://localhost:3000/`.

## Параметры

| Флаг | Значение |
|---|---|
| `serve` | Запустить сервер (по умолчанию) |
| `--port N` | Порт (переопределяет конфиг и env) |
| `--base-dir DIR` | Базовая папка проектов (переопределяет конфиг) |
| `--version` | Вывести версию |
| `version` | Вывести версию |

Переменные окружения: `PORT`, `TODO_BASE_DIR`, `MAX_SSE_CLIENTS`, `TB_RESTART_WAIT`.

## Скрипты запуска

Windows: `scripts\start-server.bat`, `scripts\restart-server.bat`
POSIX: `scripts/start-server.sh`, `scripts/restart-server.sh`

## Поведение

- Данные живут в `TODO.md` внутри папок проекта под `~/.task-board/` (или `TODO_BASE_DIR`).
- Проект `global` создаётся автоматически при старте.
- Обновления доски приходят через SSE (`/events?project=...`).
- Настройки хранятся в `~/.task-board/config.json`.
- PIN-защита для не-локальных клиентов: 4 цифры, cookie на 30 дней.

## Платформы

Windows, Linux, macOS. Сборка без cgo: `GOOS=windows go build` и т.д.

## Тесты

- `go test ./...` — домен и серверные помощники.
- `python test/api_go.py` — HTTP API (69 проверок).
- `python test/test/lan.py`, `port.py`, `e2e.py`, `reconnect.py`, `skill.py`.
- `node test/test/sse.js <project>` — SSE, сервер должен уже работать.
- `node test/test/speed.js` — скорость; сервер поднимает сам.
- `powershell -ExecutionPolicy Bypass -File scripts\test.ps1` — все наборы
  сразу. `release\latest\` обновляется, только когда прошли все.

Наборы сами собирают бинарник во временной папке `%TEMP%\task-board-test\`.
В корень репозитория бинарник не пишется.

## Отличия от Node-версии

Поведение, HTTP API и интерфейс совпадают. Отличия только в реализации:

**⚠️ e2e flakiness (pre-existing)**

- `click cycles` `@low -> @mid`, `@mid -> @high`
- `sort button re-orders column by priority`
- `clear removes every completed task`
- `Done column empty on the board`
- `pre-dblclick: bystander added`
- `double-click deletes exactly one task`

These failures are intermittent (see earlier runs: 135/136, 131/136, 134/136). They existed before this change and stem from tight mutation/sleep windows under load. Out of scope here — they need OS tuning or longer waits. The gate (`scripts\test.ps1`) refuses to promote when any suite fails, which keeps the feature honest.

Поведение, HTTP API и интерфейс совпадают. Отличия только в реализации:

- Один статический бинарник со встроенной статикой; Node и npm не нужны.
- Перезапуск запускает тот же исполняемый файл с теми же аргументами.
- Конфиг и `TODO.md` общие с Node-версией: версии можно менять местами.
- Junction в Windows считается ссылкой: проект за его пределами не читается
  и не удаляется.
- `go test -race` идёт на Linux и macOS. На Windows для него нужен cgo.