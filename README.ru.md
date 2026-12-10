<div align="center">
    <img src="web/favicon.svg" width="88" alt="Логотип Agent Task Board"></img>

# Agent Task Board

Доска показывает задачи из обычного `TODO.md` в браузере. Задачи лежат в файлах. Доска получает обновления без перезагрузки страницы.
[![Go 1.24](https://img.shields.io/badge/Go-1.24-00ADD8?logo=go&logoColor=white)](https://go.dev)
[![License](https://img.shields.io/badge/license-0BSD-blue?style=flat-square)](LICENSE)

[English](README.md) • **Русский**

[Сборка](#сборка) • [Запуск](#запуск) • [Флаги](#флаги) • [Скрипты запуска](#скрипты-запуска) • [Поведение](#поведение) • [Платформы](#платформы) • [Тесты](#тесты)

![Доска Agent Task Board](images/board.png)

</div>
## Сборка

```powershell
# Консольный сервер (для скриптов запуска и планировщика)
go build -ldflags "-s -w" -o task-board-cli.exe .
```

Ручная сборка кладёт бинарник в корень репозитория.

Скрипт `scripts\build-release.ps1` собирает бинарник.
Скрипт кладёт файл в `release\vX.Y.Z/`.
Скрипт копирует файл в `release\latest/`.

## Запуск

```powershell
release\latest\task-board-cli.exe
```

Откройте `http://localhost:3000/` в браузере.

## Флаги

| Флаг | Значение |
|---|---|
| `--port N` | Порт (переопределяет конфиг и env) |
| `--dir DIR` | Базовая папка проектов (переопределяет конфиг) |
| `--lan` | Разрешить доступ из локальной сети |
| `--consoleless` | Скрыть консольное окно и подавить открытие браузера (для планировщика и скриптов) |
| `--version` | Вывести версию |

Сервер читает переменные окружения: `PORT`, `TODO_BASE_DIR`, `MAX_SSE_CLIENTS`, `TB_RESTART_WAIT`.

## Скрипты запуска

Windows: `scripts\start-server.bat`, `scripts\restart-server.bat`

POSIX: `scripts/start-server.sh`, `scripts/restart-server.sh`

## Поведение

- Сервер держит данные в `TODO.md` внутри папок проектов под `~/agent-task-board/` (или под `TODO_BASE_DIR`).
- При старте сервер сам создаёт проект `global`.
- Доска получает обновления по SSE из `/events?project=...`.
- Сервер хранит настройки в `~/.task-board/config.json`.
- Для нелокальных клиентов сервер требует PIN из 4 цифр.
- Сервер выдаёт cookie с PIN на 30 дней.

## Платформы

Программа работает на Windows, Linux и macOS.
Сборка работает без cgo: `GOOS=windows go build` и так далее.

## Тесты

- `go test ./...` проверяет домен и серверные помощники.
- `python test/api_go.py` проверяет HTTP API (70 проверок).
- `python test/test/lan.py`, `port.py`, `e2e.py`, `reconnect.py`, `skill.py` проверяют свои сценарии.
- `node test/test/sse.js <project>` проверяет SSE. Сервер должен уже работать.
- `node test/test/speed.js` проверяет скорость. Скрипт сам поднимает сервер.
- `powershell -ExecutionPolicy Bypass -File scripts\test.ps1` запускает все наборы сразу.
- `scripts\test.ps1` обновляет `release\latest\` только после успешной проверки всех наборов.

Каждый набор сам собирает бинарник во временной папке `%TEMP%\task-board-test\`.  
Наборы не пишут бинарник в корень репозитория.
