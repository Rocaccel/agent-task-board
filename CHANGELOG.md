# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/2.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.53.1] - 2026-12-30

### Added

- Флаг `--pin NNNN` задаёт PIN на этот запуск, не записывая его в `config.json`; `0000` выключает PIN. Невалидное значение — ошибка и выход с кодом 1. Поддерживаются оба синтаксиса: `--pin 1234` и `--pin=1234`.

## [0.53.0] - 2026-12-30

### Changed

- Теги на карточке показываются в порядке разделов Prio, Need, Type независимо от их порядка в тексте задачи: неизвестные теги идут последними, порядок внутри группы сохраняется.

## [0.52.0] - 2026-12-29

### Changed

- Маркер тегов изменён с `@` на `#`: приоритеты `#high`/`#mid`/`#low`, повтор `#loop`, теги чипов в окне задачи. Совместимость со старым форматом не сохранена — `@`-теги в существующих `TODO.md` перестают распознаваться. Маркер заменён в `lib.js`, `app.js`, `index.html`, `todo.css`, скилле `task-board`, README и тестах; из `lib.js` и `app.js` удалены legacy-обработки `@medium` и служебных тегов `@created`/`@edited`.

## [0.51.3] - 2026-12-27

### Changed

- Диалог Add task и Edit task теперь центрируется по странице точно: панель тегов выведена из потока и позиционируется абсолютно слева от диалога с зазором 15 px, центрируясь по его вертикали. Раньше по центру оказывалась вся пара «панель + диалог», и диалог был смещён вправо. На экранах уже 760 px панель возвращается в поток над диалогом.

## [0.51.2] - 2026-12-27

### Changed

- Активный тег `@bug` подсвечивается жёлтым (`--medium`), а не общим синим: цвет выделен отдельным правилом поверх общей подсветки `data-tag`.

## [0.51.1] - 2026-12-27

### Fixed

- Чипы в панели тегов выровнены по левому краю под заголовками Prio / Need / Type: кнопки больше не центрируются внутри колонки и не уезжают от подписей.
- Теги из колонок Need и Type при выборе подсвечиваются цветом `--accent`, как `@loop`: раньше правило подсветки существовало только для приоритетов и `@loop`, и выбранный `@bug` или `@desired` оставался серым.

## [0.51.0] - 2026-12-27

### Added

- В окне задачи появились теги `@required`, `@desired`, `@idea`, `@bug`, `@feature`, `@refactor` и `@research`: клик по чипу добавляет тег в текст карточки или убирает его, как это уже работало для приоритетов и `@loop`.

### Changed

- Окна Add task и Edit task приведены к макету: панель тегов вынесена отдельным блоком слева от диалога с зазором 15 px, чипы разложены по колонкам Prio / Need / Type, `@loop` прижат к низу своей колонки, подсказка про приоритет убрана. Внутри диалога зазоры выровнены до 17 px, поле ввода стартует с 131 px, кнопки получили отступы по макету, а рамка поля при фокусе остаётся серой — синяя подсветка осталась только для перехода с клавиатуры.

## [0.50.0] - 2026-12-27

### Changed

- Пользователь из локальной сети (remote) получил полный доступ к настройкам сервера и не отличается от локального: сняты проверки loopback на `POST /api/config`, `POST /api/restart`, `POST /api/update`, `POST /api/desktop-shortcut` и `POST /api/logs/clear`, флаг `remote` удалён из ответа `GET /api/config` и из вкладок настроек (`server.js`, `app.js`, `test/unit.js`). PIN-авторизация для гостей LAN не изменилась.

## [0.49.3] - 2026-12-22

### Fixed

- Скилл `task-board` ввёл в заблуждение: команды давались без пути (из корня репо `scripts/board.py` не найти), запуск сервера сводился к порту 3000 и к CLI, который открывает `localhost:3000` без `?project=`, а коды выхода описывались неточно. Путь до `TODO.md`, приоритет корня задач и порядок запуска теперь описаны верно (`skill/task-board/SKILL.md`).

### Changed

- Скилл больше не говорит про коммиты: правило дублировало глобальные инструкции агента и ссылалось на скилл, которого нет в установке (`skill/task-board/SKILL.md`).
- Установленная копия скилла ищется в `~/.agents/skills/task-board`, откуда её читает агент. `test/skill.py` снова ловит дрейф копии (`test/skill.py`).

## [0.49.2] - 2026-12-22

### Fixed

- Кнопка «Update» не обновляла приложение и показывала «Please reinstall using your preferred installation method»: update-kit на Windows не распознавал npm-установку (его вызов `npm` не работает с `npm.cmd`), а команда по умолчанию уходила в npm-реестр, где пакета нет — он ставится с GitHub. Теперь установка определяется по пути пакета в `node_modules`, обновление ставится с GitHub-тега, после успеха сервер сам перезагружается, а страница дожидается перезагрузки и перезагружается сама (`update.js`, `server.js`, `app.js`).

## [0.49.1] - 2026-12-22

### Fixed

- Страница ввода PIN с другого устройства не принимала ни один код: общий CSP со строгим `script-src 'self'` блокировал её inline-скрипт, поэтому кнопка «Open board» лишь перезагружала страницу, а ошибка о неверном PIN не появлялась. Странице выдан собственный CSP с `sha256`-хешем её скрипта; остальные ответы несут исходный CSP.

## [0.49.0] - 2026-12-22

### Changed

- **Breaking:** секция канбана `Backlog` переименована в `Todo`: канонический порядок секций, шаблон нового TODO.md, значение `section` в API, команда `add --section`, строка статистики `board.py` и вся документация. Файлы TODO.md со старым заголовком `## Backlog` этот заголовок больше не считают канонической секцией — такие задачи уходят в отдельную колонку, пока заголовок не переименуют вручную.

## [0.48.1] - 2026-12-21

### Changed

- CI переведён на `actions/checkout@v5` и `actions/setup-node@v5`: GitHub предупреждал, что v4 работают на устаревшем Node.js 20 (`.github/workflows/ci.yml`, `.github/workflows/release.yml`).

## [0.48.0] - 2026-12-21

### Changed

- Наборы тестов `api`, `lan`, `port`, `reconnect` и `e2e` перенесены с Python на Node, чтобы весь стек проекта был один. Браузерные проверки берут `playwright-core` из devDependencies и открывают системный Edge: без него `port.js` и `reconnect.js` печатают `SKIP`, а `e2e.js` падает. Для запуска тестов теперь нужен `npm install`. `test/skill.py` остался на Python — он проверяет Python-скрипт `board.py`.

## [0.47.7] - 2026-12-21

### Fixed

- `POST /api/config` сохранял присланный порт, даже когда порт заблокирован флагом `--port` или переменной `PORT`: значение уходило в `config.json`, но не применялось. Теперь при блокировке порт из тела запроса игнорируется (`server.js`).
- `POST /api/config` принимал порт строкой или булевым значением: `Number("3016")` и `Number(true)` проходили валидацию, и в `config.json` записывались 3016 и 1. Теперь порт принимается только числом 1–65535 (`server.js`).
- `python test/api.py` падал на Linux: создание и удаление junction вызывали `cmd`, которого нет вне Windows. Теперь эти шаги выполняются только на Windows (`test/api.py`).

## [0.47.6] - 2026-12-20

### Fixed

- Кнопка "Save" в окне настроек не закрывала окно и не сохраняла настройки: `POST /api/config` падал с `ReferenceError: port is not defined`, так как порт из тела запроса не извлекался. Теперь порт читается из `body.port`, валидируется (1–65535), записывается в `config.json`, а при успехе клиент закрывает модалку (`server.js`). (`test/unit.js`). Запись добавлена 2026-12-21: релиз вышел без неё.

## [0.47.5] - 2026-12-20

### Fixed

- Смена пина не применялась без рестарта: `currentPin` пересчитывался только при старте сервера, после `POST /api/config` старый пин оставался в памяти. Теперь `currentPin` обновляется сразу после успешной записи в `config.json`, пин применяется сразу (`server.js`).

## [0.47.3] - 2026-12-20

### Fixed

- `POST /api/config` не сохранял настройки: `saveUserConfig` не вызывался, `pin`/`baseDir`/`lanAccess` не записывались в `config.json`, смена пина не работала. Теперь после валидации вызывается `saveUserConfig` с переданными полями (`server.js`).

## [0.47.4] - 2026-12-20

### Fixed

- Updated Node.js requirement from 18 (EOL) to 22 and Python from 3.x to 3.11 in CI and documentation.

## [0.47.2] - 2026-12-20

### Fixed

- Релиз публиковался без проверки: в workflow `.github/workflows/release.yml` не было шага с тестами. Добавлен шаг `Run tests` (`npm ci` + `npm test`) перед сборкой архива, релиз не соберётся при упавших тестах (`.github/workflows/release.yml`).

## [0.47.1] - 2026-12-20

### Fixed

- `POST /api/config` принимал несуществующую папку и файл вместо каталога проектов: теперь путь проверяется через `stat`, отсутствующий путь или не-папка дают 400 (`server.js`).

## [0.47.0] - 2026-12-20

### Removed

- Удалён эндпоинт `GET /api/pick-folder` и файл `picker.js`: кнопка 📁 в настройках убрана в `0.46.6`, вызывающего кода не осталось (`server.js`, `package.json`, `.npmignore`, `scripts/build-release.ps1`, `.github/workflows/release.yml`, `test/unit.js`, `test/api.py`, документация).

## [0.46.7] - 2026-12-20

### Fixed

- Секция `Version` в `AGENTS.md` больше не хранит номер версии: вместо устаревшего числа стоит ссылка на `package.json` и `CHANGELOG.md`, дрейф версии невозможен (`AGENTS.md`, `docs/agents/agents.md`).

## [0.46.6] - 2026-12-20

### Removed

- Из окна настроек убрана возможность задавать каталог проектов: вместо поля ввода и кнопки 📁 выводится текущий каталог только для чтения, менять его можно через `--dir`, `TODO_BASE_DIR` или `config.json` (`app.js`).

## [0.46.5] - 2026-12-20

### Fixed

- CI падал с `Cannot find module 'update-kit'`: в workflow не было шага установки зависимостей, локально тесты проходили из-за существующего `node_modules`. Добавлен `npm ci` перед тестами (`.github/workflows/ci.yml`).

## [0.46.4] - 2026-12-20

### Fixed

- В README убраны нерабочие инструкции: команда запуска после клонирования `node start` заменена на `npm start`, удалена заметка про `prepare`-скрипт, которого нет в `package.json`, упоминания удалённого `restart-server.bat` заменены на кнопку **Restart server** (`README.ru.md`, `README.md`).

## [0.46.3] - 2026-12-20

### Fixed

- Авторелиз падал на всех тегах с `cp: cannot stat 'autostart.js'` — файла нет в репозитории. Из шага сборки убран `autostart.js`, в архив добавлены `bin/`, `package.json` и `update.js`, чтобы распакованный архив запускался и ставился через `npm install -g .` (`.github/workflows/release.yml`).
- Не существующий `autostart.js` убран из `files` в `package.json` и из `.npmignore`.
- Проверка секции `CHANGELOG` перед публикацией экранирует точки в теге: раньше тег подставлялся в regex как есть и формально мог совпасть с чужой секцией (`.github/workflows/release.yml`).

### Removed

- `restart-server.bat` вызывал несуществующий `start-server.vbs` и не работал. Файл удалён.

## [0.46.2] - 2026-12-20

### Changed

- CI гоняет тесты только на `ubuntu-latest`: матрица из трёх ОС (`ubuntu`, `windows`, `macos`) убрана, набор тестов не менялся (`.github/workflows/ci.yml`).

## [0.46.1] - 2026-12-20

### Changed

- `README.ru.md` признан источником правды документации: правки вносятся в него, `README.md` синхронизируется из него (`AGENTS.md`).

## [0.46.0] - 2026-12-19

### Fixed

- Крестик для ручного закрытия липкой ошибки: левый клик по полю или по × скрывает уведомление (`index.html`, `todo.css`, `app.js`).

## [0.45.7] - 2026-12-19

### Fixed

- Кнопка «Restart server» при нажатии выдавала «ReferenceError: absDir is not defined» и перезапуск не срабатывал. В `POST /api/config` переменная `absDir` не была объявлена — вместо вычисленного `dir` использовалась несуществующая переменная, из-за чего сохранение настроек и перезапуск падали. Исправлено: `absDir` вычисляется из `dir` через `path.resolve(expandUser(...))` (`server.js`).

## [0.45.6] - 2026-12-19

### Fixed

- `update.js` now included in npm package files. Previously installing via `npm install github:Rocaccel/agent-task-board` failed with `Cannot find module './update'` because `update.js` was missing from the `files` array in `package.json`.

### Added

- `--no-browser` flag on `node bin/cli.js` starts the server without opening the board in the default browser (`bin/cli.js`, `README.md`).

## [0.45.4] - 2026-12-19

### Fixed

- The "Check for updates" button in About no longer fails with "Failed to fetch". The page CSP blocks browser calls to api.github.com, so the check now runs on the server through update-kit via `GET /api/update/check`, and the button shows the release link from that response.
- The update kit now gets an explicit GitHub release source. The old `source` key was ignored by update-kit, so it probed the npm package `agent-task-board`, which does not exist, and every check ended with "All version sources failed".

## [0.45.3] - 2026-12-19

### Fixed

- The "Update" button in About no longer always reports "Already up to date". The update result is now read from the `kind` field that update-kit actually returns, so a successful update, an up-to-date check and a failed check each show their own message.

## [0.45.2] - 2026-12-19

### Fixed

- Every notice now fades after 3 seconds, including successful ones like "Already up to date", which used to stay on screen forever. Sticky errors (failed load, server did not come back) still stay until the board recovers.

## [0.45.1] - 2026-12-19

### Fixed

- About settings section: the "Check for updates" block was inserted inside the Update button handler, which broke the JavaScript and left the board blank. The two buttons now have separate markup and status elements, and unit tests cover the layout and handler order.

## [0.45.0] - 2026-12-19

### Added

- Added "About" section in the Settings window with a link to the GitHub repository and a button to check for new server versions.

## [0.44.0] - 2026-12-19

### Added

- `.github/workflows/release.yml`: сборка zip-архива проекта и прикрепление его к релизу по тегу.

## [0.43.0] - 2026-12-19

### Added

- `license` и `compatibility` в frontmatter `skill/task-board/SKILL.md`; скилл проходит валидацию `agentskills validate`.

## [0.42.0] - 2026-12-19

### Added

- `.github/workflows/ci.yml`: сборка и headless-наборы (unit, api, lan, port) на Ubuntu, Windows и macOS.
- `.github/workflows/release.yml`: релиз по тегу `v*` с проверкой версии в `server.js` и секции в `CHANGELOG.md`.

## [0.41.0] - 2026-12-19

### Added

- `README.ru.md`: русская версия README, основной `README.md` переведён на английский.
- `docs/`: architecture, configuration, testing, git-workflow, node.

### Changed

- `README.md` на английском, счётчики тестов и версия в шапке приведены к текущим.

## [0.40.0] - 2026-12-18

### Added

- `scripts/test.ps1`: запускает все наборы подряд (unit, api, lan, port, reconnect, skill, e2e) и падает на первом сбое.

### Changed

- `test/skill.py`: сверка установленной копии скилла пропускается, если скилл не установлен, вместо падения.

## [0.39.0] - 2026-12-18

### Added

- Полоса проектов слева: положение сверху/слева выбирается в настройках доски, полоса сворачивается кнопкой `‹`, имя активного проекта остаётся на виду (`app.js`, `index.html`, `todo.css`).
- Ширина левой полосы перетаскиванием правого края, ограничена 160–480 px и запоминается (`app.js`).
- Карточку можно бросить на вкладку другого проекта: она добавляется в его первый раздел и удаляется из исходного (`app.js`).
- Вертикальный порядок вкладок в левой полосе (`app.js`).

## [0.38.0] - 2026-12-18

### Added

- Модальное окно задачи: добавление и правка в одном окне с полем-текстареа, чипами `@high`/`@mid`/`@low`/`@loop` и подсказкой (`index.html`, `app.js`, `todo.css`).
- Автовысота поля под текст, Shift+Enter для переноса, переходы Enter/Escape/Save (`app.js`).

### Changed

- Окно задачи вне `#board`: внешнее обновление ставится в очередь и применяется при закрытии, набранный текст не теряется (`app.js`).

### Removed

- Инлайн-форма добавления и `textarea.edit` в карточке (`app.js`, `todo.css`).

## [0.37.0] - 2026-12-18

### Added

- Поле поиска в шапке: подсветка совпадений `search-hit`, счётчик и кнопка очистки (`index.html`, `app.js`, `todo.css`).

### Removed

- Чипы `#stats` со счётчиками колонок: их заменило поле поиска (`index.html`, `app.js`, `todo.css`).

## [0.36.0] - 2026-12-18

### Added

- Поля `app` и `version` в ответе `GET /api/state` (`server.js`).
- Строка `Task Board v…` в футере окна настроек (`app.js`, `todo.css`).

### Changed

- Проверка каталога задач при сохранении настроек пишет пробный файл `.tb-write-test` вместо `access()` (`server.js`).

## [0.35.0] - 2026-12-18

### Added

- `GET /api/pick-folder`: системный диалог выбора папки, `{path}` в ответе, только с локальной машины, повторный вызов — `409` (`picker.js`, `server.js`).
- `POST /api/desktop-shortcut`: ярлык на рабочем столе с адресом доски, только с локальной машины (`shortcut.js`, `server.js`).
- Кнопка **Add to desktop** в настройках и вызов диалога по кнопке 📁 вместо `webkitdirectory` (`app.js`).

## [0.34.0] - 2026-12-18

## [0.33.0] - 2026-12-18

### Added

- Веб-манифест `manifest.webmanifest` и PNG-иконки 192/512 (`manifest.webmanifest`, `icon-192.png`, `icon-512.png`, `server.js`).
- Ссылка на манифест и `theme-color` в шапке страницы (`index.html`).
- Скрипт `scripts/generate-icon.py` перерисовывает иконки из `favicon.svg`.

## [0.32.0] - 2026-12-18

### Added

- Заголовки `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY` и `Content-Security-Policy` на всех ответах (`server.js`).
- `ETag` из sha256 для статики, `Cache-Control: private, must-revalidate` и ответ `304` при совпадении `If-None-Match` (`server.js`).

### Changed

- `rev` доски считается через sha256 вместо sha1 (`lib.js`). Открытые страницы после обновления получат один ответ `409` с актуальной доской.

## [0.31.0] - 2026-12-18

### Added

- Флаг `--log`: адреса сервера и ошибки пишутся в файлы `%USERPROFILE%\.task-board\log\` (`log.js`, `server.js`).
- `POST /api/logs/clear` удаляет старые файлы логов, активный файл остаётся; доступно только с локальной машины (`server.js`).
- Кнопка **Clear log files** во вкладке **System** окна настроек (`app.js`).

## [0.30.0] - 2026-12-18

### Added

- CLI-флаги `node server.js`: `--version`, `--port`, `--dir`, `--lan` (`server.js`).
- Переменная окружения `TASK_BOARD_CONFIG_DIR` задаёт папку `config.json` (`server.js`).
- Поле `portLocked` в ответах `GET/POST /api/config`: порт из `PORT` или `--port` не перезаписывается настройками (`server.js`).
- Поле `version` в ответах `GET/POST /api/config` (`server.js`).
- Поле порта в окне настроек блокируется с подсказкой, когда порт задан флагом или переменной окружения (`app.js`).
- План работ в `docs/plans/2026-12-18.md`.

### Changed

- Приоритет порта: `--port` > `PORT` > конфиг > 3000. Приоритет каталога проектов: `--dir` > `TODO_BASE_DIR` > конфиг > `~/agent-task-board` (`server.js`).

## [0.29.1] - 2026-12-02

### Fixed

- Подсказка «Use the button below to restart the server» показывается только на ПК с сервером и не видна на удалённом устройстве (`app.js`).

## [0.29.0] - 2026-12-02

### Removed

- Метки времени создания и редактирования больше не пишутся в строку задачи и не показываются в карточке (`lib.js`, `app.js`, `todo.css`, скилл `task-board`).
- Старые теги `@created` и `@edited` вычищаются при перезаписи задачи и не отображаются (`lib.js`, `app.js`).

## [0.28.3] - 2026-12-02

### Fixed

- Вкладки, сохранённые старыми версиями как полный путь, больше не падают с ошибкой `invalid project name`: открывается проект с именем папки (`app.js`).

## [0.28.2] - 2026-12-02

### Removed

- Метка `boot …` (идентификатор запуска сервера) больше не показывается в закладке System окна настроек (`app.js`).

## [0.28.1] - 2026-12-02

### Changed

- Кнопка Restart server сохраняет настройки открытой вкладки, включая новый порт, и сразу перезапускает сервер (`app.js`).
- Подсказка под полем порта показывает, на какой порт переключится сервер (`app.js`).

## [0.28.0] - 2026-12-02

### Added

- Порт сервера можно менять в закладке System окна настроек (`server.js`, `app.js`).
- После перезапуска сервер слушает новый порт, а открытая страница сама переходит на него (`app.js`).
- Порт из `config.json` используется при запуске; переменная `PORT` по-прежнему имеет приоритет (`server.js`).
- Тест смены порта через API и интерфейс (`test/port.py`).

### Fixed

- Сохранение настроек не зависит от открытой закладки: общие поля больше не сбрасываются (`app.js`).
- Кнопка перезапуска в закладке System не падала без блока ошибки (`app.js`).

## [0.27.2] - 2026-12-01

### Changed

- Номер порта сервера перенесён из закладки Lan в закладку System окна настроек (`app.js`).

## [0.27.1] - 2026-12-01

### Fixed

- Перезапуск сервера из окна настроек: клиент не падал с сетевой ошибкой, когда старый процесс завершался до конца ответа, и ждал возврата сервера (`app.js`).

## [0.27.0] - 2026-12-01

### Changed

- В закладку Lan окна настроек добавлен номер порта сервера доски (`server.js`, `app.js`).

## [0.26.0] - 2026-12-01

### Changed

- Окно настроек больше не закрывается при клике мимо него (на оверлей); закрытие осталось только через кнопку Отмена и клавишу Escape (`app.js`).

## [0.25.0] - 2026-12-01

### Changed

- Поле PIN-кода затеняется (полупрозрачность и курсор «недоступно»), когда в него нельзя вводить — то есть когда галка «Allow access from the local network» выключена (`todo.css`, `app.js`).

## [0.24.0] - 2026-12-01

### Changed

- Поле PIN-код перенесено из закладки General во вкладку Lan; вводить PIN можно только когда включена галка «Allow access from the local network» — иначе поле заблокировано (`app.js`).

## [0.23.1] - 2026-12-01

### Changed

- Кнопка Restart server перенесена из общего подвала окна настроек во вкладку System; на удалённом доступе она не показывается (`app.js`).
- Ширина навигации настроек `#settings-nav` уменьшена на 20% (172px -> 138px) (`app.js`, `todo.css`).
- Добавлена закладка Lan перед System; в неё перенесены настройки доступа из сети: переключатель LAN и адреса сервера (`app.js`).

### Removed

- Кнопка Close убрана из подвала окна настроек; закрытие осталось через кнопку Отмена, клик вне модального окна и клавишу Escape (`app.js`).

## [0.20.0] - 2026-12-01

### Changed

- Кнопки действий в окне настроек (Сохранить, Отмена, Закрыть, Restart server) вынесены из `#settings-body` в постоянную панель под содержимым, поэтому они видны на каждой вкладке настроек (`app.js`, `todo.css`, `index.html`).

## [0.19.0] - 2026-12-01

### Added

- В окне настроек появились вертикальные вкладки слева: General, Theme, System; содержимое меняется в зависимости от выбранной вкладки, выбор темы применяется сразу (`app.js`, `todo.css`, `index.html`).

## [0.18.1] - 2026-11-30

### Changed

- На странице, открытой с удалённого устройства, скрыты серверные настройки: выбор папки проектов, PIN-код, доступ по локальной сети и перезапуск сервера; API `/api/config` и `/api/restart` отклоняют эти действия с удалённого устройства (`server.js`, `app.js`).

## [0.18.0] - 2026-11-30

### Added

- PIN-код для доступа из локальной сети: поле `PIN code` в настройках (4 цифры, `0000` — выкл.), маска с кнопкой «👁», применяется без рестарта; сервер выдаёт `HttpOnly` cookie на 30 дней, секрет сохраняется в `config.json`; rate-limit: 5 попыток/мин, блок на 5 мин после 10 ошибок (`server.js`, `app.js`, `todo.css`, `config.example.json`).

### Changed

- `GET /api/config` возвращает текущий `pin`; `POST /api/config` принимает и сохраняет `pin`; новые эндпоинты `/api/pin` для проверки PIN (`server.js`).
- Документация: раздел про PIN-код и таблица API обновлена (`README.md`).

## [0.17.0] - 2026-11-30

### Added

- Доступ к доске из локальной сети: галочка «Allow access from the local network» в окне настроек, адреса для подключения показываются рядом, настройка хранится в `config.json` как `lanAccess` (`server.js`, `app.js`, `todo.css`, `config.example.json`).

### Changed

- В режиме локальной сети сервер слушает все интерфейсы, а проверки `Host` и `Origin` разрешают адреса этого компьютера; посторонние имена и источники по-прежнему отклоняются (`server.js`).
- Тесты `api.py` сохраняют и возвращают пользовательский `config.json` вместо удаления.

## [0.16.0] - 2026-11-30

### Added

- В окне настроек появилась кнопка «Restart server»: перезапускает серверный процесс с текущими настройками, доска переподключается автоматически (`server.js`, `app.js`, `todo.css`).

## [0.15.0] - 2026-11-30

### Added

- В окне настроек нужен выбор расположения каталога TODO проектов: путь задаётся через API, сохраняется в пользовательский `config.json` (`%USERPROFILE%\.task-board\config.json`), переменная окружения `TODO_BASE_DIR` имеет приоритет, пример настроек — `config.example.json` (`server.js`, `app.js`, `todo.css`).

## [0.14.2] - 2026-11-30

### Fixed

- Метка времени и тег карточки теперь на одной строке по вертикали: тег слева, время прижато к правому краю в общем контейнере `.meta` (`app.js`, `todo.css`).

## [0.14.1] - 2026-11-30

### Fixed

- Метка времени карточки теперь находится в одном контейнере с текстом и тегом и прижата к правому краю на той же строке с тегом (`app.js`, `todo.css`).
- Исправлено дублирующееся объявление `SYS_TAG_RE` в `app.js`, которое роняло скрипт (`SyntaxError`) и оставляло пустую страницу.

## [0.14.0] - 2026-11-30

### Added

- Метка времени создания/редактирования карточки: `@created` и `@edited` хранятся в строке задачи, отображаются в карточке рядом с тегом, прижатые к правому краю (`lib.js`, `app.js`, `todo.css`, скилл `task-board`).

## [0.13.0] - 2026-11-30

### Changed

- Кнопки `+` убраны из секций In Progress и Done: добавлять задачи можно только в Backlog (`app.js`).

## [0.12.0] - 2026-11-30

### Changed

- Заголовок доски больше не переносится на новую строку: вкладки остаются в одной строке с `<header>` и прокручиваются по горизонтали, когда места не хватает (`todo.css`).

## [0.11.0] - 2026-11-29

### Changed

- Счётчик задач в заголовке колонки перенесён к названию секции (`app.js`, `todo.css`).

## [0.10.0] - 2026-11-29

### Added

- Скоростные проверки доски: замер времени ответов API, лог в `test/speed.log`, сравнение с предыдущим прогоном.
- Если папка проекта удалена с диска, пустая страница с ошибкой предлагает либо создать проект заново, либо закрыть вкладку (`app.js`, `todo.css`).
- Кнопка настроек у индикатора SSE-соединения в заголовке: по клику открывается модальное окно настроек доски, закрывается по Esc или клику по оверлею (`index.html`, `app.js`, `todo.css`).
- Кнопка настроек перенесена в крайнее правое положение в шапке (после индикатора связи SSE) (`index.html`).

### Changed

- Скилл `task-board`: описаны MCP-инструменты доски, включая `board_list` — тексты задач теперь берутся через него.
- Каноническая секция `## Blocked` переименована в `## STASH` (сервер, парсер lib.js, рендеринг app.js и скилл board.py переведены на новое имя).
- Каноническая секция переименована в `## Stash`: сервер, парсер lib.js, рендеринг app.js и скилл board.py переведены на новое имя.
- Новая задача добавляется в начало колонки, а не в конец (сервер lib.js, UI app.js, скилл board.py).

[Unreleased]: https://github.com/Rocaccel/agent-task-board/compare/v0.53.1...HEAD
[0.53.1]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.53.1
[0.53.0]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.53.0
[0.52.0]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.52.0
[0.51.3]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.51.3
[0.51.2]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.51.2
[0.51.1]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.51.1
[0.51.0]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.51.0
[0.50.0]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.50.0
[0.49.3]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.49.3
[0.49.2]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.49.2
[0.49.1]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.49.1
[0.49.0]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.49.0
[0.48.1]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.48.1
[0.48.0]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.48.0
[0.47.7]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.47.7
[0.47.6]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.47.6
[0.47.5]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.47.5
[0.47.4]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.47.4
[0.47.3]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.47.3
[0.47.2]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.47.2
[0.47.1]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.47.1
[0.47.0]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.47.0
[0.46.7]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.46.7
[0.46.6]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.46.6
[0.46.5]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.46.5
[0.46.4]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.46.4
[0.46.3]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.46.3
[0.46.2]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.46.2
[0.46.1]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.46.1
[0.46.0]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.46.0
[0.45.7]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.45.7
[0.45.6]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.45.6
[0.45.4]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.45.4
[0.45.3]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.45.3
[0.45.2]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.45.2
[0.45.1]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.45.1
[0.45.0]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.45.0
[0.44.0]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.44.0
[0.43.0]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.43.0
[0.42.0]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.42.0
[0.41.0]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.41.0
[0.40.0]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.40.0
[0.39.0]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.39.0
[0.36.0]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.36.0
[0.35.0]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.35.0
[0.34.0]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.34.0
[0.33.0]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.33.0
[0.32.0]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.32.0
[0.31.0]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.31.0
[0.30.0]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.30.0
[0.29.1]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.29.1
[0.29.0]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.29.0
[0.28.3]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.28.3
[0.28.2]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.28.2
[0.28.1]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.28.1
[0.28.0]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.28.0
[0.27.2]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.27.2
[0.27.1]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.27.1
[0.27.0]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.27.0
[0.26.0]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.26.0
[0.25.0]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.25.0
[0.24.0]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.24.0
[0.23.1]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.23.1
[0.23.0]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.23.0
[0.20.0]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.20.0
[0.19.0]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.19.0
[0.18.1]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.18.1
[0.18.0]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.18.0
[0.17.0]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.17.0
[0.16.0]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.16.0
[0.15.0]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.15.0
[0.14.2]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.14.2
[0.14.1]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.14.1
[0.14.0]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.14.0
[0.13.0]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.13.0
[0.12.0]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.12.0
[0.11.0]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.11.0
[0.10.0]: https://github.com/Rocaccel/agent-task-board/releases/tag/v0.10.0
