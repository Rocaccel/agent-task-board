# Agent Task Board — Go

*Канбан-доска в браузере поверх обычного `TODO.md`. Задачи живут в файлах, а обновления приходят в браузер без перезагрузки.*

Go-порт [agent-task-board](https://github.com/Rocaccel/agent-task-board) 0.29.1.
Поведение, HTTP API и интерфейс совпадают с оригиналом.

**v0.1.0**

Статус: идёт порт. Требования и этапы — в [PLAN.md](PLAN.md).

## Сборка

```bash
go build -o task-board .
```

## Запуск

```bash
./task-board
```

Откройте `http://localhost:3000/`.
