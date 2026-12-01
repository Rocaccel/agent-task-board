# Agent Task Board — Go

*Канбан-доска в браузере поверх обычного `TODO.md`. Задачи живут в файлах, а обновления приходят в браузер без перезагрузки.*

Go-порт [agent-task-board](https://github.com/Rocaccel/agent-task-board) 0.29.1.
Поведение, HTTP API и интерфейс совпадают с оригиналом.

**v0.1.0** — порт идёт. Требования и этапы — в [PLAN.md](PLAN.md).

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