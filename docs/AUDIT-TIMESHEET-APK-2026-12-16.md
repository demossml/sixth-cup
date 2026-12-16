# Аудит табеля на кассе Эвотор (APK) и device API

Дата: 2026-12-16  
Статус: статический аудит кода APK + контракта `/api/devices/timesheet`; физический терминал/эмулятор не запускался.

## 1. Проверенные файлы

- `/Users/dmitrijsuvalov/Documents/evotor-app/app/src/main/java/ru/sixthcup/evotor/net/ShiftApi.kt`
- `.../ui/MainActivity.kt`:
  - `loadTimesheet`
  - `dayText`
  - `dayLong`
  - `renderShiftTimesheet`
- `.../net/DeviceHeaders.kt`
- backend: `backend/src/modules/staff/deviceRoutes.ts`, `backend/src/modules/staff/timesheet.ts`, `backend/src/modules/staff/service.ts`
- контракт ответа `/api/devices/timesheet` для старого APK (4.9.8) и нового.

## 2. Как сейчас работает APK

- APK вызывает:
  `GET /api/devices/timesheet?from=YYYY-MM-01&to=YYYY-MM-<last>`
- backend:
  - принимает `from/to` (новый и старый APK) и `month=YYYY-MM`;
  - определяет месяц по `from`;
  - выбирает сотрудника через `staffForDevice` по `X-Evotor-User-Id` / устройству / точке;
  - отдаёт `days` в двойном формате (`day`, `date`, `start/from`, `end/to`, `label/note`, `actual`, `actualMinutes`, `rawMinutes`, `match`, `warnings`);
  - `readOnly: true`, `editable: false`, `published`, `staffLinked`, `storeName`, `employeeName`, `scheduleStatus`.
- APK:
  - `ShiftApi.parseTimesheet` парсит `days` по `date`, `status`, `from/to/note`, `actual`, `warnings`, `match`;
  - `parseTimesheetPage` парсит `staffLinked`, `employeeName`, `published`, `readOnly`;
  - `renderShiftTimesheet` показывает календарь на месяц, выбранный день, текст плана/факта, предупреждения;
  - изменения на кассе запрещены (`timesheet/wishes` -> 410).

## 3. Находки

### P0/P1

#### APK-1. APK не показывает новые plan/fact-цвета, легенду и часы в ячейке
**Файл:** `MainActivity.kt` (`dayText`, `renderShiftTimesheet`).  
**Факт:**
- ячейка дня показывает только сокращение: `09–18`, `зам`, `вых`, `факт`, `нет`;
- часы (`9 ч`) в календарной ячейке не показываются;
- нет разделения цветом план/факт/замена/другой логин, как в админке;
- в выбранном дне `dayLong` показывает часы только для факта, но не для плана.
**Последствие:** касса визуально отстаёт от админки; пользователь не видит часы и статус так же понятно.
**Что делать:** обновить `TsDay`/`dayText`/`dayLong` и UI-цвета после согласования формата; добавить часы в ячейку или детали; сохранять обратную совместимость старых APK.

#### APK-2. `dayText` теряет минуты времени
**Файл:** `MainActivity.kt`, `dayText`:
`d.from?.take(2)?.let { f -> d.to?.take(2)?.let { t -> "$f–$t" } }`
**Факт:** время `09:30–18:45` отображается как `09–18`.
**Последствие:** неверное представление смены в календаре кассы.
**Что делать:** форматировать `HH:mm` или `HH–HH` только если минуты `00`; иначе `HH:mm–HH:mm` / сокращённо `9:30–18:45`.

#### APK-3. `dayLong` не показывает планового сотрудника по имени
**Файл:** `MainActivity.kt`, `dayLong`.  
**Факт:** план отображается как `План: смена 09:00–18:00` без имени планового сотрудника; при замене показывается `Факт: Иван ...` и `Замена`, но не `План: Владислав`.
**Последствие:** при замене непонятно, кого именно заменяют.
**Что делать:** в ответе device API и APK добавить/показывать имя планового сотрудника и ФИО фактического; для replacement — две строки.

#### APK-4. APK не получает и не показывает `approvalStatus` замены
**Файл:** `deviceRoutes.ts`, `ShiftApi.kt`, `MainActivity.kt`.  
**Факт:** backend уже хранит `timesheet_replacement_approvals`, но `GET /api/devices/timesheet` не возвращает approval-статус по дням; APK не знает, утверждена ли замена.
**Последствие:** на кассе замена выглядит одинаково до и после утверждения; нельзя понять, что требуется утверждение.
**Что делать:** добавить в device DTO поле `approvalStatus`/`replacementPending` для дня; APK показывает бейдж `Требует утверждения` / `Замена утверждена`.

#### APK-5. APK не различает кассовый и ручной факт
**Файл:** `ShiftApi.kt` (`parseTimesheet`), `MainActivity.kt` (`dayLong`), `deviceRoutes.ts`.  
**Факт:** backend возвращает `sourceKind` в `actual`, но APK его не парсит; на экране все факты выглядят одинаково.
**Последствие:** нельзя отличить кассовый факт от ручного.
**Что делать:** парсить `sourceKind` и показывать `ручной` бейдж/строку.

#### APK-6. APK не использует `storeName` и `employeeName` из ответа
**Файл:** `MainActivity.kt`, `renderShiftTimesheet`.  
**Факт:** заголовок жёстко `"6.7 Coffee"`, подпись `"Только ваша точка"`; `ShiftApi.TimesheetPage` не парсит `storeName`; `employeeName` парсится, но не отображается.
**Последствие:** на разных точках касса показывает неверное имя точки; сотрудник не видит, под кем он в табеле.
**Что делать:** добавить `storeName` в `TimesheetPage` и вывести `storeName` + `employeeName`.

#### APK-7. Device API не фильтрует добавленные reconciliation-дни по `from/to`
**Файл:** `backend/src/modules/staff/deviceRoutes.ts`, строки ~102–130.  
**Факт:**
- `daysOut` фильтруется по `fromQ/toQ`;
- затем `for (const rec of ts.reconciliation)` добавляет дни без проверки `rec.day >= fromQ && rec.day <= toQ`.
**Последствие:** при запросе диапазона внутри месяца (например, `from=2026-12-01&to=2026-12-15`) APK может получить фактические дни после 15-го числа.
**Что делать:** применить фильтр `fromQ/toQ` и к reconciliation-дням.

#### APK-8. `scheduleStatus` некорректно классифицирует статусы
**Файл:** `deviceRoutes.ts`, строки ~69–73.  
**Факт:**
```js
days.every(d => ['work','off','approved'].includes(d.status))
  ? 'approved'
  : days.some(d => d.status === 'preliminary') ? 'preliminary' : 'approved'
```
Статусы `draft`, `vacation`, `sick` попадают в `approved`; `preliminary` проверяется только если не все work/off/approved.
**Последствие:** APK/клиенты получают неверный статус графика.
**Что делать:** явная карта статусов: `preliminary/draft` -> preliminary, `work/off/approved/vacation/sick` -> approved/утверждённый по правилам.

#### APK-9. `parseTimesheet` теряет часть полей
**Файл:** `ShiftApi.kt`, `parseTimesheet`.  
**Факт:** backend отдаёт `actualMinutes`, `rawMinutes`, `sourceKind`, `overrideReason`, `day`, но `TsDay`/парсер:
- не хранит `sourceKind`, `overrideReason`;
- пересчитывает `actualMinutes` из `actual`, игнорируя поле backend;
- не хранит `readOnly`/`approvalStatus`.
**Последствие:** невозможно показать источник факта/утверждение; при пустом `actual`, но наличии `actualMinutes` данные теряются.
**Что делать:** расширить `TsDay` и парсер, сохранить обратную совместимость (новые поля optional).

#### APK-10. `dayLong` показывает `0 мин` и всегда `ч + мин`
**Файл:** `MainActivity.kt`, `dayLong`.  
**Факт:** формат `"$hours ч $minutes мин"` даже при `0 мин`; часы плана не показываются.  
**Последствие:** шумный текст, не совпадает с админкой (`9 ч`, `8,5 ч`).  
**Что делать:** общий формат часов `9 ч`, `8 ч 30 мин` / `8,5 ч`.

### P2

1. `renderShiftTimesheet` показывает сообщение «не опубликован», но всё равно рисует `days` (если backend вернул сохранённый план); нужно проверить, соответствует ли это правилам публикации.
2. `renderShiftTimesheet` при `staffLinked=false` рисует календарь пустым без отдельного пустого состояния внутри календаря; сообщение есть выше, но календарь может выглядеть как «нет смен».
3. Нет доступного `contentDescription` для ячеек дней/цветовых индикаторов; проверить TalkBack/контраст.
4. `readOnly` парсится, но UI всегда показывает `только просмотр`; если в будущем появится редактирование, поле не используется.
5. APK не поддерживает несколько сотрудников в одном дне на одном экране (табель кассы — персональный по `staffForDevice`); это нужно явно зафиксировать в продуктовом контракте: касса показывает **свой** табель, а не общий график точки.
6. При 8+ сотрудниках/фактах в дне касса показывает только одного сотрудника (свой табель), поэтому второй сотрудник в `/timesheet` не отображается — проверить, требуется ли кассиру видеть коллег.

## 4. Совместимость старого APK

Положительно:
- backend сохраняет поля `days[].day`, `date`, `status`, `start`, `end`, `from`, `to`, `label`, `note`;
- `from/to` и `month` поддерживаются;
- `readOnly`, `editable`, `published`, `staffLinked`, `employeeName`, `storeName` присутствуют;
- новые поля можно только добавлять; существующие нельзя переименовывать/удалять.
Риск:
- любые изменения формата `days[].actual` и `actualMinutes` должны быть additive;
- старый APK не понимает `approvalStatus`, `sourceKind`, но игнорирует незнакомые поля JSON (нужно проверить на старом парсере).

## 5. Что проверить на реальном терминале/эмуляторе

- установить текущий APK и старую версию (4.9.8 / предыдущий release);
- один сотрудник: published/unpublished;
- staffLinked=false;
- from/to и month;
- план `09:30–18:45`;
- факт с кассой и ручным фактом;
- замена другого сотрудника (pending/approved);
- длинный список дней/ошибка сети/повтор;
- скриншоты экрана «Табель».

## 6. Вывод

APK сейчас работает как стабильный read-only просмотр базового табеля, но **отстаёт от новой бизнес-логики админки**:
- нет цветов/легенды/часов в ячейках;
- теряются минуты в `dayText`;
- не показываются имена планового сотрудника, источник факта и статус утверждения замены;
- `storeName`/`employeeName` не используются;
- есть баг фильтрации reconciliation по `from/to`;
- `scheduleStatus` классифицирует статусы неверно.

Изменения нужно делать аддитивно в `/api/devices/timesheet` и только потом обновлять APK, сохраняя работу старого APK.
