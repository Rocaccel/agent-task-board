# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog 2.0.0](https://keepachangelog.com/en/2.0.0/),
and this project adheres to [Semantic Versioning 2.0.0](https://semver.org/spec/v2.0.0.html).

## [0.11.23] - 2026-12-12

### Changed

- Лок записи по папкам: разбит глобальный `writeMu` на папочные локи `map[string]*sync.Mutex`. Мутация одной папки теперь не блокирует чтение/запись других папок.

## [0.11.22] - 2026-12-12

### Changed

- Точечный рендер секций на фронте: при SSE обновлении сравнивается порядок и содержимое секций, перерисовываются только изменившиеся. Если порядок секций не менялся — остальные секции остаются нетронутыми.

## [0.11.21] - 2026-12-12

### Changed

- Статика зашита в память при старте с ETag по SHA-1 и `Cache-Control: private, must-revalidate`. Повторная загрузка страницы отдаёт 304 вместо тела ответа.

## [0.11.20] - 2026-12-12

### Changed

- Парсинг задач, тегов и приоритетов переведён с `[]rune` на байты: маркеры `-`, `[x]`, `@` и символы тегов — ASCII, байтовый скан даёт ту же семантику без аллокаций. `parseTask`: 1030→20 нс, 277→0 Б; сборка доски на 200 задач: 231→75 мкс, аллокации 920→115.

## [0.11.19] - 2026-12-12

### Changed

- Вотчер собирает доску из уже прочитанного текста файла вместо повторного чтения с диска при внешнем изменении.

## [0.11.18] - 2026-12-12

### Changed

- Мутация собирает ответ-доску из уже изменённого документа вместо повторного парсинга сериализованного текста. Один полный парсинг файла на мутацию убран.

## [0.11.17] - 2026-12-12

### Changed

- Сортировка по приоритету считает ранги один раз до сортировки вместо парсинга строки при каждом сравнении. На 200 задачах: 1363→290 мкс, аллокации 6957→1318.

## [0.11.16] - 2026-12-12

### Changed

- Сборка доски одним проходом: строка задачи парсится один раз вместо трёх, `done` секции считается один раз вместо каждой задачи. На доске в 200 задач: 443→231 мкс, аллокации 1665→920.
- Добавлены Go-бенчмарки горячих путей (`internal/todo/perf_test.go`).

## [0.11.15] - 2026-12-12

### Removed

- Удалены файлы аудитов `docs/audit-2026-12-05.md` и `docs/audit-2026-12-12-legacy.md`: все планы выполнены, ссылок из документации на файлы нет.

## [0.11.14] - 2026-12-12

### Removed

- Удалена ICO-ветка генератора иконок: скрипт больше не пишет `web/favicon.ico`, только PNG для веб-манифеста.

## [0.11.13] - 2026-12-12

### Removed

- **Breaking:** убран шим подкоманды `serve` в `main.go` и аргумент `serve` из семи тестовых запусков. Запуск без подкоманды работает так же.

## [0.11.12] - 2026-12-12

### Fixed

- Ключ `autoStart` добавлен в таблицу настроек, пример конфига и список `knownKeys`.
- Документация приведена к коду: убрана метка MCP, ping исправлен на 25s, фраза про бинарники скриптов уточнена.
- `go mod tidy` снял пометку indirect у прямого импорта `golang.org/x/sys`.

## [0.11.11] - 2026-12-12

### Removed

- Удалён мёртвый код JS и Python: функция `tabName`, хелпер `wait_line` и неиспользуемые импорты `tempfile`.

## [0.11.10] - 2026-12-12

### Removed

- Удалён мёртвый код: метод `Store.Home` и цепочка `IsEnabled` с `isEnabledPlatform` в обеих реализациях. Вызовов в репозитории не было.

## [0.11.9] - 2026-12-12

### Fixed

- Сборка под Linux и macOS исправлена: убран неиспользуемый импорт `fmt`, ветка `darwin` теперь выбирает `open` через `runtime.GOOS`.

## [0.11.8] - 2026-12-12

### Added

- Добавлен аудит legacy-кода и неиспользуемого кода: находки, сомнительные места и пять планов исправлений (`docs/audit-2026-12-12-legacy.md`).

## [0.11.7] - 2026-12-11

### Removed

- **Breaking:** убран раздел про MCP-инструменты из скилла `task-board`: скилл теперь описывает только скрипт `board.py`, а тексты задач берутся чтением `TODO.md` вместо `stats`.

### Fixed

- Путь теста в скилле указывал на несуществующий `test/skill.py`: исправлен на `test/test/skill.py`. Висячая ссылка на отсутствующий скилл `git-pushing` убрана.

## [0.11.6] - 2026-12-11

### Fixed

- Запись доски больше не отвечает 500, когда `TODO.md` открыт на чтение: атомарная запись повторяет переименование 25 раз по 20 мс и удаляет `TODO.md.tmp` при провале. Раньше чтение файла агентом или тестом ломало любое изменение доски.
- Прогон e2e больше не падает на сворачивании левого рейла и на гонках записи: скрытие рейла ждёт computed `visibility` вместо мгновенного `is_hidden()`, паузы после drag-and-drop заменены на ожидание записи в файл, проверки SSE-капа сняты до закрытия потоков.

## [0.11.5] - 2026-12-11

### Fixed

- Проверка «адрес есть в lanUrls» больше не сравнивает подстроку: `10.0.0.1` ошибочно совпадал с `http://10.0.0.10:3013/`. Тест сравнивает хост, разобранный из URL.

## [0.11.4] - 2026-12-11

### Fixed

- Тест lan больше не падает на машине с не-RFC1918 outbound-адресом: проверка «адрес есть в lanUrls» выполняется только для адресов 10/8, 172.16/12 и 192.168/16, иначе пропускается с причиной. Сервер с 0.9.9 показывает в lanUrls только RFC1918-адреса.

## [0.11.3] - 2026-12-11

### Fixed

- Тест skill больше не падает на машине без установленного скилла: если установленной копии в `~/.config/opencode/skills/task-board` нет, проверка drift пропускается вместо FAIL. Сравнение копий продолжает работать там, где установленная копия есть.

## [0.11.2] - 2026-12-11

### Changed

- Загрузка окна «Настройки» ускорена: `GET /api/config` отвечает за 15 мс вместо 180 мс. `lanUrls` больше не строит список адресов дважды, а `lanAddresses` берёт адреса одним вызовом `net.InterfaceAddrs()` вместо обхода по интерфейсам.

## [0.11.1] - 2026-12-11

### Fixed

- Статика снова вшивается в бинарник: директива `//go:embed` была ошибочно удалена как комментарий, из-за чего `/`, `/app.js` и остальные файлы интерфейса отвечали 500.

## [0.11.0] - 2026-12-11

### Removed

- **Breaking:** удалён запуск через планировщик Windows (`scripts/register-scheduler.ps1`). Автозапуск при старте системы теперь работает через реестр (см. 0.10.0). Скрипты сборки и тестов перезапускают сервер напрямую с `--consoleless` без `conhost.exe --headless`.

## [0.10.1] - 2026-12-11
- chore: удалить все комментарии из исходного кода

## [Unreleased]

## [0.10.0] - 2026-12-11

### Added

- Добавлен переключатель «Autostart at system startup» в настройки для автозапуска приложения при логине пользователя без консольного окна.

## [0.9.9]

### Added
- Добавлен флаг `--consoleless`: подавляет открытие браузера при старте. При запуске из проводника (без флага) браузер открывается автоматически. Скрипты запуска (`start-server`, `restart-server`) и планировщик передают `--consoleless`.
- Версия 0.9.9.
- Мёртвые адреса убраны из списка LAN: APIPA `169.254.x.x` и benchmarking `198.18.x.x` больше не показываются ни в консоли, ни в Settings. Список для проверки Host-заголовка не тронут.
- Версия 0.9.7.
- Консоль печатает щёлкаемый адрес: вместо дикого `http://[::]:3000/` — `http://localhost:3000/`, а при включённом LAN следом идут адреса по сети. Клик или копирование открывает доску сразу.
- Версия 0.9.6.
- **app.Shutdown**: now treats a nil context like `context.Background()` instead of panicking when there is an active connection. Added regression test that opens a raw TCP connection without sending a request to force the server to enter its shutdown polling loop.

### Added
- Версия 0.9.0.
- Версия 0.8.49.
- Версия 0.8.48.
- Кнопка "+" в заголовке колонки открывает модальное окно создания карточки: поле ввода текста и кнопки Add и Cancel. Карточка попадает в колонку, чью кнопку нажали.
- Доска устанавливается как веб-приложение с рабочего стола: манифест и иконки 192/512 на странице дают браузеру основание предложить установку.
- Сворачивание панели вкладок влево при сворачивании теперь имеет плавную анимацию (slide).
- В окне Add task появились чипы @high / @mid / @low / @loop: один клик ставит тег приоритета или повтора, повторный клик снимает тег.
- Версия 0.8.47.
- Версия 0.8.46.

### Changed
- README: английская версия стала основной (`README.md`), русская переехала в `README.ru.md`. В шапке каждой версии стоит переключатель на другую.
- Версия 0.9.5.
- README: в разделе «Поведение» путь данных исправлен с `~/.task-board/` на `~/agent-task-board/`: в первом лежит только config.json, TODO.md проектов — во втором.
- Версия 0.9.4.
- README: новый скриншот доски снят на тестовом проекте, личных данных в кадре нет.
- README: шапка упрощена — вводная свёрнута в одну строку, строка с версией убрана.
- Версия 0.9.3.
- README: бейджи и оглавление приведены в соответствие с исходниками: вместо Node.js и «zero dependencies» стоит бейдж Go 1.24, ссылки оглавления ведут только на существующие разделы.
- Версия 0.9.2.
- Сборка и документация описывают один бинарник `task-board-cli.exe`: окно, флаг `--connect` и встраивание иконки в exe убраны.
- Сервер больше не пишет лог в файл и не хранит аргументы перезапуска окна: `SetLogFile`, `SetRestartArgs` и разбор `--connect` удалены.
- Скрипты запуска `start-server.sh` / `restart-server.sh` теперь выбирают `task-board-cli.exe` на Windows и `task-board` на POSIX.
- Планировщик запускает исполняемый файл через `conhost.exe --headless`, чтобы не открывалось окно.
- Кнопка ✎ на карточке открывает модальное окно редактирования с тем же видом, что и Add task: поле заполнено текстом карточки, кнопка Save записывает правку. Встроенное редактирование прямо в карточке убрано.
- Чипы тегов в окне Add task выглядят как подписи без рамки: активный чип окрашивается в цвет своего тега, под рядом стоит короткое пояснение.
- Убрано ограничение длины текста карточки в 600 символов: ни добавление, ни редактирование больше не обрезают ввод.
- Поле текста в окне Add task растёт по мере ввода: от трёх строк до высоты окна, дальше появляется внутренний скролл. Ручной уголок растягивания убран.
- Поле текста в окне Add task стало многострочным: длинную карточку видно целиком, Shift+Enter добавляет перенос при вводе, а при сохранении переносы схлопываются в пробел.
- Search field in header replaces task count chips. Matching cards are highlighted while the search field holds text.
- CLI flags `--lan` and `--dir` (replaces `--base-dir`) for `task-board`.
- AGENTS.md with progressive disclosure structure
- docs/ directory with focused guidelines:
  - Go conventions
  - Build & release process
  - Testing procedures
  - Architecture overview
  - Git workflow
  - Configuration reference
- Пакет `internal/desktop`: интерфейс окна, заглушка для платформ без окна и
  реализация WebView2 для Windows.
- `NormalizeAddress`, `ProbeLocalURL`, `ProbeRemote` — проверка адреса доски.
- README: сборка двух бинарников, режимы окна и консоли, требование WebView2.
- AGENTS.md: команды для `task-board.exe` и `task-board-cli.exe`, запуск по умолчанию — окно.
- docs/architecture.md: пакет `internal/desktop`, жизненный цикл окна, правило владения сервером.
- `/api/state` возвращает `"app": "task-board"` — окно отличает свою доску от
  чужого процесса на порту.
- `SetLogFile` пишет ошибки в `~/.task-board/task-board.log` (окно не имеет консоли). Ротация при 1 MiB.
- `SetRestartArgs` и `restartArgs` сохраняют аргументы перезапуска и удаляют устаревший `--connect`.
- Версия 0.5.2.
- Версия 0.4.6.
- Версия 0.4.7.
- Версия 0.8.45.
- Версия 0.8.44.
- Версия 0.8.43.
- Версия 0.8.42.
- Версия 0.8.41.
- Версия 0.8.40.
- README: возвращён скриншот доски (`images/board.png`).
- README переписан простыми короткими предложениями.

### Removed
- **Breaking:** Оконная версия `task-board.exe`: пакет `internal/desktop`, тег сборки `desktop`, зависимость `github.com/jchv/go-webview2`, флаг `--connect` и шаги CI с `-tags desktop`.
- Исторические документы окна: `docs/superpowers/specs/2026-12-04-windowed-mode-design.md` и `docs/superpowers/plans/2026-12-04-windowed-mode.md`.

### Fixed
- Окно Add task больше не закрывается по клику мимо диалога: недописанный текст остаётся на месте. Закрыть окно можно кнопками Add, Cancel или клавишей Escape.
- `TestAppStartShutdown` больше не паникует в отложенном `Shutdown` при сбое `Start`: `Shutdown` на сервере, который не был запущен, возвращает `nil` вместо паники, так что первопричина (ошибка `Start`) не затирается.

## [0.8.35] - 2026-12-07

### Fixed
- Доступ из локальной сети больше не включается сам после перезапуска: сохранение настроек без поля LAN (так сохраняет кнопка перезапуска со вкладки System) затирало сохранённое `lanAccess: false` работающим значением. Теперь пропущенное поле сохраняет уже записанное в конфиг значение.

## [0.8.34] - 2026-12-07

### Changed
- Ярлык на рабочем столе теперь открывает доску в браузере по умолчанию в режиме `--app`. Раньше ярлык запускал окно приложения.

## [0.8.33] - 2026-12-07

### Fixed
- Уведомление `#notice` теперь гаснет через 3 секунды. Раньше обычные уведомления висели на экране бессрочно, а ошибки гаснули через 4 секунды.

## [0.8.32] - 2026-12-07

### Fixed
- Исправлен вход по PIN с удалённого устройства: верный PIN теперь получает 200 и сессионную cookie вместо падения соединения без ответа.

## [0.8.31] - 2026-12-06

### Fixed
- Промоушен в release/latest больше не падает на запущенном сервере: скрипты останавливают сервер, копируют бинарь и запускают сервер снова.

## [0.8.30] - 2026-12-06

### Fixed
- Исправлен флаки-тест сортировки в e2e: клик по кнопке сортировки теперь повторяется, пока файл не покажет новый порядок колонки.

## [0.8.29] - 2026-12-06

### Added
- В настройках на вкладке General появилась кнопка создания ярлыка на рабочем столе. Ярлык открывает доску в окне приложения по текущему адресу сервера.

## [0.8.28] - 2026-12-06

### Added
- В левом положении вкладок ширину панели меняет перетаскивание правой границы. Ширина ограничена диапазоном от 160 до 480 пикселей и хранится в localStorage браузера.

## [0.8.27] - 2026-12-06

### Added
- Поле поиска показывает количество совпавших карточек. Число стоит внутри поля перед крестиком очистки и исчезает при пустом запросе.

## [0.8.26] - 2026-12-06

### Added
- В левом положении вкладок появилась кнопка сворачивания панели. Свёрнутое состояние хранится в localStorage браузера; рядом с кнопкой показывается название активной вкладки. В верхнем положении кнопки нет.

## [0.8.25] - 2026-12-06

### Fixed
- Вкладки проектов в левом режиме выравнивают название по левому краю; в верхнем режиме название остаётся по центру.

## [0.8.24] - 2026-12-06

### Added
- Положение вкладок проектов переключается в настройках (вкладка Theme): сверху или вертикальной панелью слева. Выбор хранится в localStorage браузера; поле поиска остаётся в шапке на прежнем месте при любом положении вкладок.

## [0.8.23] - 2026-12-05

### Fixed
- Диалог выбора папки проектов на Windows переписан с PowerShell на `SHBrowseForFolder` в процессе сервера. Раньше фоновый процесс открывал диалог за окном браузера — клик по кнопке 📁 визуально ничего не делал, а повторные клики копили невидимые диалоги. Теперь опрос окна поднимает диалог поверх браузера, эндпоинт доступен только с локальной машины, дубль получает 409, а отмена — пустой путь без ошибки.

## [0.8.22] - 2026-12-05

### Fixed
- Оконный режим, ветка `--connect`: при ошибке открытия окна теперь показывается `MessageBox` (как в основном пути) — раньше ошибка уходила только в невидимый stderr.

## [0.8.21] - 2026-12-05

### Added
- Тесты: `readBody` (маленькое тело, ровно лимит, превышение лимита → 413, stall после лимита — медленный тест на 10 с) и `pinGate` (успех очищает состояние, окно 5 хитов → 429, 10 failures → долгая блокировка).

## [0.8.20] - 2026-12-05

### Fixed
- Комментарии приведены к поведению: `readBody` честно описывает старт stall-таймера при превышении лимита; `os.Exit(1)` в оконном режиме объяснён (невидимый stderr, сервер ещё не запущен).

## [0.8.19] - 2026-12-05

### Changed
- Убраны дубли из аудита Karpathy: проверка PIN-формата одна (`config.IsFourDigits`), раскрытие `%USERPROFILE%` одно (`Store.Expand`), алфавит тега один (`isTagCore`; `isTagChar` добавляет `:`).

## [0.8.18] - 2026-12-05

### Changed
- Состояние окна: удалена тестовая глобалка `stateDirOverride` в `internal/desktop`. Внутренние `loadWindowState(dir)`/`saveWindowState(dir, state)` принимают папку явно; публичные обёртки сигнатуры не меняют. Поведение не изменилось (битый файл и раньше читался как пустое состояние).

## [0.8.17] - 2026-12-05

### Changed
- `ProbeLocalURL`/`ProbeRemote` возвращают только `bool`: `error` был всегда nil, вызывающие его отбрасывали.

## [0.8.16] - 2026-12-05

### Fixed
- `main.go`: убран коммент про несуществующий Makefile (версия ставится CI/`ldflags -X`), у фильтра подкоманды `serve` добавлен комментарий о сохранности для тестов.

## [0.8.15] - 2026-12-05

### Fixed
- CI: сборка `go build -tags desktop`, `go vet -tags desktop`, `go test -tags desktop` запускаются на всех ОС (ранее только на Linux), не только на Linux.
- gofmt: `internal/desktop/open_windows.go` приведён к форматированию (изменений не требовалось — проверено).

## [0.8.14] - 2026-12-05

### Fixed
- `scripts/build-release.sh` собирает оконный бинарник с `-tags desktop` при `GOOS=windows` (до этого оконное имя получал консольный код) и больше не удаляет `release/latest` перед копированием — как в `build-release.ps1`. `docs/build-release.md` обновлён.

## [0.8.13] - 2026-12-05

### Removed
- Удалены неиспользуемые дубли: `test/fixtures/grammar.json` (копия `test/test/fixtures/`) и `images/board.png` — ссылок на них в коде нет.

### Changed
- В `docs/configuration.md` добавлена ссылка на образец `config.example.json`.

## [0.8.12] - 2026-12-05

### Fixed
- CHANGELOG приведён к Keep a Changelog: `Unreleased` наверху, секции по тегам, убраны дубли и блок без родителя, один блок ссылок внизу.

## [0.8.11] - 2026-12-05

### Fixed
- Документы приведены к коду: README (ссылка, версия, `--headless`, счётчик проверок, устаревший блок про e2e-flakiness после прогона 136/136), `docs/testing.md`, `docs/build-release.md` (оба бинарника, `-tags desktop`), `docs/configuration.md` (`--dir`, `TB_RESTART_WAIT`), `docs/go.md` (context).

## [0.8.10] - 2026-12-05

### Changed
- Удалён мёртвый код: `Store.Port`, `IsNotExist`, поле `headless`, метод `Window.Close`, недостижимые `return` после `os.Exit`.

## [0.8.9] - 2026-12-05

### Fixed
- Сборка с тегом `desktop` работает вне Windows: для не-Windows добавлен стаб `MessageBox`, CI собирает этот тег на Linux.

## [0.8.8] - 2026-12-05

### Fixed
- Подсказка порта в настройках показывает оба ограничения сразу, когда заданы и `PORT`, и `--port`. Правило затемнения перетаскиваемой вкладки вернулось в рабочий CSS. Мёртвые дубли фронтенда в `web/` удалены.

## [0.8.7] - 2026-12-05

### Added
- Отчёт аудита legacy-кода, сборки, доков и скриптов: `docs/audit-2026-12-05.md` с планом исправлений и привязкой к карточкам доски.

## [0.8.6] - 2026-12-05

### Added
- Перетаскивание карточек между проектами через вкладки: карточку можно бросить на вкладку другого проекта.

## [0.8.5] - 2026-12-05

### Added
- Заметный индикатор процесса при подключении к удалённому серверу.

## [0.8.4] - 2026-12-05

### Added
- Окно настроек: в футер слева добавлена версия сервера (например, Task Board v0.8.4), чтобы была видна версия запущенного экземпляра.

## [0.8.3] - 2026-12-05

### Fixed
- Все скрипты запуска и планировщика ссылаются на task-board-cli.exe (консольный сервер), а не на task-board.exe (окно): start-server.bat, restart-server.bat, register-scheduler.ps1. Тестовые раннеры server_binary.py и test/test/speed.js строят task-board-cli.exe для Windows вместо оконного task-board.exe, иначе сервер с флагом serve не стартует.

## [0.8.2] - 2026-12-05

### Fixed
- Оконное приложение больше не хранит настройки в папке консольного сервера: `~/.task-board-desktop/window.json` (последний адрес) отдельно от `~/.task-board/config.json`.

## [0.8.1] - 2026-12-05

### Fixed
- Планировщик больше не оставляет открытой консоль: задача «Task Board» запускает сервер через скрытый PowerShell-лончер (`-WindowStyle Hidden` + `&` в переднем плане), окно консоли не появляется. Обновлён `scripts/register-scheduler.ps1`.

## [0.8.0] - 2026-12-04

### Changed
- Доступ из локальной сети включён по умолчанию и управляется настройкой `lanAccess` в конфиге. Переключается в окне настроек (вкладка «Lan»); применяется после перезапуска. При `lanAccess=false` сервер слушает только `127.0.0.1`, при `true` (дефолт) — все интерфейсы и принимает LAN-хосты. Не-локальные клиенты защищены PIN-гейтом.

## [0.7.2] - 2026-12-04

### Added
- scripts/register-scheduler.ps1: регистрирует Windows Scheduled Task, который запускает release\latest\task-board-cli.exe при входе пользователя (консольный сервер без окна); задача task-board.exe явно не используется, чтобы при входе не открывалось окно.
- Иконка приложения в оконной версии task-board.exe: web/favicon.ico генерируется из web/favicon.svg скриптом scripts/generate-icon.py и встраивается в exe при сборке (scripts/build-release.ps1 + rsrc); окно WebView2 показывает её в заголовке и на панели задач.
- Удалён флаг --headless: он не имел эффекта ни в оконном, ни в консольном бинарнике.
- Версия 0.5.3.

### Changed
- Оконный бинарник task-board.exe запускается в окне по умолчанию; консольный сервер теперь в task-board-cli.exe.
- Экран выбора адреса: локальная доска или удалённый адрес (включая другой ПК).
- Версия 0.5.0. Поведение запуска по умолчанию изменилось.
- server.Serve разделён на New, Start, Wait, Shutdown. Окно может запустить сервер и узнать адрес перед открытием.
- scripts/build-release.ps1 собирает task-board.exe (окно) и task-board-cli.exe (консоль) в release/vX.Y.Z/ и release/latest/.
- start-server.bat и restart-server.bat запускают task-board-cli.exe.
- Версия 0.4.6.
- Removed stats counters (Total, Backlog, In Progress, Done, Stash) from header
- Neutralized harness-specific coupling in agent instructions (detool pass)
- Renamed instruction directory from .opencode/ to docs/ for portability
- Fixed data directory path in AGENTS.md to match config default ~/agent-task-board

### Fixed
- Restart server button no longer fails when the server runs with the --port flag. The port field is now locked for --port the same way it is for PORT, and the restart probe checks the port the server actually returns to.
- e2e.py flaky click checks (click cycles, sort button, double-click): clicks now wait for the TODO file to reflect the change and retry when the frontend's mutation blocker swallows a click, so the scripts/test.ps1 gate no longer drops a flaky suite.
- Renamed agent-instructions/ to docs/ and updated all references in AGENTS.md and CHANGELOG.md.
- POST /api/config no longer writes the port to config.json when the port is locked by PORT env or --port flag; the locked port comes from env/flag, not from the saved config.
- Settings port hint now shows both the PORT env and --port flag messages when both are set, instead of only the env hint.
- Skill test: SKIP_SKILL_DRIFT_CHECK=1 skips the installed skill drift check (for MCP users).
- Removed /skill/ from .gitignore so skill/task-board/ (SKILL.md + scripts/board.py) is tracked in the repository.

[Unreleased]: https://github.com/Rocaccel/agent-task-board-go/compare/v0.8.35...HEAD
[0.8.35]: https://github.com/Rocaccel/agent-task-board-go/compare/v0.8.34...v0.8.35
[0.8.34]: https://github.com/Rocaccel/agent-task-board-go/compare/v0.8.33...v0.8.34
[0.8.33]: https://github.com/Rocaccel/agent-task-board-go/compare/v0.8.32...v0.8.33
[0.8.28]: https://github.com/Rocaccel/agent-task-board-go/compare/v0.8.27...v0.8.28
[0.8.27]: https://github.com/Rocaccel/agent-task-board-go/compare/v0.8.26...v0.8.27
[0.8.26]: https://github.com/Rocaccel/agent-task-board-go/compare/v0.8.25...v0.8.26
[0.8.25]: https://github.com/Rocaccel/agent-task-board-go/compare/v0.8.24...v0.8.25
[0.8.24]: https://github.com/Rocaccel/agent-task-board-go/compare/v0.8.23...v0.8.24
[0.8.23]: https://github.com/Rocaccel/agent-task-board-go/compare/v0.8.22...v0.8.23
[0.8.22]: https://github.com/Rocaccel/agent-task-board-go/compare/v0.8.21...v0.8.22
[0.8.21]: https://github.com/Rocaccel/agent-task-board-go/compare/v0.8.20...v0.8.21
[0.8.20]: https://github.com/Rocaccel/agent-task-board-go/compare/v0.8.19...v0.8.20
[0.8.19]: https://github.com/Rocaccel/agent-task-board-go/compare/v0.8.18...v0.8.19
[0.8.18]: https://github.com/Rocaccel/agent-task-board-go/compare/v0.8.17...v0.8.18
[0.8.17]: https://github.com/Rocaccel/agent-task-board-go/compare/v0.8.16...v0.8.17
[0.8.16]: https://github.com/Rocaccel/agent-task-board-go/compare/v0.8.15...v0.8.16
[0.8.15]: https://github.com/Rocaccel/agent-task-board-go/compare/v0.8.14...v0.8.15
[0.8.14]: https://github.com/Rocaccel/agent-task-board-go/compare/v0.8.13...v0.8.14
[0.8.13]: https://github.com/Rocaccel/agent-task-board-go/compare/v0.8.12...v0.8.13
[0.8.12]: https://github.com/Rocaccel/agent-task-board-go/compare/v0.8.11...v0.8.12
[0.8.11]: https://github.com/Rocaccel/agent-task-board-go/compare/v0.8.10...v0.8.11
[0.8.10]: https://github.com/Rocaccel/agent-task-board-go/compare/v0.8.9...v0.8.10
[0.8.9]: https://github.com/Rocaccel/agent-task-board-go/compare/v0.8.8...v0.8.9
[0.8.8]: https://github.com/Rocaccel/agent-task-board-go/compare/v0.8.7...v0.8.8
[0.8.7]: https://github.com/Rocaccel/agent-task-board-go/compare/v0.8.6...v0.8.7
[0.8.6]: https://github.com/Rocaccel/agent-task-board-go/compare/v0.8.5...v0.8.6
[0.8.5]: https://github.com/Rocaccel/agent-task-board-go/compare/v0.8.4...v0.8.5
[0.8.4]: https://github.com/Rocaccel/agent-task-board-go/compare/v0.8.3...v0.8.4
[0.8.3]: https://github.com/Rocaccel/agent-task-board-go/compare/v0.8.2...v0.8.3
[0.8.2]: https://github.com/Rocaccel/agent-task-board-go/compare/v0.8.1...v0.8.2
[0.8.1]: https://github.com/Rocaccel/agent-task-board-go/compare/v0.8.0...v0.8.1
[0.8.0]: https://github.com/Rocaccel/agent-task-board-go/compare/v0.7.2...v0.8.0
[0.7.2]: https://github.com/Rocaccel/agent-task-board-go/releases/tag/v0.7.2
