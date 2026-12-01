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


---

## P04 — Верификация `sales_lines` и регресс склада

**Коммит:** `ad0d625` — `test(admin-ops): P04 verify sales_lines numbers and stock regression`
**Новых колонок и UI нет.** Код изменён только в тестах (один новый тест сверки на фикстуре).

### Регресс склада и кассового контура: **НЕТ**

Полный прогон backend (`npx vitest run`): **163 файла / 1261 тест — все зелёные**, `npx tsc --noEmit` — без ошибок.

| Набор тестов | Файлы | Результат |
|---|---|---|
| Списание по чеку / возврат / ошибки / ручное списание | `wh-sell-stock`, `wh-payback-stock`, `wh-stock-errors`, `wh-manual-writeoff` | 4 файла / **31 passed** |
| Остатки, номенклатура, инвентаризация, флаг учёта | `stock-items-inventory`, `stock-accounting-flag` | 2 файла / **5 passed** |
| Обработка чеков Эвотора (poll) | `poll-service` | 1 файл / **4 passed** |
| Предзаказы | `preorder-benefit`, `preorder-lifecycle`, `preorder-service`, `sc-preorder-canon` | 4 файла / **51 passed** |
| ЮKassa (P2) | `yookassa-payment` | 1 файл / **11 passed** |
| Отчётные продажи (P01–P03) | `sales-lines`, `sales-lines-backfill-api`, `sales-lines-live` | 3 файла / **30 passed** |
| Всё остальное (лояльность, каталог, админка, техкарты, PWA-контракты…) | остальные 148 файлов | зелёные (входит в общий прогон) |
| **Итого** | **163 файла** | **1261 passed, 0 failed** |

### Сверка цифр на фикстуре

Новый тест `P04: COUNT(*) и SUM(sum_kopecks) по дню сходятся с wl_json`
(`backend/src/__tests__/sales-lines-live.test.ts`) собирает **оба пути в одну базу**:

1. чек `doc-live-1` обработан «живьём» через `applyStockForDocument` → 2 строки: 30 000 + 5 000 копеек;
2. чек `doc-live-2` лежит только в `evotor_docs` → его добирает `backfillSalesLines` → 1 строка 25 000 копеек;
3. проверка `SELECT date(closed_at/1000,'unixepoch') day, COUNT(*), SUM(sum_kopecks) GROUP BY 1`:
   **1 день, 3 строки, 60 000 копеек** — ровно ожидание из `wl_json`;
4. повторный бэкфилл после live-записи → `linesUpserted = 0`, `COUNT`/`SUM` не меняются
   (идемпотентность на стыке двух путей проверена явно).

Ранее покрытое (ссылки): `sales-lines.test.ts` — идемпотентность upsert/бэкфилла, масштаб `rub`/`kopecks`,
битый `wl_json`, период/лимит; `sales-lines-live.test.ts` — склад списан вместе с продажами, повторная
обработка не дублирует, сбой отчёта не ломает списание.

### SQL для прода (владелец выполняет сам; на прод **не** запускалось)

```sql
-- 0) было/стало
SELECT COUNT(*) AS lines, MIN(closed_at) AS from_ts, MAX(closed_at) AS to_ts FROM sales_lines;

-- 1) после деплоя P02+P03 и одного backfill: строки и выручка по дням
SELECT date(closed_at, 'unixepoch') AS d, COUNT(*) AS lines, SUM(sum_kopecks) AS total_kop
  FROM sales_lines
 GROUP BY 1 ORDER BY 1 DESC LIMIT 14;

-- 2) контроль «выручка ×100»: выручка по дням vs карточные чеки (подмножество всех продаж)
SELECT date(sl.closed_at, 'unixepoch') AS d,
       SUM(sl.sum_kopecks) / 100.0 AS sales_rub,
       (SELECT COALESCE(SUM(result_rub),0) FROM loyalty_ops lo
         WHERE lo.kind='SELL' AND date(lo.created_at, 'unixepoch') = date(sl.closed_at, 'unixepoch')) AS card_rub
  FROM sales_lines sl
 GROUP BY 1 ORDER BY 1 DESC LIMIT 14;

-- 3) сколько позиций осталось без привязки к каталогу (ожидаемо: стакан/пакет/доставка)
SELECT COUNT(*) AS without_product FROM sales_lines WHERE product_id IS NULL;

-- 4) пропуски: чеки, которые есть в архиве, но не попали в отчёт
SELECT COUNT(*) AS docs_not_in_sales
  FROM evotor_docs d
 WHERE d.type='SELL' AND d.status='PROCESSED' AND d.wl_json IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM sales_lines s WHERE s.store_uuid=d.store_uuid AND s.doc_id=d.doc_id);
```

Как читать:
- (2) `sales_rub` **не может быть меньше** `card_rub` (карточные чеки — часть всех). Если меньше в 100 раз —
  проверьте `stores.money_scale` для точки; если больше в 100 — наоборот.
- (4) → 0 после бэкфилла. Ненулевое значение = чеки с нулевыми позициями или битым `wl_json` (см. `errors[]`).

### Что не делалось

- UI не добавлялся, колонок нет.
- На прод SQL не запускался (нет доступа к серверу), бэкфилл не запускался.


---

## P05 — UI: техкарта / фудкост / маржа в каталоге (только чтение)

**Коммит:** `01dd837` — `feat(admin-ops): P05 show techcard, foodcost and margin in the catalog`
**Только чтение.** Записи нет: `projectCard` не вызывается, `POST /products`, медиа и `cost_price` не тронуты, PWA и касса не тронуты.

### Источник данных (уже существующий API)

`GET /api/admin/cost/tech-cards` (`backend/src/modules/admin/costTechCards.ts:878-920`) — на карточку отдаёт
`productId`, `status`, `version`, `costPerUnitRub`, `retailRub`, `foodCostPct`, `marginRub`, `version.validFrom`.
Ничего не пересчитываем: фудкост и маржа берутся из полей сервера (`serializeCard` → `foodCostPct`,
`marginKop`). Новых эндпоинтов и колонок в БД нет.

### Что добавлено в UI

| Файл | Изменение |
|---|---|
| `frontend-admin/src/lib/techCardSummary.ts` | Чистая логика: `techCardsByProduct(cards)` → `Map<productId, card>` и `techCardBadge(card)` → `{label, title, tone, hasCard}` |
| `frontend-admin/src/lib/techCardSummary.test.ts` | 10 тестов на правила отображения и форматы |
| `frontend-admin/src/pages/MenuProducts.tsx` | Запрос `/cost/tech-cards` через существующий `useApi` + колонка **«Техкарта · фудкост»** в таблице товаров |

Колонка (в списке Каталог → Товары, скрыта на телефоне — там и без неё тесно):

| Ситуация | Что видно | Тон |
|---|---|---|
| Карты нет | `—` (подсказка: «продажи этой позиции не списывают склад») | нейтральный |
| Карта-черновик (нет опубликованной версии) | `черновик` | предупреждение |
| Опубликована, но нет закупочной цены | `нет цены` | предупреждение |
| Опубликована и посчитана | `фудкост 24,3 % · маржа 137 ₽` | зелёный при фудкосте ≤ 30 %, иначе предупреждение |

Подсказка при наведении содержит себестоимость и цену (`costPerUnitRub` / `retailRub`) — тоже серверные.

Логика «одна карта на товар»: если карт несколько (блюдо + заготовка на том же товаре), показываем
опубликованную; при равенстве — первую пришедшую. Отражено тестом.

### Поведение при пустоте/ошибке

`useApi` на ошибку отдаёт `error`, но колонка от этого не ломается: `techCardsByProduct(undefined)` → пустая
карта → у всех строк «—». Каталог, поиск, правка цены и сохранение работают как раньше.

### Тесты

```
cd frontend-admin && npx tsc --noEmit   → чисто
cd frontend-admin && npx vitest run     → 40 файлов / 360 тестов зелёные (10 новых)
cd backend && npx vitest run            → 163 файла / 1261 тест зелёные (регресс: нет)
```

Покрыто тестами: нет карты → «—»; опубликованная → фудкост и маржа из сервера; черновик → отдельная
пометка; нет цены → «нет цены», а не 0 %; `NaN` от сервера → «нет цены» (не падает); высокий фудкост →
предупреждение; товары без `productId` игнорируются; несколько карт → побеждает опубликованная; пустой
список → пустая карта; форматы `24,3 %` / `137 ₽`.

Сборка админки проверена (`npx vite build` — успешно; `packages/ui-tokens/package.json` восстанавливался
на время сборки и удалён обратно — это ваша локальная правка, в коммит не входит).

### Риски

- Колонка читает существующий тяжёлый расчёт (`serializeCard` по всем картам). На нашем объёме (десятки
  карт) это один запрос при открытии вкладки — без периодического обновления, без влияния на сохранение.
- Если карт станет много, `useApi` стоит перевести на отдельный лёгкий эндпоинт-сводку; сейчас не нужно.


---

## P06 — UI: складские сигналы в «Сегодня»

**Коммит:** `edf9eaf` — `feat(admin-ops): P06 stock signals in the Today dashboard`
**Только чтение.** PollService, списание, `projectCard`/cost projection не тронуты.

### Что добавлено

| Файл | Изменение |
|---|---|
| `backend/src/modules/admin/stockSignals.ts` | Новый модуль: `stockExceptions(db, now)` + три отдельных сигнала. Каждый в своём `try/catch` |
| `backend/src/modules/admin/console.ts:281` | `exceptions.push(...stockExceptions(db, now))` — в существующий массив `exceptions[]` дашборда (после push-сигнала) |
| `backend/src/__tests__/stock-signals.test.ts` | 8 unit-тестов на in-memory SQLite |
| frontend | **Изменений нет**: `Today.tsx:236-244` уже рисует `data.exceptions` кнопками с переходом по `href` и счётчиком; новые сигналы появляются сами. Пустой массив = блок не показывается (уже так) |

### Три сигнала (дешёвый SQL, без новых таблиц)

| id | Что значит | SQL | Ссылка | Уровень |
|---|---|---|---|---|
| `stock_negative` | позиции учёта в минусе (Σ движений < 0) | `SELECT COUNT(*) FROM (SELECT stock_item_id FROM stock_movements GROUP BY stock_item_id HAVING SUM(qty) < -0.000001)` | `/stock` | bad |
| `stock_writeoff_failed` | склад не смог списать по чекам за 24 ч | `COUNT(*) FROM disputes WHERE kind='stock_writeoff_failed' AND created_at >= now-24h` | `/operations?view=errors` | bad |
| `stock_without_norms` | товары без нормы, которые уже продавались (30 дней) | `products.available=1` + нет строк в `product_stock_norms` + есть продажа в `sales_lines` | `/stock` | warn |

Третий сигнал **включается только если `sales_lines` реально наполнена** (проверка
`SELECT 1 FROM sales_lines WHERE closed_at >= since LIMIT 1`). Пока бэкфилл (P02) не запущен и live-запись
(P03) не накопила данные — сигнал молчит, а не показывает «ложный ноль».

### Поведение

- Нет проблемы → сигнала нет (массив пуст → блок «Пока спокойно», как раньше).
- Нет таблицы (`stock_movements`/`disputes`/`sales_lines` в старых/тестовых базах) → сигнал молча
  пропускается, дашборд отвечает 200. Проверено тестом на пустой базе.
- Порог минуса `-0.000001` — чтобы плавающая точка не давала «минус» на нулевом остатке.

### Тесты

```
cd backend && npx vitest run        → 164 файла / 1269 тестов зелёные (8 новых)
cd backend && npx tsc --noEmit      → чисто
cd frontend-admin && npx tsc --noEmit → чисто
cd frontend-admin && npx vitest run → 40 файлов / 360 тестов зелёные
```

Покрыто: чистая база → `[]`; минус считается по Σ (положительные и нулевые остатки не считаются);
споры только нужного вида и только за 24 ч; товары без норм молчат без продаж и сигналят с продажами;
старые продажи (31 день) и снятые с продажи товары не считаются; отсутствие таблиц не бросает;
порядок и поля трёх сигналов пригодны для `exceptions[]`.

### Риски

- Один `GROUP BY` по `stock_movements` на открытие «Сегодня»: на нашем объёме (тысячи движений)
  миллисекунды. Если станет тяжело — вынести в кэш с TTL (отдельная задача, не сейчас).
- Ссылки ведут на `/stock` (вкладка «Остатки» по умолчанию) и `/operations?view=errors`: вкладки
  «Склада» сейчас живут в `useState`, а не в URL — это ограничение навигации, а не сигналов
  (перенос состояния вкладок в URL — отдельная задача P07+/IA).


---

## P07 — UI: карточка позиции учёта (snapshot + consumption + движения + где используется)

**Коммит:** `2b11844` — `feat(admin-ops): P07 read-only stock item card in the admin`
**Только чтение.** Проведение накладных, сторно, cost write path и списание не тронуты.

### Что уже было в API (зафиксировано, как требовал промпт)

| Эндпоинт | Ответ | Использование |
|---|---|---|
| `GET /stock/snapshot` (`studio.ts:887`) | `{ stores[], items[{ id, name, unit, total, byStore{}, consumed24{}, lastCount{}, batches[], avgCostKop }], accounting }` | секция «Остатки и партии» |
| `GET /stock/consumption?itemId&days&storeUuid` (`studio.ts:868`) | `{ days: [{ day, qty }] }` | суточный расход в строке точки (поле `consumed24` снимка) |

**Дырки в контракте** (добавлено минимально необходимое, только чтение):

| Эндпоинт | Зачем | Ответ |
|---|---|---|
| `GET /stock/items/:id/movements?limit=100&storeUuid=` | журнал движений позиции | `{ ok, item{id,name,kind,unit}, movements[{ id, at, qty, kind, docType, docId, refDocId, note, storeUuid, batchId }], total, limit }` |
| `GET /stock/items/:id/usage` | «где используется»: строки **актуальной** версии техкарт (семантика `activeVersion`) + товар меню | `{ ok, item{...}, cards[{ cardId, cardName, cardKind, cardStatus, productId, productName, qtyBrutto, qtyNetto, outputQty, outputUnit }] }` |

Оба 404 при неизвестной позиции с понятным текстом; без админ-токена — 403 (стандартный `adminAuth`).

### UI

Маршрут: **Склад → Номенклатура → кнопка «Карточка»** у позиции (редактор «Изменить» остался отдельно,
не дублировался). Открывается drawer шириной `wide` с тремя вкладками:

1. **Остатки** — всего на складе, учётная цена (`avgCostKop`), число партий; по точкам — остаток и
   `−N за сутки`; список партий со сроком и ценой. Если позиции нет в снимке — предупреждение, не ошибка.
2. **Движения** — последние 100 (из API), итог «Приход X, расход Y», каждая строка: тип по-русски,
   пояснение, дата, документ (`docType №docId`), количество со знаком и цветом.
3. **Где используется** — карты с товаром меню и расходом на 1 шт (`qtyBrutto / outputQty`);
   пусто → «В техкартах не используется» (позиция на складе есть, но продажи её не списывают).

Файлы: `frontend-admin/src/components/stock/StockItemCard.tsx` (drawer), `frontend-admin/src/lib/stockItemCard.ts`
(чистые помощники: подписи типов движений, знак, итог, остаток по точке, сортировка партий, «на единицу»),
`pages/Stock.tsx` (кнопка + рендер карточки, состояние `cardItem`).

### Тесты

```
cd backend && npx vitest run          → 165 файлов / 1276 тестов зелёные (7 новых)
cd backend && npx tsc --noEmit        → чисто
cd frontend-admin && npx tsc --noEmit → чисто
cd frontend-admin && npx vitest run   → 41 файл / 367 тестов зелёные (7 новых)
cd frontend-admin && npx vite build   → успешно
```

Backend-тесты контракта (`stock-item-card.test.ts`): движения новыми сверху со знаком и документом;
фильтр по точке и `limit` при неизменном `total`; 404 с текстом; 403 без токена; «где используется»
отдаёт **только актуальную версию** карты (старая версия с другим `qty_brutto` в ответ не попадает);
позиция без карт → пустой массив; 404.

Frontend-тесты (`stockItemCard.test.ts`): подписи типов движений и неизвестный тип; знак и итог
приход/расход; пустой список; остаток по неизвестной точке → `null` («—»); партии только с остатком и по
сроку (без срока — в конце); «на единицу» с защитой от деления на ноль.

### Риски и ограничения

- `snapshot` считается по всем позициям сразу (как и вкладка «Остатки»), без периодического обновления —
  один запрос при открытии карточки. На нашем объёме незаметно.
- Движения ограничены 100 (API отдаёт `total`, UI честно пишет «показаны последние N»).
- «Где используется» показывает актуальную версию карты, а не историю версий: для вопроса «что списывает
  сейчас» это правильный ответ; история — отдельная задача.


---

## P08 — Стоимость в `stock_movements` (только новые движения)

**Коммит:** `a4b7ba8` — `feat(admin-ops): P08 cost on stock movements (new rows only)`
**Аддитивная миграция, без бэкфилла.** Старые строки остаются `NULL`: истории цен на тот момент нет.

### Миграция

`backend/src/db/migrations/081_stock_movement_cost.sql`:

```sql
ALTER TABLE stock_movements ADD COLUMN unit_cost_kop INTEGER NULL;
ALTER TABLE stock_movements ADD COLUMN cogs_kop INTEGER NULL;
```

**Фиксирую convention** (важно для отчётов, записано и в комментарии миграции):

| Колонка | Значение |
|---|---|
| `unit_cost_kop` | цена за базовую единицу на момент движения (из партии/строки накладной) |
| `cogs_kop` | `round(unit_cost_kop * qty)` — знак **как у `qty`** (приход `+`, расход `−`) |

То есть `SUM(cogs_kop)` по позиции = изменение стоимости остатка, а стоимость расхода по чекам —
`-SUM(cogs_kop) WHERE kind='sale_out'`. Старые строки (`NULL`) в сумму не входят.

### Где пишется

| Место | Что пишем |
|---|---|
`backend/src/modules/admin/stock.ts` (проведение накладной, `INSERT` движения `purchase_in`) | `unit_cost_kop` = цена строки, `cogs_kop` = цена × qty |
`backend/src/modules/admin/stockFefo.ts` (`consumeFefo` — единственный путь списания: продажа, списание, инвентаризация, возврат поставщику) | `unit_cost_kop` = цена партии, `cogs_kop` = цена × qty (отрицательный) |
`consumeFefo` при нехватке (движение без партии) | `qty` пишется, `unit_cost_kop`/`cogs_kop` = `NULL` — цену не выдумываем |

Совместимость: `hasMovementCostColumns(db)` проверяет `PRAGMA table_info(stock_movements)` (кэш на
соединение) и **ленивый `prepare`** — better-sqlite3 проверяет имена колонок уже на `prepare`, поэтому
на базе без миграции SQL с новыми колонками готовить нельзя. Старая схема продолжает работать без цены.

### API снимка склада

`GET /stock/snapshot` → у позиции добавлены два поля:

| Поле | Смысл |
|---|---|
| `stockValueKop` | оценка остатка в копейках: `Σ qty_left × unit_cost_kop` по партиям |
| `costKnown` | `true`, если хотя бы у одной партии цена > 0 |

`costKnown` нужен, потому что излишки инвентаризации создаются с `unit_cost_kop=0`: без флага ноль
выглядел бы как «склад ничего не стоит». Флаг «цена известна» — честная альтернатива.

### Что НЕ делалось

- История движений ценой не бэкфиллится (данных о цене на тот момент нет).
- `projectCard` / `cost_price` не вызываются, пуш в Эвотор не менялся.
- Feature-flag не понадобился: меняются только новые строки, старое поведение и отчёты не затронуты.

### Тесты

```
cd backend && npx vitest run        → 166 файлов / 1282 теста зелёные (6 новых)
cd backend && npx tsc --noEmit      → чисто
cd frontend-admin && npx tsc --noEmit → чисто
```

`stock-movement-cost.test.ts` (6): миграция применена (`hasMovementCostColumns` = true); проведение
прихода пишет `40 500`/`90 000` для 2 кг по 450 ₽; `consumeFefo` по партии пишет цену и отрицательный
`cogs`; списание без партии оставляет цену `NULL`; снимок отдаёт `stockValueKop` и `costKnown: true`;
партия с нулевой ценой → `stockValueKop: 0`, `costKnown: false`.

Отдельно проверено, что старые отчёты/тесты не падают на NULL-стоимости: `wh-sell-stock`,
`wh-stock-errors`, `wh-payback-stock`, `wh-manual-writeoff`, `stock-items-inventory`, `poll-service` —
39 тестов зелёные.

### Риски

- Никто ещё не читает `cogs_kop` в отчётах — это следующий шаг (COGS/оценка остатка в UI). Сейчас поле
  только пишется, поэтому расхождений в существующих цифрах быть не может.
- Старые движения без стоимости: любой будущий отчёт обязан учитывать `NULL` (не считать нулём) —
  помечено в комментарии миграции и в отчёте.


---

## P09 — Цена излишка инвентаризации = учётная

**Коммит:** `1b76aab` — `feat(admin-ops): P09 inventory surplus gets the accounting cost`
**Только будущие документы.** Старые партии не пересчитываются, сторно не добавлено, frontend не менялся.

### Что было

`stock.ts` (проведение инвентаризации, ветка излишка) создавал партию с `unit_cost_kop=0`. Излишек
попадал в остаток бесплатно: оценка остатка (`stockValueKop`, P08) и будущий COGS искажались.

### Что стало

| Шаг | Деталь |
|---|---|
| Новая цена | `itemCostKop(db, stockItemId)` — **новый тонкий модуль** `backend/src/modules/admin/itemCost.ts` |
| Почему новый модуль, а не импорт `costTechCards` | `costTechCards` уже импортирует `stockItemLinks` из `stock.ts` → импорт в обратную сторону дал бы цикл модулей. Новый модуль использует **тот же** расчёт: `weightedCostKop` + `priceWindowStart` из `costCalc` и то же окно (90 дней или с последней **полной** инвентаризации) |
| Партия излишка | `unit_cost_kop = учётная цена` (округлённая), `0` только если цены нет |
| Движение излишка | тоже с ценой и `cogs_kop` (знак как у `qty`), по правилам P08; на базе без миграции 081 — как раньше |
| Нет цены | партия с `0` + `log.warn('inventory surplus without known cost', { doc, item, qty })` — не падаем и не выдумываем цену |

Функция `itemCostKop` возвращает `{ costKop, source }` (`UnitCost`), где `costKop: null` — «цены нет»;
это отличается от нуля и используется вызывающим кодом явно.

### Тесты

```
cd backend && npx vitest run        → 167 файлов / 1287 тестов зелёные (5 новых)
cd backend && npx tsc --noEmit      → чисто
```

`inventory-surplus-cost.test.ts` (5):

1. `itemCostKop` берёт цену из проведённой накладной (40 000 коп. за кг);
2. излишек (книга 1 кг, факт 2 кг) создаёт партию на 1 кг с `unit_cost_kop = 40000`, а не с нулём;
3. движение излишка тоже получает `unit_cost_kop` и `cogs_kop`;
4. нет истории цены — партия с `0`, исключения нет;
5. старая партия прихода не пересчитана (её `unit_cost_kop` не изменился).

Регресс: `stock-items-inventory`, `wh-manual-writeoff`, `cost-techcards-v2` — 42 теста зелёные
(включая проверку `lastInventoryAt`, от которой зависит окно цены).

### Риски

- Если у позиции несколько накладных с разными ценами, излишек получит **средневзвешенную** по окну —
  это осознанно и совпадает с тем, как считается себестоимость техкарт.
- Излишек с нулевой ценой по-прежнему возможен (нет накладных/истории) — это не регресс, но теперь
  он виден в логах и в `costKnown=false` снимка склада.


---

## P10 — Метка источника нормы (read-only + предупреждение)

**Коммит:** `a8e21a7` — `feat(admin-ops): P10 norm-source label and overwrite warning`
**Никаких блокировок.** API не отказывает в правке, нормы не пересчитываются автоматически, списание не тронуто.

### Миграция

`backend/src/db/migrations/082_stock_norm_source.sql`: `ALTER TABLE product_stock_norms ADD COLUMN source TEXT NULL`
(`'techcard'` | `'manual'`, старые строки — `NULL` = «источник неизвестен»).

### Кто какую метку ставит

| Место | source |
|---|---|
| `projectCard` (публикация/проекция техкарты, `costTechCards.ts`) | `techcard` |
| `POST /stock/norms` (Склад→Нормы и аккордеон в карточке товара) | `manual` |
| `PUT /stock/recipes/:productId` (Склад→Рецептуры) | `manual` |
| Склейка позиций склада (`INSERT OR REPLACE ... SELECT`) | источник **переносится** как был |

### API (только чтение, аддитивно)

| Эндпоинт | Добавлено |
|---|---|
`GET /stock/norms` | у каждой нормы `source` и `techCardName` (имя неархивной техкарты товара) |
`GET /stock/recipes` | у товара `techCardName`, у компонентов `source` |

### UI

| Экран | Что видно |
|---|---|
Склад → Нормы (список) | бейдж «из техкарты» / «ручная» / «источник неизвестен» с подсказкой |
Склад → Нормы (форма) | если у выбранного товара есть карта — предупреждение «ручная правка будет перезаписана при публикации карты» (сохранять не мешает) |
Склад → Рецептуры (список) | бейдж источника рядом с режимом |
Склад → Рецептуры (drawer) | предупреждение о перезаписи, если у товара есть карта |
Каталог → Товары → «Списание со склада (нормы)» | бейдж у каждой нормы + предупреждение |

Помощники: `frontend-admin/src/lib/stockItemCard.ts` — `normSourceBadge(source, techCardName)`, `manualNormWarning(techCardName)`.

### Тесты

```
cd backend && npx vitest run        → 168 файлов / 1293 теста зелёные (6 новых)
cd backend && npx tsc --noEmit      → чисто
cd frontend-admin && npx tsc --noEmit → чисто
cd frontend-admin && npx vitest run → 41 файл / 371 тест зелёный (4 новых)
cd frontend-admin && npx vite build → успешно
```

`stock-norm-source.test.ts` (6): `POST /stock/norms` → `manual`; `PUT /stock/recipes` → `manual`; повторная
правка остаётся `manual`; `GET /stock/norms` отдаёт `source` + `techCardName`; `GET /stock/recipes` отдаёт
`source` у компонентов и `techCardName` у товара; **публикация техкарты ставит `techcard`** и перезаписывает
ручную норму количеством из карты (0.2 → 0.25).

Списание не изменилось: `wh-sell-stock`, `wh-payback-stock`, `wh-stock-errors` — 24 теста зелёные без правок
ожиданий qty.

### Риски

- `techCardName` берётся из неархивной карты товара (`SELECT ... ORDER BY id DESC LIMIT 1` в подзапросе):
  на нашем объёме (десятки карт) это дешёво, но при росте стоит вынести в join.
- Старые нормы остаются с `NULL` — честная метка «источник неизвестен»; при следующей публикации карты
  они получат `techcard`, при ручной правке — `manual`.


---

## P11 — `write_off_mode` реально влияет на списание (feature-flag)

**Коммит:** `906eb3f` — `feat(admin-ops): P11 honour product write-off mode behind a flag`
**По умолчанию флаг выключен** — поведение списания изменяется только при `STOCK_RESPECT_WRITE_OFF_MODE=1`.

### Что хранится в `product_recipe_modes.mode`

`raw` (по норме), `piece` (поштучно), `none` (без списания). Пишут: `PUT /stock/recipes/:productId`
(эти три значения) и `projectCard` (карта уровня `tech_cards.write_off_mode` → `ingredients`→`raw`,
`none`→`none`, `semi`/`semi_then_ingredients`→`piece`).

### Реализовано

В `writeOffSellByNorms` (`stockWriteOff.ts`) добавлена проверка режима — **только** при флаге:

```ts
export function respectsWriteOffMode(): boolean {
  return process.env.STOCK_RESPECT_WRITE_OFF_MODE === '1'
}
```

- запрос режима **ленивый**: без флага к `product_recipe_modes` не обращаемся вообще (на базе без
  этой таблицы ничего не падает и лишних запросов нет);
- в результат добавлено поле `skippedModeNone` (аддитивно, существующие проверки не меняются).

### Матрица mode × flag

| mode | флаг `0` (default) | флаг `1` |
|---|---|---|
| `none` | списывает по нормам (как раньше) | **не списывает**, `skippedModeNone++` |
| `raw` | списывает | списывает |
| `piece` | списывает | списывает |
| режима нет | списывает | списывает |

### `projectCard` и режим `none` — выбранное поведение

**Нормы при `none` не удаляются** (иначе в UI пропал бы состав), списание их просто игнорирует при
включённом флаге. Одна фраза для отчёта: *нормы остаются как справочник состава, режим управляет только
тем, списывать ли по ним.*

### Не реализовано (TODO)

Семантика `semi` / `semi_then_ingredients` (списание заготовки вместо ингредиентов) не реализована:
для неё нужны остатки заготовок и документ «выработка» — это вне серии `P00–P13`. В коде они сейчас
проецируются в `piece` (списание по нормам ингредиентов), и флаг на них не влияет.

### Тесты

```
cd backend && npx vitest run        → 169 файлов / 1301 тест зелёные (8 новых)
cd backend && npx tsc --noEmit      → чисто
```

`stock-writeoff-mode-flag.test.ts` (8): флаг по умолчанию выключен; **флаг off + `none` → списание как
раньше** (регресс ноль); флаг on + `none` → 0 движений и `skippedModeNone=1`; флаг on + `raw` → списание;
флаг on без режима → списание; флаг on + `piece` → списание; идемпотентность сохраняется; нормы при `none`
остаются в таблице.

Полный прогон: старые наборы списания (`wh-*`, `stock-*`, `poll-service`) зелёные **без изменения ожиданий qty**.

### Риски

- Включение флага на проде изменит остатки у товаров с режимом `none` (если такие есть) — перед включением
  прогнать в отчёте запрос из § 3 (сколько таких товаров с непустыми нормами).
- Флаг читается из `process.env` на каждый чек (без кэша) — это дешевле, чем риск «включили, а сервис
  держит старое значение»; на нашем объёме незаметно.


---

## P12 — Пакетный пересчёт `cost_price_kopecks` (dry-run + flag, без автопуша)

**Коммит:** `e075b05` — `feat(admin-ops): P12 batch cost_price recalculation (dry-run + flag)`
**Без флага прод-поведение не меняется:** `cost_price_kopecks` обновляется только публикацией карты, как раньше.

### Эндпоинт

`POST /api/admin/cost/recalculate-product-costs` (админ-токен, viewer → 403)

```json
{ "dryRun": true, "productIds": null, "reason": "invoice:123" }
```

| Режим | Поведение |
|---|---|
| `dryRun: true` **или поле не передано** (default) | считает и возвращает `changed[]`, **ничего не пишет** |
| `dryRun: false` без `STOCK_APPLY_COST_PRICE=1` | **403 `apply_disabled`**, но в ответе `hint` — тот же dry-run расчёт (владелец видит, что изменилось бы) |
| `dryRun: false` + флаг `1` | записывает `products.cost_price_kopecks` и пишет `log.info('admin cost_price recalculated', {reason, changed, scanned})` |

Ответ: `{ ok, reason, dryRun, applied, scanned, changed: [{ productId, name, oldKop, newKop, deltaPct, missingPrices }], unchanged, skippedNoNorms }`.

### Расчёт — существующий

Цена за единицу — из `unitCostMap()` (тот же расчёт, что в техкартах: окно 90 дней/с последней полной
инвентаризации, ручной режим учитывается). Стоимость порции = `Σ product_stock_norms.qty × цена позиции`
— те же нормы, которые проецирует `projectCard`. **`projectCard` в этом шаге не вызывается** (нормы не
пересобираются), **пуш в Эвотор не вызывается ни при каком флаге**.

Особенности:
- `missingPrices` в строке отчёта — сколько норм без известной цены (расчёт неполный, видно честно);
- товар без норм → `skippedNoNorms` (стоимость не трогаем);
- `cost_price_kopecks` в схеме `NOT NULL DEFAULT 0`, поэтому «цены не было» выглядит как `0`, а `deltaPct`
  для такого случая `null` (проценты от нуля не считаем).

### После приёмки — только рекомендация

В проведении накладной добавлен `log.info('cost recalculation recommended', { reason: 'invoice:<id>', items })`.
Никакого авто-apply и никакого пуша: пересчёт запускается вручную (см. эндпоинт выше) — ровно как
требует промпт.

### Тесты

```
cd backend && npx vitest run        → 170 файлов / 1308 тестов зелёные (7 новых)
cd backend && npx tsc --noEmit      → чисто
```

`cost-recalc.test.ts` (7): dryRun по умолчанию не пишет и отдаёт `newKop=8000` для нормы 0.2 кг × 400 ₽;
равные значения не попадают в `changed` (уходят в `unchanged`); без норм → `skippedNoNorms` без записи;
`dryRun:false` без флага → 403 `apply_disabled` + `hint` с расчётом и **без записи**; `dryRun:false` с
флагом → записывает 8000; флаг + `dryRun:true` → всё равно только отчёт; `deltaPct = -20` для 100 ₽ → 80 ₽.

### Риски

- Даже при включённом флаге `cost_price` уедет в Эвотор только при ручной синхронизации каталога — это
  осознанно: массовая выгрузка по событию приёмки запрещена в этом шаге.
- `unitCostMap()` считается по всем позициям сразу (как в техкартах) — на нашем объёме дёшево.


---

## P13 — Финальный регресс и отчёт для ревьюера

**Коммит:** `aece288` — `docs(admin-ops): P13 final regression report for the reviewer`
Новых фич нет: только прогоны, проверки контрактов и документация.

### Полные прогоны

| Где | Команда | Результат |
|---|---|---|
| backend | `npx vitest run` | **170 файлов / 1308 тестов — все зелёные** |
| backend | `npx tsc --noEmit` | без ошибок |
| frontend-admin | `npx tsc --noEmit` | без ошибок |
| frontend-admin | `npx vitest run` | **41 файл / 371 тест — зелёные** |
| frontend (PWA) | `npx tsc --noEmit` | без ошибок |
| frontend (PWA) | `npx vitest run` | **14 файлов / 153 теста — зелёные** |
| монорепо | `npm run typecheck` (turbo, 5 воркспейсов) | **5/5 successful** |
| frontend-admin | `npx vite build` | успешно (проверено в ходе P05/P07/P10) |

### Контракты, которые НЕ менялись (проверено diff'ом файлов серии)

`git diff --name-only 2fd5b48..HEAD` **не содержит** ни одного файла из:

- `backend/src/modules/devices/**` → `/api/devices/*` (касса)
- `backend/src/modules/directory/**` → `/api/directory` (PWA-витрина)
- `backend/src/modules/orders/**` → `/api/orders*`, `sc.preorder`
- `backend/src/modules/payments/**` → ЮKassa (P2)
- `frontend/src/**` → сама PWA

То есть касса, PWA, предзаказы и онлайн-оплата не затронуты. Внутри кассового конвейера
(`integrations/evotor/processing/`) изменения **только аддитивные**:

| Файл | Что изменено |
|---|---|
| `SellHandler.ts` | логика вынесена в экспортируемые хелперы (`positionsOf`, `docUsesKopecks`, `positionSumKopecks`, `positionName`), `amountKopecks` использует их же — поведение то же, это подтверждают `evotor-position-fields` и `loyalty-*` |
| `StockHandler.ts` | добавлен изолированный вызов записи продаж (до списания, в своём `try/catch`); `writeOffSellByNorms` и FEFO не тронуты |

### Feature-flags и значения по умолчанию

| Флаг | Default | Что включает | Где |
|---|---|---|---|
| `STOCK_RESPECT_WRITE_OFF_MODE` | **0** | режим `none` реально запрещает списание по нормам (P11) | `writeOffSellByNorms` |
| `STOCK_APPLY_COST_PRICE` | **0** | разрешает запись `cost_price_kopecks` из эндпоинта пересчёта (P12); пуш в Эвотор не запускается никогда | `POST /admin/cost/recalculate-product-costs` |

Оба флага описаны в `.env.example` с явным `=0`. Без них поведение системы = как до серии.

### Чеклист ручной проверки на проде (после деплоя, владелец)

1. **Продажи пишутся:** сделать один SELL на кассе →
   `SELECT COUNT(*) FROM sales_lines WHERE closed_at >= <сегодня>` → > 0; в админке «Себестоимость → Прибыльность»
   появляются цифры вместо нулей.
2. **Бэкфилл истории:** `POST /api/admin/sales-lines/backfill {"dryRun":true}` → посмотреть `docsScanned/linesUpserted`,
   затем `{"dryRun":false}`; повторный прогон должен дать `linesUpserted: 0`.
3. **«Сегодня» открывается:** раздел грузится, блок замечаний показывает складские сигналы (или «Пока спокойно»),
   консоль без ошибок.
4. **Каталог → Товары:** колонка «Техкарта · фудкост» показывает значения или «—», сохранение товара работает,
   фото не пропадает.
5. **Склад:** «Номенклатура» → «Карточка» открывается (остатки/движения/где используется); «Нормы» показывают
   бейджи «из техкарты»/«ручная».
6. **Списание как раньше:** `STOCK_RESPECT_WRITE_OFF_MODE` не задан → SELL уменьшает остаток по нормам
   (проверить в карточке позиции, что появилось движение «Продажа»).
7. **PWA без регресса (smoke):** `app.67coffee.ru` — меню открывается, цены/размеры на месте, фото грузятся,
   корзина считает сумму, предзаказ создаётся.
8. **Касса:** заказ из PWA виден в очереди, SELL проходит, лояльность начисляется.

### Известные ограничения (осознанные, не регресс)

- **COGS/оценка остатка в UI не показываются:** `cogs_kop` и `stockValueKop` пишутся (P08), но новых отчётов
  в этой серии не было — это следующий шаг.
- **`cost_price` не уезжает в Эвотор автоматически:** пересчёт запускается вручную (P12), выгрузка — только
  ручной синхронизацией каталога.
- **Резерва склада на предзаказ нет:** списание происходит при SELL на выдаче; онлайн-оплаченный заказ
  не бронирует сырьё.
- **`semi`/`semi_then_ingredients`** (списание заготовок) не реализованы: нужны остатки заготовок и документ
  «выработка»; сегодня проецируются в `piece`.
- **История движений без цены:** `unit_cost_kop`/`cogs_kop` = `NULL` для движений до миграции 081; любой
  будущий отчёт обязан трактовать `NULL` как «неизвестно», а не как ноль.
- **Вкладки «Склада» не в URL:** ссылки сигналов P06 ведут на `/stock` (вкладка «Остатки» по умолчанию).
- **`product_recipe_modes` до миграции не влиял на списание** — теперь влияет только за флагом, и на проде
  флаг выключен.

---

## Summary for reviewer

**Что это:** серия из 12 шагов (`P01–P12`), которая замыкает контур учёта в админке Sixth Cup: отчётные продажи,
видимость себестоимости, стоимость в движениях склада, метки источника норм и два флага на изменяющее поведение.

**Принцип серии:** сначала read-only (P01–P07), затем аддитивные данные (P08–P09), затем — только за флагом (P11–P12).
Ни один шаг не меняет контракты кассы, PWA, предзаказов и ЮKassa; без флагов поведение системы прежнее.

### Коммиты

| Шаг | Коммит | Суть |
|---|---|---|
| P01 | `c08f2bf` | хелперы записи `sales_lines` (никто не вызывает) |
| P02 | `d0ecca7` | бэкфилл `sales_lines` из `evotor_docs` + админ-эндпоинт с dryRun |
| P03 | `ad077d2` | live-запись продаж из `StockHandler` (изолированно) |
| P04 | `ad0d625` | тест сверки цифр на фикстуре + регресс-прогон |
| P05 | `01dd837` | колонка «техкарта · фудкост · маржа» в каталоге (read-only) |
| P06 | `edf9eaf` | три складских сигнала в «Сегодня» |
| P07 | `2b11844` | карточка позиции учёта: остатки/партии · движения · где используется |
| P08 | `a4b7ba8` | миграция 081: `unit_cost_kop`, `cogs_kop` в движениях (новые строки) |
| P09 | `1b76aab` | цена излишка инвентаризации = учётная |
| P10 | `a8e21a7` | миграция 082: `source` у норм + бейджи и предупреждение в UI |
| P11 | `906eb3f` | `write_off_mode` за флагом `STOCK_RESPECT_WRITE_OFF_MODE` |
| P12 | `e075b05` | пакетный пересчёт `cost_price` (dryRun по умолчанию, запись за флагом) |
| P13 | `aece288` | финальный регресс и документация |

### Что включено по умолчанию

- запись продаж в `sales_lines` (новая таблица-отчёт, ничего не читает для операций);
- цена и `cogs` в новых движениях склада;
- учётная цена излишка инвентаризации;
- метки источника норм и предупреждения (только текст, без блокировок);
- все read-only экраны и сигналы.

### Что только за флагом

- `STOCK_RESPECT_WRITE_OFF_MODE=1` — списание уважает режим `none`;
- `STOCK_APPLY_COST_PRICE=1` — разрешает запись `cost_price_kopecks` из эндпоинта пересчёта.

### Как проверялось

Полные прогоны (см. таблицу P13): backend 170/1308, frontend-admin 41/371, PWA 14/153, `tsc` во всех
воркспейсах, `npm run typecheck` 5/5, сборка админки. Плюс целевые наборы: списание и склад (`wh-*`,
`stock-*`) — без изменения ожиданий qty; `poll-service`, `preorder-*`, `yookassa-payment` — зелёные.

### Ограничения и следующий шаг

Ограничения перечислены выше. Логичный следующий шаг — **показать COGS и стоимость остатка в UI** (данные уже
пишутся с P08) и решить судьбу `semi`-заготовок; всё остальное из RESEARCH требует продуктовых решений
(источник истины по остаткам уже зафиксирован: админка).


---

## Требования закона: реквизиты продавца в клиентском приложении

**Коммит:** `61592ca`
Отдельная задача после серии P00–P13 (по требованию владельца: реквизиты по закону — в приложении, ввод — в админке).

### Что было

- В PWA `/legal` блок «Продавец» показывал **свободный текст** `app_settings.seller_info` с заглушкой
  «Реквизиты продавца уточняйте в кофейне…» — то есть ИНН и ОГРНИП гость не видел вовсе.
- Редактировать этот текст в админке было **нечем**: `seller_info` никто не писал.
- В справочнике юрлиц (`organizations`) были только `name/legalName/inn/kpp/СНО/НДС` — без ОГРН и адреса.

### Что сделано

| Слой | Изменение |
|---|---|
| Миграция `083_org_requisites.sql` | `organizations` + `ogrn`, `legal_address`, `phone`, `email`, `website`, `bank_details` (все `NULL`, старые данные не тронуты) |
| Админка (backend) | `GET/POST/PATCH /api/admin/organizations` отдают и принимают новые поля; ОГРН валидируется (13 или 15 цифр); любую реквизитную строку можно очистить явным `null` |
| Админка (UI) | **Система → Юрлица**: блок «Реквизиты для клиентского приложения» (ОГРН/ОГРНИП, юр. адрес, телефон, e-mail, сайт, банк), в таблице — колонка «ИНН / ОГРН» |
| Публичный API | новый `GET /api/public/legal` → `{ seller: {...}, text, source }`, где `source` = `organization` / `text` / `fallback`. Без авторизации — это информация, которую продавец обязан показывать |
| Совместимость | `/api/public/content.seller_info` теперь **собирается из реквизитов** юрлица — старые сборки PWA тоже получат ИНН/ОГРНИП, а не заглушку |
| PWA | `/legal` → блок «Продавец»: строки ИНН, ОГРН/ОГРНИП, адрес, телефон (`tel:`), e-mail (`mailto:`), сайт, СНО, банк. Если юрлицо не заполнено — прежний текст |

Источник данных — **активное** юрлицо с заполненным ИНН (`active=1`, первое по id). Это тот же справочник,
что уже используется кассой для СНО/НДС, поэтому дублирующего ввода нет.

### Как заполнить (владельцу)

Админка → **Система → Юрлица → Новое юрлицо** (или «Изменить» у существующего):
короткое и полное название, ИНН, **ОГРН/ОГРНИП**, юр. адрес, телефон, e-mail, сайт → сохранить.
После сохранения реквизиты появляются в приложении (`Ещё → Программа и данные`) без пересборки PWA.

### Тесты

```
backend:        171 файл / 1318 тестов зелёные (10 новых: org-requisites.test.ts)
frontend-admin: 41 файл / 371 тест, tsc чисто
PWA:            15 файлов / 158 тестов (5 новых: legal.test.ts), tsc чисто
монорепо:       npm run typecheck — 5/5
сборки:         PWA и админка собираются
```

Покрыто: заглушка без юрлица; свободный текст используется, пока нет юрлица; заполненное юрлицо важнее
текста; `/content.seller_info` содержит ИНН; выключенное юрлицо игнорируется; создание и частичная правка
(остальные реквизиты не затираются); неверный ОГРН → 400; очистка поля через `null`; «ОГРН» vs «ОГРНИП»
по длине; пустые поля не выводятся; кликабельные `tel:`/`mailto:`/сайт.

### Ограничения

- Реквизиты берутся из **первого активного** юрлица: при нескольких юрлицах в приложении покажется одно
  (для сети с одним ИП/ООО это верно; выбор по точке — отдельная задача).
- Оферты/договора и правила программы остаются свободным текстом (`/api/public/content`), их редактирование
  в админке не входило в эту задачу.
