# Аудит исправлений бизнес-логики (коммит 8315d66)

Дата: 2026-12-17
Код в рамках аудита не менялся.

## 1. Что проверено

- миграция `141_business_logic_audit_fixes.sql`;
- `costTechCards.ts`: версии/активные карты, `lastInventoryAt`, `unitCostMap`, `projectCard`, публикация;
- `stockWriteOff.ts`: режимы `direct/none`, `skippedDirectInvalid`;
- `studio.ts`: `GET/PUT /stock/recipes`, active techcard, scope;
- `routes.ts`: link/unlink/confirmOverwriteManual/backup;
- `vouchers/service.ts`: `todayDay`, `expires_at`, `activeVouchers`;
- frontend `RecipesTab`, `TechCardsTab`;
- связанные тесты: targeted backend 48/48, frontend 49 файлов / 423 теста, build успешен.

## 2. Найденные ошибки

### BL-AF-01 — P1: публикация карты оставляет статус `active` при отказе из-за ручной рецептуры

**Файл:** `backend/src/modules/admin/costTechCards.ts`, `POST /cost/tech-cards/:id/publish`.

```ts
db.prepare(`UPDATE tech_cards SET status='active', updated_at=? WHERE id=?`).run(now(), id)
const projection = projectCard(id, { confirmOverwriteManual: body?.confirmOverwriteManual === true })
```

Если у товара есть ручная рецептура и `confirmOverwriteManual` не передан:
- `UPDATE` уже перевёл карту в `status='active'`;
- `projectCard` выбрасывает `409`;
- транзакции вокруг этих двух операций нет;
- карта остаётся активной, хотя публикация фактически не выполнена.

**Влияние:** карта считается активной, старые нормы остаются, аудит/UI видят рассинхрон.

### BL-AF-02 — P1: UI публикации не умеет передать подтверждение ручной рецептуры

**Файлы:** `frontend-admin/src/components/cost/TechCardsTab.tsx`, `frontend-admin/src/lib/costApi.ts`.

`TechCardsTab` вызывает:
```ts
const pub = await costApi.publish(res.card.id)
```
Без `confirmOverwriteManual`. Если backend возвращает `409`, пользователь не видит diff/подтверждения и не может опубликовать карту из UI.
Нужно:
- показывать диалог «Публикация заменит ручную рецептуру» с diff;
- отправлять `confirmOverwriteManual: true` только после подтверждения.

### BL-AF-03 — P1: legacy-нормы с `source IS NULL` всё ещё удаляются без backup

**Файл:** `backend/src/modules/admin/costTechCards.ts`, `projectCard`.

```ts
const manualNorms = db.prepare(
  `SELECT ... FROM product_stock_norms WHERE product_id=? AND source='manual'`
).all(card.productId)
...
if (hasManual && !opts.confirmOverwriteManual) throw ...
```

Миграция `082_stock_norm_source.sql` прямо говорит, что старые строки могут иметь `source IS NULL`.
Такие строки не считаются ручными:
- backup не создаётся;
- подтверждение не запрашивается;
- `DELETE FROM product_stock_norms WHERE product_id=?` удаляет их молча.

### BL-AF-04 — P1: историческая себестоимость всё ещё видит будущую историю цен

**Файл:** `backend/src/modules/admin/costTechCards.ts`, `unitCostMap`.

```ts
const history = db.prepare(
  `SELECT stock_item_id AS itemId, at, cost_kop AS costKop, source
     FROM stock_item_cost_history`
).all()
```

Фильтра `at <= at` нет. `weightedCostKop` выбирает последнюю точку истории по `at`, не проверяя дату расчёта. Поэтому исправление `lastInventoryAt(..., at)` закрывает только закупки/инвентаризации, но **будущая ручная/историческая запись цены всё ещё может попасть в прошлую маржу**.

### BL-AF-05 — P2: `skippedDirectInvalid` не выводится в сигналы/ошибки

**Файл:** `backend/src/modules/admin/stockWriteOff.ts`.

Добавлен счётчик:
```ts
if (mode === 'direct' && norms.length !== 1) {
  res.skippedDirectInvalid++
  continue
}
```
Но:
- в `stockSignals.ts` нет сигнала;
- в UI/операциях нет отдельного алерта;
- продажа просто не списывает склад, и это может остаться незамеченным.

### BL-AF-06 — P2: миграция 141 заливает `vouchers.expires_at` по UTC, а не по бизнес-таймзоне

**Файл:** `backend/src/db/migrations/141_business_logic_audit_fixes.sql`.

```sql
UPDATE vouchers SET expires_at = (expires_day + 1) * 86400000 WHERE expires_at IS NULL;
```
Это UTC-конец дня. Новый код считает новые ваучеры по `Europe/Moscow`/`BUSINESS_TZ`. Старые ваучеры после миграции остаются на UTC-семантике:
- до 3 часов расходятся с новыми;
- `activeVouchers` для старых и новых строк использует разную границу дня.

Нужен backfill с той же функцией business-day, а не SQL-делением на `86400000`.

### BL-AF-07 — P2: `projectCard` с обязательным подтверждением вызывается из других local-путей без обработки

**Файлы:** `backend/src/modules/admin/costTechCards.ts` (`projectCard(cardId)` в bulk/import/update), `routes.ts` (link active).

`projectCard` теперь может выбросить `409`, если найдёт ручную рецептуру. Не все вызовы передают/обрабатывают `confirmOverwriteManual`:
- часть внутренних вызовов вызывает `projectCard(id)` без опций;
- link active принимает confirm только через один endpoint;
- массовые/импортные сценарии могут неожиданно падать на товаре с ручной рецептурой.

Нужно единое правило: либо подтверждение в каждом entrypoint, либо `projectCard` возвращает структурированный результат/ошибку, которую обрабатывает вызывающий код.

### BL-AF-08 — P2: тесты не покрывают критические новые ветки

Нет тестов на:
- публикацию с manual-рецептурой при отказе -> статус карты должен остаться `draft`;
- legacy `source IS NULL` backup/confirm;
- future-dated `stock_item_cost_history` в историческом расчёте;
- `skippedDirectInvalid` и его отображение в сигналах;
- `vouchers.expires_at` на границе локального дня после миграции.

## 3. Итог
Основные исправления внесены, но результат **нельзя считать полностью безопасным для прода** без устранения как минимум:
1. **BL-AF-01** - статус карты меняется до успешной проекции;
2. **BL-AF-02** - UI не может подтвердить перезапись ручной рецептуры;
3. **BL-AF-03** - legacy `source IS NULL` теряются;
4. **BL-AF-04** - будущая история цен попадает в историческую себестоимость.
