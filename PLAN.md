# План: порт Agent Task Board на Go

Цель: переписать серверную логику `agent-task-board` (Node.js, v0.29.1) на Go так,
чтобы поведение, API, формат файлов и интерфейс были неотличимы от оригинала.
Проект должен запускаться на Windows, Linux и macOS.

Эталон: `C:\Users\ser\Desktop\GitHub\agent-task-board`, ветка `main`,
коммит `fc4f54c`, версия `0.29.1`.

## Решения

- Go: вся серверная логика. Фронтенд копируется байт-в-байт.
- Скилл `skill/task-board/scripts/board.py` и `test/skill.py` остаются как в оригинале.
- Статика встраивается в бинарник через `go:embed`.
- Watcher: `github.com/fsnotify/fsnotify`.
- Приёмка: Go-тесты плюс адаптированные оригинальные наборы.
- Стартовая версия: `0.1.0`.
- Платформы: Windows, Linux, macOS.

## Структура проекта

```text
agent-task-board-go/
  go.mod / go.sum
  main.go                        // serve по умолчанию + версия/флаги
  internal/todo/                 // порт lib.js
  internal/config/               // config.json, env, порт, PIN-секрет
  internal/server/               // роутер, guards, static, projects, board, config, pin
  internal/server/sse.go         // состояния папок, broadcast, лимит
  internal/server/watch.go       // fsnotify + debounce + retry
  internal/server/body.go        // 1 МБ, 413, stall
  internal/server/restart_windows.go
  internal/server/restart_unix.go
  web/index.html, app.js, todo.css, favicon.svg   // байт-в-байт, go:embed
  images/board.png
  test/                          // адаптированные оригинальные наборы
  skill/task-board/              // board.py без изменений
  scripts/                       // start/restart для Windows и POSIX
  .github/workflows/ci.yml       // матрица Windows/Linux/macOS
  README.md, CHANGELOG.md, LICENSE, config.example.json, .gitignore
```

Модуль: `github.com/Rocaccel/agent-task-board-go`.
Go: 1.24+.
Зависимость: `fsnotify v1.10.1`.
Сборка без cgo.

## Что должно совпасть

| Область | Правило | Проверка |
|---|---|---|
| Формат `TODO.md` | заголовки, чекбоксы, дубли, CRLF, теги, `@loop` | `grammar.json`, порт `unit.js` |
| Запись | temp + rename, retry 30×10 мс, повторное чтение | golden-тесты байтов |
| API | пути, коды, тексты ошибок, поля JSON, `rev` = SHA-1 | `api.py` |
| Guard'ы | Host, Origin, `Content-Type`, 1 МБ, stall, PIN | `api.py`, `lan.py`, `pin.py` |
| SSE | начальный board, push, ping 25 с, лимит, watcher | `sse`-тесты, `e2e.py` |
| Настройки | тот же `~/.task-board/config.json`, приоритет env | `api.py`, `lan.py`, `port.py` |
| Рестарт | detached-копия, ожидание порта, новый `bootId` | `port.py` |
| UI | разметка, стили, JS без правок | `e2e.py`, скриншоты |
| Скилл | тот же формат файла | `skill.py` |

## Кроссплатформенность

- Дом: `os.UserHomeDir()` → `USERPROFILE` на Windows, `HOME` на Unix.
- Пути: `filepath`, нативные разделители. В JSON `folder` тоже нативный путь.
- `os.EOL` при создании файла из пустой папки: CRLF на Windows, LF на Unix.
  Это поведение оригинала.
- Атомарный rename: retry на `EPERM`/`EACCES`/sharing violation.
- Junction/symlink: `Lstat` + realpath-проверка.
  На Windows дополнительно атрибут reparse point.
- Watcher: fsnotify поверх inotify/FSEvents/ReadDirectoryChangesW.
  Фильтр только `TODO.md`.
- Рестарт: `CREATE_NEW_PROCESS_GROUP` на Windows, `Setsid` на Unix.
  Ожидание `EADDRINUSE` 15 с.
- LAN: `net.Interfaces`, IPv4 non-internal. Проверка Host и Origin одинаковая.
- Скрипты: `.vbs`/`.bat` только для Windows.
  Добавляются `scripts/start-server.sh` и `scripts/restart-server.sh`.
- Сборка без cgo: `GOOS=linux/darwin/windows go build` должен проходить.
- CI: матрица Windows, Ubuntu, macOS.
  Браузерные тесты только на Ubuntu с Chromium.

## Этапы

### M0. Каркас — выполнено
- `git init`, `go.mod`, `.gitignore`, `LICENSE` (0BSD).
- Копия `web/*` байт-в-байт во внутреннюю статику (`go:embed`).
- Копия `images/board.png`, `config.example.json`, `skill/task-board/`.
- В `SKILL.md` строка запуска заменена на `task-board`.
- `board.py` не трогали.
- Коммит `0.1.0` в ветку `main`.

### M1. Домен `internal/todo` — выполнено
Порт всех функций `lib.js`:
- `Parse`, `TasksOf`, `TaskText`, `PlainTask`, `ExtractTags`;
- `FindSection`, `PrioRank`, `CyclePrio`, `SortSectionByPriority`;
- `AddSection`, `InsertLineFor`, `Serialize`;
- `RevOf`, `BuildBoard`, `ReadTodo`, `ReadBoard`;
- `WriteAtomic`, `Mutate`, `ApplyAction`;
- `StripSysTags`, проверка `@loop` без lookahead.
Тесты: порт `unit.js` + 8 фикстур грамматики. Все зелёные.

### M2. Конфиг — выполнено
- Чтение/запись `~/.task-board/config.json`.
- `%USERPROFILE%` в `baseDir`.
- Приоритеты `PORT` и `TODO_BASE_DIR`.
- Поля `savedPort`, `portFromEnv`.
- `lanAccess === true`.
- PIN из 4 цифр, `0000` выключает защиту.
- `sessionSecret` 32 байта hex.

### M3. HTTP — выполнено
- Роутер и все маршруты оригинала.
- Guard'ы: Host, Origin, `Content-Type`, тело 1 МБ (413), stall (10 с).
- Статика из `go:embed`.
- Проекты: unicode-имена, junction/symlink-защита, natural sort.
- Board, config, PIN-страница, `/api/state`, restart.
- Логи `kind: detail` и последние 20 ошибок.
- Точные тексты ошибок.
- JSON без HTML-экранирования.

### M4. SSE и watcher — выполнено
- Состояние на папку, мьютексы.
- fsnotify с debounce ≤80 мс, потолок 250 мс.
- 5 повторов watcher при сбое.
- Освобождение watcher после последнего клиента.
- Ping 25 с.
- Лимит `MAX_SSE_CLIENTS` (по умолчанию 64).
- Push после мутации с Flush.
- Проверено вручную: SSE отдаёт начальный board и push после добавления задачи.

### M5. Эксплуатация — выполнено
- Рестарт по ОС (CREATE_NEW_PROCESS_GROUP на Windows, Setsid на Unix).
- Скрипты запуска: `scripts/start-server.bat`, `restart-server.bat`, `start-server.sh`, `restart-server.sh`.
- `main.go`: подкоманда `serve` с флагами `-port`, `-base-dir`, `--version`.
- README, CHANGELOG, CI (матрица Windows/Linux/macOS).
- `config.example.json`.

### M6. Паритет — выполнено
Все оригинальные наборы адаптированы к запуску против `task-board.exe`
и проходят:

| Набор | Результат |
|---|---|
| `test/api_go.py` (порт `api.py`) | 69/69 |
| `test/test/lan.py` | 18/18 |
| `test/test/port.py` | 22/22 |
| `test/test/e2e.py` | 137/137 |
| `test/test/reconnect.py` | 4/4 |
| `test/test/skill.py` | 64/65 (см. ниже) |
| `test/test/sse.js` | 2/2 |
| `test/test/speed.js` | 25/25 |

Единственная неудача `skill.py` — проверка «installed skill copy matches the
repo»: на этой машине установлена копия скилла от Node-версии, её `SKILL.md`
упоминает `node server.js`. Это состояние установки, а не порт: после
установки скилла из Go-репозитория проверка станет зелёной.

Исправлено в ходе M6:
- перезапуск повторяет исходный argv, а не подставляет текущие порт и папку;
- `POST /api/config` не меняет стартовые порт и папку до перезапуска;
- строгая проверка `port` (целое число, не строка и не bool);
- `isLoopbackIP` понимает `::1` без порта;
- `MAX_SSE_CLIENTS` из окружения;
- stall-таймер чтения тела, `restartRequired`, `remoteAddr`, `ensureGlobalProject`.

### M7. Доводка — выполнено
- `go vet ./...` — чисто.
- `go test ./...` — зелёный; добавлены тесты битого UTF-8, кириллицы,
  junction и списка проектов.
- `go test -race` — в CI на Linux: на Windows нужен cgo, локально его нет.
- README: разделы «Тесты» и «Отличия от Node-версии».

### M8. Паритет по свежему обзору — выполнено
- PIN-шлюз перед всеми маршрутами: страница PIN, favicon, 401 для `/api/*`
  и `/events`, текстовый 401 для остального.
- Смена PIN применяется сразу; `sessionSecret` создаётся при старте и
  сохраняется при сохранении настроек.
- SSE-клиенты под мьютексом: гонка карты не роняет процесс; лимит
  подключений атомарный; запись в один поток сериализована.
- Тело запроса: копии кусков (тело >32 КиБ), предел 1 000 000 байт.
- Host требует точный порт; пустой `Origin` отклоняется.
- Список проектов: сортировка без учёта регистра, стабильная; код errno.
- `/api/state`: порядок появления, без поля `at`.
- `ensureGlobalProject` создаёт только папку.
- Debounce watcher: `max(0, min(80, 250 - elapsed))`.
- `MAX_SSE_CLIENTS` как `Number(env) || 64`.
- Прочее: `%USERPROFILE%` без учёта регистра, защита `global` на всех ОС,
  проверка записи в `baseDir`, JSON без перевода строки, сброс ответа
  перед рестартом, `null`-тело → 500.

## Порт JS-квирков

1. Lookahead в `@loop` и приоритетах → ручные предикаты.
2. `requireInt` приводит `"2"` и `true`, порт — нет. Повторяем.
3. `rev` отсутствует и `rev: null` — разные случаи.
4. `SetEscapeHTML(false)` для JSON.
5. `localeCompare(numeric, base)` → детерминированный natural sort.
6. Порядок: Host → PIN → маршрут → Origin/Content-Type.
7. SSE: заголовки, затем `: connected`, затем board.
8. 413: ответ сразу, закрытие через 10 с, запись `stall`.
9. `os.Rename` на Windows под блокировкой → retry.
10. Drive root неWatch'ится.
11. Фронтенд `web/app.js` больше не байт-в-байт: кнопка обзора папки вызывает `GET /api/pick-folder` (нативный диалог сервера), так как браузерный `webkitdirectory` не отдаёт абсолютный путь.

## Критерий готовности

- `go test ./...` зелёный на трёх ОС.
- Все оригинальные наборы зелёные.
- Байты `TODO.md` совпадают с Node на корпусе мутаций.
- Скриншоты доски совпадают.
- `config.json`, `TODO.md`, HTTP API и UI неотличимы от 0.29.1.

## Правила работы

- Коммит после каждого зелёного этапа.
- Версия по `semantic-versioning`.
- CHANGELOG по `recording-changes`.
- Push — только по явной команде пользователя.
