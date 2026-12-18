# Node.js

## Требования

Node.js 18 или новше. Других зависимостей нет: `package.json` отсутствует, `npm install` не нужен.

```bash
node --version    # v18.0.0 или выше
```

Модули — CommonJS (`require`), не ESM.

## Запуск

```bash
node server.js
```

Сервер печатает адрес в консоль и открывает доску на `http://localhost:3000`.

```bash
node server.js --version    # напечатать версию
node server.js --port 8080  # свой порт
node server.js --log        # писать лог в файл
```

Полный список флагов — в [configuration.md](configuration.md).

## Из чего состоит окружение

- `lib.js` — разбор и правка `TODO.md`, работает и в тестах.
- `server.js` — точка входа, только стандартная библиотека Node: `http`, `crypto`, `fs`, `os`, `path`, `child_process`.
- `app.js` — клиент, подключается напрямую из `index.html`, без сборщика и без импортов.
- `autostart.js`, `picker.js`, `shortcut.js` — вызовы системных утилит Windows.

## Ограничения

- Windows — основная платформа: автозапуск, диалог выбора папки и ярлык написаны под неё.
- Остальные системы поднимают сервер и интерфейс, но эти три возможности молчат.
- Перезапуск сервера из интерфейса работает через `node server.js` в дочернем процессе.

## Скрипт тестов

```powershell
powershell -File scripts/test.ps1
```

Python 3 нужен для HTTP- и e2e-наборов, Node — для `unit.js`, `speed.js`, `sse.js`.
Подробности — в [testing.md](testing.md).
