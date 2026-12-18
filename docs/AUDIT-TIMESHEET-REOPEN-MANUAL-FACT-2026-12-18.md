# Аудит табеля: отмена закрытия и ручной фактический факт

Дата: 2026-12-18
Код в рамках аудита не менялся.

## 1. Что проверено

- `frontend-admin/src/pages/Timesheet.tsx`
- `frontend-admin/src/timesheet/PeriodPanel.tsx`
- `frontend-admin/src/timesheet/ReopenDialog.tsx`
- `frontend-admin/src/timesheet/ShiftDrawer.tsx`
- `frontend-admin/src/timesheet/DayPanel.tsx`
- `backend/src/modules/staff/timesheetPeriods.ts`
- `backend/src/modules/staff/timesheetLocks.ts`
- `backend/src/modules/staff/timesheet.ts`
- `backend/src/modules/staff/timesheetAdminRoutes.ts`

## 2. Как сейчас устроено

```text
Период (half_1 / half_2 / month)
  draft / reopened -> правки разрешены
  closed           -> snapshot, правки заблокированы
  posted           -> выплата/проводка, правки заблокированы

findLockingPeriod(store, day):
  ищет период, покрывающий день, со статусом closed/posted
  -> день считается закрытым

saveOverride(manual_fact / plan / manual):
  assertWritable(day)
  approvedForDaySync(day)
  если день закрыт -> 423 period_locked
```

## 3. Найденные проблемы

### P1-1. Открытие месяца не открывает половины месяца

В `reopenPeriod` (`timesheetPeriods.ts`):
- при `period.kind === 'month'` обновляется только сама строка `month` -> `status='reopened'`;
- `half_1` и `half_2` остаются в статусе `closed` / `posted`.

Дальше:
- `findLockingPeriod` всё равно находит `closed`/`posted` половину;
- `approvedForDaySync` / `assertWritable` возвращают `period_locked`;
- UI `lockedDays` строится по всем закрытым `periods` и продолжает блокировать дни;
- ручной факт и правки не сохраняются, хотя пользователь нажал «Открыть» у месяца.

Это главная причина ощущения «закрытие не отменяется».

### P1-2. Нет заметного действия «Отменить закрытие»

Сейчас `Открыть…` есть только внутри Drawer:
```text
Табель -> Периоды / Закрыть… -> строка периода -> Открыть…
```
При этом:
- при закрытой половине месяца `period` (месяц) остаётся `draft`, поэтому верхний баннер `locked` не показывается;
- пользователь видит только заблокированные дни/поля;
- кнопка «Открыть» не видна на основном экране;
- нет явного статуса «1–15 закрыт» в шапке, если месяц ещё draft.

### P1-3. «Сохранить часы» записывает план, а не ручной факт

В `ShiftDrawer.tsx`:
```text
savePlanHours ->
onSaveOverride({
  sourceKind: 'plan',
  minutesOverride: totalOv,
  reason: 'Изменение часов в табеле',
  reasonCode: 'other',
  ...
})
```
Пользователь вводит фактическую длительность в блоке «Длительность в табеле», но backend сохраняет override с `source_kind='plan'`.
В `buildTimesheet` такие строки попадают как `plan`/`plan_override`, а не `manual_fact`.
Итог:
- в отчётах/UI это может выглядеть как «план», а не «ручной факт»;
- `factSource` и логика ручного факта расходятся;
- пользователь ожидает «фактическое время», а получает plan override.

### P1-4. Закрытый день блокирует сохранение без понятного восстановления

В `Timesheet.tsx`:
- `ShiftDrawer` получает `locked={selectedLocked}`;
- `DayPanel` получает `locked={locked || !canWrite || lockedDays.includes(day)}`;
- при закрытом дне кнопки/инпуты просто disabled;
- `saveOverride` backend возвращает `423 period_locked`;
- UI показывает только toast с ошибкой, без перехода «открыть период».

Если день попал в закрытую половину, пользователь видит, что время «не сохраняется», но не понимает, что нужно открыть период.

### P1-5. Открытие проведённого периода для manager

В `PeriodPanel.tsx`:
```tsx
{locked && canReopen ? <Button>Открыть…</Button> : null}
```
Но `canReopen` true и для manager, а backend для `posted` требует только owner:
```ts
if (period.status === 'posted' && role !== 'owner') throw bad('reopen_posted_owner_only', 403)
```
Manager видит кнопку, проходит диалог и получает 403.

### P2-1. Слово подтверждения при открытии — «ЗАКРЫТЬ»

`ReopenDialog`:
```text
Подтверждение: введите ЗАКРЫТЬ
```
Пользователь хочет **отменить закрытие**, а его просят ввести «ЗАКРЫТЬ». Это путает и может восприниматься как повторное закрытие.

### P2-2. Открытые половины и закрытый месяц

После `reopenPeriod` половины при закрытом/проведённом месяце:
- месяц переводится в `reopened`;
- но `current_snapshot_id`/`closed_at` месяца не очищаются;
- при последующих операциях можно получить смешанное состояние «месяц reopened, половины closed/posted».

Нужно проверить и нормализовать инварианты статусов.

### P2-3. Ручной факт в DayPanel также блокируется молча

`DayPanel`:
```tsx
<Field label="Сотрудник ..." disabled={locked}>
...
<Button disabled={locked || ...}>Добавить факт</Button>
```
Если день закрыт, блок «Добавить факт (ручной)» выглядит недоступным без текста причины.

### P2-4. `assertWritable` и `approvedForDaySync`

`saveOverride` проверяет и `assertWritable`, и `approvedForDaySync`. Это дублирование одной и той же проверки; поведение корректное, но ошибка 423 приходит в двух местах с разными текстами. Нужно единое сообщение с ключом периода и статусом.

## 4. Что работает корректно

- backend-замки по `closed/posted` есть;
- `reopenPeriod` проверяет причину >= 10 символов, подтверждение, secret (если настроен), роль;
- аудит reopen/закрытия пишется;
- ручной факт через `POST /timesheet/actual/override` с `sourceKind='manual_fact'` поддерживается backend;
- ShiftDrawer умеет показывать ручные overrides и возвращать как по плану.

## 5. Вывод

Проблема не одна, а цепочка:
```text
закрыл половину/месяц
-> reopen месяца не открывает половины
-> дни остаются в lockedDays
-> UI отключает поля без объяснения
-> backend возвращает 423
-> пользователь думает «не сохраняется»
```
Плюс отдельная семантическая ошибка: кнопка «Сохранить часы» пишет `plan`, а не `manual_fact`.
