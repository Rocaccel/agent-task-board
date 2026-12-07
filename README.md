# Agent Task Board — Go

Доска показывает задачи из обычного `TODO.md` в браузере.
Задачи лежат в файлах.
Доска получает обновления без перезагрузки страницы.

![Доска Agent Task Board](images/board.png)

## Сборка

В репозитории лежит одно исходное дерево.
Сборка на Windows даёт два бинарника.

```powershell
# Оконное приложение (WebView2, без консольного окна)
go build -tags desktop -ldflags "-H=windowsgui -s -w" -o task-board.exe .

# Консольный сервер (для скриптов запуска и планировщика)
go build -ldflags "-s -w" -o task-board-cli.exe .
```

Ручная сборка кладёт бинарники в корень репозитория.

Скрипт `scripts\build-release.ps1` собирает оба бинарника.
Скрипт кладёт файлы в `release\vX.Y.Z/`.
Скрипт копирует файлы в `release\latest/`.

## Запуск

### Окно по умолчанию

```powershell
release\latest\task-board.exe
```

Открывается окно с выбором адреса.
Пользователь выбирает локальную доску или удалённый адрес.
Удалённый адрес может находиться на другом ПК.
Локальный сервер стартует сам, если сервер ещё не работает.
Закрытие окна останавливает сервер, который запустило окно.

### Консоль

```powershell
release\latest\task-board-cli.exe
```

Откройте `http://localhost:3000/` в браузере.

## Режимы

| Режим | Бинарник | Что делает |
|---|---|---|
| Окно | `task-board.exe` | Окно WebView2 с выбором адреса, доска внутри |
| Консоль | `task-board-cli.exe` | HTTP-сервер без окна, для планировщика |

| Флаг | Значение |
|---|---|
| `--port N` | Порт (переопределяет конфиг и env) |
| `--dir DIR` | Базовая папка проектов (переопределяет конфиг) |
| `--connect URL` | Открыть окно сразу на адресе, без экрана выбора |
| `--version` | Вывести версию |

Оконный бинарник `task-board.exe` не принимает флаги сервера.  
Используйте `task-board-cli.exe`.

Сервер читает переменные окружения: `PORT`, `TODO_BASE_DIR`, `MAX_SSE_CLIENTS`, `TB_RESTART_WAIT`.

## Требования к окну

Для окна нужен [WebView2](https://developer.microsoft.com/en-us/microsoft-edge/webview2/) (Edge).
На Windows 10/11 WebView2 обычно уже установлен.
Если WebView2 отсутствует, приложение покажет сообщение с просьбой установить его.

На Linux и macOS работает пока только консольный сервер.
Позже окно появится и на этих платформах.

## Скрипты запуска

Windows: `scripts\start-server.bat`, `scripts\restart-server.bat`

POSIX: `scripts/start-server.sh`, `scripts/restart-server.sh`

## Поведение

- Сервер держит данные в `TODO.md` внутри папок проектов под `~/.task-board/` (или под `TODO_BASE_DIR`).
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
