# Конфигурация

Файл настроек: `%USERPROFILE%\.task-board\config.json`.
Каталог задаётся переменной `TASK_BOARD_CONFIG_DIR`.

Пример — `config.example.json` в корне репозитория:

```json
{
  "baseDir": "%USERPROFILE%\\agent-task-board",
  "lanAccess": false,
  "autoStart": false,
  "pin": "0000",
  "port": 3000
}
```

## Ключи

| Ключ | Что делает |
| --- | --- |
| `port` | Порт сервера, по умолчанию 3000 |
| `baseDir` | Каталог проектов с `TODO.md`, по умолчанию `~/agent-task-board` |
| `lanAccess` | Слушать все сетевые интерфейсы |
| `pin` | Четырёхзначный PIN для доступа по сети, `0000` — выключен |
| `autoStart` | Запуск сервера при входе в Windows |
| `sessionSecret` | Секрет сессий, генерируется сам |

Файл настроек не попадает в репозиторий.

## Приоритет

Порт: `--port` > `PORT` > `config.json` > `3000`.

Каталог проектов: `--dir` > `TODO_BASE_DIR` > `config.json` > `~/agent-task-board`.

Доступ по сети: `--lan` > `config.json`.

Флаги и переменные окружения запоминаются на запуск и перекрывают файл настроек.

## Флаги командной строки

```
node server.js --version
node server.js --port 3000
node server.js --dir D:\tasks
node server.js --lan
node server.js --log
node server.js --autoStart
```

| Флаг | Действие |
| --- | --- |
| `--version` | Печатает версию и выходит |
| `--port N` | Порт, фиксирует настройку |
| `--dir ПУТЬ` | Каталог проектов, фиксирует настройку |
| `--lan` | Слушать все интерфейсы |
| `--log` | Писать лог в файл |
| `--autoStart` | Запуск сервера при входе в Windows |

Неизвестный флаг — ошибка и выход с кодом 1.

## Переменные окружения

| Переменная | Действие |
| --- | --- |
| `PORT` | Порт сервера |
| `TODO_BASE_DIR` | Каталог проектов |
| `TASK_BOARD_CONFIG_DIR` | Каталог настроек и логов |
| `MAX_SSE_CLIENTS` | Лимит SSE-подключений, по умолчанию 64 |

## Изменение настроек в интерфейсе

**⚙ → Board settings** пишет `config.json`. Порт и каталог требуют **Restart server** в том же окне. PIN применяется сразу.

## Логи

Флаг `--log` пишет файлы в `%USERPROFILE%\.task-board\log\`.
Очистка: **⚙ → System → Clear log files**.
