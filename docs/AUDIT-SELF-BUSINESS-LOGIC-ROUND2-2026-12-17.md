# Повторный аудит исправлений бизнес-логики (после коммита 37dfeed)

Дата: 2026-12-17
Код в рамках этого аудита не менялся.

## 1. Проверки

- Migration 141 и 142;
- `projectCard`, publish, backup/restore manual-рецептуры;
- `unitCostMap`, `lastInventoryAt`;
- `stockWriteOff`, `stockSignals`;
- `vouchers/service.ts`;
- `TechCardsTab`, `costApi`;
- targeted backend: 46/46 passed;
- frontend: 49 файлов, 423 теста, production build успешен.

## 2. Что подтверждено рабочим

- Публикация карты теперь действительно откатывает статус `active` -> `draft`, если `projectCard` возвращает `409` по ручной рецептуре.
- UI публикации умеет запросить подтверждение через `window.confirm` и повторить publish с `confirmOverwriteManual: true`.
- Legacy `source IS NULL` в `product_stock_norms` теперь попадает в проверку manual/backup.
- История цен в `unitCostMap` ограничена `at <= даты расчёта`.
- Добавлен сигнал `invalid_direct_recipe`.
- Bulk endpoints получили `confirmOverwriteManual`.
- Миграция 142 пересчитывает старый UTC `expires_at` в локальный день Europe/Moscow.

## 3. Оставшиеся реальные ошибки и риски

### AF2-01 — P2: бизнес-день ваучеров всё ещё не учитывает настройку `dayStartHour`

**Файл:** `backend/src/modules/vouchers/service.ts`.

```ts
export const todayDay = () => dayNumber(localParts(Date.now(), VOUCHER_TZ, 0).day)
...
return dayStartMs(addDays(dayStringFromNumber(day), 1), VOUCHER_TZ, 0) - 1
```

Везде жёстко передаётся `0`, хотя в системе есть настраиваемая граница бизнес-дня (`dayStartHour`).
Если у компании бизнес-день начинается, например, в 04:00, ваучеры всё равно истекают в полночь, а не в бизнес-границу.
Также миграция 142 жёстко вычитает `3 * 3600 * 1000` (Europe/Moscow), поэтому при другом `BUSINESS_TZ` старые ваучеры будут пересчитаны неверно.

**Нужно:**
- получать `dayStartHour` из настроек;
- backfill ваучеров делать через ту же функцию/скрипт, а не SQL с фиксированным смещением.

### AF2-02 — P2: bulk-операции в UI не передают подтверждение ручной рецептуры

**Файлы:** `frontend-admin/src/components/cost/TechCardsTab.tsx`, `backend/src/modules/admin/costTechCards.ts`.

Backend `replace-ingredient`/`loss-pct` теперь принимают `confirmOverwriteManual`, но UI-вызовы этих bulk-операций всё ещё отправляют запрос без него:
- при наличии ручной рецептуры они получат `409`;
- пользователь не увидит подтверждение/diff, как в обычной публикации карты;
- операция откатится, но UX-цепочка остаётся неполной.

### AF2-03 — P2: legacy `source IS NULL` трактуется как ручная рецептура без различия

**Файл:** `backend/src/modules/admin/costTechCards.ts`.

```ts
WHERE product_id=? AND (source='manual' OR source IS NULL)
```

Это защищает старые ручные нормы, но одновременно все старые техкарточные нормы с `source IS NULL` теперь требуют подтверждения/создают backup.
Если таких товаров много, публикация старых карт может массово возвращать `409` и требовать подтверждения, хотя это были not manual.
Нужно:
- при миграции/разборе помечать legacy-строки источником или отдельным состоянием;
- либо в UI явно показывать, что это «legacy-нормы неизвестного источника», а не безусловно manual.

### AF2-04 — P2: `skippedDirectInvalid` не попадает в результат операции как ошибка

**Файл:** `backend/src/modules/admin/stockWriteOff.ts`.

Добавлен сигнал на дашборде, но `WriteOffResult.skippedDirectInvalid` не превращается в `dispute`/ошибку и не проверяется вызывающими путями (`PollService` и т.д.).
Продажа с некорректным `direct` не уменьшает склад; сигнал появится только при обновлении дашборда, а не сразу в обработке чека.

Нужно:
- явно обрабатывать `skippedDirectInvalid` в `PollService`/логах/операциях;
- при необходимости создавать `stock_writeoff_failed` или отдельный dispute.

### AF2-05 — P2: миграция 142 не обновит строки с уже другим `expires_at`

**Файл:** `backend/src/db/migrations/142_voucher_expiry_local_backfill.sql`.

```sql
WHERE expires_at = (expires_day + 1) * 86400000
```

Если строка уже получила `expires_at` по другой причине, миграция её не тронет; при этом нет проверки/отчёта после миграции.
Нужен пост-миграционный отчёт: сколько ваучеров осталось с UTC-границей и какая у них дата.

### AF2-06 — P2: не хватает тестов на исправленные ошибки

Не покрыты отдельными тестами:
- `unitCostMap` с будущей записью `stock_item_cost_history`;
- legacy `source IS NULL` в `projectCard`;
- `skippedDirectInvalid` + `invalidDirectRecipeSignal`;
- миграция 142 на реальной старой таблице `vouchers`;
- `dayStartHour`/`BUSINESS_TZ` boundary для ваучеров;
- bulk-endpoint подтверждения `confirmOverwriteManual`.

Текущий targeted-прогон 46/46 зелёный, но эти ветки в нём не проверяются.

## 4. Итог

Критических проблем, ломающих основной сценарий публикации/списания, в повторном проходе не подтверждено.
Но перед выкладкой стоит закрыть:
1. **AF2-01** - бизнес-день ваучеров без `dayStartHour` и время-зависимая миграция 142;
2. **AF2-02** - UI bulk-операций без подтверждения;
3. **AF2-03** - массовая трактовка legacy `source IS NULL` как manual;
4. **AF2-04** - `skippedDirectInvalid` без явной обработки в обработчике продажи;
5. **AF2-05/06** - отчёт после миграции и тесты на новые ветки.
