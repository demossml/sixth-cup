# Аудит плана улучшений и совместимости приложения 6.7 Coffee

Дата: 2026-12-17

Объект аудита:
- план `PLAN-ADMIN-IMPROVEMENTS-VS-IIKO-2026-12-17.md`;
- текущее приложение: backend, frontend-admin, guest PWA, barista PWA, Evotor APK contract, Telegram Mini App;
- текущая схема БД и механизм миграций;
- существующие бизнес-инварианты и интеграционные контракты.

Код в рамках этого аудита не менялся.

## 1. Итоговый вердикт

План улучшений **правильный по направлению**, но в текущем виде его нельзя внедрять одним большим изменением.

Главные риски:
1. В плане много новых сущностей и смены правил, но нет обязательного **expand/contract** подхода к БД.
2. Некоторые пункты плана конфликтуют с текущими бизнес-правилами:
   - два разных расчёта COGS (складской FEFO и техкарточный);
   - mutable-корректировки табеля/склада/документов;
   - legacy-нормы и несколько источников списания;
   - разные статусы заказов/кухни/APK/PWA.
3. Нет обязательных compatibility gates для:
   - Evotor APK `/api/devices/*`;
   - Evotor Cloud sync;
   - guest PWA;
   - barista PWA;
   - Telegram Mini App;
   - внешнего API табеля.
4. Текущий механизм миграций автоматически применяет SQL при старте, но у него нет:
   - checksum миграций;
   - блокировки конкурентного запуска;
   - обязательного backup перед миграцией;
   - health/schema version;
   - проверки миграции на копии прод-схемы.
5. В плане есть функции, которые уже частично реализованы. Их нужно **расширять и переиспользовать**, а не писать второй параллельный механизм.

Вердикт:
```text
План можно брать в работу
НО:
- сначала P0-стабилизация и migration/contract harness;
- затем только additive-схема и feature flags;
- опасные переключения COGS/статусов/периодов - через shadow/dual-run;
- каждое изменение проходит контрактные и миграционные тесты;
- без этого высокий риск сломать кассу, APK, PWA, склад или маржу.
```

## 2. Аудит текущего механизма БД

### 2.1 Что есть

`backend/src/db/index.ts`:
- открывает SQLite;
- включает `WAL` и `foreign_keys = ON`;
- выполняет базовый `SCHEMA`;
- запускает `migrateEvotorSchema`;
- запускает `runMigrations(db)`.

`backend/src/db/migrate.ts`:
- читает SQL-файлы из `migrations`;
- сортирует по имени;
- ведёт `schema_migrations`;
- каждую миграцию выполняет в `db.transaction`.

### 2.2 Аудит-находки по БД

#### DB-01 P1: нет checksum/immutability миграций
Если уже применённый SQL-файл изменили, система этого не заметит: в `schema_migrations` хранится только `id` и `applied_at`.
Нужно:
- хранить SHA-256 содержимого;
- при несовпадении останавливать запуск;
- запретить редактировать применённые миграции.

#### DB-02 P1: нет backup/rollback gate перед миграцией
Миграции автоматически меняют БД, но перед ними не создаётся гарантированный backup и не фиксируется точка восстановления.
Нужно:
- перед миграцией делать backup/снапшот БД;
- для крупных backfill - отдельный backup;
- в `/health` отдавать `schemaVersion`, `lastMigration`, `migrationState`;
- при ошибке миграции - fail-fast и понятная инструкция восстановления.

#### DB-03 P1: нет блокировки одновременного запуска миграций
Два процесса при старте могут одновременно увидеть непримененную миграцию.
Нужно:
- advisory lock/файл-блокировка/SQLite lock-таблица;
- повторная проверка применённости после получения lock.

#### DB-04 P1: миграции не проверяются на копии прод-схемы
Тесты создают чистую БД и прогоняют все миграции. Это не ловит:
- старые данные;
- legacy NULL;
- дубли;
- большие таблицы;
- несовместимые значения enum/CHECK;
- ручные правки.
Нужно:
- snapshot/дамп прод-схемы (без ПДн) как fixture;
- CI-тест: `prod-schema-snapshot -> migrations -> проверки инвариантов`.

#### DB-05 P2: `/health` не показывает версию схемы
`/health` возвращает только `version`, `commit`, `startedAt`.
Нужно добавить:
- `schemaVersion` (последняя применённая миграция);
- `migrationsOk`;
- `dbPath` не выводить, только технический статус.

#### DB-06 P2: крупные backfill внутри одной транзакции
Для новых больших таблиц (продажи, склад, история цен, ваучеры) backfill в одной транзакции может надолго заблокировать БД.
Нужно:
- разбивать на батчи;
- отдельный `backfill_jobs`/`backfill_log`;
- идемпотентность;
- возможность продолжить после перезапуска;
- отчёт до/после.

## 3. Аудит совместимости плана с текущей бизнес-логикой

### 3.1 Уже есть - нельзя переписывать с нуля

План должен **расширять**, а не дублировать:

| Функция | Где уже есть | Как действовать |
|---|---|---|
| Техкарты и версии | `costTechCards.ts` | Расширять, не создавать новый редактор рецептов |
| Пропорциональное создание карт | `createTechCardForProduct` | Добавить тесты/предпросмотр, не менять формулу |
| Цельный продукт / direct writeoff | `product_recipe_modes`, `product_stock_norms`, `stockWriteOff.ts` | Укреплять инвариант одной нормы, не создавать второй механизм |
| Ручная рецептура и legacy | `source`, `legacy_unknown`, `product_recipe_manual_backups` | Не удалять legacy без backup |
| Закупки/накладные | `purchase_invoices`, `purchase_invoice_lines`, `Purchases.tsx` | Расширять детали/приёмку/оплаты |
| FEFO/партии | `stockFefo.ts`, `stock_batches`, `stock_movements` | Все новые складские операции только через единый ledger |
| Аналитика | `analyticsV2/*`, `Analytics2.tsx` | Строить read models поверх текущих источников |
| Табель/зарплата | `staff/timesheet.ts`, `payroll`, agent API | Расширять статусы/периоды без смены существующих scopes |
| Лояльность/ваучеры | `vouchers/service.ts`, `loyalty/*` | Не менять формат resolve без additive-полей |
| Заказы/кухня/барista | `orders`, `kitchen`, `frontend-barista` | Добавлять новые статусы через mapping, не ломать старые |
| AI-помощник | `ai/runtime`, `tools`, `proposals` | Все изменения только через tools/proposals |
| Telegram Mini App | `mini`, `griha` | Расширять API, не менять текущие маршруты |

Принцип: **одна функция - одно место ввода, один источник истины, один ledger**.

### 3.2 Опасные пункты плана, требующие защиты

#### PLAN-01 P1: единый COGS vs текущие два расчёта
Сейчас есть:
- складской COGS по партиям/FEFO (`stock_movements.cogs_kop`, `stock_batches`);
- техкарточная/средневзвешенная себестоимость (`costTechCards`, `purchase_invoices`);
- ручные override и fallback.

Нельзя просто включить «единый COGS». Это изменит:
- маржу за прошлые периоды;
- отчёты;
- цену в Evotor;
- ожидания владельца.
Нужно:
1. Сначала отчёт расхождений двух методов.
2. `cost_method_shadow` - считать оба, писать сравнение, не менять прод-маржа.
3. Настройка `cost_method` на точку/компанию.
4. Отдельный аудит переключения.
5. Возможность отката.

#### PLAN-02 P1: immutable posted docs и period locks
Сейчас часть модулей допускает корректировки/пересчёт после проведения.
Нельзя одномоментно запретить все изменения: это сломает текущие сценарии.
Нужно:
- ввести `document_status`/`locked_at` как дополнительные поля;
- сначала warning-режим;
- затем блокировка с явным действием «сторно/корректировка»;
- учитывать роли и audit;
- отдельные тесты на существующие endpoint-ы.

#### PLAN-03 P1: новые статусы заказов/KDS
Нельзя заменять текущие статусы PWA/barista/Evotor на новую модель.
Нужно:
- оставить старые значения;
- добавить mapping `legacy_status <-> new_status`;
- additive-поля в API;
- контрактные тесты для APK/PWA/barista;
- старые клиенты должны продолжать работать.

#### PLAN-04 P1: stop-list и доступность
Stop-list должен:
- менять `available`/`hidden` в существующей модели, а не создавать второй флаг;
- синхронизироваться с Evotor APK/PWA;
- иметь причину, автора, срок;
- не ломать текущий `catalog` контракт;
- иметь feature flag и fallback.

#### PLAN-05 P1: новые складские документы
Заказы поставщикам, перемещения, инвентаризации, акты списания:
- только новые таблицы и новые типы документов;
- все движения только через `stockFefo`/`stock_movements`;
- запрет прямого `UPDATE stock_batches` из новых модулей;
- идемпотентность по `doc_id`;
- не менять смысл существующих `purchase_invoices`, `inventory_docs`, `writeoffs`;
- старые документы должны открываться и считаться.

#### PLAN-06 P1: CRM/лояльность/кампании
Новые сегменты/кампании/бонусы не должны:
- менять текущий формат `resolve` для APK/PWA;
- менять `expires_day`/`expires_at` без совместимости;
- ломать ручные корректировки;
- обходить consent/phone rules.
Нужны additive поля и отдельные таблицы кампаний/сегментов.

#### PLAN-07 P1: аналитика и read models
Read models/материализованные агрегаты:
- должны быть **полностью пересобираемыми** из канонических таблиц;
- не быть источником истины;
- иметь fallback на live-запрос;
- инвалидироваться по событиям/outbox;
- не менять существующие ответы API без version/feature flag;
- иметь проверку «read model = live query» на тестовых данных.

#### PLAN-08 P1: AI/Grisha и автономность
AI не должен:
- писать напрямую в `products`, `stock_*`, `timesheet`, `vouchers`, `orders`;
- обходить `services` и `proposals`;
- менять цены/склад/табель без approve;
- ломать внешний agent API.
Новые tools - только через существующий Tool Registry + proposals + audit + feature flags.

#### PLAN-09 P1: multi-store
Текущая аналитика «Пики» сознательно ограничена одной точкой; часть отчётов store-scoped.
Нельзя внезапно менять поведение «все точки»:
- явно разделить `single store` / `all stores`;
- per-store расчёты не должны смешивать часы работы;
- новые multi-store таблицы/настройки - additive;
- тесты на 1, 2, N точек.

#### PLAN-10 P2: производительность
Кэш/read models/индексы:
- индексы добавлять только новой миграцией;
- не удалять старые индексы до проверки;
- кэш не должен возвращать stale-данные после записи;
- heavy endpoints не должны блокировать event loop;
- p95-тесты на 200k+ и на реальных сценариях Today/Peaks/Margin.

## 4. Совместимость с Evotor APK и внешними поверхностями

### 4.1 Evotor APK `/api/devices/*`
Правила из `AGENTS.md` и контрактов APK:
- менять только **аддитивно**;
- новые возможности включать через `features.*`;
- старые APK на точках должны работать;
- backend выкатывается раньше APK;
- учитывать `X-App-Version-Code`.

Запрещено:
- удалять/переименовывать поля ответа `/catalog`, `/loyalty/resolve`, `/orders`, `/queue-number`, `/whoami`, `/customers/*`, `/logs`, `/enroll`, `/images`, `/shift/summary`;
- менять смысл существующих значений без versioned поля;
- ломать `storeUuid`/`evotorUuid`/`productId` mapping;
- менять порядок/тип `combos`, `products`, `groups` без feature flag.

Обязательные тесты перед выкатом:
- `device-catalog.test.ts`;
- `device-orders-auth.test.ts`;
- `device-proxy-auth.test.ts`;
- `device-proxy-failclosed.test.ts`;
- `device-customer-suffix.test.ts`;
- `combo-catalog.test.ts`;
- `kitchen-orders.test.ts`;
- `queue`/`kitchen-push` tests;
- физическая проверка на терминале после выкладки backend.

### 4.2 Evotor Cloud sync
Не ломать:
- `ProductPushService`/outbox;
- маппинг `product_store_links`, `evotor_products`;
- idempotency по `article_number`, UUID;
- обработку `ACCEPT`/`SELL`/`PAYBACK`/`CORRECTION`;
- повторную обработку документов;
- backfill.
Новые поля товаров/цен/стоп-листа:
- сначала backend/БД;
- затем синхронизация в Evotor;
- при ошибке - outbox/retry, не терять локальные данные.

### 4.3 Guest PWA, Barista PWA, Telegram Mini App
Для каждого API:
- additive only;
- feature flag;
- contract snapshot tests;
- старые клиенты не должны получать 400/500 из-за новых обязательных полей;
- новые статусы/поля должны иметь default.

### 4.4 Внешний API табеля
`/api/agent/v1/*`:
- scopes/store isolation/rate limits/proposals/approval;
- новые поля табеля - additive;
- старые агенты должны продолжать читать;
- изменение состава/табеля только через proposal.

## 5. Требуемая архитектура автоматического обновления БД

Нам нужно не «автоматически пересоздавать БД», а **автоматически и безопасно мигрировать схему и данные**.

### 5.1 Expand -> backfill -> switch -> contract

Для каждого изменения:

1. **Expand**
   - добавить новую таблицу/колонку nullable/default;
   - старые колонки/таблицы не трогать;
   - старый код продолжает работать.

2. **Backfill**
   - заполнить новые поля батчами;
   - логировать прогресс/ошибки;
   - идемпотентно;
   - не блокировать прод.

3. **Dual write / shadow**
   - новое поведение пишет и/или считает параллельно;
   - сравнение old/new в отчёте;
   - feature flag выключен по умолчанию.

4. **Switch**
   - включение на пилотной точке;
   - проверка метрик/инвариантов;
   - затем остальные точки.

5. **Contract**
   - удаление старых полей/кода только после того, как все клиенты обновлены;
   - обычно через несколько релизов.

### 5.2 Обязательные элементы migration pipeline

1. `schema_migrations` с `id`, `checksum`, `applied_at`, `execution_ms`.
2. Advisory lock/файловая блокировка.
3. Backup БД перед миграцией.
4. Миграции в транзакции; ошибка -> остановка, старый процесс не стартует.
5. Отдельный `backfill_jobs` для тяжелых данных.
6. `/health`:
```json
{
  "ok": true,
  "schemaVersion": "143",
  "migrationsOk": true,
  "pendingMigrations": 0
}
```
7. CI:
- тест на чистом слепке;
- тест на копии прод-схемы;
- проверка `schema_migrations` checksum;
- проверка idempotent backfill;
- backup/restore проверка.
8. Feature flags:
- новое поведение выключено по умолчанию;
- rollback без отката БД.
9. Forbidden:
- `DROP TABLE`/`DROP COLUMN`/переименование в одном релизе с включением;
- удаление legacy-данных без backup/отчёта;
- автоматическое пересоздание БД на проде.

## 6. Аудит плана по этапам: что можно/нельзя делать сразу

### Безопасно (можно после базовых gates)
- UI/навигация админки;
- Today и read-only отчёты;
- новые read models с fallback;
- отчеты и определения метрик;
- additive-поля в API за feature flags;
- добавление новых таблиц без влияния на старые.

### Требует миграции/backfill
- единый источник техкарт/рецептов;
- legacy_unknown/manual/techcard;
- единый COGS (только shadow -> switch);
- stop-list/availability;
- supplier price lists/orders;
- inventory mobile/transfers;
- новые статусы заказов/KDS;
- CRM-сегменты/кампании;
- периодные блокировки;
- voucher business-day (уже частично сделано);
- табельные периоды/зарплата.

### Высокий риск - делать отдельными релизами
- переключение COGS;
- immutable posted docs/period locks по всем модулям;
- multi-store transfers;
- смена статусов/структуры заказов;
- изменение формата лояльности/ваучеров;
- AI-действия без подтверждения;
- удаление legacy-таблиц/колонок.

### Не делать сейчас
- полную замену Evotor sync;
- переписывание аналитики с нуля;
- второй редактор техкарт;
- второй складской ledger;
- второй AI runtime;
- 1С/бухгалтерию без отдельного проекта;
- таблицы/цеха, если нет реального процесса.

## 7. Обязательные тесты и gates перед каждым релизом

### 7.1 БД и миграции
- чистая БД -> все миграции;
- копия прод-схемы -> новые миграции;
- checksum mismatch -> fail;
- повторный запуск миграций -> ничего не меняет;
- backup/restore;
- backfill -> повторный запуск -> идемпотентно;
- инварианты:
  - `SUM(stock_movements.qty)` == остаток;
  - `SUM(stock_batches.qty_left)`;
  - нет двух активных источников списания;
  - нет `direct` с >1 нормой без сигнала;
  - voucher expiry/business day;
  - `sales_receipts`/`sales_lines`/refunds.

### 7.2 Контрактные
- APK `/api/devices/*`;
- Evotor Cloud sync mocks;
- guest PWA;
- barista PWA;
- Telegram Mini App;
- external timesheet agent API;
- admin API contract (`contract-admin-routes.test.ts` - сейчас в репозитории есть старый fail по `/api/admin/griha/*`, его нужно разобрать/починить до жёсткого CI gate).

### 7.3 Бизнес-инварианты
- продажа -> списание -> возврат;
- накладная -> партия -> инвентаризация -> списание;
- техкарта -> publish -> норма -> себестоимость -> маржа;
- ручная рецептура -> backup -> restore;
- ваучер на границе дня;
- заказ -> чек -> очередь -> статус;
- табель -> зарплата;
- AI proposal -> approve/reject/undo.

### 7.4 Нагрузка
- 200k+ чеков;
- Today/Peaks/Margin;
- backfill батчами;
- чтение и запись во время миграции (если допустимо) или maintenance window.

## 8. Рекомендуемый порядок внедрения

### Фаза 0 - совместимость и безопасность (P0)
1. Migration pipeline:
   - checksum;
   - lock;
   - backup;
   - health schemaVersion;
   - CI на копии прод-схемы.
2. Contract snapshots всех клиентов.
3. Backup/restore тест.
4. Разобрать существующие fail-тесты контрактов.
5. Закрыть оставшиеся AF2/BL.

### Фаза 1 - additive-фундамент
1. Новые таблицы/поля только nullable/default.
2. Feature flags.
3. Outbox/idempotency.
4. Audit trail.
5. Report/read-only dashboards.

### Фаза 2 - безопасная аналитика и UX
1. Today/фильтры/определения.
2. Read models с fallback.
3. Drilldown и отчеты без изменения канонических данных.
4. Performance-тесты.

### Фаза 3 - склад/закупки additive
1. Supplier orders/price lists/partial acceptance/returns.
2. Mobile inventory/transfers.
3. Все движения - через существующий ledger/FEFO.
4. Dual-run проверки.

### Фаза 4 - техкарты/COGS в shadow
1. Единый источник норм.
2. Shadow-расчет нового COGS.
3. Отчёт расхождений.
4. Только потом переключатель.

### Фаза 5 - заказы/кухня/PWA additive
1. Mapping статусов.
2. KDS/очередь/предзаказы.
3. APK/PWA/barista contract tests.

### Фаза 6 - CRM/персонал
1. Сегменты/кампании/бонусы.
2. График/табель/зарплата.
3. External agent API сохраняет сovместимость.

### Фаза 7 - Grisha/интеграции
1. Tools/proposals/approvals.
2. Document OCR.
3. OpenAPI/webhooks.
4. Observability/eval.

### Фаза 8 - cleanup
1. Старые таблицы/колонки - только после отказа от старых клиентов.
2. Удаление legacy-кода.
3. Финальная live-сверка.

## 9. Критерии допуска релиза (Release gate)

Релиз можно выкатывать, только если:
- [ ] Есть миграция и backup-план.
- [ ] Миграция проверена на копии прод-схемы.
- [ ] Feature flag выключен по умолчанию.
- [ ] Старые API/APK/PWA/barista/Telegram продолжают работать.
- [ ] Contract-тесты зелёные.
- [ ] Бизнес-инварианты/склад/себестоимость проверены.
- [ ] Backfill идемпотентен и имеет отчёт.
- [ ] Есть rollback-план (флаг/старая версия/backup).
- [ ] Perf-тесты не хуже baseline.
- [ ] Health показывает schema/migration status.
- [ ] Пилот на одной точке пройден.

## 10. Что нужно изменить в самом плане улучшений

В план `PLAN-ADMIN-IMPROVEMENTS-VS-IIKO-2026-12-17.md` добавить обязательные разделы:
1. `Migration & compatibility strategy` (expand/contract, backup, flags, checksum, health).
2. `API compatibility contracts` для APK, PWA, barista, Telegram, external agent API.
3. `Health schema/migration status`.
4. `Shadow mode` для COGS, статусов, stop-list, сезонности.
5. `Release gates` и migration tests на копии прод-схемы.
6. `Audit/rollback/feature flags` для каждого крупного блока.
7. `Do-not-touch` список существующих контрактов/таблиц/эндпоинтов.
8. `Data repair/backfill` как отдельные идемпотентные задачи.
9. Явное правило: AI и новые модули не пишут в канонические таблицы в обход сервисов.
10. Отдельный этап «Очистка legacy» только после стабилизации.
