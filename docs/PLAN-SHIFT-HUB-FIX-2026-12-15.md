# План: исправление экрана «Смена» в кассе и backend

Дата: 2026-12-15
Статус: план реализации, код ещё не менялся.

## 1. Цель и жёсткие ограничения

Экран **«Смена» в APK** должен полностью работать по всем плиткам:
- Смена: открыть / статус / закрыть;
- Операции: внесение, изъятие, инкассация, X-отчёт, наличные в кассе;
- Моя статистика;
- Команда;
- Табель - read-only;
- Перерывы - рекомендация и фактический учёт;
- закрытие смены.

Ограничения, заданные владельцем:
1. **Закрытие смены и Z-отчёт делаются только через Эвотор SDK** (`PrintZReportCommand`). Backend и APK не создают собственную фискализацию.
2. **Внесение и изъятие наличных делаются только через Эвотор SDK** (`PrintCashIncomeDocumentCommand` / `PrintCashOutcomeDocumentCommand`). Backend только принимает запись журнала операций после успешной команды.
3. **Инкассация** - это изъятие наличных через Эвотор SDK с отдельным комментарием/типом операции; отдельной фискальной команды не выдумываем.
4. В кассе табель **только отображается**, любые правки табеля - только в админке.
5. Касса идентифицируется через Evotor Cloud (`Authorization`, `X-Evotor-Store-Uuid`, `X-Evotor-Device-UUID`, `X-Evotor-User-Id`); локальная регистрация кассы не нужна.
6. Все суммы и время отображаются по точке продаж и её часовому поясу.

## 2. Что сейчас не так (подтверждено кодом)

| Плитка | Текущее состояние | Проблема |
|---|---|---|
| Смена / открытие / Z-отчёт | `EvotorShift.load/openShift/closeShiftZ`; permissions `PRINT_SESSION_OPENING_REPORT`, `PRINT_Z_REPORT` есть | Физически на терминале не проверялось; закрытие не проверяет, открыта ли смена; опечатка в тексте |
| Внесение / изъятие | `PrintCashIncomeDocumentCommand` / `PrintCashOutcomeDocumentCommand` | В `AndroidManifest.xml` нет разрешения на кассовые документы; в `grants.xml` только `CASH_OPERATIONS_SELL/PAYBACK`. `EVOTOR-FEASIBILITY.md` уже помечает это как непроверенное |
| Инкассация, X-отчёт | только toast «выполняется на штатном экране Эвотора» | заглушки, команды не вызываются |
| Наличные в кассе | static текст «см. Эвтор» | нет реального остатка/расчёта |
| Моя статистика | backend `/shift/summary` берёт `new Date().setHours(0,0,0,0)` сервера | считает не текущую смену, а день по часам сервера; `status:'open'` захардкожен; cash/card/drinks/food всегда null |
| Моя статистика: local fallback | `OrderQueueStore.tally` | fallback включается только при `receipts == null`/ошибке, а backend всегда отдаёт число; после перезапуска/смены нужно проверить и гарантировать восстановление local tally |
| Команда | `/shift/team` теперь через `buildTimesheet` за сегодня | `on_shift` = были фактические минуты сегодня, а не «сейчас открытая смена»; нет принудительного refresh; fallback показывает всех `off` |
| Табель | read-only, `/timesheet` + факт | `staffLinked` не разбирается APK, при непривязанной кассе просто пусто |
| Перерывы | UI вызывает `/breaks/recommendation` | `rec_start/rec_end/rec_hint` нигде не заполняются; APK не вызывает start/end; экран всегда «Рекомендаций пока нет» |
| Пожелания | старый `wishes` view остался в коде | кнопка убрана, запись 410; dead code |
| Закрытие смены | `PrintZReportCommand` | только через Эвотор - оставляем; нужны проверки/подтверждение/лог |
| `renderShiftStub` | старые заглушки «следующие блоки» | не должны оставаться в рабочем UI |

## 3. Backend: модели и API

### 3.1. Миграция 113

Добавить:
```sql
-- журнал операций кассы, которые уже проведены через Эвотор SDK
CREATE TABLE IF NOT EXISTS shift_ops_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_uuid TEXT NOT NULL,
  device_uuid TEXT,
  staff_id INTEGER,
  session_number TEXT,
  type TEXT NOT NULL, -- in | out | collection
  sum_kopecks INTEGER NOT NULL,
  comment TEXT,
  evotor_ok INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_shift_ops_store_time
  ON shift_ops_log(store_uuid, created_at);

-- уточнение перерывов: рекомендация и факт по конкретной смене
ALTER TABLE staff_breaks ADD COLUMN session_number TEXT;
ALTER TABLE staff_breaks ADD COLUMN rec_generated_at INTEGER;
ALTER TABLE staff_breaks ADD COLUMN actual_start_at INTEGER;
ALTER TABLE staff_breaks ADD COLUMN actual_end_at INTEGER;
CREATE INDEX IF NOT EXISTS idx_staff_breaks_staff_day
  ON staff_breaks(staff_id, day);
```
Если `sales_lines` не содержит `session_id` для выборки по смене, использовать связку `sales_receipts.session_id`/`doc_id` или `cash_operations.session_id`; при необходимости добавить `session_id` в `sales_lines` отдельной миграцией. Не дублировать финансовые данные.

### 3.2. `GET /api/devices/shift/summary`

Новый контракт (сохранить старые поля-алиасы `receipts`, `revenueRub`, `avgReceiptRub` для совместимости):
```json
{
  "ok": true,
  "source": "evotor_session",
  "sessionFound": true,
  "shift": {
    "status": "open",
    "sessionId": "...",
    "sessionNumber": "123",
    "openedAt": 1734260000,
    "closedAt": null,
    "deviceUuid": "...",
    "openedByName": "..."
  },
  "receipts": 84,
  "revenueRub": 36680,
  "avgReceiptRub": 437,
  "cashKopecks": 120000,
  "cardKopecks": 2450000,
  "cashBalanceKopecks": 1450000,
  "drinksSharePct": 78,
  "foodSharePct": 12,
  "hourly": [{"hour": 8, "revenueRub": 1200}],
  "top": [{"name": "Капучино", "qty": 18}],
  "generatedAt": 1734265555
}
```
Правила:
- APK передаёт `?sessionNumber=<shiftInfo.number>` (номер из `SystemStateApi.getLastSessionNumber`).
- Backend ищет текущую открытую смену в `cash_shifts` по `(store_uuid, device_uuid?, session_number)`; приоритет - `closed_at IS NULL`/`status='OPEN'`, затем последняя по `opened_at`.
- Если смена не найдена: `sessionFound:false`, `shift.status='unknown'|'closed'`, нулевые/пустые поля, **не** подменять данными с полуночи. APK тогда показывает локальный tally с подписью источника.
- Если смена найдена: продажи/операции фильтруются по `session_id` или `opened_at >= shift.openedAt` (и `closed_at` для закрытой); часы считаются в TZ точки.
- `cashKopecks/cardKopecks` - из `cash_operations`/платежей смены; `cashBalanceKopecks` = `cashKopecks + cashIncome - cashOutcome` (если есть `opening_float_kop`, учитывать его явно и не выдумывать при NULL).
- `drinksSharePct/foodSharePct` - по метаданным товаров/категорий, если они есть; иначе `null`.
- Старый вызов без `sessionNumber` не должен считать «с полуночи»: он ищет последнюю открытую смену точки; если её нет - `sessionFound:false`.

### 3.3. `GET /api/devices/shift/team`

- Принимает `?sessionNumber=`.
- Источник - текущая смена (`cash_shifts` + `cash_operations`) и план `staff_schedule_days` на сегодня.
- Статусы:
  - `on_shift` - есть фактическая работа/продажи в **текущей открытой смене**;
  - `planned` - есть план на сегодня, факта в смене нет;
  - `off` - не в плане и не работал.
- Если смена закрыта/не найдена: `shiftOpen:false`, показываем план/факт за день с явной подписью, либо `off` для остальных; не писать «на смене» автоматически.
- Без fallback на «первого сотрудника»; при отсутствии привязки - `staffLinked:false`.
- APK получает статус, роль, чеки/выручку за текущую смену; кнопка «Обновить» вызывает принудительный fetch.

### 3.4. Перерывы

`GET /api/devices/breaks/recommendation`:
```json
{
  "ok": true,
  "recommendation": {
    "from": "14:30",
    "to": "14:50",
    "reason": "затишье по чекам последние 90 минут",
    "expiresAt": 1734267000
  },
  "active": { "start": "14:31", "startedAt": 1734265860 },
  "actual": { "start": "14:31", "end": null, "minutes": null },
  "status": "recommended|active|done|none"
}
```
Правила генерации рекомендации:
- только для привязанного сотрудника и открытой смены;
- учитывать загрузку точки за последние 60-90 минут (чеки/интервалы), текущее время, начало смены, уже взятые перерывы;
- окно 10-20 минут в локальном времени точки;
- не рекомендовать в пиковый час и если перерыв уже был/активен;
- при недостатке данных - `recommendation:null` (не выдумывать);
- сохранять `rec_start/rec_end/rec_hint/rec_generated_at` в `staff_breaks`, чтобы не генерировать новую рекомендацию каждым GET;
- `POST /api/devices/shift/breaks/start`: требуется staff + привязка; если уже active - 409 или вернуть active (единообразно); писать `actual_start_at`, `actual_start`, `status='active'`;
- `POST /api/devices/shift/breaks/end`: если нет active start - 409; считать минуты по UTC-меткам, а не только по HH:MM (корректно через полночь); `status='done'`, `actual_end_at`, `actual_minutes`;
- APK: показывает рекомендацию, активный перерыв/таймер, кнопки «Начать перерыв»/«Завершить», ошибки, обновление; после start/end обновляет состояние.

### 3.5. Журнал операций

`POST /api/devices/shift/ops-log`:
```json
{
  "type": "in | out | collection",
  "sumKopecks": 100000,
  "comment": "Инкассация",
  "sessionNumber": "123",
  "at": 1734265555,
  "createdByClientId": "uuid"
}
```
- Проверить `type`, `sumKopecks > 0`, store/device/staff из контекста.
- Создать запись в `shift_ops_log`, вернуть `{ok:true,id}`.
- Идемпотентность по `createdByClientId` (добавить unique index) - при повторе после сетевой ошибки не задваивать.
- Backend не вызывает фискальных команд и не меняет Evotor-документы.
- APK вызывает этот endpoint **только после успешного ответа Evotor SDK**; ошибка лога не отменяет фискальную операцию, показывается предупреждение.

### 3.6. Авторизация и общие правила

- Все `/api/devices/shift/*`, `/timesheet*`, `/breaks/*` - через `evotorIdentity` (Authorization + Evotor headers), без `X-Device-Token`.
- `staffLinked:false` при неподтверждённом сотруднике; никаких первых сотрудников.
- Деньги - целые копейки в API, на APK - рубли; суммы не округлять до рублей в backend.
- Все запросы ограничены store_uuid из Эвотор, проверять device/employee-scope.

## 4. APK: реализация

### 4.1. `EvotorShift.kt` / permissions

- Оставить `openShift`, `closeShiftZ`, `cashIn`, `cashOut` через Evotor SDK.
- Проверить и добавить в `AndroidManifest.xml`/`grants.xml` права для `PrintCashIncomeDocumentCommand`/`PrintCashOutcomeDocumentCommand` по актуальной документации/кабинету Эвотор; если Evotor требует отдельное permission - зафиксировать его в манифесте и проверить на терминале.
- `closeShiftZ`: не вызывать, если `shiftInfo.state != OPEN`; добавить подтверждение, после успеха reload shift state; Z-отчёт остаётся только Evotor.
- `cashIn/cashOut`: валидация суммы > 0, ограничение разумным максимумом, передача комментария; после успеха - `ShiftApi.opsLog(type, sumKopecks, comment, sessionNumber)`.
- Инкассация: кнопка вызывает `cashOut` с типом `collection` и комментарием «Инкассация» после подтверждения (отдельной фискальной команды нет).
- X-отчёт: проверить наличие `PrintXReportCommand`/аналогичной команды в Integration Library; если поддерживается - добавить permission и команду; если команда недоступна сторонним приложениям - убрать плитку из 6.7 UI и оставить штатный Эвотор (не держать toast-заглушку).

### 4.2. `ShiftApi.kt`

- Удалить `wishes`, `sendWishes` и мёртвый парсер wishes (или оставить только для legacy-совместимости без UI; лучше удалить после проверки).
- `summary(sessionNumber: Long?)`: GET `/api/devices/shift/summary?sessionNumber=...`; парсить `sessionFound`, `shift`, `cashKopecks/cardKopecks/cashBalanceKopecks`, `drinksSharePct`, `foodSharePct`, `hourly`, `top`, старые aliases.
- `team(sessionNumber: Long?)`: аналогично.
- `breakRecommendation()`, `startBreak()`, `endBreak()`, `opsLog(...)`.
- Единая обработка ошибок/401/403/ offline; не показывать старый кэш как свежий.

### 4.3. `MainActivity.kt` - экран «Смена»

- **Главная**:
  - статус смены из Evotor; открытие только если closed;
  - убрать `renderShiftStub` и ветку `wishes`; удалить `renderShiftWishes`/`sendWishes`, если не нужны;
  - обновить подпись табеля: «Табель · просмотр»;
  - оставить «Сервис · каталог / карта» только если он реально нужен на этой странице.
- **Операции**:
  - карточка «Наличные в кассе»: значение из summary текущей смены (`cashBalanceKopecks`) или явное «нет данных Эвтор», без текста «см. Эвтор» как основного ответа;
  - Внесение/Изъятие/Инкассация: через Evotor SDK + ops-log;
  - X-отчёт: реальная команда или удалить плитку.
- **Моя статистика**:
  - передавать `shiftInfo?.number` в `/shift/summary`;
  - если `sessionFound=true` - показывать серверные цифры текущей смены с подписью «данные Эвтор/сервер»;
  - если `sessionFound=false` или сеть недоступна - показывать локальный tally этого терминала с подписью «считает терминал», не подменять его нулями сервера;
  - `OrderQueueStore`: хранить tally по ключу `sessionNumber + day`, корректно восстанавливать из SharedPreferences после перезапуска, не смешивать разные смены/дни, обновлять после каждой продажи, сбрасывать при новой смене;
  - кнопка «Обновить» с force fetch и временем обновления; состояния loading/error/empty/ready;
  - показывать `cashKopecks/cardKopecks`, `drinksSharePct/foodSharePct` при наличии; пустые не рисовать.
- **Команда**:
  - запрос с текущим `sessionNumber`; кнопка «Обновить» с force;
  - статусы `на смене` только при фактической работе в текущей открытой смене; `по табелю`; `не в смене`;
  - не показывать fallback всех активных как «off» без подписи; если смена не найдена - явно «Смена не найдена/закрыта».
- **Перерывы**:
  - полноценный экран: рекомендация, активный перерыв, фактические start/end, таймер/длительность;
  - кнопки Start/End с вызовами backend;
  - при `staffLinked=false` - сообщение о привязке;
  - refresh после действий и при открытии.
- **Табель**:
  - парсить `staffLinked`/`employeeName`; при false показывать «Касса не привязана к сотруднику»;
  - только read-only, без пожеланий/редактирования.
- **Закрытие смены**:
  - подтверждение, проверка state=OPEN, Evotor `PrintZReportCommand`, reload статуса, toast ошибок SDK, исправить текст «чеки отправлены»;
  - после успеха можно записать ops-log? нет, Z-отчёт не вносится в ops-log; можно сохранить локальный факт только как UI-историю, не обязательно.

## 5. Тесты и критерии приёмки

### Backend tests
- `shift-summary`: открытая смена vs продажи до открытия (не включать), закрытая смена, смена без записей, `sessionFound:false`, TZ точки, ночная смена, cash/card/hours.
- `shift-team`: open shift vs day, no fallback first staff, staffLinked false, refresh API.
- `breaks`: recommendation generated/not generated, no data/peak time, start/end, duplicate start, end without start, crossing midnight, staff unlinked.
- `ops-log`: in/out/collection validation, idempotency, store/device scope, no fiscal side effects.
- `timesheet`: `staffLinked:false` contract, writes from devices disabled.
- Existing auth/contract tests.

### APK tests
- ShiftApi parse tests: new summary fields, team statuses, breaks recommendation/active/actual, error states.
- Local tally: persistence across restart, key by session/day, reset on new shift, server/local source selection.
- Unit tests for ops sum validation/format; manual checklist on Evotor terminal:
  1. открыть смену; статус и номер;
  2. внесение/изъятие/инкассация через Эвотор, проверить права и запись ops-log;
  3. X-отчёт (если команда доступна);
  4. «Моя статистика» до/после продажи, после перезапуска APK, при выключенной сети;
  5. «Команда» в открытой/закрытой смене, обновление;
  6. перерывы: рекомендация, старт, завершение, повторный старт;
  7. табель read-only и сообщение непривязанной кассы;
  8. закрытие смены и Z-отчёт;
  9. вернуть/убрать старые заглушки и проверить, что в UI нет «следующих блоков».

## 6. Порядок внедрения

1. Backend: миграция 113, `shift-summary/team`, breaks service, ops-log, тесты; сохранить совместимые aliases.
2. APK: `ShiftApi`/`EvotorShift`/permissions, local tally, экран «Смена», breaks, ops log, удаление dead wishes/stub; собрать debug/release, unit tests.
3. Совместная проверка на терминале Эвотор с реальными Evotor-документами и `cash_shifts`.
4. Выкладка: backend первым (новые поля/миграция), затем APK; старые APK не ломать (aliases).
5. Обновить документацию `BACKEND-API.md` по фактическому контракту и удалить устаревшие заглушки из описания.

## 7. Открытые решения, которые нужно подтвердить при реализации

1. Точное permission-имя/доступность для `PrintCashIncomeDocumentCommand`/`PrintCashOutcomeDocumentCommand` и наличие X-report команды в используемой версии Integration Library - проверить на реальном терминале.
2. Инкассация: считать её `cashOut` с типом `collection` (рекомендуемый вариант) или отдельной командой Эвотора, если она есть.
3. Формула остатка наличных: включать `opening_float_kop` только если он реально пришёл из Эвотора, иначе не показывать выдуманный остаток.
4. Правило рекомендации перерыва: окно 10-20 минут и порог затишья (предлагается 90 минут/минимум 2 чека для статистики); согласовать после первых данных.
5. Нужно ли хранить ops-log локально при недоступности backend (рекомендуется: фискальная операция уже выполнена Эвотором, лог повторяем в фоне с идемпотентным client id).
