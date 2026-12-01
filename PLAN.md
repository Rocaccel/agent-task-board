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

### M0. Каркас — 0.5 дня

- `git init`, `go.mod`, `.gitignore`, `LICENSE` (0BSD).
- Копия `web/*` байт-в-байт.
- Манифест SHA-256 в `test/fixtures/assets.sha256`.
- Копия `images/board.png`, `config.example.json`, `skill/task-board/`.
- В `SKILL.md` меняется только строка запуска на Go-бинарник.
  `board.py` не трогаем.
- Коммит `0.1.0`.

### M1. Домен `internal/todo` — 1 день

Порт всех функций `lib.js`:

- `Parse`, `TasksOf`, `TaskText`, `PlainTask`, `ExtractTags`;
- `FindSection`, `PrioRank`, `CyclePrio`, `SortSectionByPriority`;
- `AddSection`, `InsertLineFor`, `Serialize`;
- `RevOf`, `BuildBoard`, `ReadTodo`, `ReadBoard`;
- `WriteAtomic`, `Mutate`, `ApplyAction`;
- `StripSysTags`, проверка `@loop`.

Тесты: каждый пункт `unit.js` плюс 8 фикстур грамматики плюс golden-байты мутаций.
Приёмка: 55 проверок зелёные.

### M2. Конфиг — 0.5 дня

- Чтение и запись `~/.task-board/config.json`.
- `%USERPROFILE%` в `baseDir`.
- Приоритеты `PORT` и `TODO_BASE_DIR`.
- Поля `savedPort`, `portFromEnv`.
- `lanAccess === true`.
- PIN из 4 цифр, `0000` выключает защиту.
- `sessionSecret` 32 байта hex.

Тесты: приоритеты env, битый JSON, невалидный порт, PIN `0000`.

### M3. HTTP — 1–1.5 дня

- Роутер и все маршруты оригинала.
- Guard'ы: Host, Origin, `Content-Type`, тело 1 МБ, stall.
- Статика из `go:embed`.
- Проекты: unicode-имена, junction/symlink-защита, natural sort.
- Board, config, PIN-страница, `/api/state`, restart.
- Логи `kind: detail` и последние 20 ошибок.
- Точные тексты ошибок.
- JSON без HTML-экранирования.

Тесты: `httptest` для контракта, реальный сокет для 413/stall и Host.
Приёмка: `api.py`, `lan.py`.

### M4. SSE и watcher — 1 день

- Состояние на папку, мьютексы.
- Debounce ≤80 мс с потолком 250 мс.
- 5 повторов watcher.
- Освобождение после последнего клиента.
- Ping 25 с.
- Лимит `MAX_SSE_CLIENTS` (по умолчанию 64).

Приёмка: `sse`-тесты, `reconnect.py`, разделы e2e про watcher и cap.

### M5. Эксплуатация — 0.5 дня

- Рестарт по ОС.
- Скрипты запуска.
- README, CHANGELOG, CI.
- `config.example.json`.

Приёмка: `port.py`, кросс-компиляция, зелёная матрица CI.

### M6. Паритет — 1 день

Адаптируется только запуск тестов: `node server.js` → бинарник `task-board`.

Наборы:

- `api.py`;
- `lan.py`;
- `port.py`;
- `e2e.py`;
- `reconnect.py`;
- `skill.py`;
- `sse` (порт на Python или Go);
- `speed` (порт на Python или Go).

Дифференциальный прогон Node и Go на одном корпусе запросов:
статусы, JSON, байты `TODO.md`.

Скриншоты трёх состояний в 1440×900:
доска, пустое состояние, настройки. Совпадение SHA-256.

Новые тесты PIN:

- вход по LAN-IP;
- неверный PIN;
- блокировка после попыток;
- cookie;
- loopback без PIN.

### M7. Доводка

- `go vet`.
- `go test -race`.
- Тесты кириллицы, junction, битого файла.
- README-раздел «Отличия от Node-версии» (только упаковка).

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
