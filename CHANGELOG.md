# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/2.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.2] - 2026-12-02

### Added

- `MAX_SSE_CLIENTS` из окружения задаёт предел живых SSE-подключений.

### Fixed

- Перезапуск повторяет исходные аргументы процесса: сервер возвращается на
  порт из `config.json`, если порт не задан флагом или переменной.
- `POST /api/config` требует целый `port`: строка, дробь и `true` отклоняются.
- `isLoopbackIP` распознаёт `::1` без порта, поэтому настройки доступны
  локальному браузеру, который пришёл по IPv6.

### Changed

- Все оригинальные наборы тестов адаптированы к Go-бинарнику: `api` 69/69,
  `lan` 18/18, `port` 22/22, `e2e` 137/137, `reconnect` 4/4, `sse` 2/2,
  `speed` 25/25, `skill` 64/65.

## [0.1.1] - 2026-12-02

### Fixed

- `POST /api/config` больше не меняет папку проектов и порт до перезапуска:
  как в оригинале, они остаются стартовыми константами, поэтому перезапуск
  поднимает сервер на прежнем порту.
- `GET /api/config` больше не отдаёт `sessionSecret`: оригинал его не отдаёт.

## [0.1.0] - 2026-12-02

### Added

- Каркас Go-проекта: модуль, каталоги, встроенная статика, лицензия.
- План порта с оригинальной Node.js-версии 0.29.1 (`PLAN.md`).
