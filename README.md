# Agent Task Board — Go

*Канбан-доска в браузере поверх обычного `TODO.md`. Задачи живут в файлах, а обновления приходят в браузер без перезагрузки.*

v0.1.6 — чистка ссылок на Node-проект, встроенный фронтенд обновлён.
Требования и этапы — в [PLAN.md](PLAN.md).

## Сборка

Один исходный дерево, два бинарника (Windows):

```powershell
# Оконное приложение (WebView2, без консольного окна)
go build -tags desktop -ldflags "-H=windowsgui -s -w" -o task-board.exe .

# Консольный сервер (для скриптов запуска и планировщика)
go build -ldflags "-s -w" -o task-board-cli.exe .
```

Сборка через `scripts\build-release.ps1` кладёт оба файла в
`release\vX.Y.Z/` и копирует в `release\latest/`.

## Запуск

### Окно (по умолчанию)

```powershell
release\latest\task-board.exe
```

Открывается окно с выбором адреса: локальная доска или удалённый адрес (в
том числе на другом ПК). Локальный сервер запускается автоматически, если
ещё не работает. Закрытие окна останавливает сервер, который само окно
запустило.

### Консоль (сервер, как раньше)

```powershell
release\latest\task-board-cli.exe serve --headless
```

Откройте `http://localhost:3000/`.

## Режимы

| Режим | Бинарник | Что делает |
|---|---|---|
| Окно | `task-board.exe` | Окно WebView2 с выбором адреса, доска внутри |
| Консоль | `task-board-cli.exe` | HTTP-сервер без окна, для планировщика |

| Флаг | Значение |
|---|---|
| `serve` | Запустить сервер (по умолчанию) |
| `--port N` | Порт (переопределяет конфиг и env) |
| `--dir DIR` | Базовая папка проектов (переопределяет конфиг) |
| `--lan` | Доступ из локальной сети |
| `--headless` | Только для `task-board-cli.exe` |
| `--connect URL` | Открыть окно сразу на адресе, без экрана выбора |
| `--version` | Вывести версию |
| `version` | Вывести версию |

`--headless` в оконном бинарнике выдаёт сообщение: используйте
`task-board-cli.exe`.

Переменные окружения: `PORT`, `TODO_BASE_DIR`, `MAX_SSE_CLIENTS`, `TB_RESTART_WAIT`.

## Требования к окну

Окно использует [WebView2](https://developer.microsoft.com/en-us/microsoft-edge/webview2/)
(Edge). На Windows 10/11 он обычно уже установлен. Если нет — при запуске
покажется сообщение с просьбой установить его.

Linux и macOS пока запускают только консольный сервер; окно для этих
платформ добавляется позже.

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