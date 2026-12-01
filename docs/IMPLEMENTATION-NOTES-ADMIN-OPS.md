# IMPLEMENTATION NOTES — единый контур учёта (админка Sixth Cup)

Серия промптов `P00…P13` (архив `admin-ops-prompts.zip`). Правила — `docs/REVIEW-ADMIN-UNIFIED-OPS.md` § 6
и `RULES-FOR-CODER-AGENT.md` из архива.

Один `Pxx` = один коммит. Тесты обязательны. Красные тесты → не идём дальше.

---

## P00 — Чеклист владельца и SQL

**Статус: SQL на проде НЕ выполнен (нет доступа из рабочей машины). Ждём результаты и ответы владельца.**

### Почему не выполнен

- SSH до сервера (`macmini-ts`, `100.72.181.16`) с этой машины не проходит: `Operation timed out`.
- Tailscale на машине остановлен (`tailscale status` → «Tailscale is stopped»), поднимать его без владельца не стал.
- Локальная БД `backend/data/sixth-cup.db` — **dev-копия от 19.11.2026** (9 товаров, 0 документов Эвотора, 0 продаж).
  Как прокси для прода не годится: она не может подтвердить, пуста ли `sales_lines` в бою.

Что проверил в локальной копии: **все три запроса синтаксически валидны** на нашей схеме
(`sales_lines`, `evotor_docs`, `product_recipe_modes`, `product_stock_norms` на месте), поэтому
результат на проде будет осмысленным, а не «no such table».

### Как получить цифры (одна команда на сервере)

```bash
cd <папка проекта>            # там, где лежит backend/data/sixth-cup.db
sqlite3 backend/data/sixth-cup.db <<'SQL'
SELECT 'sales_lines' AS what, COUNT(*) AS n, MIN(closed_at) AS from_ts, MAX(closed_at) AS to_ts FROM sales_lines;
SELECT 'mode_none_with_norms' AS what, COUNT(*) AS n FROM product_recipe_modes m
  JOIN product_stock_norms n ON n.product_id = m.product_id WHERE m.mode = 'none';
SELECT 'evotor_sell_docs' AS what, COUNT(*) AS n FROM evotor_docs
  WHERE type='SELL' AND status='PROCESSED' AND wl_json IS NOT NULL;
SQL
```

Если `sqlite3` на сервере нет — подойдёт `node -e` с better-sqlite3 из `backend/node_modules`, либо
копия БД: `scp` файла к себе и запуск тех же запросов локально.

### Интерпретация (что делаем дальше)

| Результат | Вывод |
|---|---|
| `sales_lines > 0` и `to_ts` свежий | Таблицу наполняет что-то вне репозитория (в коде писателя нет) → **P02 не нужен**, сразу к P05 (UI). Свежесть важнее количества. |
| `sales_lines = 0`, `evotor_sell_docs > 0` | Подтверждается разрыв G1 → **P02 (бэкфилл) нужен** и реален: данные есть в `evotor_docs.wl_json`. |
| `sales_lines = 0`, `evotor_sell_docs = 0` | Нет ни продаж, ни документов — сначала разбираемся, почему поллинг Эвотора не складывает чеки в БД (это уже не про учёт). |
| `mode_none_with_norms > 0` | P11 (`write_off_mode`) изменит списание у этих товаров → нужен список владельцу до включения. |
| `mode_none_with_norms = 0` | P11 — безопасная правка (сегодня no-op). |

### Ответы владельца (получены 01.12.2026)

| # | Вопрос | Ответ |
|---|--------|-------|
| 1 | Источник истины по остаткам | **Админка Sixth Cup.** Эвотор — только касса и чеки. Приёмки/списания/инвентаризации в Эвоторе не дублируем. |
| 2 | Техкарта — главный источник нормы | **Постепенно**: метку источника и предупреждение делать можно; **блокировку ручных норм не включать**, пока владелец не скажет. |
| 3 | Что списывать | Напитки и позиции с реальным расходом (зерно, молоко, сиропы, стаканы и т.п.). Готовая выпечка/десерты — только если есть норма и считаем маржу. |
| 4 | Себестоимость | **Скользящая средняя + цена в движении.** Партионный FIFO по цене не делаем, FEFO — только для сроков. |
| 5 | Заготовки и перемещения | **Сейчас не нужны** (одна точка). В этой серии не делать. |

Дополнительно от владельца: **counts считаем TBD, серию не блокировать**; бэкфилл и live-запись
разрабатываем и проверяем **на фикстурах/тестах**, на прод без SQL не гоняем.

### Вывод по готовности

- SQL-цифры — TBD (нет доступа к прод-БД), серия не блокируется по решению владельца.
- **P01 — выполнен** (см. ниже). P02/P03 — на фикстурах; запуск на проде только с реальными counts.

### Известные факты на момент P00 (проверено по коду)

- Писателя `sales_lines` в репозитории нет: только `CREATE TABLE` (`admin/assignments.ts:20-32`) и чтение
  (`studio.ts:1065-1126`, `costTechCards.ts:2444-2873`, `assignments.ts:138`, `staff/service.ts:89-135`).
- Продажи пригодны для бэкфилла: `StockHandler.applyStockForDocument` уже парсит позиции чека
  (`sellInternals.transactions/productUuid/qty/amountKopecks`), а `evotor_docs.wl_json` хранит сам документ.
- Уникальный ключ для идемпотентности уже есть: `UNIQUE(store_uuid, doc_id, evotor_product_uuid)`.
- На проде одна точка (Багратиона) → G12 (общий склад/перемещения) не трогаем.

---

## P01 — Хелперы записи `sales_lines` (без вызова из Poll/Stock)

**Коммит:** `c08f2bf` — `feat(admin-ops): P01 sales_lines write helpers (not wired yet)`

### Что сделано

| Файл | Содержимое |
|---|---|
| `backend/src/modules/admin/salesLines.ts` | `ensureSalesLinesTable(db)` — DDL 1:1 с миграцией `010` (`CREATE ... IF NOT EXISTS`), no-op на проде; `upsertSalesLine(db, row)` — `INSERT OR IGNORE` по UNIQUE-ключу; `upsertSalesLinesFromSellDoc(db, { storeUuid, docId, closedAt, lines })` — пакетная запись уже распарсенных позиций, возвращает `{ inserted, skipped, total }` |
| `backend/src/__tests__/sales-lines.test.ts` | 8 тестов на in-memory SQLite |

### Решения, которые пришлось принять (и почему)

1. **Позиция без `evotor_product_uuid`** получает синтетический ключ `noid:<индекс позиции в чеке>`.
   Без этого идемпотентность ломается: в SQLite несколько `NULL` в UNIQUE не конфликтуют, и повторный
   разбор чека удвоил бы выручку. Ключ детерминированный (чек неизменяем), `product_id` для таких строк
   остаётся `NULL` — связи с каталогом нет.
2. **`product_id` резолвится одним запросом** по `product_store_links` на весь чек (не N запросов).
   Если uuid привязан к нескольким товарам, берём первый по возрастанию `product_id` — для отчётов этого
   достаточно, новых таблиц не вводим.
3. **Позиции с `qty <= 0` не пишутся** (удалённая позиция/возврат — отдельный чек PAYBACK), считаются
   в `skipped`.
4. **`closed_at` — миллисекунды**, как `evotor_docs.close_date_ms`: все читатели сравнивают с `Date.now()`.
5. **Повторный разбор не перезаписывает** уже сохранённую строку (`OR IGNORE`), поэтому «правка задним
   числом» в отчётной таблице невозможна — если понадобится, это отдельное решение с аудитом.
6. **Парсинг денег Эвотора в этот шаг не входит** (по промпту позиции приходят уже распарсенными).
   Масштаб `rub`/`kopecks` (`moneyScaleForStore`, `amountKopecks`) будет переиспользован в P02/P03 —
   отдельный парсер писать нельзя.

### Тесты

```
cd backend && npx vitest run src/__tests__/sales-lines.test.ts   → 8 passed
npx tsc --noEmit                                                  → без ошибок
полный прогон: 161 файл / 1238 тестов                             → все зелёные
```

Покрыто: повторный upsert не дублирует; повторный разбор не перезаписывает; позиция без uuid не
дублируется (синтетический ключ); две позиции чека → две строки; резолв `product_id` по точке и `null`
для неизвестного uuid; `qty=0` не пишется; пустой список — no-op; одинаковый uuid в разных чеках — разные
строки.

### Проверка критерия готовности

- Тесты зелёные ✅
- `grep` по `upsertSalesLine`/`salesLines` в `integrations/`, `modules/admin/stock.ts`, `modules/orders`,
  `modules/directory` → **0 вызовов** ✅ (hot path не тронут)
- Склад, нормы, cost, frontend, касса, PWA — не изменялись ✅

### Риски

- Нет: модуль никем не вызывается, поведение системы не меняется.
- Единственная «необратимая» особенность: `OR IGNORE` не обновляет существующие строки. Осознанно.


---

## P02 — Бэкфилл `sales_lines` из `evotor_docs.wl_json`

**Коммит:** `d0ecca7` — `feat(admin-ops): P02 sales_lines backfill from stored receipts`

### Что сделано

| Файл | Изменение |
|---|---|
| `backend/src/integrations/evotor/processing/SellHandler.ts` | Извлечены и экспортированы хелперы, которые уже использовала обработка чека: `positionsOf(txs)`, `docUsesKopecks(positions, scale)`, `positionSumKopecks(tx, alreadyKopecks)`, `positionName(tx)`. `amountKopecks` теперь использует их же. Поведение не менялось — существующие тесты `evotor-position-fields`, `loyalty-bonus-sell` зелёные |
| `backend/src/modules/admin/salesLines.ts` | +`salesLinesFromDocument(db, storeUuid, doc)` — разбор позиций **тем же** путём (`sellInternals` + `moneyScaleForStore`); +`backfillSalesLines(db, { fromMs, toMs, dryRun, limit })` |
| `backend/src/modules/admin/salesLinesRoutes.ts` | `POST /api/admin/sales-lines/backfill` — только админ-токен (монтируется внутрь `/api/admin`, где уже стоит `adminAuth` + аудит) |
| `backend/src/modules/admin/routes.ts` | монтирование роутера (`adminRoutes.route('/', adminSalesLines)`) |
| `backend/src/__tests__/sales-lines.test.ts` | +11 тестов P02 (разбор, масштаб, dryRun, идемпотентность, битый json, период/limit, пустой чек) |
| `backend/src/__tests__/sales-lines-backfill-api.test.ts` | 6 тестов эндпоинта (403 без токена, dryRun по умолчанию, запись, повтор, errors, валидация периода) |

Итого по модулю: **25 тестов** (`sales-lines*.ts`), полный backend — **1255 зелёных**, `tsc --noEmit` чистый.

### Почему это «тот же парсер», а не второй

`amountKopecks` умел считать только сумму всего чека. Для строк нужна сумма по позиции, но с **тем же**
масштабом денег (у части точек Эвотор отдаёт копейки, у части рубли, плюс явная настройка точки
`moneyScaleForStore`). Поэтому масштаб вынесен в один экспортируемый хелпер и используется и лояльностью,
и отчётом: расхождение «×100» между модулями технически невозможно. Тест «явная настройка точки `rub`
главнее эвристики ≥1000» это фиксирует.

### Как запускать

```bash
# 1. Посчитать, ничего не записывая (по умолчанию dryRun: true)
curl -s -X POST https://admin.67coffee.ru/api/admin/sales-lines/backfill \
  -H "X-Admin-Token: $ADMIN_TOKEN" -H 'content-type: application/json' \
  -d '{}' | jq
# → { "ok": true, "dryRun": true, "docsScanned": N, "docsSkipped": 0,
#      "linesUpserted": M, "linesSkipped": 0, "errors": [] }

# 2. Период: только последние 90 дней
-d '{"from":"2026-09-01T00:00:00Z","dryRun":true}'

# 3. Записать (явно false)
-d '{"dryRun":false}'
```

Повторный запуск безопасен: `linesUpserted` = 0, `linesSkipped` = все строки (UNIQUE + `INSERT OR IGNORE`).
Ошибка разбора одного чека не останавливает остальные: она в `errors[]` (первые 10) и в `docsSkipped`.

### Что НЕ сделано (по промпту)

- `StockHandler` и `PollService` не тронуты — live-запись это P03 (grep пуст);
- старые `sales_lines` не удаляются автоматически (бэкфилл только добавляет);
- frontend не менялся;
- на прод ничего не запускалось.

### Ограничения и риски

1. **`OR IGNORE` не обновляет уже записанные строки.** Если чек был записан с ошибкой масштаба, повтор
   бэкфилла его не исправит — нужна ручная чистка (`DELETE FROM sales_lines WHERE ...`), это осознанно.
2. **Лимит** по умолчанию 5 000 документов за вызов (максимум 50 000). При большом архиве — несколько
   вызовов с `from`/`to` (порядок по `close_date_ms ASC`, повтор безопасен). Так запрос не держит
   SQLite на минуты.
3. **`product_id` для позиций с неизвестным uuid остаётся `NULL`** — в отчётах такие строки попадут
   только в сводку по названию (фолбэк `menu-engineering` уже это умеет).
4. **Позиции без uuid** получают ключ `noid:<индекс>` — выручка не теряется, но к товару не привязана.
5. Никакой связи с реальными деньгами: таблица отчётная, касса/склад/чеки не читают её для операций.

### Проверка критерия готовности

- Идемпотентность ✅ (повтор → 0 новых, тесты и на модуле, и на эндпоинте)
- `dryRun` ✅ (по умолчанию true — даже если забыть флаг, ничего не запишется)
- Тесты зелёные ✅ (`sales-lines*.ts` 25/25, полный backend 1255/1255, `tsc --noEmit` чистый)
- Hot path не тронут ✅ (grep по `salesLines|backfillSalesLines` в `PollService`, `StockHandler`, `stockWriteOff` пуст)


---

## P03 — Live-запись `sales_lines` из StockHandler (изолированно)

**Коммит:** `ad077d2` — `feat(admin-ops): P03 record sales_lines from the SELL pipeline`

### Точка вызова (file:line)

| Место | Что происходит |
|---|---|
| `backend/src/integrations/evotor/processing/StockHandler.ts:66` | `recordSalesSafely(...)` — вызывается для `type === 'SELL'`, **до** `writeOffSellByNorms` |
| `StockHandler.ts:29-45` | `recordSalesSafely` — единственное место с `try/catch`: `log.info` при успехе, `log.warn('evotor sales report failed', {doc, error})` при сбое, наружу **не пробрасывает** |
| `backend/src/modules/admin/salesLines.ts` | +`recordSalesForDocument(db, storeUuid, doc)` — разбор через общие хелперы P02 (`salesLinesFromDocument` → `sellInternals` + `moneyScaleForStore`) и запись через `upsertSalesLinesFromSellDoc`. Второго парсера нет |

**Почему до списания:** продажа — факт чека. Если склад упадёт (или сеть/БД отвалится на FEFO),
выручка всё равно должна попасть в отчёты; при обратном порядке падение склада потеряло бы продажу.
Порядок «отчёт → склад» плюс независимые `try/catch` дают независимость в обе стороны.

**Дата продажи:** `closed_at` берётся из `evotor_docs.close_date_ms` (строка документа пишется раньше
обработки), затем из поля самого документа по правилам `PollService.closeDateMs`, в крайнем случае —
`Date.now()`. Без этого `NULL` сделал бы строку невидимой для отчётов (`WHERE closed_at >= ?`).

### Поведение при ошибке

- Ошибка записи отчёта → `log.warn` + продолжение списания. Пользователь не видит ничего, склад не страдает.
- Ошибка склада (как и раньше) → уходит в `PollService`: `disputes(kind='stock_writeoff_failed')`, `evotor_docs.last_error`, статус документа остаётся `PROCESSED`. Продажи при этом уже записаны.
- Пропущенные из-за сбоя продажи добираются ручным бэкфиллом (P02) — он идемпотентен.

### Идемпотентность

Двойная: `sales_lines` UNIQUE + `INSERT OR IGNORE`, склад — существующая проверка
`stock_movements.doc_type='evotor_sell' AND doc_id`. Тест на повторную обработку подтверждает: и строки,
и движения, и партия остаются прежними.

### Что НЕ менялось

`writeOffSellByNorms`, `consumeFefo`/FEFO, `restoreByPayback`, нормы, cost, frontend — без правок.
`PollService` не тронут: он и раньше вызывал `applyStockForDocument`, новый вызов живёт внутри него.
Автобэкфилла при старте нет.

### Тесты

`backend/src/__tests__/sales-lines-live.test.ts` (5) — на in-memory SQLite с реальными таблицами склада:

1. SELL → 2 строки продаж (`product_id` резолвится по точке, `closed_at` = `close_date_ms`), склад списан (0.4 кг, партия 9.6);
2. повторная обработка того же `doc_id` → `duplicate`, строк 2, движений 1, партия та же;
3. инъекция `recordSales`, бросающего исключение → вызывается, но списание выполнено, исключение не вышло, продаж 0;
4. SELL без позиций — не падает, строк 0;
5. PAYBACK — продаж не создаёт (возврат идёт своим документом).

Прогон: `npx vitest run` → **163 файла / 1260 тестов зелёные** (существующие stock/writeoff-тесты
не менялись и проходят), `npx tsc --noEmit` чистый.

### Риски

1. **Порядок вызовов:** отчёт теперь идёт перед списанием. Если списание упадёт и чек будет
   переобработан позже, продажи не удвоятся (UNIQUE), склад доедет со второй попытки — это ожидаемо.
2. **Дополнительный запрос на чек** (`SELECT close_date_ms` + `INSERT ... OR IGNORE`): доли миллисекунды
   на нашем объёме (десятки чеков в день), вне транзакции склада — блокировок не добавляет.
3. **`product_id = NULL`** для позиций без связи с каталогом: в отчётах такие строки видны только
   в сводке по названию (Фолбэк `menu-engineering` уже умеет).

