# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/2.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Скоростные проверки доски: замер времени ответов API, лог в `test/speed.log`, сравнение с предыдущим прогоном.
- Если папка проекта удалена с диска, пустая страница с ошибкой предлагает либо создать проект заново, либо закрыть вкладку (`app.js`, `todo.css`).
- Кнопка настроек у индикатора SSE-соединения в заголовке: по клику открывается модальное окно настроек доски, закрывается по Esc или клику по оверлею (`index.html`, `app.js`, `todo.css`).
- Кнопка настроек перенесена в крайнее правое положение в шапке (после индикатора связи SSE) (`index.html`).

### Changed

- Скилл `task-board`: описаны MCP-инструменты доски, включая `board_list` — тексты задач теперь берутся через него.
- Каноническая секция `## Blocked` переименована в `## STASH` (сервер, парсер lib.js, рендеринг app.js и скилл board.py переведены на новое имя).
- Новая задача добавляется в начало колонки, а не в конец (сервер lib.js, UI app.js, скилл board.py).

[Unreleased]: https://github.com/Rocaccel/agent-task-board/compare/v0.8.0...HEAD
