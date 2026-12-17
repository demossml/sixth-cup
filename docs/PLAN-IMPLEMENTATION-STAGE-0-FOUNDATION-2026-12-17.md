# Подробный план внедрения этапа 0: фундамент совместимости

Дата: 2026-12-17

Статус: план; код пока не менялся.

Основание:
- `PLAN-IMPLEMENTATION-SCHEMATIC-2026-12-17.md`;
- `AUDIT-IMPROVEMENT-PLAN-COMPATIBILITY-2026-12-17.md`;
- текущий `backend/src/db/index.ts`, `backend/src/db/migrate.ts`, `backend/src/app.ts`;
- существующие контракты Evotor APK, Evotor Cloud, guest PWA, barista PWA, Telegram Mini App, external agent API.

## 0. Цель этапа 0

Перед внедрением любых новых функций сделать так, чтобы:

```text
новая версия кода
-> не может незаметно сломать БД;
-> не может применить миграцию без backup;
-> не может запустить две миграции одновременно;
-> не может изменить уже применённую миграцию;
-> не может незаметно сломать API APK/PWA/barista/Telegram;
-> может быть откачена по флагу или коду;
-> после миграции видно состояние схемы и ошибки.
```

Этап 0 **не меняет бизнес-логику** и не добавляет новые функции для пользователя.
Он создаёт защитный каркас для всех следующих этапов.

## 1. Что уже есть сейчас

- `backend/src/db/index.ts` сам открывает SQLite, включает WAL/foreign_keys, создаёт базовый `SCHEMA` и запускает `runMigrations`.
- `runMigrations()`:
  - читает `.sql` из `backend/src/db/migrations`;
  - сортирует по имени;
  - хранит применённые id в `schema_migrations`;
  - выполняет каждую миграцию в `db.transaction`.
- `/health` отдаёт `version`, `commit`, `startedAt`.
- Есть тесты, включая device/combo/kitchen/timesheet/voucher/stock.
- В репозитории есть существующий fail `contract-admin-routes.test.ts` из-за `/api/admin/griha/*`: это нужно разобрать до жёсткого CI-гейта.

## 2. Границы этапа 0

### Входит
- безопасный migration pipeline;
- backup/restore + preflight;
- checksum/lock/migration events;
- health/schema status;
- contract snapshots и contract gate;
- feature flags/kill switch;
- тесты миграций на копии прод-схемы;
- rollback/runbook;
- исправление существующего contract-fail, если он мешает baseline.

### Не входит
- новые бизнес-сущности;
- изменение техкарт/склада/аналитики/лояльности;
- новые экраны;
- изменение API-семантики;
- удаление legacy-таблиц;
- переключение COGS или статусов.

## 3. Подэтап 0.1. Инвентаризация и baseline

### Шаги
1. Зафиксировать список всех миграций в `schema_migrations`.
2. Зафиксировать список API-пространств:
```text
/api/devices/*
/api/admin/*
/api/agent/v1/*
/api/public/*
/api/loyalty/*
/api/orders/*
/api/payments/*
/api/staff/*
```
3. Зафиксировать клиентов:
```text
Evotor APK (внешний репозиторий)
Evotor Cloud sync
frontend-admin
frontend (guest PWA)
frontend-barista
Telegram Mini App
external timesheet agent
```
4. Прогнать текущие тесты и зафиксировать baseline:
```text
backend targeted
frontend-admin tests
frontend-barista tests
contract tests
```
5. Отдельно зафиксировать текущий fail `contract-admin-routes.test.ts`:
- либо исправить/добавить недостающие маршруты Griha, если они являются частью приложения;
- либо временно исключить с явным долгом и задачей;
- нельзя начинать жёсткий CI-гейт с уже красным contract-тестом.
6. Зафиксировать backup текущей прод-БД и проверить восстановление в отдельную папку.

### Риск
- «слепой» baseline скрывает уже существующие проблемы.
### Митигация
- чек-лист baseline в CI/отчёте;
- отдельные known-issues с expiry/ответственным.

## 4. Подэтап 0.2. Метаданные миграций и checksum

### Изменения схемы `schema_migrations`

Сейчас:
```sql
id TEXT PRIMARY KEY
applied_at INTEGER NOT NULL
```

Нужно добавить:
```sql
checksum TEXT
execution_ms INTEGER
applied_by TEXT
```

Заполнение колонок должно быть **bootstrap-изменением**, а не обычной бизнес-миграцией:
- проверить `PRAGMA table_info(schema_migrations)`;
- добавить отсутствующие колонки;
- для уже применённых миграций вычислить SHA-256 от содержимого файла и записать checksum, если он NULL;
- не удалять/не менять существующие строки;
- если файл применённой миграции отсутствует - fail с понятной ошибкой.

### Алгоритм

```text
1. Прочитать все файлы migrations/*.sql
2. Посчитать SHA-256 по UTF-8 содержимому
3. Прочитать schema_migrations
4. Для каждой применённой:
   - если checksum NULL -> записать текущий hash
   - если checksum есть и не совпадает -> STOP, ошибка "migration modified"
5. Для неприменённых:
   - выполнить в транзакции
   - INSERT id, checksum, applied_at, execution_ms
6. Если ошибка -> rollback текущей миграции, STOP
```

### Важные детали
- checksum считать по точному содержимому файла;
- не переписывать старые миграции после выката;
- новые миграции не должны зависеть от форматирования/CRLF;
- в `migration_events` писать:
```sql
id, migration_id, event, started_at, finished_at, duration_ms, error, backup_path
```
- события: `started`, `applied`, `failed`, `checksum_mismatch`, `backup_created`, `restore_required`.

### Риск
- ложный mismatch из-за изменённого форматирования старого файла.
### Митигация
- сначала выкатить checksum-механизм в режиме `warn` (или только записывать hash);
- затем включить strict-режим для новых миграций;
- проверить все старые файлы на неизменность в одном релизе.

## 5. Подэтап 0.3. Lock и запуск миграций

### Проблема
Два процесса backend при старте могут одновременно увидеть pending migration.

### Механизм
```text
1. Открыть файл-блокировку рядом с БД:
   <db-dir>/migration.lock
2. Создать его атомарно через O_CREAT|O_EXCL
3. Записать: pid, startedAt, commit/version
4. Второй процесс:
   - ждёт ограниченное время;
   - если lock живой -> завершает запуск с понятной ошибкой/retry;
   - если lock устарел (PID умер/возраст больше threshold) -> безопасно удалить и повторить;
5. В finally удалить lock только своим PID.
```

Дополнительно:
- внутри SQLite `BEGIN IMMEDIATE` на время применения migration;
- после получения lock повторно прочитать `schema_migrations` (другой процесс мог уже применить);
- если pending migrations нет - не делать backup и не запускать тяжёлые операции;
- если миграции есть - выполнить preflight/backup.

### Риск
- stale-lock после crash или PID переиспользован.
### Митигация
- хранить pid + время + hostname;
- stale threshold (например 10 минут) и проверка процесса;
- в логах писать, кто держит lock;
- health показывает `migrationLocked` (без внутренних путей).

## 6. Подэтап 0.4. Backup перед миграцией и restore

### Правила
```text
pending migrations == 0 -> backup не нужен
pending migrations > 0 -> backup обязателен
```

### Алгоритм
1. Проверить свободное место:
   - минимум 2× размера БД + запас;
   - если места мало - STOP до миграции.
2. Создать backup в `<db-dir>/backups/pre-migrate-<UTC timestamp>-<sha>.db`.
3. Использовать `VACUUM INTO` или backup API SQLite, чтобы учесть WAL.
4. Проверить backup:
   - открыть отдельным соединением;
   - `PRAGMA integrity_check`/`quick_check`;
   - проверить, что таблицы читаются.
5. Записать `backup_path` в `migration_events`.
6. Запустить миграции.
7. При ошибке миграции:
   - остановить сервер;
   - НЕ запускать на полусломанной БД;
   - вывести путь к backup и команду восстановления.

### Retention
- хранить последние N backup (например 10);
- никогда не удалять backup, созданный в текущем запуске;
- отдельная проверка restore в CI/на копии.

### Восстановление (runbook)
```text
1. Остановить backend.
2. Скопировать текущую БД и WAL в quarantine.
3. Восстановить pre-migrate backup.
4. Запустить предыдущий commit.
5. Проверить /health и ключевые endpoints.
6. Зафиксировать инцидент и причину.
```

### Риск
- backup создан во время WAL-записи и неполный.
### Митигация
- `VACUUM INTO`/backup API, не обычный `cp` при живом WAL;
- проверка integrity backup перед миграцией;
- rehearsal restore в CI.

## 7. Подэтап 0.5. Health и observability схемы

### `/health`

Добавить безопасные поля:
```json
{
  "ok": true,
  "version": "...",
  "commit": "...",
  "startedAt": "...",
  "schemaVersion": "143",
  "migrationsOk": true,
  "pendingMigrations": 0,
  "lastMigrationAt": 176...,
  "migrationState": "idle"
}
```

Не отдавать:
- пути к БД/backup;
- секреты;
- SQL-тексты;
- внутренние stack trace.

### Дополнительно
- authenticated endpoint `/api/admin/system/migrations`:
  - список миграций, статус, checksum status, duration;
  - последние `migration_events`;
  - только owner.
- Лог на старте:
```text
[migrate] schema=143 pending=0 state=idle
```
- если `pendingMigrations > 0` и сервер ещё мигрирует - `/health` не должен отвечать `ok:true`.

### Риск
- публичный `/health` раскрывает внутренние детали.
### Митигация
- только версия/статус, без путей и SQL;
- подробности - только через admin endpoint.

## 8. Подэтап 0.6. Contract snapshots и защита API

### Что защищаем
1. **Evotor APK `/api/devices/*`**
   - `/catalog` (products, groups, combos, features, menu, images)
   - `/loyalty/resolve`
   - `/customers/lookup`, `/customers/register`
   - `/queue-number`
   - `/orders/*`, `/kitchen/*`
   - `/whoami`, `/enroll`, `/logs`, `/images/*`, `/ping`
   - `/shift/summary`
2. **Evotor Cloud sync**
   - product push/pull, sales/cash docs, ACCEPT, outbox.
3. **Guest PWA**
   - menu, product config, cart/order, profile, card, promos, history, stores, loyalty.
4. **Barista PWA**
   - login, queue, order actions/statuses.
5. **Telegram Mini App / Griha**
   - auth/initData, session, settings/proposals/gates.
6. **External timesheet agent API**
   - `/api/agent/v1/*`, scopes, proposals.

### Как делаем contract snapshots
1. Создать `backend/src/__tests__/contracts/` (или использовать существующие contract-тесты):
```text
snapshots/
  device-catalog.json
  device-loyalty.json
  device-orders.json
  kitchen-queue.json
  pwa-api.json
  barista-api.json
  telegram-mini.json
  agent-timesheet.json
```
2. Snapshot должен фиксировать:
   - path + method;
   - обязательные поля;
   - типы;
   - допустимые enum;
   - какие поля additive-only.
3. Проверка совместимости:
```text
старый snapshot
-> новый ответ
-> нельзя удалять/переименовывать поля
-> нельзя менять тип существующего поля
-> новые поля допустимы только как optional/additive
-> новые enum допустимы только при старом default
```
4. Для APK дополнительно:
   - `features.*` должен управлять новым поведением;
   - старый APK должен работать без обновления;
   - backend выкатывается раньше APK.
5. Использовать существующие тесты:
- `device-catalog.test.ts`
- `device-orders-auth.test.ts`
- `device-proxy-auth.test.ts`
- `device-proxy-failclosed.test.ts`
- `device-customer-suffix.test.ts`
- `combo-catalog.test.ts`
- `kitchen-orders.test.ts`
- `kitchen-push.test.ts`
- `timesheet`/`agent-timesheet-api`
6. Починить/зафиксировать существующий contract-admin-routes fail с `/api/admin/griha/*`.

### Риск
- snapshot зафиксирует случайное поле и будет мешать развитию.
### Митигация
- snapshots фиксируют только публичные/клиентские контракты;
- внутренние admin-ответы не snapshot-ятся слишком жёстко;
- additive-only правило.

## 9. Подэтап 0.7. Feature flags, audit и kill switch

### Флаги
Создать единый модуль:
```text
backend/src/lib/featureFlags.ts
```

Флаги:
```text
FEATURE_ADMIN_IMPROVEMENTS=0
FEATURE_PROCUREMENT_V2=0
FEATURE_INVENTORY_MOBILE=0
FEATURE_COST_COGS_V2=0
FEATURE_ORDERS_KDS_V2=0
FEATURE_CRM_V2=0
FEATURE_STAFF_V2=0
FEATURE_GRISHA_TOOLS_V2=0
FEATURE_NEW_READ_MODELS=0
```

Правила:
- default = выключено;
- флаг читается из env/БД настроек;
- флаг не должен менять схему БД (схема применяется отдельно);
- значение можно менять без рестарта (если безопасно);
- изменения флагов пишутся в audit;
- kill switch отключает новую запись/чтение и возвращает старый путь;
- `/health` показывает только безопасный список флагов или не показывает.

### Audit
- все изменения флагов: кто, когда, old/new;
- миграции: `migration_events`;
- критичные действия: publish/unlink карты, bulk, period lock, AI approve/reject.

## 10. Подэтап 0.8. Migration test harness

### Тесты
1. Чистая БД:
```text
new DB -> all migrations -> schema ok
```
2. Копия прод-схемы:
```text
prod-schema snapshot (без ПДн)
-> new migrations
-> schema_migrations/checksums
-> read/write smoke
```
3. Checksum:
- изменить уже применённый файл -> запуск fail;
- новая миграция -> checksum записан.
4. Lock:
- два параллельных процесса -> одна миграция, второй ждёт/завершается корректно;
- stale lock удаляется.
5. Backup:
- миграция с pending создаёт backup;
- backup открывается и проходит integrity_check;
- без pending backup не создаётся.
6. Ошибка миграции:
- SQL с ошибкой -> транзакция откатилась;
- сервер не стартует;
- backup существует;
- /health не врёт `ok:true`.
7. Health:
- schemaVersion/pending/migrationsOk корректны.
8. Contract:
- все snapshots зелёные;
- добавление optional поля не ломает;
- удаление поля ломает тест.

### CI
- `npm test` backend + frontend-admin + frontend-barista;
- отдельный job `migrations`;
- отдельный job `contracts`;
- блок merge/deploy при красном contract/migration gate.

## 11. Порядок выполнения этапа 0

### Шаг 0.1. Baseline
- зафиксировать текущие тесты/контракты;
- сделать backup прод-БД;
- проверить restore;
- разобрать текущий contract-admin-routes fail.

### Шаг 0.2. Migration metadata
- bootstrap колонок `schema_migrations`;
- checksum существующих миграций;
- `migration_events`;
- тесты checksum.

### Шаг 0.3. Lock
- файловый lock + SQLite immediate;
- stale cleanup;
- тесты параллельного запуска.

### Шаг 0.4. Backup + restore
- pre-migrate backup;
- disk check;
- integrity check;
- retention;
- runbook restore;
- тест restore.

### Шаг 0.5. Health + logging
- `/health` поля;
- admin endpoint схемы;
- стартовый лог.

### Шаг 0.6. Contract snapshots
- snapshot-тесты для APK/Evotor/PWA/barista/Telegram/agent;
- additive-only проверка;
- CI job.

### Шаг 0.7. Feature flags + audit
- `featureFlags.ts`;
- audit изменений;
- kill switch.

### Шаг 0.8. Пилот этапа 0
- выкатить backend с `FEATURE_* = 0`;
- проверить `/health`, миграции, backup;
- проверить APK на терминале;
- проверить PWA/barista/Telegram;
- проверить rollback на копии;
- только потом начинать этап 1.

## 12. Матрица рисков этапа 0

| Риск | Вероятность | Влияние | Митигация |
|---|---|---|---|
| Миграция ломает старую БД | средняя | высокое | backup + тест на копии прод-схемы + fail-fast |
| Два процесса мигрируют одновременно | средняя | высокое | file lock + BEGIN IMMEDIATE + повторная проверка |
| Изменённая старая миграция | низкая | высокое | checksum + strict mode |
| Backup не восстанавливается | низкая | критическое | integrity check + CI restore rehearsal |
| Миграция долго блокирует БД | средняя | среднее | batch backfill, maintenance window, таймауты |
| Contract-тест ломает старый APK | средняя | высокое | additive-only snapshots + features.* + terminal smoke |
| Feature flag включён случайно | низкая | высокое | default off + audit + kill switch |
| `/health` раскрывает лишнее | низкая | среднее | только безопасные поля |
| CI красный из-за старого Griha contract | уже есть | среднее | разобрать до включения gate |
| Backup занимает всё место | низкая | высокое | disk check + retention + alert |

## 13. Критерии готовности этапа 0 (DoD)

- [ ] Все текущие миграции имеют checksum.
- [ ] Изменённая применённая миграция останавливает запуск.
- [ ] Два процесса не могут применить миграцию одновременно.
- [ ] Перед pending-миграцией создаётся и проверяется backup.
- [ ] Ошибка миграции останавливает сервер и не даёт `ok:true`.
- [ ] `/health` отдаёт `schemaVersion`, `migrationsOk`, `pendingMigrations`.
- [ ] Есть restore runbook и тест восстановления.
- [ ] Contract snapshots APK/Evotor/PWA/barista/Telegram/agent зелёные.
- [ ] Существующий contract-admin-routes fail закрыт/локализован.
- [ ] Feature flags default off, kill switch работает.
- [ ] Migration/contract/CI gates подключены.
- [ ] Пилот этапа 0 прошёл без изменения бизнес-результатов.

## 14. Что будет результатом этапа 0

После этапа 0 можно безопасно начинать этап 1 и любые следующие улучшения:

```text
новая функция
-> additive migration + checksum
-> backup
-> backfill
-> feature flag off
-> tests + contracts
-> pilot
-> flag on
-> rollback при проблеме
```

Без этого этапа любые улучшения из плана iiko будут нести высокий риск для кассы, склада, APK и истории данных.
