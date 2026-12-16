# План полного аудита табелей: backend + админка 6.7 + касса (APK Эвотор)

Дата: 2026-12-16  
Статус: план аудита; production-код на время аудита не меняется.

## 1. Цель

Провести всеобъемлющий аудит табеля по всей вертикали:

1. Backend 6.7:
   - план, шаблоны недели, факт Эвотора, ручные факты, overrides, approval замен;
   - периоды 1-15 / 16-конец / месяц, проводки, reopen;
   - ставки, удержания, payroll, экспорт;
   - синхронизация сотрудников/точек, история Эвотора;
   - права, аудит, блокировки, конкурентность.
2. Админка 6.7 (`frontend-admin`):
   - календарь, таблица, панель дня, редактор смены;
   - шаблон недели, второй сотрудник/пиковые часы, ручной факт;
   - план/факт/цвета/имена/часы/дубли/утверждения;
   - очистка, закрытие, проводки, reopen, настройки, зарплата;
   - UX, мобильная версия, доступность, ошибки/пустые состояния.
3. Касса Эвотор (`evotor-app`, APK):
   - экран «Табель» в `ShiftApi` / `MainActivity`;
   - `GET /api/devices/timesheet` (from/to и month, старые APK);
   - привязка кассы к сотруднику, публикация, read-only;
   - отображение плана, факта, замен, предупреждений, длинных имён, часов;
   - работа без сети/ошибка API/пустой месяц/неопубликованный месяц;
   - совместимость старого APK после изменений backend.

Аудит должен найти не только явные баги, но и:
- расхождения между админкой и кассой;
- ошибки бизнес-логики в план/факт/зарплате;
- нарушения блокировок закрытых периодов;
- несоответствия API-контрактам и документации;
- места, где UI/APK вводит пользователя в заблуждение;
- риски потери/дублирования данных и часов.

## 2. Границы аудита

### 2.1. Backend
- `backend/src/modules/staff/timesheet.ts`
- `backend/src/modules/staff/timesheetAdminRoutes.ts`
- `backend/src/modules/staff/deviceRoutes.ts`
- `backend/src/modules/staff/timesheetPeriods.ts`
- `backend/src/modules/staff/timesheetLocks.ts`
- `backend/src/modules/staff/timesheetExport.ts`
- `backend/src/modules/staff/payroll.ts`
- `backend/src/modules/staff/timesheetDeductions.ts`
- `backend/src/modules/staff/payRateChanges.ts`
- `backend/src/modules/staff/timesheetHistory.ts`
- `backend/src/integrations/evotor/directorySync.ts`
- `backend/src/modules/admin/routes.ts` (permissions/roles)
- миграции `112-123`, схема `staff_schedule_days`, `timesheet_actual_overrides`, `timesheet_periods`, postings, approvals, jobs.

### 2.2. Админка
- `frontend-admin/src/pages/Timesheet.tsx`
- `frontend-admin/src/pages/Payroll.tsx`
- `frontend-admin/src/pages/TimesheetSettings.tsx`
- `frontend-admin/src/timesheet/TimesheetCalendar.tsx`
- `frontend-admin/src/timesheet/TimesheetGrid.tsx`
- `frontend-admin/src/timesheet/DayPanel.tsx`
- `frontend-admin/src/timesheet/ShiftDrawer.tsx`
- `frontend-admin/src/timesheet/PeriodPanel.tsx`
- `frontend-admin/src/timesheet/PeriodCloseDialog.tsx`
- `frontend-admin/src/timesheet/ReopenDialog.tsx`
- `frontend-admin/src/timesheet/TemplateEditor.tsx`
- `frontend-admin/src/timesheet/MoreMenu.tsx`
- `frontend-admin/src/timesheet/ConfirmDialog.tsx`
- `frontend-admin/src/timesheet/ClearPlanDialog.tsx`
- `frontend-admin/src/timesheet/HistoryRefreshDialog.tsx`
- `frontend-admin/src/timesheet/PeriodHistory.tsx`
- `frontend-admin/src/timesheet/dayEntries.ts`
- `frontend-admin/src/timesheet/timesheet.css`

### 2.3. APK
- `/Users/dmitrijsuvalov/Documents/evotor-app/app/src/main/java/ru/sixthcup/evotor/net/ShiftApi.kt`
- `.../ui/MainActivity.kt` (секция `renderShiftTimesheet`, `loadTimesheet`, `dayText`, `dayLong`, `ShiftApi.timesheetPage`)
- `.../net/DeviceHeaders.kt`
- APK Gradle/manifest/релизная сборка (проверить, что изменения не ломают старую версию).

## 3. Эталонные документы и контракты

Проверять соответствие:
- `BACKEND-API.md`
- `docs/DEVICE-CATALOG-API.md`
- `docs/PRODUCT-CONFIGURATION-SCHEMES.md`
- `docs/PLAN-CALENDAR-CELL-READABILITY-COLORS-HOURS-2026-12-15.md`
- `docs/PLAN-RESEARCH-CALENDAR-PLAN-FACT-COLORS-APPROVAL-2026-12-15.md`
- `docs/PLAN-MULTI-EMPLOYEE-DAY-SHIFTS-2026-12-16.md`
- фактическим поведением API/UI/APK.

## 4. Аудит по слоям

### 4.1. Модель данных
Проверить инварианты SQL:
- `staff_schedule_days`:
  - `UNIQUE(staff_id, day)`;
  - store attribution, поля start/end/status/source/template;
  - нет ли «висячих» строк без сотрудника/точки;
  - корректность при нескольких сотрудниках в день;
  - одинаковые сотрудники в разных точках.
- `timesheet_actual_overrides`:
  - какие source_kind активны: `cash_shift`, `sales_docs`, `manual`, `hours`, `manual_fact`;
  - несколько active overrides на один день/сотрудника;
  - ручные факты разных сотрудников в один день;
  - replacement approvals;
  - reason_code/reason_detail;
  - revert/история.
- `timesheet_periods`:
  - half_1 / half_2 / month;
  - статусы draft/closed/posted/reopened;
  - snapshots, revision, current_snapshot_id;
  - paid days (`payroll_paid_days`);
  - невозможность двойной выплаты.
- `timesheet_replacement_approvals`:
  - уникальность, approved/pending;
  - как влияет на payroll/закрытие.
- `timesheet_history_jobs`:
  - окна 90 дней, повторный запуск, ошибки, зависшие running.
- `evotor_employees` / `staff_members` / `staff_store_links`:
  - дубли сотрудников, first_name/last_name, evotor_user_id, межточечные ссылки.

### 4.2. Бизнес-логика plan/fact
Проверить сценарии:
1. План = Владислав, кассовый факт = Владислав (тот же UUID) -> одна карточка, одно имя, зарплата Владиславу.
2. План = Владислав, факт под другим UUID/логином, имя совпадает -> одно имя/корректная маркировка, без дубля.
3. План = Владислав, факт = Иван -> две строки (синий план, зелёный факт), статус pending, утверждение, зарплата Ивану после утверждения.
4. План = Владислав, факт под другим логином, утверждено как Владислав -> одно имя, причина, зарплата Владиславу.
5. План без факта -> синяя карточка «факта нет», не считается фактом.
6. Факт без плана -> зелёная карточка «вне графика», зарплата фактическому.
7. Неизвестный сотрудник -> отображается/маркируется, не теряется, не ломает payroll.
8. Несколько кассовых сессий в день.
9. Открыл один — закрыл другой: обе записи/маркировка.
10. Касса + ручной факт другого сотрудника в один день.
11. Два-три ручных факта в один день; удаление одного не трогает другого.
12. Замена B -> C -> снова B: старые overrides не остаются active.
13. Ручной факт с тем же сотрудником: замена, а не дубль.
14. Отмена/возврат как в Эвоторе: отменяет только выбранное, не все.
15. План/факт после смены имени сотрудника в Эвоторе (открытый месяц обновляет, закрытый сохраняет snapshot).
16. Второй сотрудник в день (09-18 и 12-16), пиковые часы, день 13 ч.
17. Удаление/очистка плана: не удаляет кассовый факт, ручной факт, overrides и проводки.
18. Удаление в closed/posted: без причины 400/423; с причиной — что происходит со snapshot/экспортом/зарплатой.
19. Повторное добавление того же сотрудника в день -> 409, существующая смена не перезаписана.
20. Один сотрудник в двух точках / разные store.

### 4.3. Периоды и зарплата
- Закрытие 1-15, 16-конец, месяца.
- Проведение half_1/half_2/month_summary; `payment_amount_kop=0` для итога; запрет двойной выплаты дней.
- Reopen половины/месяца, reversal postings, инвалидация month summary.
- Пересчёт при изменении ставки (from_date, from_period_start, open period), ретро-ставки, закрытые периоды.
- Удержания: штрафы, основание, лимит 20%, gross/deductions/net, строгий режим, XLSX/CSV/JSON/Т-13.
- Проверка, что ручные факты, замены и кассовые факты не дублируются в payroll.
- Проверка payroll-строк по сотрудникам и подразделениям; отрицательные/нулевые часы; ставка не задана.
- Экспорт snapshot vs live: нет расхождений.
- Права: owner/manager/accountant/viewer; кто может rates/deductions/close/post/reopen.

### 4.4. Админка: функциональный аудит
- Календарь:
  - полнота имён (без обрезки/…), читаемость, часы;
  - показ всех сотрудников дня, day total, mobile agenda;
  - цвета plan/fact/replacement/other/unknown, легенда, контраст;
  - дубли имён/карточек, повторное отображение plan+fact;
  - `+`, клик по дню, `+ Ещё`, панель дня;
  - drag-and-drop, locked дни.
- Панель дня:
  - список сотрудников, сводка N чел./часы;
  - добавить второго/третьего, режимы whole/peak/custom;
  - employee select excludes scheduled, 409 message;
  - ручной факт, удаление факта отдельно;
  - изменить день для всех, очистить план дня;
  - закрытые дни/причины.
- ShiftDrawer:
  - план/факт/ручной/касса;
  - замена, утверждение, другой логин, возврат;
  - удалить смену, advanced details.
- Таблица:
  - ячейки, plan/fact, часы, colors, undo/redo, paste/fill, locked range, Delete.
- Шаблон недели:
  - default template, working days, default hours, auto apply, apply month, status applied/not applied, manual exceptions.
- Очистка месяца/история:
  - "Очистить месяц" только не posted;
  - очистка плана/overrides;
  - загрузка истории Эвотора, progress, errors, job conflict;
  - no token -> 503 без удаления плана.
- Периоды:
  - PeriodPanel statuses, close/post preview, reopen, export, права;
  - кнопка "Закрыть месяц без изменений";
  - отсутствие старых/дублирующих кнопок.
- Ошибки/пустые состояния:
  - нет сотрудников, нет точек, нет токена, сеть;
  - долгие запросы;
  - toast/error message понятны, без технического текста.
- UX-метрики:
  - число действий на ключевые сценарии;
  - дубли кнопок/терминов;
  - mobile responsive.

### 4.5. Аудит APK Эвотор
Проверить:
- `ShiftApi.timesheetPage`:
  - запрос `from/to`;
  - парсинг `days`, `staffLinked`, `employeeName`, `published`, `readOnly`, `actualNames`, `actualMinutes`, `match`, `warnings`, `status`, `from/to/note`.
  - старый/новый формат ответа backend.
- Backend `/api/devices/timesheet`:
  - `staffForDevice` по `X-Evotor-User-Id` / device;
  - если касса не привязана -> `staffLinked:false`, не падать;
  - `from/to` фильтрация и `month` fallback;
  - `buildTimesheet` для одного staff; что происходит при втором сотруднике/замене/ручном факте/approval;
  - `published` статус; неопубликованный месяц;
  - `scheduleStatus`, факт, предупреждения.
- UI APK:
  - навигация месяцев, календарь 7 колонок, выбранный день;
  - `dayText` сокращения (`зам`, `вых`, `нет`) и читаемость;
  - `dayLong`: план, факт, часы, имя/имена, замены, warnings, note;
  - длинные имена, несколько фактических строк, две смены/второй сотрудник;
  - read-only сообщения, отсутствие прав на изменение;
  - offline/ошибка/загрузка/повтор;
  - совместимость с APK 4.9.8 / текущей версией;
  - не показывать лишние технические поля.
- Проверить, нужно ли APK:
  - показывать статус утверждения замены;
  - показывать часы/цвета plan/fact как в админке;
  - показывать второго сотрудника в день (если это табель сотрудника, не общий);
  - обновить `dayLong` под новые поля/часы/ручные факты.
- Сборка/тесты APK (`./gradlew testDebugUnitTest` при наличии), проверка версии/контракта.

### 4.6. API / контракт / безопасность
- Все admin endpoints: валидация zod, коды 400/403/409/423/503, единый формат ошибок.
- Все device endpoints:
  - прокси/токены, headers `X-Evotor-Store-Uuid`, `X-Device-Token`, `X-Evotor-User-Id`;
  - rate limit;
  - отсутствие утечки внутренних ID/данных других точек;
  - read-only (`timesheet/wishes` 410).
- Идемпотентность повторных запросов.
- Аудит: все mutations пишут `timesheet_audit_log` с actor/reason/before/after.
- Транзакции: при ошибке не остаётся полусостояния.
- Производительность:
  - GET /timesheet при 20 сотрудниках × 31 день;
  - календарь/панель/таблица;
  - `buildTimesheet` многократные вызовы в APK/админке;
  - большие месяцы/много store/история.

## 5. Методика

### Этап 0. Baseline и карта
- Зафиксировать текущие версии: `sixth-cup` commit, APK versionCode/versionName.
- Составить матрицу API/UI/APK.
- Запустить текущие тесты backend/frontend/APK, зафиксировать baseline.

### Этап 1. Статический аудит кода
- Пройти чек-лист по каждому файлу из раздела 2.
- Искать:
  - места, где UI и backend по-разному трактуют plan/fact/override/approval;
  - дублирующиеся условия, stale state, отсутствие перезагрузки;
  - необработанные ошибки, `window.confirm/prompt`, `any`, SQL без store_uuid.
- Каждую находку фиксировать с файлом/строкой/функцией.

### Этап 2. Воспроизведение на тестовой БД
Создать изолированную БД/точку с сотрудниками:
- Владислав (Evotor UUID);
- Иван;
- дубль имени;
- неизвестный UUID;
- вторая точка.
Прогнать сценарии из 4.2–4.4 через API и собрать:
- SQL-строки до/после;
- ответы `/timesheet`, `/timesheet/day`, `/devices/timesheet`;
- payroll;
- audit log;
- snapshot/export.

### Этап 3. Browser/UI-аудит
- Открыть админку в Chromium.
- Проверить 1440/1280/1024/375, desktop/mobile.
- Пройти сценарии:
  - шаблон, второй сотрудник/пик, ручной факт, замена/утверждение/другой логин;
  - удаление/очистка/закрытие/проведение/reopen;
  - загрузка истории;
  - длинные имена, 8 сотрудников в день, цвета/легенда.
- Скриншоты + DOM-проверки (нет обрезки/переполнения, все карточки).
- Замерить действия/клики на ключевые задачи.

### Этап 4. APK/device аудит
- Проверить `GET /api/devices/timesheet` curl/тестами для from/to и month, linked/unlinked, published/unpublished.
- Проверить фактический ответ и парсинг в `ShiftApi`.
- Если есть эмулятор/терминал - пройти экран «Табель»; если нет - статический аудит UI + unit/logic tests + симуляция JSON.
- Проверить совместимость старого APK: не удалять существующие поля, только добавлять; новые поля не должны ломать парсинг.

### Этап 5. Свод и приоритизация
- Каждой ошибке: P0 (данные/зарплата/безопасность/блокировка), P1 (бизнес-логика/видимый баг), P2 (UX/косметика).
- Для каждой: шаги воспроизведения, ожидаемое/фактическое, причина, файл/строка, тест-регрессия, план исправления.
- Проверить, какие находки требуют миграции БД/изменения API/новой версии APK.

## 6. Матрица сценариев (обязательные)

| # | Сценарий | Ожидание |
|---|---|---|
| 1 | План Владислав + касса Владислав | одно имя, часы, зарплата Владиславу |
| 2 | План Владислав + факт Иван | два имени, pending, утверждение, зарплата Ивану |
| 3 | После утверждения замены | статус approved, две строки/чёткая маркировка, зарплата Ивану |
| 4 | Факт под другим логином -> Владислав | одно имя, badge, зарплата Владиславу |
| 5 | План без факта | синий план, «факта нет» |
| 6 | Факт без плана | зелёный факт, «вне графика» |
| 7 | Касса + ручной факт второго | два факта, зарплата обоим |
| 8 | Два ручных факта | оба в effective, удаление одного не трогает другого |
| 9 | Второй сотрудник 12-16 в день | два плана, 13 ч, календарь/панель |
| 10 | Повторный тот же сотрудник | 409, старая смена не перезаписана |
| 11 | Удаление плана при факте | план удалён, факт/override/касса сохранены |
| 12 | Удаление в closed/posted | без причины отказ, с причиной аудит; snapshot согласован |
| 13 | Ручная очистка месяца | план/override очищены, история Эвотора перезагружена |
| 14 | Закрытие 1-15, 16-конец, месяца | корректные статусы/snapshot/проводки |
| 15 | Повторная выплата | запрещена/409, дни не оплачены дважды |
| 16 | Reopen половины | posting reversal/инвалидация месяца понятна |
| 17 | Ставка/удержания | gross/deductions/net корректны, закрытые периоды блокируют |
| 18 | Переименование сотрудника | открытый месяц обновлён, closed snapshot сохраняет ФИО |
| 19 | APK from/to и month | оба запроса отдают корректные дни |
| 20 | APK staffLinked=false / unpublished | понятные сообщения, нет падения |
| 21 | APK offline/500 | экран ошибки + повтор, не пустой календарь без объяснения |
| 22 | 8 сотрудников в день / длинные имена | все видны, имена не обрезаны, часы видны |
| 23 | 375px mobile | календарь/agenda читаем, нет горизонтального обрезания |
| 24 | Нет токена Эвотора | очистка месяца не удаляет план; ошибка понятна |
| 25 | Закрытые периоды + удаление/ставка | 423/409 и аудит, нет обхода |

## 7. Deliverables

1. `docs/AUDIT-TIMESHEET-ADMIN-2026-12-16.md`
   - все находки по backend/админке;
   - severity, файлы/строки, воспроизведение, ожидание/факт, причина;
   - таблица инвариантов БД/API;
   - результаты 25 сценариев.
2. `docs/AUDIT-TIMESHEET-APK-2026-12-16.md`
   - аудит `ShiftApi`/`MainActivity`/device endpoint;
   - совместимость старого APK;
   - расхождения с админкой;
   - что нужно менять в APK и в `/api/devices/timesheet`.
3. `docs/PLAN-FIX-TIMESHEET-AUDIT-2026-12-16.md`
   - исправления P0/P1/P2;
   - миграции/API/UI/APK-изменения;
   - тесты-регрессии и порядок выкладки.
4. `docs/MATRIX-TIMESHEET-AUDIT-2026-12-16.md`
   - таблица всех сценариев с фактическим статусом ✅/❌ и ссылками на доказательства.

## 8. Критерии полноты аудита

- Проверены все пункты разделов 2–4, включая APK.
- Каждый пользовательский симптом воспроизведён или опровергнут с доказательством.
- Ни одна находка не осталась без severity/файла/теста-репродукции.
- Проверены блокировки, зарплата, snapshot, аудит, права, multi-store.
- Проверен контракт `/api/devices/timesheet` для старого и текущего APK.
- Проверены desktop/mobile UI и визуальная читаемость.
- Тесты/сборка запущены; указаны команды и результаты.
- Отчёт содержит понятный план исправлений, а не только список ошибок.
