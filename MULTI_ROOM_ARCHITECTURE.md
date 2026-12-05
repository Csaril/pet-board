# Многокомнатная архитектура Tabletop Board

Статус документа: **этапы 1–16 реализованы**. Сервер обслуживает несколько независимых
комнат: есть `catalog.sqlite`, `server-secret`, CLI управления, `RoomManager` с
ленивым открытием и LRU, комнатные cookie и полная изоляция HTTP/WebSocket.
Реализованы также manifest v2, backup/restore по комнате, копия каталога, полная
копия установки и физическое удаление комнаты с сохранением копий в
`data/deleted-rooms/`.

Этап 5 вынес PbtA и Nechronica из статической сборки ядра. Ядро видит только
компактные доверенные метаданные; клиентский и серверный код системы загружается
динамическим `import()` по точной паре `systemId@systemVersion` при входе в
комнату. Начальный чанк не содержит реализаций систем; production-сборка даёт
отдельные чанки PbtA, Nechronica и Bleach-WTM, а сервер — отдельные файлы модулей.
Модуль `bleach-wtm@1.3.0` использует общие листы, токены и боевую карту, хранит
галерею изображений и одно активное изображение для листа и токена, а также
содержит полноценный лист с четырьмя вкладками, формулами ресурсов, способностями,
заметками, комнатным каталогом пресетов, защитными реакциями, инициативой и
серверными бросками d10 с распределением Рейреку. Четыре «Игромеха» (Могучее
телосложение, Revancha, Трансформированная рука, Иерро) выполняются на сервере по
стабильным `mechanicId`. Замороженные `bleach-wtm@1.0.0`/`1.1.0`/`1.2.0` остаются
нативными; старые комнаты переводятся только командой `rooms:migrate-system`.

Документ фиксирует фактическое состояние, аудит загрузки системных модулей,
сравнение вариантов хранения и поэтапный план перехода. Раздел 2 сохраняет
исходный аудит «до этапа 5», разделы 4.6 и 5 описывают реализованную ленивую
загрузку.

---

## 1. Текущее состояние (по коду, не по документации)

- Один процесс Fastify обслуживает несколько комнат. Комната определяется по коду
  при входе и по `roomId` в URL/запросе, а затем проверяется по каталогу и сессии.
- `data/catalog.sqlite` — каталог комнат. Поля: `id`, `name`, `system_id`,
  `system_version`, `room_code_hmac`, `gm_password_hash`, `status`
  (`active`/`disabled`/`archived`), `created_at`, `updated_at`. Игровых данных в
  каталоге нет.
- `data/server-secret` — 32+ случайных байта, права `0600`. Создаётся только при
  инициализации. Если каталог существует без секрета, сервер завершается с
  понятной ошибкой и не перегенерирует секрет.
- `AppConfig` больше не требует `ROOM_NAME`/`ROOM_CODE`/`GM_PASSWORD` для обычного
  запуска. Эти поля читаются только `rooms:init` для первичной регистрации старой
  комнаты `default`. `MAX_OPEN_ROOMS` задаёт лимит одновременно открытых баз.
- `RoomManager` открывает комнаты лениво, при первом lease. Он проверяет статус
  по каталогу, сверяет `system_id`/`system_version` с `room.sqlite`, защищает путь
  от traversal, ведёт refcount и LRU. Простаивающие комнаты закрываются, при
  переполнении возвращается `RoomCapacityError`, а не открывается безлимит.
- `RoomStore` получает **каталог конкретной комнаты**. В текущей установке это
  `data/rooms/default/` для мигрированной комнаты и `data/rooms/<uuid>/` для
  новых. База лежит в `<roomDir>/room.sqlite`, ресурсы — в `<roomDir>/assets`,
  копии — в `<roomDir>/backups`. Глобального «текущего RoomStore» нет.
- Старая раскладка `data/room.sqlite` + `data/assets` + `data/backups` не
  открывается сервером: требуется однократная команда `npm run room:migrate`,
  затем `npm run rooms:init`.
- Кука называется `tb_session_<roomId>` и содержит непрозрачный токен; сервер
  хранит только его SHA-256 (`sessionDigest`) в `sessions` этой комнаты.
  `HttpOnly`, `SameSite=Strict`, `Path=/`, `Secure` при HTTPS. Выход из одной
  комнаты не затрагивает cookie и сессии других комнат.
- Участник и сессия разделены: `participants(id, name, role)` — стабильная
  сущность, `sessions(id, participant_id, expires_at)` — браузерный вход. На
  `participants.id` ссылаются `character_sheets.assigned_player_id`,
  `notes.owner_id`, `asset_uploaders.participant_id`, `dice_rolls.author_id/actor_id`.
  Один участник может иметь несколько сессий; старые `sessions.id` сохранены как
  `participants.id`.
- Система комнаты закрепляется один раз. Новые поля `room.system_id`,
  `room.system_version`, `room.module_config_json`, `room.system_fixed` заменяют
  изменяемую пару `active_system_id/version`. Одноразовая команда —
  `room:system:initialize` (WS) или `PUT /api/room/system` (HTTP); устаревшая
  `room:system:set` всегда отклоняется с `409 ROOM_SYSTEM_IMMUTABLE`.
- `system_fixed = 0` означает «система ещё не выбрана»; `system_fixed = 1` при
  `system_id IS NULL` — намеренный режим «без системы». Формат листов при выборе
  не мигрирует, листы другой системы скрываются из обычных API.
- `dice_rolls.system_id/system_version` фиксируют серверную атрибуцию новых
  системных событий; свободные броски остаются `NULL/NULL`. Старые
  `pbta`/`ability-use` записи получают `pbta-2d6` без выдуманной версии и
  показываются как исторические.
- Системные реализации не импортируются ядром. Клиент и сервер грузят их
  динамическим `import()` по точной паре из явного allowlist; метаданные
  (`src/modules/manifest.ts`) доступны без реализации. Подробности — раздел 4.6.
- Каталог читается на каждом запросе и сообщении, поэтому `rooms:disable`,
  `rooms:enable` и `rooms:archive` из другого процесса обнаруживаются без
  перезапуска сервера. WebSocket-соединения недоступной комнаты закрываются.
- Серверное событие `room:closed` обрабатывается клиентом отдельно: показывается
  безопасная причина, соединение и переподключение останавливаются, локальное
  состояние комнаты (`viewingBattle`, `cropMode`, `lastBoardScene`, выбранные
  объекты, камера, панели) сбрасывается. Другие комнаты и вкладки не
  затрагиваются.
- Известные ошибки комнаты при входе не превращаются в `500`:
  `RoomUnavailableError` → `404`, `RoomConfigurationError` → `409`, остальные
  ошибки пробрасываются без маскировки.
- Компенсация `restoreAsset` восстанавливает `assets` и `asset_uploaders` в
  одной транзакции, поэтому неудачное удаление файла не теряет авторство
  загрузки.
- Manifest backup различает версию формата (`version`), версию схемы листа
  (`schemaVersion` из `sheetSchemaVersion`) и системную пару; жёсткое
  `schemaVersion: 1` удалено.
- Общие серверные helper-ы находятся в `server/errors.ts`, `validation.ts`,
  `origin.ts`, `crypto.ts`, `cli.ts` и `test-helpers.ts`; шаблон ID комнаты —
  в `src/shared/room.ts`. Клиент и сервер не смешиваются, shared-модули не
  импортируют серверные зависимости.
- Идентификация участника намеренно простая: код комнаты + имя + роль с
  переиспользованием participant. Это решение для небольшой доверенной группы;
  серверные проверки ролей, листов, заметок, изображений и изоляции комнат
  остаются обязательными.

### Таблицы `room.sqlite`

| Таблица | Назначение | Ключевые связи |
| --- | --- | --- |
| `room` | единственная строка `id = 1`: имя, фон, сцена, закреплённая система | — |
| `sessions` | браузерные сессии | `participant_id` (`CASCADE`), `expires_at` |
| `participants` | стабильные участники комнаты | `name`, `role` |
| `dice_rolls` | последние 10 бросков (общая история) | `author_id`, `actor_id`, `character_id`, `ability_*`, `system_id/version` |
| `board_layers` | слои основной доски и боя | `scene` |
| `assets` | библиотека изображений | `UNIQUE(sha256, mime_type)` |
| `board_objects` | объекты на слоях | `asset_id`, `layer_id` (`RESTRICT`) |
| `notes` | заметки и метки | `marker_asset_id`, `owner_id` |
| `note_assets` | вложения заметок | `note_id`, `asset_id` |
| `note_markers` | метки заметок на слоях | `note_id` (`CASCADE`), `layer_id` |
| `stickers` | текстовые стикеры | `layer_id` |
| `asset_uploaders` | кто загрузил ресурс | `asset_id`, `participant_id` |
| `character_sheets` | листы персонажей | `system_id`, `system_version`, `portrait_asset_id`, `assigned_player_id` |
| `character_counters` | счётчики листа | `sheet_id` (`CASCADE`) |
| `character_abilities` | способности листа | `sheet_id` (`CASCADE`), `asset_id` |

Миграции схемы выполняются императивно в конструкторе `RoomStore` (`ALTER TABLE`,
пересоздание таблиц). Отдельной таблицы версии схемы нет.

### Существующий backup/restore

`server/backup-lib.ts` копирует `room.sqlite` и `assets/` в `<roomDir>/backups/<name>`.
Manifest v2 содержит `roomId`, `roomName`, `systemId`, `systemVersion`,
`schemaVersion` и SHA-256 файлов. Restore сверяет комнату и системную пару,
создаёт `pre-restore-*` и заменяет файлы атомарно. Копии `version: 1` читаются,
но требуют явной целевой комнаты. Отдельно `server/catalog-backup.ts` копирует
`catalog.sqlite` + `server-secret` и умеет создавать проверяемую копию всей
установки; restore каталога выполняется только при остановленном сервере.

---

## 2. Аудит загрузки System Modules (исходное состояние до этапа 5)

### Что загружается сейчас

- `src/modules/registry.ts` статически импортирует `pbtaSystemModule` и
  `nechronicaSystemModule`.
- `src/client/app.ts` импортирует реестр и модуль PbtA; серверные `store.ts`,
  `sheets.ts`, `index.ts` импортируют PbtA напрямую.
- Динамических `import()` нет. Отдельных чанков для систем нет.
- Метаданные обеих систем доступны до входа в комнату. Код PbtA (схема листа,
  расчёт броска, подписи характеристик) и descriptor Nechronica попадают в
  начальный JS-чанк.

### Измерения

- Начальный JS: **292 601 байт** (~286 КиБ), gzip — **84 650 байт** (~82,7 КиБ).
- Konva (minified) — ~193 КБ, то есть основная часть бандла.
- Исходники систем: `pbta-2d6/module.ts` — 1 996 Б, `roll.ts` — 2 936 Б,
  `nechronica/module.ts` — 492 Б, `registry.ts` — 967 Б; всего ~6,4 КБ.
- В собранном чанке присутствуют строки обеих систем (`Могущество`,
  `Некорректный бонус характеристики`, `Nechronica`, `Сила Судьбы`).
- Точный вклад каждого модуля без bundle analyzer не измерялся. По исходникам
  вклад Nechronica сейчас меньше 1 КБ; вклад PbtA — несколько КБ. Выигрыш от
  разделения бандла сегодня небольшой, но архитектурно важен для будущих систем.

### Что выполняется/загружается лишнего

- Код обеих систем парсится и выполняется при старте.
- Данные листов не грузятся до входа, но клиент запрашивает листы закреплённой
  системы после входа; сервер уже фильтрует их по `room.system_id/version`.
- История бросков не фильтруется по системе: `getDiceRolls()` возвращает
  последние 10 записей комнаты независимо от `kind`/системы. Записи без
  совпадающей системной атрибуции остаются видимыми как «Историческая запись»,
  не запускают механику и не могут быть повторены.
- Ресурсы грузятся по требованию (по ID), но каталог ресурсов и данные комнаты
  не разделены между комнатами, потому что комната одна.

### Итог после этапа 5

- Ядро больше не импортирует реализации: `src/modules/manifest.ts` содержит
  только `{ id, version, name, sheetSchemaVersion, capabilities }`.
- `src/modules/client-registry.ts` и `server/system-registry.ts` — явные
  allowlist-карты `id@version` → `() => import(...)`. Ключ не строится из
  пользовательских строк.
- Начальный клиентский чанк (`index…js`, ~293 КБ) содержит оболочку, Konva,
  авторизацию, доску и метаданные, но не реализации. PbtA вынесен в отдельный
  чанк ~15 КБ, Nechronica 1.0.0 — ~1 КБ, 1.1.0 — ~23 КБ, 1.2.0 — ~24 КБ,
  1.3.0 — ~20 КБ.
- Серверные модули собираются отдельными файлами
  `dist-server/server/modules/pbta-2d6/server.js` и
  `dist-server/server/modules/nechronica/server.js`; клиентский код в
  `dist-server` не попадает.
- `server/production-split.test.ts` проверяет фактический output: разные
  hashed-чанки для PbtA/Nechronica, отсутствие маркеров систем в entry-скрипте,
  наличие динамического `import()` и отдельных серверных файлов.
- Точные hashed-имена чанков меняются при каждой сборке; тест ищет их по
  содержимому, а не по фиксированному имени.

---

## 3. Сравнение вариантов хранения

### A. Отдельная SQLite на комнату + `catalog.sqlite`

Плюсы:
- Изоляция на уровне файла: забытый `WHERE room_id = ?` не может отдать чужие данные.
- `RoomStore` уже принимает каталог комнаты (`roomDir`); достаточно передать ему каталог другой комнаты.
- Backup/restore, удаление и перенос комнаты — операции над каталогом.
- Ресурсы и резервные копии лежат рядом с БД комнаты.
- Падение/повреждение одной БД не блокирует остальные комнаты.
- Схемные миграции можно запускать при открытии конкретной комнаты.

Минусы:
- Несколько открытых соединений `better-sqlite3`; нужен пул/LRU и закрытие простаивающих.
- Административные запросы «по всем комнатам» идут через каталог и обход комнат.
- Общая дедупликация ресурсов между комнатами сложнее (в v1 не нужна).

### B. Одна SQLite с `room_id` во всех таблицах

Плюсы:
- Одно соединение, проще глобальные отчёты и общий backup.
- Одна миграция схемы на весь сервер.

Минусы:
- Каждый из десятков запросов `RoomStore` обязан фильтровать `room_id`; любая
  забытая фильтрация — утечка листов, заметок, истории бросков или ресурсов.
- Составные внешние ключи (`room_id, id`) и индексы во всех таблицах.
- Восстановление одной комнаты из общей БД — выборочная операция, а не замена файла.
- Удаление комнаты требует каскадной очистки и проверки ссылок на ресурсы.
- Текущий `RoomStore` придётся переписать почти целиком, риск регрессий выше.

### Рекомендация

**Вариант A**: `data/catalog.sqlite` + `data/rooms/<room-id>/room.sqlite`,
`assets/`, `backups/`. Он лучше соответствует текущему коду, даёт сильную изоляцию
и позволяет сохранить существующие backup/restore и `RoomStore` с минимальными
изменениями. Глобальную дедупликацию ресурсов не вводить в первой версии.

Этап 3 реализовал левую часть схемы без каталога: единственная комната имеет
постоянный ID `default`, который хранится в `data/storage.json`. Каталог комнат
сможет сослаться на этот же ID и каталог без повторного переноса базы.

---

## 4. Рекомендуемая архитектура

### 4.1 Каталог

`data/catalog.sqlite`:

```sql
CREATE TABLE rooms (
  id TEXT PRIMARY KEY,                 -- UUID или legacy "default", не меняется
  name TEXT NOT NULL,
  system_id TEXT,                      -- NULL допустим только при особой миграции
  system_version TEXT,
  room_code_hmac TEXT NOT NULL UNIQUE, -- HMAC(нормализованный код, server-secret)
  gm_password_hash TEXT NOT NULL,      -- scrypt + соль
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'disabled', 'archived')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX rooms_status ON rooms(status);
```

- Код комнаты не хранится открытым: для поиска используется HMAC с секретом
  сервера (`data/server-secret`, права `0600`). Короткий код нельзя безопасно
  хранить обычным хешем — он перебирается офлайн.
- Пароль GM — медленный KDF (scrypt) с индивидуальной солью, сравнение
  constant-time.
- `system_id`/`system_version`/`system_fixed` в каталоге дублируются в
  `room.sqlite` и защищаются триггером от изменения. Выбор делается один раз:
  `system_fixed = 0` — ещё не выбрано, `system_fixed = 1` + `NULL/NULL` —
  намеренный режим без системы. Каталог и база должны совпадать, иначе комната
  не открывается.

### 4.2 Комната

`data/rooms/default/room.sqlite` — все игровые данные. Изоляция каталога и
разделение участников уже выполнены в единственной комнате:

- `participants(id, name, role, created_at)` и
  `sessions(id, participant_id REFERENCES participants(id) ON DELETE CASCADE,
  expires_at, created_at)`. Старые ID участников сохранены при миграции.
- `room.system_id`, `room.system_version`, `room.module_config_json`,
  `room.system_fixed`; триггеры `room_system_immutable`,
  `room_system_fixed_immutable`, `room_legacy_system_immutable`,
  `room_system_pair_update` запрещают обычную смену закреплённой пары.
- `dice_rolls.system_id`, `dice_rolls.system_version` с серверной атрибуцией;
  исторические записи не получают выдуманную версию.
- `character_sheets` с `system_id/system_version/schema_version`; листы другой
  системы сохраняются, но скрываются из обычных API.

Остаётся на будущее:

- `room_schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT)` для
  явных миграций версии схемы комнаты; сейчас миграции по-прежнему императивные.
- `payload_json` для листов только если понадобится формат, не выражаемый
  текущими колонками.

`room-config.json` не нужен: код, имя, система и пароль комнаты хранятся в
`catalog.sqlite`, а `room.sqlite` остаётся единственным источником игровых данных.

### 4.3 Маршрутизация и сессии

Реализовано:

- `POST /api/session` принимает `roomCode`, имя, роль и пароль GM. Сервер ищет
  комнату по HMAC кода в каталоге, проверяет статус, пароль (только для GM) и
  открывает `RoomStore` через lease. Ошибка входа нейтральна и не перечисляет
  комнаты; попытки ограничены rate limit.
- Клиент после входа переходит на `/room/<room-id>`. Cookie называется
  `tb_session_<roomId>`; сервер проверяет и комнату, и сессию. `roomId` из
  query/заголовка сверяется с каталогом и cookie, а не принимается на веру.
- HTTP API сохраняет прежние пути. Для комнаты, найденной по cookie, `roomId`
  можно не дублировать; если он передан, он должен совпадать.
- WebSocket `/ws?roomId=<id>` резолвит комнату по cookie и query; сокеты
  группируются по `roomId + sessionId`, рассылка `room:state` идёт только
  участникам комнаты. Соединение держит lease на комнату.
- Переключение комнаты = новый вход в другой вкладке; клиент сбрасывает
  локальное состояние, ключи `localStorage` включают `roomId` (камера, панели,
  тема, открытый лист, прочитанные события).

### 4.4 Управление комнатами

Реализован CLI, веб-админки нет:

```text
npm run rooms:init
npm run rooms:create -- --name "..." --system pbta-2d6
npm run rooms:create -- --name "..." --system nechronica
npm run rooms:create -- --name "..." --system bleach-wtm
npm run rooms:list
npm run rooms:disable -- <room-id>
npm run rooms:enable -- <room-id>
npm run rooms:archive -- <room-id>
npm run rooms:delete -- <room-id> [--force] [--yes] [--no-backup]
```

- `create` атомарен: временный `rooms/.creating-*`, затем rename; запись в
  каталог появляется только после успешного создания и проверки системы.
  Пароль вводится скрыто в TTY или одной строкой через stdin; кода в аргументах
  нет, чтобы он не попал в историю shell.
- `list` не печатает коды, HMAC и хэши. `archive` создаёт финальную копию,
  закрывает соединения и сохраняет данные.
- `delete` удаляет каталог комнаты и запись каталога. Активная или отключённая
  комната требует `--force`; архивная удаляется без него. Подтверждение — точный
  ID комнаты либо `--yes`. По умолчанию создаётся финальная копия, а все backups
  переносятся в `data/deleted-rooms/<id>-<время>/` с `room.json`;
  `--no-backup` отключает только новую финальную копию. Копию можно восстановить
  в новую комнату той же системы через `backup:restore --accept-room-mismatch`.
- Каталог читается на каждом запросе, поэтому изменения статуса видны
  работающему серверу без перезапуска.

### 4.5 Изоляция данных

- Каждый ресурс принадлежит комнате: файл лежит в `rooms/<id>/assets/<asset-id>`.
- Выдача файла: сначала проверка строки `assets` в БД **этой** комнаты, затем
  чтение файла. Знание ID чужого ресурса бесполезно.
- Удаление проверяет ссылки (`board_objects`, `notes`, `note_assets`,
  `character_sheets`, `character_abilities`) в пределах комнаты.
- Дедупликация SHA-256 — внутри комнаты (`UNIQUE(sha256, mime_type)` уже это даёт).
- Листы фильтруются по комнате (файл БД) и по `system_id/system_version`.
- История бросков и WebSocket-рассылка — только в пределах комнаты.
- Сессии привязаны к комнате; чужой `roomId` в куке не даёт доступа.

### 4.6 Отложенная загрузка модулей (реализовано на этапе 5)

**Метаданные.** `src/modules/manifest.ts` — единственный источник доверенных
метаданных:

```ts
interface SystemMetadata {
  id: string;            // 'pbta-2d6' | 'nechronica' | 'bleach-wtm'
  version: string;       // '1.0.0' | '1.1.0' | '1.2.0' | '1.3.0'
  name: string;          // отображаемое имя
  sheetSchemaVersion: number;
  capabilities: { battleMap: boolean; tokens: boolean };
}
```

`findSystemMetadata(id, version)` возвращает запись только при точном совпадении
пары. `findLatestSystemMetadata(id)` используется лишь там, где нужен выбор
системы для новой комнаты, а не runtime-загрузка. `systemMetadataOptions()` даёт
список для селектора. `src/modules/registry.ts` остаётся совместимым фасадом над
манифестом и не импортирует реализации.

**Клиент.** Контракт — `src/modules/client-contract.ts`:

```ts
interface SystemClientModule {
  mount(context: SystemClientContext): void | Promise<void>;
  dispose(): void;
  /** Модуль сам рисует шапку имени/портрета; ядро не дублирует её. */
  readonly ownsProfile?: boolean;
}
interface SystemClientFactory {
  createClientModule(): SystemClientModule;
}
```

- `loadSystemClient(id, version)` — явная карта
  `pbta-2d6@1.0.0 → () => import('./system/pbta-2d6/client.js')`,
  `nechronica@1.0.0 → () => import('./system/nechronica/client.js')`,
  `nechronica@1.1.0 → () => import('./system/nechronica/client-1.1.0.js')`,
  `nechronica@1.2.0 → () => import('./system/nechronica/client-1.2.0.js')`,
  `nechronica@1.3.0 → () => import('./system/nechronica/client-1.3.0.js')`,
  `bleach-wtm@1.0.0 → () => import('./system/bleach-wtm/client.js')`,
  `bleach-wtm@1.1.0 → () => import('./system/bleach-wtm/client-1.1.0.js')`,
  `bleach-wtm@1.2.0 → () => import('./system/bleach-wtm/client-1.2.0.js')` и
  `bleach-wtm@1.3.0 → () => import('./system/bleach-wtm/client-1.3.0.js')`.
- Кэшируется **Promise кода**, а не экземпляр UI. Фабрика создаёт новый
  `SystemClientModule` на комнату; состояние комнаты никогда не живёт в
  module-level переменных.
- `SystemHost` (`src/modules/client-host.ts`) владеет поколением загрузки и
  актуальным `roomId`. При активации:
  1. если ключ комнаты и пары совпадает с текущим — возвращает
     `already-mounted`;
  2. иначе увеличивает поколение и запускает загрузку;
  3. после `await` проверяет, что поколение и `roomId` всё ещё актуальны;
     устаревший результат получает `stale` и не монтируется;
  4. при смене системы/комнаты или logout вызывается `dispose()` прежнего
     экземпляра.
- `dispose()` модуля обязан убрать свои DOM-узлы, слушатели, таймеры и
  Konva-объекты, отписаться от событий. Общие обработчики ядра не удаляются.
- Ошибка импорта или неподдерживаемая версия возвращает `status: 'error'`,
  показывается сообщением и в панели листа (`systemLoadError`); fallback на
  «последнюю» или другую версию запрещён. Повторная активация той же
  неподдерживаемой пары не выполняется на каждом кадре состояния.
- `src/client/app.ts` синхронизирует модуль в `updateBoard` через
  `syncSystemModule()`; быстрый переход Nechronica → PbtA не монтирует
  устаревший чанк.

**Сервер.** Контракт — `server/system-contract.ts`:

```ts
interface SystemServerModule {
  id: string;
  version: string;
  advancedSheet: boolean;
  sheetDefaults(): SystemSheetDefaults;
  applySheetChanges?(...): ...;
  executeSheetCommand?(...): ...;
  handlesRollCommand?(type: string): boolean;
  createRoll?(context: SystemRollContext): DiceRollEntry;
  migrateRoomSheets?(...): SystemRoomMigrationReport;
  verifyRoomSheets?(...): ...;
}
```

- `server/system-registry.ts` — явная карта
  `pbta-2d6@1.0.0 → () => import('./modules/pbta-2d6/server.js')`,
  `nechronica@1.0.0 → () => import('./modules/nechronica/server.js')`,
  `nechronica@1.1.0 → () => import('./modules/nechronica/server-1.1.0.js')`,
  `nechronica@1.2.0 → () => import('./modules/nechronica/server-1.2.0.js')`,
  `nechronica@1.3.0 → () => import('./modules/nechronica/server-1.3.0.js')`,
  `bleach-wtm@1.0.0 → () => import('./modules/bleach-wtm/server.js')`,
  `bleach-wtm@1.1.0 → () => import('./modules/bleach-wtm/server-1.1.0.js')`,
  `bleach-wtm@1.2.0 → () => import('./modules/bleach-wtm/server-1.2.0.js')` и
  `bleach-wtm@1.3.0 → () => import('./modules/bleach-wtm/server-1.3.0.js')`.
- Promise загрузки кэшируется на процесс. Несколько комнат одной системы
  переиспользуют код, но получают независимый `RoomStore`/контекст; глобального
  «текущего store» нет.
- При старте сервер не импортирует реализации. `prepareRoomSystem` вызывается
  при авторизации/первой системной операции; `executeSheetCommand` сначала
  проверяет метаданные, затем лениво загружает реализацию по точной паре.
- Capabilities — серверный источник истины. `battleMap: true` у Nechronica и
  Bleach-WTM, `tokens: true` у них же; PbtA получает `false`. `RoomStore`,
  HTTP и WebSocket проверяют capability перед боевой картой и командами
  токенов, а клиентские значения в команде не учитываются.
- Ошибки: `SystemModuleUnavailableError` с кодом `SYSTEM_VERSION_UNSUPPORTED`
  для неизвестного ID или несовпадающей версии; сообщение содержит пару и
  предложение контролируемой миграции. Загрузка никогда не подменяет версию.
- Код системы нельзя выгрузить из памяти Node: это осознанное ограничение.
  Один экземпляр кода обслуживает все комнаты версии; выгрузка не обещается.

**Версии.** Точная пара обязательна. Если комната закреплена за версией,
которой нет в сборке, сервер отказывает в системной операции, а клиент
показывает понятную ошибку. Новая версия не подхватывается автоматически;
переход существующей комнаты — только через явную контролируемую миграцию с
резервной копией (`npm run rooms:migrate-system`, этап 9). Бросок Nechronica
1d10 выбирает механику по закреплённой паре комнаты: `handlesRollCommand`
PbtA не принимает `dice:nechronica`, замороженный 1.1.0 не имеет `createRoll`,
модуль 1.2.0 дополнительно сверяет `activeSystem`, а 1.3.0 принимает ещё и
`dice:reroll` с серверной загрузкой исходного события.

---

## 5. План перехода

### Этап 1. Боевая карта (выполнено)

- Причина: на узкой ширине группа «Боевая карта» переносится в меню «Ещё».
  `toggleMenu` вызывал `closeMenus()`, который скрывал родительское меню, а
  вложенное меню оставалось внутри `display: none`.
- Исправление: `menuIsWithin()` в `src/shared/menu.ts`; `closeMenus(keep?)`
  сохраняет открываемое меню и его предков; `toggleMenu` передаёт `menu`.
- Тест: сценарий 29 в `server/ux.test.ts`; ручная проверка на 900 и 1400 px.
- Затрагиваемые файлы: `src/shared/menu.ts`, `src/client/app.ts`, `server/ux.test.ts`.
- БД/API/WebSocket не менялись.

### Этап 2. Закрепление системы за комнатой (выполнено)

Файлы: `server/store.ts`, `server/index.ts`, `server/sheets.ts`,
`server/board.ts`, `src/client/app.ts`, `src/pages/index.astro`,
`src/shared/board.ts`, `src/styles/global.css`, `server/system.test.ts` и
существующие тесты.

- БД: `room.system_id`, `room.system_version`, `room.module_config_json`,
  `room.system_fixed`; миграция из `active_system_id/version` только при полной
  известной паре; триггеры неизменяемости и парной целостности.
- API/WS: `room:system:initialize` и `PUT /api/room/system` выполняют выбор один
  раз; `room:system:set` всегда возвращает `409 ROOM_SYSTEM_IMMUTABLE`;
  системные несовпадения — `409 SYSTEM_MISMATCH`.
- UI: селектор показывается только до фиксации; после неё — read-only название и
  версия. Смена системы через интерфейс невозможна.
- Данные: листы другой системы сохраняются, но скрываются из снимка, списков,
  HTTP API и редактирования. Новые системные броски и способности получают
  `system_id/version` от сервера; свободные броски — `NULL/NULL`; исторические
  записи помечаются и не запускают механику.
- Тесты: миграция копии реальной базы, идемпотентность, сохранение ID, режим
  «без системы», триггеры, отказы HTTP/WS, изоляция листов/истории и
  backup/restore. Ручная проверка комнат Nechronica/PbtA и двух браузеров
  остаётся финальным чек-листом.
- Готово: `systemId/version` нельзя изменить ни командой, ни обычным UPDATE;
  данные и ID сохраняются.

### Этап 3. Изоляция данных комнаты (выполнено)

Файлы: `server/room-storage.ts` (новый), `server/room-migrate.ts` (новый),
`server/store.ts`, `server/assets.ts`, `server/index.ts`, `server/auth.ts`,
`server/backup-lib.ts`, `server/backup.ts`, `server/sheets.ts`,
`src/modules/registry.ts`, `src/modules/system/*/module.ts`, `src/shared/board.ts`,
`src/client/app.ts`, `package.json` и тесты.

- БД: `participants`, `sessions.participant_id`; старые `sessions.id` стали
  `participants.id`. Один участник может иметь несколько сессий.
- Хранилище: `data/rooms/default/{room.sqlite,assets,backups}`; постоянный ID
  `default` и версия раскладки — в `data/storage.json`. `APP_DATA_DIR` остаётся
  корнем. Сервер отказывается стартовать со старой раскладкой.
- Миграция: `npm run room:migrate` при остановленном сервере. Создаёт полную
  копию `data/`, переносит БД через SQLite backup API, копирует assets и backups,
  проверяет `integrity_check`, `foreign_key_check`, количество строк, размеры и
  SHA-256, открывает `RoomStore` и создаёт проверочную копию. Маркер пишется
  последним; старые файлы не удаляются. Повторный запуск идемпотентен.
- Ресурсы: `RoomStore.assetsDir` и `RoomStore.backupsDir` принадлежат экземпляру;
  SHA-256-дедупликация и проверка ссылок — в пределах комнаты.
- WS: соединения по-прежнему ключуются `sessionId`, но рассылка и `participants`
  дедуплицируются по `participantId`; закрытие одной сессии не затрагивает другие.
- Боевая карта: `capabilities.battleMap` в `SystemModuleDescriptor`; Nechronica —
  `true`, PbtA — `false` (позже `true` также получил Bleach-WTM). Сервер проверяет capability через `RoomStore`, а не
  доверяет клиентскому `systemId`/полям команды. Старая PbtA-сцена `battle`
  переводится на `board` при открытии, данные сцены сохраняются.
- Не реализовано намеренно: `catalog.sqlite`, CLI комнат, многокомнатная cookie-
  модель и авторизация, LRU, динамическая загрузка модулей, перенос листов между
  комнатами. `ROOM_CODE`, `GM_PASSWORD`, `ROOM_NAME` остаются в `.env`.
- Тесты: `server/room-store.test.ts`, `server/participants.test.ts`,
  `server/room-storage.test.ts`, `server/battle-capability.test.ts` и обновлённые
  регрессионные наборы.
- Готово для следующего этапа: можно создать второй `RoomStore` с другим каталогом
  без изменения глобальных настроек; маршрутизация нескольких комнат ещё не
  реализована.

### Этап 4. Несколько комнат на одном сервере (выполнено)

Файлы: `server/catalog.ts`, `server/room-manager.ts`, `server/room-admin.ts`,
`server/rooms.ts`, `server/catalog-backup.ts`, `server/catalog-cli.ts`,
`server/config.ts`, `server/auth.ts`, `server/index.ts`, `server/backup-lib.ts`,
`server/backup.ts`, `src/client/app.ts`, `src/shared/sheet-ui.ts`, `package.json`,
тесты и документация.

- Каталог: `catalog.sqlite` с HMAC-кодом, scrypt-паролем, статусами
  `active/disabled/archived`, `created_at/updated_at`; `server-secret` 32+ байт
  с правами `0600`.
- Инициализация: `rooms:init` идемпотентно регистрирует существующую `default`
  из `.env` и не меняет код, пароль, имя или систему.
- CLI: `create/list/disable/enable/archive/delete`; атомарное создание, скрытый ввод
  пароля, код показывается один раз, архив создаёт финальную копию, удаление
  сохраняет backups в `data/deleted-rooms/`.
- `RoomManager`: ленивое открытие, явный каталог комнаты, проверка статуса и
  системной пары, path traversal, LRU, refcount/leases, лимит `MAX_OPEN_ROOMS`.
- Авторизация: код выбирает комнату, GM-пароль проверяется только для GM,
  cookie `tb_session_<roomId>` с `HttpOnly`/`SameSite=Strict`/`Secure` при HTTPS.
- Клиент: `/room/<room-id>`, `apiUrl`/`assetUrl` с roomId, WS `?roomId=`,
  room-scoped `localStorage` (камера, zoom, панели, открытый лист, тема,
  прочитанные события).
- Изоляция: HTTP/WS полностью разделены по комнатам; `roomId` проверяется по
  каталогу и сессии; изображения дедуплицируются внутри комнаты; удаление
  проверяет ссылки только этой комнаты.
- Backup: manifest v2 с `roomId/roomName/systemId/systemVersion/schemaVersion`
  и checksums; `backup --room`, `backup:list --room`, `backup:restore --room`;
  v1 читается и восстанавливается с явной комнатой. Отдельно `catalog:backup`
  сохраняет каталог + секрет, `install:backup` — полную установку.
- Обнаружение статусов: каталог читается на каждом запросе; WS-таймер закрывает
  сокеты отключённых/архивированных комнат без перезапуска.
- Тесты: `catalog.test.ts`, `room-manager.test.ts`, `room-admin.test.ts`,
  `multi-room.test.ts`, `catalog-backup.test.ts` и обновлённые backup/sheets/theme.
- Ручная проверка: live-скрипт на реальном сервере (три комнаты, изоляция,
  запрет боевой карты PbtA, logout) и Chrome/CDP с двумя вкладками, двумя
  cookie, room-scoped темой и сохранением сессии после перезагрузки.
- Не реализовано намеренно на этапе 4 (динамический `import()` добавлен на
  этапе 5): веб-админка, перенос персонажей/листов между комнатами,
  конвертация систем, несколько систем в одной комнате.

### Этап 5. Отложенная загрузка модулей (выполнено)

Файлы:

- Метаданные и контракты: `src/modules/manifest.ts`, `src/modules/registry.ts`,
  `src/modules/module.ts`, `src/modules/system/*/module.ts`,
  `src/modules/system/pbta-2d6/schema.ts`,
  `src/modules/system/nechronica/schema.ts`,
  `src/modules/system/nechronica/schema-1.1.0.ts`,
  `src/modules/system/nechronica/roll.ts`, `src/modules/client-contract.ts`,
  `src/modules/client-registry.ts`, `src/modules/client-host.ts`,
  `server/system-contract.ts`, `server/system-registry.ts`.
- Клиентские реализации: `src/modules/system/pbta-2d6/client.ts`,
  `src/modules/system/nechronica/client.ts`,
  `src/modules/system/nechronica/client-1.1.0.ts`,
  `src/modules/system/nechronica/client-1.2.0.ts`,
  `src/modules/system/nechronica/client-1.3.0.ts`,
  `src/modules/system/bleach-wtm/client.ts`,
  `src/modules/system/bleach-wtm/client-1.1.0.ts`,
  `src/modules/system/bleach-wtm/client-1.2.0.ts`,
  `src/modules/system/bleach-wtm/client-1.3.0.ts`,
  `src/modules/system/bleach-wtm/catalog-ui.ts`, `src/client/sheet-dom.ts`,
  `src/client/app.ts`, `src/pages/index.astro`.
- Серверные реализации: `server/modules/pbta-2d6/server.ts`,
  `server/modules/nechronica/server.ts`,
  `server/modules/nechronica/server-1.1.0.ts`,
  `server/modules/nechronica/server-1.2.0.ts`,
  `server/modules/nechronica/server-1.3.0.ts`,
  `server/modules/bleach-wtm/server.ts`,
  `server/modules/bleach-wtm/server-1.1.0.ts`,
  `server/modules/bleach-wtm/server-1.2.0.ts`,
  `server/modules/bleach-wtm/server-1.3.0.ts`, `server/bleach-catalog.ts`,
  `server/bleach-visibility.ts`, `server/initiative.ts`.
- Интеграция: `server/store.ts`, `server/room-manager.ts`,
  `server/room-admin.ts`, `server/sheets.ts`, `server/index.ts`,
  `server/system-migrate.ts`, `server/instance-lock.ts`.
- Общее: `src/shared/dice.ts` (свободные кубики вынесены из PbtA),
  `src/shared/bleach-catalog.ts` (модель комнатного каталога Bleach-WTM).
- Тесты: `server/system-loading.test.ts`, `server/production-split.test.ts`,
  `server/nechronica-sheet.test.ts`, `server/nechronica-roll.test.ts`,
  `server/nechronica-migration.test.ts`, `server/bleach-v3.test.ts`,
  `server/bleach-v4.test.ts`, `server/bleach-initiative.test.ts`,
  `server/bleach-npc-visibility.test.ts` и обновлённые
  `features/nechronica-battle/system/ux/sheets` тесты.

Что сделано:

- БД не меняется; закреплённая пара `room.system_id/system_version` уже была.
- Ядро не импортирует реализации ни на клиенте, ни на сервере. Метаданные
  доступны до входа; селектор системы строится из `systemMetadataOptions()`.
- Клиентский контракт: `mount(context)`/`dispose()`. `SystemHost` создаёт новый
  экземпляр на комнату, кэширует Promise кода по `id@version`, защищает от
  гонок поколением загрузки и актуальным `roomId`.
- Серверный контракт покрывает валидацию листа, системные команды, расчёт
  бросков, проверки действий и системные события. `executeSheetCommand` стал
  асинхронным: сначала метаданные, затем ленивая загрузка реализации.
- Capabilities — серверный источник истины; на момент этапа `battleMap` был
  только у Nechronica, позже добавлен Bleach-WTM; регрессии нет. Общая история, лимит 10 и `rerollOf` не менялись; системная
  атрибуция событий остаётся на сервере.
- Production: клиент даёт отдельные динамические чанки PbtA (~15 КБ) и
  Nechronica (~1–24 КБ по версиям) плюс entry ~293 КБ; сервер — отдельные файлы
  модулей, `ERR_MODULE_NOT_FOUND` в production не возникает. Замеры — после
  `npm run build`, hashed-имена меняются.
- Тесты: метаданные без реализаций, точные версии, неизвестный ID/версия,
  capabilities, frontend/backend loaders, кэш Promise, `mount/dispose`, гонки,
  ошибки импорта, изоляция комнат, PbtA/Nechronica, запрет PbtA-команд в
  Nechronica, `battleMap`.
- Live-проверка: production-сервер `node dist-server/server/index.js` с
  временным каталогом; PbtA-бросок, отказ PbtA в Nechronica, свободный бросок,
  создание листа, изоляция комнат. Browser E2E: headless Chrome/CDP, две
  вкладки с разными комнатами; PbtA-комната грузит только PbtA-чанк и скрывает
  боевую карту, Nechronica-комната грузит только Nechronica-чанк и показывает
  боевую карту GM; console errors/exceptions пусты.
- Не реализовано намеренно: новые системы и механика Nechronica, маркетплейс,
  сторонние плагины, выгрузка ES-модулей, отдельные процессы, автообновление
  версий, перенос персонажей, контролируемая миграция версии.

### Этап 6. Перенос существующей комнаты и backup/restore (выполнено)

Файлы: `server/room-admin.ts`, `server/catalog.ts`, `server/backup-lib.ts`,
`server/backup.ts`, `server/catalog-backup.ts`, `server/catalog-cli.ts`,
`README.md`.

- `rooms:init` регистрирует существующую `rooms/default` без перемещения данных;
  повторный запуск идемпотентен и не меняет секреты.
- Backup: manifest v2 (`roomId`, `roomName`, `systemId/version`, schema version,
  checksums); restore legacy v1 в явно выбранную комнату.
- Restore проверяет комнату и систему до изменений, создаёт `pre-restore-*` и
  откатывается при ошибке. Другие комнаты не затрагиваются.
- Каталог и `server-secret` копируются только вместе; restore каталога — при
  остановленном сервере.
- Полная копия установки создаётся и проверяется; автоматического полного
  restore нет, порядок описан в README.
- Тесты: `backup.test.ts`, `room-admin.test.ts`, `catalog-backup.test.ts`.

### Этап 7. Регрессия и ручная проверка (выполнено для этапа 5)

- Автотесты: все существующие + новые сценарии этапов 2–6; последний полный
  прогон — 352 теста, 0 ошибок. `server/system-loading.test.ts` — 13 тестов
  этапа 5, `server/nechronica-sheet.test.ts` — 56 сценариев Nechronica 1.3.0,
  `server/nechronica-roll.test.ts` — 23 сценария броска и переброса 1d10,
  `server/production-split.test.ts` — проверка фактического production output.
- Ручные проверки: live-скрипт на реальном production-сервере с `default` (PbtA)
  и Nechronica; PbtA-бросок с системной парой, отказ PbtA-броска в Nechronica,
  свободный бросок Nechronica, изоляция комнат, создание листа и отказ
  PbtA-способности. Chrome/CDP: две вкладки с разными комнатами, PbtA-чанк только
  в PbtA-комнате, Nechronica-чанк только в Nechronica-комнате, боевая карта
  только у Nechronica GM; console errors/exceptions пусты.
- Метрики: процесс при 0 открытых комнатах — около 67 MB RSS; при одной — около
  85 MB; при двух — около 53–86 MB в зависимости от момента замера; при трёх —
  около 71 MB. После закрытия сокетов комнатные SQLite закрываются, число
  файловых дескрипторов возвращается к базовому. Значения ориентировочные,
  память Node/sqlite освобождается не мгновенно.
- Production-чанки: entry ~293 КБ, PbtA ~15 КБ, Nechronica 1.0.0 ~1 КБ,
  Nechronica 1.1.0 ~23 КБ, Nechronica 1.2.0 ~24 КБ, Nechronica 1.3.0 ~20 КБ;
  hashed-имена меняются при
  сборке.
- `npm run typecheck`, `npm test`, `npm run build` проходят; `npm audit
  --omit=dev` показывает 9 high в транзитивном `picomatch` (build-time цепочка
  Astro/Vite, исправление требует несовместимого изменения Astro); чек-лист
  изоляции закрыт.
- Остаётся периодическая визуальная проверка вёрстки, перетаскивания панелей и
  Konva в обычном браузере.

### Этап 8. Nechronica 1.1.0 — полноценный лист (выполнено; версия заморожена)

- Реестр содержит `nechronica@1.1.0` (`sheetSchemaVersion: 2`) рядом с
  `nechronica@1.0.0`. `findLatestSystemMetadata` выбирает старшую semver-версию,
  поэтому на этом этапе новые комнаты создавались на 1.1.0, а старые
  открывались точным загрузчиком без автоматической миграции. С этапа 10
  была актуальна 1.2.0, с этапа 11 — 1.3.0; 1.2.0 и 1.1.0 остаются рабочими
  замороженными версиями.
- `src/modules/system/nechronica/schema-1.1.0.ts` — замороженная копия схемы 2
  `NechronicaSheetData` с профилем, способностями, четырьмя зонами тела, узами,
  info и памятью. Актуальная схема 3 живёт в `schema.ts`; PbtA-поля не
  используются ни в одной из них.
- Данные 1.1.0 хранятся в `character_sheets.system_data_json`; PbtA продолжает
  использовать `characteristics_json`, `fate` и `character_abilities`. Схема
  листа версионируется отдельно от версии модуля и поддерживает аддитивные
  миграции.
- Сервер (`server/modules/nechronica/server-1.1.0.ts`) разделяет value-команды
  (`ap`, `used`, `destroyed`, `madness`, `reset-used`, `reference`) и
  structural-команды (`profile`, `info`, `create`, `update`, `delete`,
  `reorder`). Проверяются система/версия, лист, роль, назначение, поля,
  коллекция/зона и изображение комнаты.
- AP меняется только вручную. Deployment и Одобрение — в редактировании;
  Used, Destroyed и четыре очка безумия независимы. Broken Heart выводится из
  всех четырёх флажков и не хранится.
- Клиент (`src/modules/system/nechronica/client-1.1.0.ts`) рисует постоянную
  шапку и пять вкладок, объявляет `ownsProfile: true`, раскрывает длинные
  эффекты, показывает алую заливку Broken Heart, открывает существующую панель
  Personal Notes и отправляет справочные карточки в общую историю.
- `dice_rolls` получила `kind: 'sheet-reference'` и `reference_json`.
  Миграция CHECK сохраняет все колонки, включая системную атрибуцию. Лимит 10
  событий и `rerollOf` не меняются.
- `getAssetUsage`/`isAssetUsedBySheet` рекурсивно сканируют `system_data_json`
  и учитывают вложенные массивы; новый вид — `sheet-system`, удаление
  используемого изображения блокируется.
- Тесты: `server/nechronica-sheet.test.ts` — 55 отдельных сценариев; обновлены
  `system-loading`, `nechronica-battle`, `room-admin` и `production-split`.
  Последний полный прогон — 352 теста, 0 ошибок; typecheck и build проходят,
  audit показывает только build-time `picomatch` (см. этап 7).
- Ограничения: правила бросков, автоматизация AP/эффектов/Broken Heart/
  безумия, справочник частей тела, инициатива, боевые манёвры и взаимодействие
  с боевой картой не реализованы. Меню бросков Nechronica остаётся заглушкой.
  Бросок 1d10 появился только в 1.2.0 (этап 10).

### Этап 9. Массовая миграция системных комнат (выполнено)

- Причина: лист и история бросков привязаны к точной паре
  `systemId@systemVersion`. После появления `nechronica@1.1.0` комнаты 1.0.0
  оставались рабочими, но их листы нельзя было обновить без отдельной
  операции; `NULL`/частичный `system_data_json` молча заменялся defaults, а
  будущая схема показывалась пустым листом.
- `src/modules/system/nechronica/schema.ts` получила аддитивную идемпотентную
  `migrateNechronicaSheetData`, `isCurrentNechronicaSheetData` и
  `NechronicaSheetSchemaError`. `null`, пустой JSON и старая схема дают полный
  объект актуальной схемы (сейчас 3); неизвестные поля сохраняются; будущая
  схема и повреждённый JSON прерывают операцию с ожидаемой/фактической версией.
- `RoomStore.migrateRoomSystemAndSheets` меняет версию комнаты и все листы
  системы в одной транзакции, временно снимая и пересоздавая
  `room_system_immutable`. Ошибка откатывает версию, листы и триггеры.
- `SystemServerModule.migrateRoomSheets`/`verifyRoomSheets` — системный хук;
  реализован в `nechronica@1.1.0` и `nechronica@1.2.0` со своими схемами.
  `server/index.ts` вызывает его при подготовке комнаты, чтобы уже закреплённая
  комната исправляла старые листы без ручного вмешательства, но без смены версии.
- `server/system-migrate.ts` и `npm run rooms:migrate-system` обновляют все
  комнаты одной системы (`active`/`disabled`/`archived`) до latest или `--to`.
  `--dry-run` только читает; `--yes` отключает подтверждение; понижение версии
  и неизвестная версия запрещены; PbtA и другие системы не затрагиваются.
- Безопасность: обязательная проверка `data/server.lock`, копия каталога с
  `server-secret`, `raw`-копия каждой комнаты, staged-миграция на копиях,
  `integrity_check`, `foreign_key_check`, проверка листов и ресурсов,
  атомарная замена `room.sqlite`, одна транзакция каталога, полный rollback при
  любой ошибке, журнал `data/backups/system-migrations/<timestamp>/journal.json`.
  Копии и журнал не удаляются.
- `server/instance-lock.ts` создаёт lock при production-старте и снимает его по
  `SIGINT`/`SIGTERM`; устаревший lock удаляется, живой процесс блокирует CLI.
- Тесты: `server/nechronica-migration.test.ts` — 10 сценариев листа и 21
  сценарий массового обновления/регрессии (включая воспроизведение исходного
  `SYSTEM_MISMATCH`). Полный прогон — 352 теста, 0 ошибок; typecheck и build
  проходят, audit показывает только build-time `picomatch`.
- Ограничения: миграция только офлайн, автоматического онлайн-переключения нет;
  очистка старых копий и журналов остаётся ручной.

### Этап 10. Nechronica 1.2.0 — доработка листа и бросок 1d10 (выполнено)

- Реестр содержит `nechronica@1.2.0` (`sheetSchemaVersion: 3`) рядом с
  замороженными `1.1.0` (схема 2) и `1.0.0` (схема 1). `schema.ts` — схема 3,
  `schema-1.1.0.ts` — замороженная копия схемы 2; клиенты и серверы версий
  разнесены по файлам `*-1.1.0.ts`/`*-1.2.0.ts`.
- Единственное изменение схемы — необязательный `Memory.imageAssetId`; миграция
  `1/2 → 3` заполняет отсутствующее значение `null`.
- Лист: центрированные вкладки, один портрет/имя в заголовке панели, горизонтальная
  память `изображение → название → номер → описание → действия`, общий
  `.nechronica-longtext` для длинных описаний с внутренней прокруткой и
  раскрытием. `Used` приглушает строку, `Destroyed` имеет приоритет и
  зачёркивает текст.
- История: snapshot `sheet-reference` хранит `imageAssetId`; `getAssetUsage`
  сканирует `reference_json` и возвращает `dice-reference`, поэтому ресурс
  старой карточки нельзя удалить.
- Бросок: `calculateNechronicaRoll` — один d10 и целочисленный бонус; натуральная
  1 — критический провал с итогом 1, натуральная 10 — критический успех с итогом
  10, бонус игнорируется; обычный итог не ограничивается, `≤5` — провал, `≥6` —
  успех. `server-1.2.0.ts` реализует `handlesRollCommand('dice:nechronica')` и
  `createRoll` с `crypto.randomInt`; клиент передаёт только бонус/actorId.
- Событие хранится в `dice_rolls` с `kind = 'nechronica'`, натуральным броском,
  бонусом, итогом, категорией, критическим статусом, автором и временем. CHECK
  расширен аддитивно; лимит истории остаётся 10.
- Изоляция: PbtA не объявляет `dice:nechronica`, 1.1.0 не имеет `createRoll`, а
  1.2.0 сверяет `activeSystem`; клиентский `systemId` не учитывается.
- Тесты: `server/nechronica-sheet.test.ts` — 55 сценариев,
  `server/nechronica-roll.test.ts` — 13 сценариев; полный прогон — 352 теста,
  0 ошибок; typecheck и production build проходят, audit показывает только
  build-time `picomatch`.
- Ограничения: только один d10 с бонусом; других кубиков, формул и боевых
  манёвров нет.

### Этап 11. Nechronica 1.3.0 — компактные описания и переброс за Безумие (выполнено)

- Реестр содержит `nechronica@1.3.0` (`sheetSchemaVersion: 3`) рядом с
  замороженными `1.2.0` (схема 3), `1.1.0` (схема 2) и `1.0.0` (схема 1).
  Клиент и сервер вынесены в `client-1.3.0.ts`/`server-1.3.0.ts`; схема не
  менялась, миграция листов не требуется. Новые комнаты создаются на 1.3.0.
- Описания способностей, частей тела, уз, воспоминаний и справочных карточек
  используют общий `.nechronica-longtext`: `max-width: 400px`, центрирование
  блока, текст слева, три строки (`4.2em` при `line-height: 1.4`), внутренняя
  прокрутка и существующее раскрытие. Память сохраняет горизонтальный порядок
  `миниатюра → название → номер → описание → действия`, центрируется
  (`justify-content: center`) и сжимается на 720 px без вертикального стека.
- `dice:reroll` принимает только `rollId`. Сервер загружает исходное событие из
  SQLite, проверяет `kind = 'nechronica'`, точную пару комнаты и право
  автора/актора/GM; клиентские результат, бонус, автор, категория и системная
  принадлежность отклоняются. Повторный бросок использует сохранённый бонус,
  сохраняет критические правила натуральных 1/10, записывает новое событие с
  `rerollOf` и не удаляет исходное. Лучший результат не выбирается.
- Переброс не пишет лист: Безумие, флажки уз, Current AP и остальные значения
  не меняются, оплата Безумием выполняется вручную. Кнопка показывается только
  у неисторического `kind = 'nechronica'` её автору, актору или GM; карточка
  переброса получает бейдж «Переброс».
- Изоляция: `1.2.0` не объявляет `dice:reroll` и остаётся замороженной; PbtA
  отклоняет `dice:reroll`, `sheet-reference` и свободные броски не получают
  кнопку. Общий лимит истории 10 и `rerollOf` не меняются.
- Тесты: `server/nechronica-roll.test.ts` — 23 сценария (10 перебросов,
  включая WebSocket-синхронизацию и неизменность листа),
  `server/nechronica-sheet.test.ts` — 56 сценариев (включая статическую
  проверку вёрстки и условий кнопки), обновлены `system-loading`,
  `production-split`, `room-admin` и `nechronica-battle`. Полный прогон —
  363 теста, 0 ошибок; typecheck и build проходят. На момент этапа 11 audit
  показывал 9 high в build-time `picomatch`; на этапе 7 повторная проверка
  lockfile (уже разрешает `picomatch` 4.0.7) даёт 0 уязвимостей.
- Массовая миграция: `rooms:migrate-system` переводит все Nechronica-комнаты
  (включая `1.1.0`/`1.2.0`) на 1.3.0 с копиями каталога и комнат, staged-проверками и журналом; PbtA не затрагивается.

### Этап 12. Безопасная очистка кодовой базы (выполнено)

- **Git и реальные данные.** Каталог `data.pre-migration-2026-11-13T02-27-30Z/`
  содержал реальную комнату. Его `room.sqlite` прошёл `integrity_check = ok`,
  содержимое сохранено в `data/legacy-backups/`, а также в отдельной копии вне
  репозитория. Из Git index каталог убран через `git rm --cached`; `data/`
  целиком игнорируется. История Git не переписывалась: старые blob-объекты
  остаются в прошлых коммитах.
- **Шрифты и мусор.** Удалена дублирующая папка `Caveat/`: runtime использует
  только `public/fonts/Caveat-VariableFont_wght.ttf` и `OFL.txt`. Удалены
  локальные `.DS_Store` и пустая `.continue/`.
- **Мёртвый код.** Удалены неиспользуемые `safeEqual`, старый `isRoomId` из
  `room-manager.ts`, `boardFontClass`, `installedRoomDirectories`,
  `SHORT_ROOM_CODE_PATTERN`, `.sheet-ability-apply-row` и
  `src/modules/system/nechronica/module.ts`. Замороженные версии систем,
  схемы, loaders и миграции не тронуты.
- **Общие helper-ы.** `BoardCommandError` вынесен в `server/errors.ts`;
  `owns`/`objectValue`/`text` — в `server/validation.ts`;
  `constantTimeEqual` — в `server/crypto.ts`; `normalizeOrigin` — в
  `server/origin.ts`; `ask`/`confirm` — в `server/cli.ts`; тестовые
  `configFor`/`pngFixture`/`multipart`/`nextMessage` — в
  `server/test-helpers.ts`; шаблон ID комнаты — в `src/shared/room.ts`.
  Поведение и timing-safe сравнения сохранены, циклических импортов нет.
- **`room:closed`.** Клиент различает серверное закрытие комнаты и больше не
  показывает «недействительную сессию»: причина (`disabled`/`archived`)
  переводится в безопасный текст, WebSocket и таймер переподключения
  останавливаются, другие вкладки и комнаты не затрагиваются.
- **Состояние комнаты.** `closeWorkspace` сбрасывает `viewingBattle`,
  `cropMode`, `lastBoardScene`, выбранные объекты/слои/метки, состояние
  заметок, asset picker, камеру и sheet-состояние. Глобальные настройки
  браузера (тема и т.п.) не сбрасываются.
- **Ошибки авторизации.** `authenticateRoom` переводит
  `RoomUnavailableError` в безопасный `404`, `RoomConfigurationError` — в
  `409`; неожиданные ошибки пробрасываются, а не маскируются.
- **`restoreAsset`.** Компенсация после ошибки файловой системы теперь
  восстанавливает запись `assets` и связи `asset_uploaders` одной
  транзакцией; дубликаты связей не создаются, participant ID сохраняются.
- **Manifest backup.** `schemaVersion` берётся из
  `sheetSchemaVersion(systemId, systemVersion)` закреплённой системы, а не
  жёстко `1`. Версия формата копии (`BACKUP_FORMAT_VERSION = 2`), версия
  SQLite-схемы, версия системного модуля и версия схемы листа разделены;
  manifest `version: 1` по-прежнему читается.
- **Проверки.** `npm run typecheck` — 0 ошибок; `npm test` — 365 тестов,
  365 pass; `npm run build` — успешно; `npm audit --omit=dev` и полный
  `npm audit` — 0 уязвимостей (lockfile уже разрешает `picomatch` 4.0.7).
  Ручные сценарии с двумя комнатами, выходом из одной комнаты, переходом
  PbtA ↔ Nechronica, загрузкой/удалением/восстановлением изображений и
  backup/restore остаются обязательной проверкой на реальной установке.
- **Принятая модель.** Идентификация остаётся простой: код комнаты + имя +
  роль, переиспользование participant по имени и роли, комнатные cookie.
  Это решение для доверенной группы, а не незакрытая ошибка; серверные
  проверки ролей, листов, заметок, изображений, систем и изоляции комнат
  сохранены.

### Этап 13. Bleach-WTM, токены и боевая карта (выполнено)

- **Модуль.** Зарегистрирован `bleach-wtm@1.0.0`: собственные метаданные,
  клиентский и серверный загрузчики, отдельные production-чанк и серверный
  файл. Лист содержит имя и галерею изображений с одним активным изображением
  для листа и токена; на момент этапа характеристики, способности и броски ещё
  не были реализованы (полный лист добавлен в этапе 15).
- **Возможности.** В манифест добавлена `capabilities.tokens`; Bleach-WTM
  получил `battleMap: true` и `tokens: true`. `room:state` отдаёт обе
  возможности в `system.capabilities`.
- **Токены.** `server/tokens.ts` больше не требует Nechronica: общая
  подсистема включается capability и переиспользует `board_tokens`,
  Token Entity, листы, ресурсы, права, дублирование NPC и несколько
  размещений. NPC-токен Bleach-WTM получает галерею с исходным изображением,
  player-токен использует активное изображение своего листа.
- **Боевая карта.** Используются существующие `room:scene:set`,
  `room.active_scene`, снимок `battle`, предпросмотр GM и возврат на
  `board`. Игрок не может переключать сцену; сервер проверяет роль.
- **Тема.** `.bleach-wtm-theme` добавляет светлую голубую и тёмную оранжевую
  палитры и включается в `applySystemTheme()` только для активной
  Bleach-WTM. Другие системы сохраняют свои палитры.
- **Проверки.** Обновлены точные ожидания `system.test.ts` и
  `system-loading.test.ts`; `tokens.test.ts` покрывает Bleach-WTM NPC,
  player-токен, размещения и отказ PbtA; `battle-capability.test.ts` —
  capability, смену сцен GM и отказ игроку.

### Этап 14. Bleach-WTM — галерея и единое активное изображение (выполнено)

- **Хранение.** `system_data_json` получил аддитивное поле
  `images: [{ id, assetId }]`. Единственное активное изображение хранится в
  общем поле `portraitAssetId` и используется как портрет листа, изображение
  карточки токена и изображение всех размещений. `character_sheets.token_asset_id`
  остаётся в схеме для совместимости, но Bleach-WTM всегда сохраняет `NULL`.
  Старые листы читаются как пустая галерея, текущий портрет показывается первым
  элементом без перезаписи данных.
- **Миграция.** Аддитивная идемпотентная `migrateRoomSheets` объединяет прежние
  `portraitAssetId` и `tokenAssetId` в галерею без дублей, выбирает прежний
  портрет (при его отсутствии — токен), сохраняет прежнее изображение токена
  альтернативой и очищает `token_asset_id`. Файлы и существующие ID не
  пересоздаются; повторный запуск возвращает `unchangedSheetIds`.
- **Сервер.** Команда `sheet:bleach:images:set` принимает
  `{ sheetId, assetIds, selectedAssetId }`. Проверяются точная пара системы,
  права на лист, существование и доступность каждого ресурса в комнате,
  вхождение активного изображения в галерею, лимит 50 и обязательность
  активного изображения для token-листа. Хуки `prepareTokenSheet`,
  `validatePortraitAsset` и `applyTokenImage` расширяют общий системный контракт
  без копирования Nechronica/PbtA.
- **Размещения.** Board-токен резолвит
  `COALESCE(sheet.token_asset_id, source.asset_id, sheet.portrait_asset_id)`;
  при `NULL` в `token_asset_id` используется единое активное изображение.
  Смена изображения обновляет все размещения одного токена, сохраняя ID,
  координаты и размеры; новые токены и листы не создаются.
- **Клиент.** В обычном листе видно только активное изображение и компактная
  кнопка галереи со счётчиком в закреплённой шапке; полная сетка и отдельные
  блоки портрета/токена убраны.
  Компактное окно `openSheetGallery` показывает миниатюры, добавление из
  библиотеки комнаты, выбор активного, удаление привязки и метку
  «Используется». В панели токена и окне NPC кнопка «Сменить изображение»
  открывает ту же галерею связанного листа; отдельного селектора изображения
  токена и сервиса `openSheetImageChoice` больше нет.
- **Ресурсы.** Использование учитывается как `sheet-portrait`, `sheet-token`
  и `sheet-system`; удаление физического файла, на который ссылаются лист,
  галерея или токен, запрещено. Удаление привязки не удаляет файл.
- **Тема.** Светлая палитра: фон `#DCEBF5`, панели `#EAF4FA`, вторичные
  поверхности `#C5DDED`, белые карточки через `--content-surface`, акцент
  `#286FA8`. Тёмная: `#101010`/`#191919`/`#252525`/`#30251E`, оранжевый
  `#F07818`, активный `#FF9638`. `--accent-contrast` задаёт читаемый текст на
  акцентной кнопке; второй переключатель не создаётся, фон доски независим.
- **Проверки.** `server/bleach-gallery.test.ts` покрывает галерею, единое
  активное изображение, миграцию портрета и токена, права, обязательность
  изображения токена, обновление всех размещений и защиту ресурсов;
  `server/theme.test.ts` проверяет обе палитры, `--content-surface`,
  независимость фона доски и неизменность Nechronica.

### Этап 15. Bleach-WTM 1.1.0 — полный лист, d10 и Рейреку (выполнено)

- **Версии.** Зарегистрирована пара `bleach-wtm@1.1.0` с собственной схемой
  листа `2`. `bleach-wtm@1.0.0` остаётся неизменной и загружается своим точным
  клиентским и серверным загрузчиком. Новые комнаты создаются на 1.1.0; старые
  не обновляются автоматически.
- **Модель.** `schema-1.1.0.ts` хранит `reiryokuLevel`, 9 атрибутов, 26 навыков,
  модификаторы, текущие `resources`, модификатор урона, имеющийся опыт, расходы,
  способности и особые эффекты. `roll.ts` содержит чистые правила выбора, d10 и
  распределения Рейреку; эти же функции использует сервер.
- **Лист.** Шапка и ресурсы закреплены; вкладки «Приёмы», «Характеристики»,
  «Способности» и «Заметки». Имя не дублируется. В шапке видны здоровье, Реяцу,
  уровень Рейреку, скорость и особые эффекты; текущие значения меняются
  отдельно от максимумов.
- **Формулы.** HP `10 + (Рейреку + Выносливость) × 2 + мод. HP`; Реяцу
  `5 + (Рейреку + max(Интеллект, Смекалка, Решимость)) × 2 + мод. Реяцу`;
  скорость `Ловкость + мод. скорости`; урон `Сила + мод. Силы + мод. урона`.
  Снижение максимума ограничивает текущее значение, повышение не восстанавливает
  потраченное; Реяцу может быть отрицательной.
- **Броски.** Режим `components` принимает один атрибут + один навык либо два
  разных атрибута; два навыка, дубли и более двух показателей запрещены.
  Режим `custom` задаёт количество d10 вручную. Сервер генерирует кости через
  `node:crypto`, заново читает актуальный лист и не принимает готовые результаты
  клиента. Классификация: натуральные 1 — критический провал, 2–5 — провал,
  6–9 — успех, 10 — критический успех. Натуральная 10 даёт 2 успеха,
  натуральные 6–9 — по 1; значение, доведённое Рейреку до 10, даёт 1 успех
  и не становится критическим.
- **Рейреку.** Уровень распределяется на кубики 2–5 по минимальной стоимости
  до 6, без частичной траты. Натуральные 1 и 6–10 не изменяются; равные
  стоимости распределяются в порядке кубиков, изменённая девятка остаётся
  обычным успехом. Свободный бросок без листа персонажа Рейреку не получает.
- **История.** Результат сохраняется в общую ленту как `kind: 'bleach'`;
  SQLite-схема получила `roll_data_json` и значение `bleach` в CHECK. Карточка
  показывает натуральные и итоговые значения, бонусы, использованный/оставшийся
  Рейреку, успехи, критические отметки и переход к листу/вкладке.
- **Способности и заметки.** Способность содержит изображение, название,
  описание и раскрытие; внутренняя ссылка сохраняется как `sheet-reference`.
  В заметках вручную задаётся имеющийся опыт, таблица расходов считает сумму
  автоматически, модификатор урона входит в итоговый урон.
- **Дублирование.** Необязательный hook `duplicateSheetData` в системном
  контракте пересоздаёт ID изображений, способностей, расходов и эффектов при
  копировании NPC.
- **Миграция.** `migrateBleachWtmToV2` аддитивно переводит схему 1 в 2,
  сохраняет галерею и объединяет прежние портрет и изображение токена.
  `migrateRoomSheets` обновляет пару версии и листы, `verifyRoomSheets`
  проверяет активное изображение токена и разбор данных. Команда для старых
  комнат: `npm run build`, затем
  `npm run rooms:migrate-system -- --system bleach-wtm --to 1.1.0` при
  остановленном сервере.
- **Проверки.** `server/bleach-v2.test.ts` покрывает формулы, ограничение
  ресурсов, отрицательную Реяцу, миграцию, выбор показателей, d10, Рейреку,
  серверный бросок, отказ клиентским результатам, права, способности и расходы.
  Дополнительно проходят `server/bleach-gallery.test.ts`, `server/tokens.test.ts`,
  `server/dice.test.ts`, `server/production-split.test.ts` и
  `server/system-loading.test.ts` (кроме известного падения Nechronica
  `document is not defined`). `npm run typecheck` и `npm run build` успешны.

### Этап 16. Bleach-WTM 1.2.0/1.3.0 — реакции, инициатива, каталог и «Игромехи» (выполнено)

- **Версии.** `bleach-wtm@1.2.0` получил схему `3`, `bleach-wtm@1.3.0` — схему
  `4`; обе пары зарегистрированы отдельно, `1.0.0`/`1.1.0`/`1.2.0` не меняются.
  Новые комнаты создаются на 1.3.0.
- **Схема 4.** В `system_data_json` добавлены `resources.revancha` и поля
  способности `catalogPresetId`, `tier`, `orderIndex`, `mechanicId`, а также
  необязательная серверная проекция `viewer`. `migrateBleachWtmToV4` аддитивно
  переводит схемы 1–3, сохраняя способности, изображения, эффекты, расходы и
  ресурсы; старые способности получают `catalogPresetId/tier/mechanicId: null`,
  Revancha — 0.
- **Каталог.** `server/bleach-catalog.ts` создаёт комнатные таблицы
  `bleach_catalog_entries` и `bleach_catalog_meta`. Первый запуск сидирует 26
  тестовых записей (по две в каждом из 13 терминальных списков) с
  детерминированными ID `bcat-<section>-1|2`; `seed_version` гарантирует, что
  удалённые записи не вернутся. Снимок комнаты получает отдельное поле
  `bleachCatalog`, а не переиспользует `catalog` Nechronica.
- **Области и права.** `player` отдаёт вкладки «Личные способности» и «Общие
  способности» → «Приёмы»/«Кидо»; `npc` — «Расы» и «Обобщённые». Игрок получает
  только `player`; NPC-строки и их изображения фильтруются до сериализации.
  `catalog:*` выполняет только ведущий: CRUD, перенос раздела, Tier, изображение,
  порядок кнопками и drag-and-drop. Серверные «Игромехи» подмешиваются из кода и
  не хранятся как изменяемые пресеты.
- **Копии.** `sheet:bleach:catalog:add` создаёт независимые способности с новым
  ID и сохранённым `catalogPresetId`; название, описание, изображение, Tier и
  порядок копируются. Последующие правки или удаление пресета не меняют лист, а
  правки листа не меняют каталог. `mechanicId` неизменяем через команды листа.
- **«Игромехи».** `mechanics.ts` задаёт стабильные ID `chad_mighty_physique`,
  `chad_revancha`, `chad_transformed_arm`, `hollow_hierro` и события
  `deriveStats`, `prepareAttack`, `prepareBlock`, `finalizeIncomingDamage`,
  `onBlockDamageAbsorbed`, `onEncounterStart`. Базовые формулы, ручные
  модификаторы и эффекты способностей остаются тремя независимыми источниками.
- **Revancha и реакции.** Счётчик ограничен текущим максимумом Реяцу, меняется
  владельцем/ведущим в просмотре и сбрасывается только `initiative:generate`.
  Блок использует `blockWeaponDamage`; поглощённый урон начисляется до Иерро;
  повторный `requestId` не начисляет заряды второй раз. Иерро снижает уже
  итоговый урон на 1 и доступен только NPC. В снимке реакции сохранены
  `rawIncomingDamage`, `incomingDamage`, `revanchaGained` и `hierroReduced`.
- **Инициатива.** `server/initiative.ts` маршрутизирует `initiative:*` в точный
  системный модуль. `initiative:generate` собирает уникальные `sheetId`
  размещённых токенов, поэтому два размещения одного токена не сбрасывают
  Revancha дважды; открытие панели, конец раунда и reorder счётчик не трогают.
- **Видимость NPC.** `server/bleach-visibility.ts` проецирует NPC-листы схем 3/4
  для игрока: имя, изображение, HP/Реяцу (текущие и максимумы), скорость и
  уровень Рейреку. Способности, эффекты, галерея, модификаторы и Revancha не
  покидают сервер; клиент видит `viewer.restricted`.
- **Проверки.** `server/bleach-v4.test.ts` содержит 17 сценариев каталога,
  видимости, копий, прав, механик, Revancha, Иерро, реакций, инициативы,
  миграции и проекции NPC. `server/bleach-v3.test.ts`,
  `server/bleach-initiative.test.ts` и `server/bleach-npc-visibility.test.ts`
  покрывают лист 1.2.0, инициативу и ограниченную видимость. `npm run typecheck`
  и `npm run build` успешны; полный `npm test` не запускался.

## 6. Перенос старых данных

Фактический маршрут для уже существующей установки:

1. Остановить сервер. Сделать резервную копию всего `data/` вручную (старые
   комнатные копии находятся в `data/backups/`, новые — в
   `data/rooms/*/backups/`).
2. Если данные лежат в старой раскладке (`data/room.sqlite`, `data/assets`),
   выполнить `npm run build` и `npm run room:migrate`. Команда переносит всё в
   `data/rooms/default/`, проверяет БД, ресурсы и создаёт проверочную копию.
3. Заполнить `ROOM_NAME`, `ROOM_CODE`, `GM_PASSWORD` в `.env` и выполнить
   `npm run rooms:init`. Комната `default` регистрируется в `catalog.sqlite`
   с уже закреплённой системой; код и пароль сохраняются только как HMAC/scrypt.
   Повторный запуск идемпотентен и не меняет секреты.
4. Проверить `npm run rooms:list`, войти в `default` по старому коду и убедиться,
   что объекты, ресурсы, заметки, листы, броски и боевая карта на месте.
5. После успешной проверки `.env` можно очистить от `ROOM_CODE`,
   `GM_PASSWORD`, `ROOM_NAME`: обычный сервер их больше не использует. Старый
   `data/` не удалять до отдельного решения.

Старые сессии не переносятся в комнатную cookie-модель: пользователи один раз
входят заново. Это осознанное решение — старая `tb_session` не содержит комнаты
и не может безопасно определить её в многокомнатной установке.

Новая комната создаётся сразу в правильной раскладке:

```sh
npm run rooms:create -- --name "Новая кампания" --system pbta-2d6
```

### Судьба листов нескольких систем

- Не удалять и не «исправлять» автоматически.
- Листы другой системы остаются в `character_sheets`, но скрыты из обычных API
  и не редактируются.
- Если GM хочет продолжить игру в другой системе — создать отдельную комнату.
  Перенос листов между комнатами и конвертация систем не реализованы.
- Архив как отдельное хранилище и read-only экспорт — возможное расширение, а
  не текущая функциональность.

---

## 7. Риски и открытые вопросы

1. **ID сессии больше не равен ID участника (решено на этапе 3).** Старые
   `sessions.id` перенесены в `participants.id`, поэтому назначения листов,
   заметки и загрузчики сохранили ссылки. При дальнейших миграциях нельзя
   пересоздавать participant ID; новые сессии получают собственные ID.
2. **Короткий код комнаты (решено на этапе 4).** Используются HMAC-SHA256 с
   `server-secret`, нормализация и rate limit; открытый код не хранится.
   Смена кода — отдельная явная операция, автоматически не реализована.
3. **Секреты в `.env` (решено для обычного запуска).** После `rooms:init`
   комнатные секреты живут в каталоге, а `.env` нужен только для первичной
   регистрации `default`. `.env.example` и README объясняют переход.
4. **`better-sqlite3` синхронный (решено базово).** `RoomManager` держит LRU,
   refcount и лимит `MAX_OPEN_ROOMS`; при дальнейшем росте нагрузки возможны
   отдельные процессы, но это уже горизонтальное масштабирование.
5. **Кэш ES-модулей (решено на этапе 5).** Клиент кэширует Promise кода по
   `id@version`, сервер — Promise модуля на процесс. Код системы нельзя выгрузить
   из памяти Node; это осознанное ограничение. Состояние комнаты хранится только
   в экземпляре/контексте, не в module-level переменных.
6. **Точные версии модулей (решено на этапе 5).** Загрузчик принимает только
   точную пару `id@version` из явного allowlist; несовпадение версии даёт
   `SYSTEM_VERSION_UNSUPPORTED` с предложением контролируемой миграции, без
   fallback на «последнюю». Сама контролируемая миграция версии существующей
   комнаты ещё не реализована.
7. **Backup во время записи (решено).** Используется SQLite online backup API,
   manifest v2 и checksums; restore проверяет копию и создаёт `pre-restore-*`.
8. **Ресурсы и дедупликация (решено для комнаты).** Дедупликация и проверка
   ссылок действуют внутри комнаты. Глобальная дедупликация не реализована и
   потребует отдельного реестра ссылок.
9. **Локальное состояние браузера (решено на этапе 4).** Ключи камеры, панелей,
   темы, открытого листа и прочитанных событий включают `roomId`.
10. **Модель доступа игроков (принятое решение, не открытый вопрос).** Доступ =
    код комнаты + имя + роль. Повторный вход с тем же именем и ролью
    переиспользует participant; отдельные аккаунты, пароли игроков и
    подтверждение ведущим намеренно не вводятся. Модель подходит для небольшой
    доверенной группы, но не защищает от участника, который знает код комнаты
    и выдаёт себя за другое имя. Инвайты/PIN на игрока — возможное отдельное
    развитие, а не задача текущего этапа.
11. **Архив и удаление (решено).** Архив сохраняет данные и запись каталога.
    `rooms:delete` удаляет комнату, но сначала создаёт финальную копию и
    переносит все backups в `data/deleted-rooms/`; удаление активной или
    отключённой комнаты требует `--force`. Листы другой системы по-прежнему
    скрыты без отдельного read-only хранилища.
12. **Совместимость старых backup (решено).** Манифест v1 не содержит `roomId`
    и системы, поэтому restore требует явную целевую комнату и проверяет
    системную пару, не перезаписывая чужую комнату.
13. **Полное восстановление установки (открытый процесс).** Копия создаётся и
    проверяется автоматически, но restore каталога и всех комнат остаётся
    ручной согласованной операцией при остановленном сервере.
14. **Визуальная регрессия (открытый процесс).** Автотесты и CDP проверяют
    логику, но вёрстку, перетаскивание панелей и Konva нужно периодически
    смотреть глазами в обычном браузере.
15. **Реальные данные в истории Git (принятый остаточный риск).** Рабочий
    каталог `data.pre-migration-*` больше не отслеживается и физически сохранён
    в `data/legacy-backups/`, но его blob-объекты остаются в старых коммитах.
    История не переписывалась. Полная очистка — отдельная согласованная
    операция с `git filter-repo`/BFG и force push.
16. **Зависимости и audit (проверено на этапе 7).** Lockfile уже разрешает
    `picomatch` 4.0.7; `npm audit` и `npm audit --omit=dev` показывают
    0 уязвимостей. Массовое обновление Astro/Vite не выполнялось.
