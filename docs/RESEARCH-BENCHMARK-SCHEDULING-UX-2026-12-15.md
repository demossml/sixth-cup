# Исследование: табели и планирование смен у Apple, крупных IT-компаний и открытые стандарты

Дата: 2026-12-15
Статус: desk research по публичным источникам; production-код не менялся.
Связанный план: `PLAN-RESEARCH-BENCHMARK-TIMESHEET-UX-2026-12-15.md`.

## 1. Главный вывод

Ни у Apple, ни у крупных HRTech-вендоров нет публичной «эталонной кнопки табеля», которую можно один в один скопировать в 6.7. Общий паттерн сильных продуктов другой:

1. **Календарь — основной экран**, сетка/таблица — вторичный режим для массовых операций.
2. **Шаблон/повторение — отдельная сущность**, а не массовое назначение сотрудников на каждый день.
3. **Смена создаётся в 1-3 действия**: выбрать день/сотрудника → выбрать шаблон смены или оставить дефолт → сохранить.
4. **Редактирование inline**: клик по смене → изменение времени/сотрудника/статуса без длинной цепочки модалок.
5. **Массовые операции и копирование** недели/дня/сотрудника вынесены в контекстные действия.
6. **Факт и план разделены** и имеют понятные человеческие названия.
7. **Опасные операции** (закрытие периода, reopen, удаление в закрытом периоде) требуют причины/подтверждения, а обычные обратимые действия — undo.
8. **Открытые форматы** используются для обмена календарём: iCalendar/CalDAV, Google Calendar API, Microsoft Graph Shifts. Для зарплаты/табеля нужен собственный канонический слой, потому что календарные стандарты не покрывают факт, override, период и payroll.

## 2. Apple: что публично есть и чего нет

### 2.1. Публичные факты
- Внутренняя система планирования смен Apple Retail не является публичным продуктом и её устройство не документировано. В отчёте нельзя выдавать предположения о ней за факты.
- Публично доступны:
  - **Apple Calendar / EventKit** — события, повторяющиеся события, recurrence rules, календари; Apple Developer Documentation: https://developer.apple.com/documentation/eventkit и https://developer.apple.com/documentation/eventkit/creating-a-recurring-event
  - **iCalendar (RFC 5545)** и **CalDAV (RFC 4791)** — открытые стандарты календарных событий, повторений, исключений и синхронизации: https://datatracker.ietf.org/doc/html/rfc5545 , https://datatracker.ietf.org/doc/html/rfc4791
  - **Apple Business** (ранее Apple Business Manager / Apple Business Essentials) — платформа для управления устройствами, корпоративной почтой и календарями; публичное описание: https://business.apple.com/ , https://www.apple.com/newsroom/2026/03/introducing-apple-business/ , https://support.apple.com/guide/apple-business-essentials/welcome/web
  - В публичном описании Apple Business нет табеля учёта рабочего времени или планирования смен как продукта. Это нужно трактовать как отсутствие публичной функции, а не как утверждение о внутреннем ПО Apple.

### 2.2. Что из Apple полезно как эталон
- **Календарный UX**:
  - день/неделя/месяц как основные представления;
  - создание события прямо в календаре;
  - drag-and-drop переноса, resize длительности;
  - повторяющиеся события (`RRULE`) и отдельные исключения (`EXDATE`/`RECURRENCE-ID`);
  - быстрый ввод и минимальное число полей;
  - понятные undo/подтверждения;
  - часовые пояса и all-day события.
- **Открытая модель события**: `VEVENT` с `DTSTART/DTEND`, `SUMMARY`, `RRULE`, `EXDATE`, `RECURRENCE-ID`, `TZID`, `UID`.
- Для 6.7 это хороший ориентир для **календарного взаимодействия и экспорта графика**, но не для payroll/факта/override.

## 3. Крупные IT/HRTech: что показывают публичные материалы

### 3.1. Workday
Публичные материалы позиционируют Workday как единую систему:
- Time & Attendance + Scheduling + HCM + Absence: https://www.workday.com/en-us/products/workforce-management/time.html , https://www.workday.com/en-us/products/workforce-management/scheduling.html
- В Workday Mobile описаны задачи: доступ к календарям рабочих графиков, утверждение времени, мониторинг daily time exceptions (late check-in и т.п.): https://doc.workday.com/admin-guide/en-us/manage-workday/tenant-configuration/mobile-setup/tasks-in-workday-mobile/reference--time-tracking-and-scheduling-tasks-on-m.html
- Публичные материалы по absence/time tracking/scheduling/labor optimization: https://community-content.workday.com/en-us/public/products/workforce-management/the-next-level-absence-time-tracking-scheduling-and-labor-optimization.html

**Вывод для 6.7:** план, факт, отсутствия и исключения должны быть связаны в одной модели, а не жить в разных экранах; мобильный просмотр графика и утверждение времени — базовые сценарии.

### 3.2. UKG / Kronos
Публичные материалы UKG:
- Time & Attendance: геозоны, интеграция с scheduling и leave, контроль времени: https://www.ukg.com/products/features/time-and-attendance
- Employee Scheduling: автоматическое планирование, real-time shift updates: https://www.ukg.com/products/features/scheduling
- Обзор ключевых функций workforce management: accurate time and attendance, demand-driven scheduling, absence/leave, labor analytics и др.: https://www.ukg.com/blog/workforce-management/what-are-most-important-features-workforce-management-software

**Вывод для 6.7:** исключения (не вышел, опоздал, работал вне графика) должны быть первоклассными объектами, а не только красными бейджами. Автопланирование полезно, но для небольшой кофейни важнее быстрый ручной ввод с дефолтами.

### 3.3. Microsoft Teams Shifts / Microsoft Graph
Публичная модель Microsoft Graph:
- `schedule` — коллекция `schedulingGroup`, `shift`, `timeOff`, `openShift`, `shift` и др.: https://learn.microsoft.com/en-us/graph/api/resources/schedule?view=graph-rest-1.0
- `create shift`: смена от 1 минуты до 24 часов: https://learn.microsoft.com/en-us/graph/api/schedule-post-shifts?view=graph-rest-1.0
- `schedule: share` — публикация коллекций shift/openShift/timeOff: https://learn.microsoft.com/en-us/graph/api/schedule-share?view=graph-rest-1.0
- `changeTrackedEntity: stageForDeletion` для shift/openShift/timeOff: https://learn.microsoft.com/en-us/graph/api/changetrackedentity-stagefordeletion?view=graph-rest-1.0

**Что взять:** явные сущности `shift`, `openShift`, `timeOff`, `schedulingGroup`; разделение назначенной и открытой смены; удаление как отслеживаемое изменение. Для 6.7 полезно разделить:
- назначенная смена (план);
- открытая смена (если появится);
- отсутствие (отпуск/больничный);
- факт (из Эвотора/ручной override).

### 3.4. Google Calendar API
- Recurring events guide: https://developers.google.com/workspace/calendar/api/guides/recurringevents
- Events resource: https://developers.google.com/workspace/calendar/api/v3/reference/events
- Create events: https://developers.google.com/workspace/calendar/api/guides/create-events
- Calendars and events: https://developers.google.com/workspace/calendar/api/concepts/events-calendars

**Что взять:** модель recurring event + отдельные instance-изменения; экспорт календаря/интеграция; не смешивать факт и payroll в календарных событиях.

### 3.5. Отраслевые сервисы для почасовиков/кафе

| Продукт | Публично описанные паттерны | Источник |
|---|---|---|
| Deputy | создание смен из списка команды, копирование смен на другую дату/участок, micro-scheduled shifts и timesheets, schedule templates | https://help.deputy.com/hc/en-au/articles/4688731978639-Creating-shifts-on-your-schedule ; https://help.deputy.com/hc/en-au/articles/4688828103439-Copy-shifts-to-another-date-or-area-on-the-schedule ; https://www.deputy.com/blog/deputys-new-schedule-templates-will-save-you-a-ton-of-time |
| When I Work | shift templates, копирование смен/расписаний, scheduling shortcuts, добавление смены из браузера | https://help.wheniwork.com/articles/how-shift-templates-work/ ; https://help.wheniwork.com/articles/copying-shifts-and-schedules-computer/ ; https://help.wheniwork.com/articles/saving-time-with-scheduling-shortcuts/ ; https://help.wheniwork.com/articles/scheduling-a-shift/ |
| Homebase | шаблон недельного расписания, копирование расписания на будущую неделю, repeat schedule | https://support.joinhomebase.com/s/article/How-to-Create-Templates-Copy-Schedules ; https://support.joinhomebase.com/s/article/Scheduling-FAQ ; https://www.joinhomebase.com/employee-scheduling |
| 7shifts | scheduling templates с предопределёнными сменами/ролями/квалификациями, auto-scheduling, reassign/delete shift, clear/revert shifts | https://kb.7shifts.com/hc/en-us/articles/4417514429459-How-to-create-and-use-scheduling-templates ; https://kb.7shifts.com/hc/en-us/sections/360003863914-Scheduling |
| Toast Payroll | effective date изменения ставки, retroactive pay calculator, history изменений (для payroll-части) | https://support.toasttab.com/en/article/Toast-Payroll-Pay-Changes |
| Gusto | effective date + reason изменения ставки; ограничения backdate после payroll | https://support.gusto.com/article/106622082100000/Hourly-employee-pay-rates-and-custom-earning-types |
| 1С:ЗУП | графики работы, табель учёта рабочего времени, отклонения, закрытие периода; публичные материалы ИТС | https://its.1c.ru/db/staff1c/content/33767/zup30 ; https://its.1c.ru/db/staff1c/content/34452/zup30 |

### 3.6. Общие UX-паттерны у сильных продуктов
1. **Copy/duplicate**: копировать прошлую неделю/день/сотрудника в 1-2 клика.
2. **Templates**: шаблон смены или шаблон недели, но не автозаполнение всех сотрудников.
3. **Drag & drop**: перенос смены, изменение времени.
4. **Inline edit**: быстрое изменение времени/роли/заметки.
5. **Publish/reassign/clear**: явные действия для публикации, замены и очистки.
6. **Undo/revert**: для обратимых действий; причины — для закрытых периодов/замен.
7. **Mobile**: календарь/список смен на телефоне, утверждение времени и исключений.

## 4. Открытые данные и API: что реально применимо

| Стандарт/API | Сильные стороны | Ограничения | Роль для 6.7 |
|---|---|---|---|
| iCalendar RFC 5545 | `VEVENT`, `RRULE`, `EXDATE`, `RECURRENCE-ID`, `TZID`, `UID`; открытый формат | не хранит факт, override, payroll, закрытие периода | экспорт/импорт календаря графика; ориентир для шаблона недели и исключений |
| CalDAV RFC 4791 | синхронизация календарей, Apple Calendar/EventKit | не табель и не payroll | будущая синхронизация с календарём |
| Apple EventKit | нативная интеграция календаря Apple, recurring events | только Apple-экосистема; нет payroll-семантики | ориентир UX; не серверный стандарт для 6.7 |
| Google Calendar API | events, recurring, instances, sync | события ≠ смены/факт/зарплата | импорт/экспорт/интеграция на будущее |
| Microsoft Graph Shifts | `schedule`, `shift`, `openShift`, `timeOff`, `schedulingGroup`; API-модель смен | закрытая платформа, авторизация Microsoft 365 | эталон модели «смена/отсутствие/открытая смена»; прямая интеграция не нужна в MVP |
| Workday/UKG/ADP API | workforce/time/payroll модели | корпоративные, закрытые, сложные | ориентир для разделения plan/fact/absence/period/audit |
| 1С:ЗУП | российские графики, табель, отклонения, закрытие месяца | закрытая экосистема | ориентир для экспорта/бухгалтерского контура |

**Рекомендация:** не пытаться строить табель 6.7 на календарном API как на источнике истины. Каноническая модель должна быть внутренней:
- шаблон недели/рабочий день;
- план смены (сотрудник, день, статус, часы, заметка);
- факт (сырой Эвотор + effective override);
- отсутствия/исключения;
- период (half/month, lock, snapshot, posting);
- аудит.
Открытые форматы (ICS/CSV/XLSX/JSON) — экспорт/импорт и будущая интеграция, а не замена модели.

## 5. Что это значит для 6.7

1. Текущий табель перегружен действиями и техническими сущностями: пользователь должен помнить, где «Очистить план», где «Очистить месяц», где «Вернуть как в Эвоторе», где «Факт и корректировка», чем отличается «Провести выплату» от «Провести итог».
2. Нужно перейти к **календарю как основному экрану** с контекстными действиями по клику на день/смену.
3. Шаблон недели должен быть **шаблоном рабочего дня/недели**, а сотрудник назначается вручную на день; это уже совпадает с требованием пользователя.
4. Нужны явные, но простые действия:
   - «Добавить смену» — выбрать сотрудника на день, часы из шаблона;
   - «Изменить/удалить» — внутри карточки смены;
   - «Очистить месяц» — один сценарий с авто-перезагрузкой Эвотора;
   - «Заменить факт» — имя фактического работника + причина только при замене.
5. Вторичные функции (экспорт, история, публикация, настройки, массовая таблица) должны быть доступны, но не занимать первый уровень.

## 6. Ограничения исследования
- Внутренний табель Apple не проверялся по закрытым источникам и не может быть подтверждён публично.
- Некоторые функции конкурентов доступны только в платных тарифах/демо; в отчёте фиксируются только публичные описания.
- Конкурентные продукты не проверялись на реальных данных 6.7; это desk research, а не полевое UX-тестирование.
