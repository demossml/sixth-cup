# Инструкция: подключение стороннего агента к API табеля 6.7 Coffee

Дата: 2026-12-17

## 1. Что даёт API

Сторонний агент может:

- читать табель по разрешённым точкам и месяцам;
- читать сотрудников, план, фактическую работу, корректировки, сверку, периоды и ставки;
- выгружать табель в JSON/CSV;
- создавать **предложения изменений**;
- проверять статус предложения и отзывать его.

Агент **не может напрямую менять табель**. Изменение применяется только после подтверждения владельцем или менеджером в админке 6.7 Coffee.

## 2. Базовый адрес и авторизация

```text
Base URL: https://app.67coffee.ru/api/agent/v1
Authorization: Bearer <agent_token>
```

Все запросы к `/api/agent/v1/*` требуют Bearer-токен.

Лимиты на один токен:
- GET/HEAD: 60 запросов в минуту;
- POST/DELETE: 10 запросов в минуту.

При превышении вернётся `429 rate_limit`.

## 3. Создание токена

Токен создаёт владелец или менеджер через admin API (используется admin token, НЕ agent token).

### Запрос

```bash
curl -X POST https://app.67coffee.ru/api/admin/agent/tokens \
  -H "X-Admin-Token: <owner-admin-token>" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Timesheet Agent",
    "storeUuids": ["<store-uuid>"],
    "scopes": [
      "timesheet:read",
      "timesheet:propose",
      "timesheet:proposals:read",
      "stores:read"
    ],
    "expiresInDays": 90
  }'
```

### Ответ

```json
{
  "ok": true,
  "token": "agt_...",
  "id": 1,
  "name": "Timesheet Agent",
  "scopes": ["timesheet:read", "timesheet:propose", "timesheet:proposals:read", "stores:read"],
  "storeUuids": ["<store-uuid>"],
  "expiresAt": 1790000000000
}
```

`token` показывается **один раз**. Его нужно сохранить в секретах агента и никому не передавать в открытом виде.
В базе хранится только SHA-256 хэш токена.

### Дополнительные admin-действия

```text
GET  /api/admin/agent/tokens
POST /api/admin/agent/tokens/:id/revoke
```

### Scopes

| Scope | Что разрешает |
|---|---|
| `stores:read` | `GET /stores` - список разрешённых точек |
| `timesheet:read` | чтение табеля, периодов, ставок, экспорт |
| `timesheet:propose` | создание и отзыв предложений |
| `timesheet:proposals:read` | список и просмотр предложений |
| `sales:read` | рейтинг продавцов и продаж (`GET /sales/sellers`) |
| `payroll:read` | зарезервирован под расширение payroll-API |

Токен всегда привязан к списку точек `storeUuids`. Чужая точка -> `403`.

## 4. Проверка подключения

### Кто я и какие права

```bash
curl https://app.67coffee.ru/api/agent/v1/me \
  -H "Authorization: Bearer $AGENT_TOKEN"
```

Ответ: имя, scopes, разрешённые точки, срок действия.

### Разрешённые точки

```bash
curl https://app.67coffee.ru/api/agent/v1/stores \
  -H "Authorization: Bearer $AGENT_TOKEN"
```

Ответ:

```json
{
  "ok": true,
  "stores": [
    { "uuid": "store-uuid", "name": "Название точки", "timezone": "Europe/Moscow" }
  ]
}
```

### OpenAPI

```bash
curl https://app.67coffee.ru/api/agent/v1/openapi.json \
  -H "Authorization: Bearer $AGENT_TOKEN"
```

## 5. Чтение табеля

### Табель за месяц

```bash
curl "https://app.67coffee.ru/api/agent/v1/timesheet?storeUuid=<store-uuid>&month=2026-12" \
  -H "Authorization: Bearer $AGENT_TOKEN"
```

Параметры:
- `storeUuid` - обязательный, только из списка токена;
- `month` - обязательный, формат `YYYY-MM`;
- `day` - необязательный, `YYYY-MM-DD` (фильтр строк по дню);
- `staffId` - необязательный, ID сотрудника.

Ответ содержит:

| Поле | Что значит |
|---|---|
| `schemaVersion` | версия контракта (`1`) |
| `month`, `storeUuid`, `storeName` | контекст запроса |
| `timezone`, `dayStartHour` | часовой пояс и начало рабочего дня точки |
| `employees` | сотрудники точки |
| `planned` | план/график |
| `rawActual` | исходный факт (из Evotor/источников) |
| `actual` | фактическое время после корректировок |
| `reconciliation` | сверка план/факт |
| `mismatches` | расхождения |
| `published` | статус публикации периода |
| `summary` | итоги |

### Табель за один день

```bash
curl "https://app.67coffee.ru/api/agent/v1/timesheet?storeUuid=<store-uuid>&month=2026-12&day=2026-12-17" \
  -H "Authorization: Bearer $AGENT_TOKEN"
```

### Периоды

```bash
curl "https://app.67coffee.ru/api/agent/v1/timesheet/periods?storeUuid=<store-uuid>&year=2026" \
  -H "Authorization: Bearer $AGENT_TOKEN"
```

### Ставки

```bash
curl "https://app.67coffee.ru/api/agent/v1/timesheet/rates?storeUuid=<store-uuid>" \
  -H "Authorization: Bearer $AGENT_TOKEN"
```

Требует `timesheet:read`.

### Экспорт

```bash
curl "https://app.67coffee.ru/api/agent/v1/timesheet/export?storeUuid=<store-uuid>&month=2026-12&format=json" \
  -H "Authorization: Bearer $AGENT_TOKEN"
```

```bash
curl "https://app.67coffee.ru/api/agent/v1/timesheet/export?storeUuid=<store-uuid>&month=2026-12&format=csv" \
  -H "Authorization: Bearer $AGENT_TOKEN"
```

CSV-колонки:
```text
staffId,employee,day,planStatus,planStart,planEnd,actualMinutes,effectiveMinutes
```

### Рейтинг продавцов по продажам

```bash
curl "https://app.67coffee.ru/api/agent/v1/sales/sellers?storeUuid=<store-uuid>&month=2026-12" \
  -H "Authorization: Bearer $AGENT_TOKEN"
```

Требует `sales:read` (или `timesheet:read` для совместимости). Если `month` не указан — текущий месяц точки. Возвращает:

- `sellers[]` с `rank`, `sellerName`, `salesCount` (чеки SELL), `totalSalesKop/Rub` (общая продажа: SELL минус PAYBACK), `sellRevenueKop/Rub`, `avgCheckKop/Rub`, `dessertQty`, `dessertSalesKop/Rub`, `cardSalesKop/Rub` (карта лояльности 6.7), `cardSalesSharePct`, `bankCardSalesKop/Rub` (эквайринг), `cashSalesKop/Rub`, `sharePct`;
- `totals` — те же суммы по точке;
- `unattributed` — продажи без определённого продавца;
- `attributionCoveragePct` — доля выручки, привязанной к продавцам.

Продавец определяется по `cash_operations.employee_uuid`, затем `cash_shifts.opened_by_uuid`, затем `staff_device_link`. Десерты — строки `sales_lines`, у которых категория или товар содержат признаки десерта/выпечки/сладкого (`десерт`, `выпечка`, `круассан`, `торт`, `чизкейк`, `маффин` и т.п.).

## 6. Предложения изменений

Агент только предлагает изменения. Табель не меняется до approve владельцем/менеджером.

### Создать предложение

```bash
curl -X POST https://app.67coffee.ru/api/agent/v1/timesheet/proposals \
  -H "Authorization: Bearer $AGENT_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "storeUuid": "<store-uuid>",
    "month": "2026-12",
    "title": "Исправить план на 17 декабря",
    "summary": "Сотрудник 12: смена 09:00-18:00",
    "reason": "В графике не было смены, по факту работал",
    "changes": [
      {
        "type": "plan.cell.set",
        "staffId": 12,
        "day": "2026-12-17",
        "status": "work",
        "start": "09:00",
        "end": "18:00",
        "label": null
      }
    ]
  }'
```

Ответ `201`:

```json
{
  "ok": true,
  "proposalId": 15,
  "status": "pending",
  "diff": [
    {
      "type": "plan.cell.set",
      "day": "2026-12-17",
      "staffId": 12,
      "employeeName": "Иван",
      "before": null,
      "after": { "status": "work", "start": "09:00", "end": "18:00", "label": null }
    }
  ],
  "baseStateHash": "...",
  "expiresAt": 1790000000000
}
```

Предложение действует 7 дней.

Если табель изменился после проверки и передан неверный `baseStateHash`, вернётся `409 stale_state` с `currentStateHash`. Нужно заново прочитать табель и создать новое предложение.

### Типы изменений

#### `plan.cell.set`
План на день сотрудника.
```json
{
  "type": "plan.cell.set",
  "staffId": 12,
  "day": "2026-12-17",
  "status": "work",
  "start": "09:00",
  "end": "18:00",
  "label": null
}
```

#### `plan.cell.delete`
Удалить план на день.
```json
{
  "type": "plan.cell.delete",
  "staffId": 12,
  "day": "2026-12-17",
  "reason": "Выходной"
}
```

#### `actual.override`
Скорректировать факт (смена/часы).
```json
{
  "type": "actual.override",
  "staffId": 12,
  "day": "2026-12-17",
  "effectiveStaffId": 12,
  "hours": 8,
  "minutes": 30,
  "reason": "Уточнение по факту",
  "reasonCode": null
}
```

#### `actual.replace`
Заменить фактическую смену сотрудником/часами.
```json
{
  "type": "actual.replace",
  "staffId": 12,
  "day": "2026-12-17",
  "effectiveStaffId": 13,
  "hours": 8,
  "minutes": 0,
  "reason": "Замена"
}
```

#### `actual.manual_fact`
Внести ручной факт.
```json
{
  "type": "actual.manual_fact",
  "staffId": 12,
  "day": "2026-12-17",
  "hours": 7,
  "minutes": 45,
  "reason": "Факт по бумажному табелю"
}
```

#### `actual.delete`
Удалить фактическую смену.
```json
{
  "type": "actual.delete",
  "staffId": 12,
  "day": "2026-12-17",
  "employeeUuid": null,
  "alsoPlan": false,
  "reason": "Ошибочная смена"
}
```

Ограничения:
- `changes`: от 1 до 200 элементов;
- `day` должен быть внутри `month`;
- `hours/minutes` для факта: 0..1440 минут;
- `minutes` отдельно: 0..59;
- для всех типов кроме `plan.cell.set`/`delete` нужен `staffId` и `day`.

## 7. Статус и управление предложением

### Список

```bash
curl "https://app.67coffee.ru/api/agent/v1/timesheet/proposals?status=pending&storeUuid=<store-uuid>&month=2026-12" \
  -H "Authorization: Bearer $AGENT_TOKEN"
```

### Одно предложение

```bash
curl https://app.67coffee.ru/api/agent/v1/timesheet/proposals/15 \
  -H "Authorization: Bearer $AGENT_TOKEN"
```

### Отозвать

```bash
curl -X POST https://app.67coffee.ru/api/agent/v1/timesheet/proposals/15/withdraw \
  -H "Authorization: Bearer $AGENT_TOKEN"
```

Статусы:
- `pending` - ждёт решения;
- `approved` - применено;
- `rejected` - отклонено;
- `withdrawn` - отозвано агентом;
- `stale` - табель изменился до approve;
- `expired` - истёк срок.

## 8. Подтверждение человеком

В админке:
```text
Табель -> вкладка «Предложения»
```
или admin API:
```text
GET  /api/admin/timesheet/proposals
GET  /api/admin/timesheet/proposals/:id
POST /api/admin/timesheet/proposals/:id/approve
POST /api/admin/timesheet/proposals/:id/reject
```

Approve/reject доступны только owner/manager.
При approve сервер:
- проверяет срок и `base_state_hash`;
- применяет изменения через штатные функции табеля;
- пишет аудит.

## 9. Ошибки

Формат:
```json
{ "ok": false, "error": "<код>", "message": "<текст>" }
```

| HTTP | Код | Причина |
|---|---|---|
| 400 | `bad_request`/валидация | неверные параметры/изменение |
| 401 | `unauthorized` | нет/неверный/истёкший токен |
| 403 | `scope required` / `store is not allowed` | нет scope или чужая точка |
| 404 | `proposal not found` | нет предложения/не ваше |
| 409 | `stale_state` | табель изменился |
| 429 | `rate_limit` | превышен лимит |

## 10. Рекомендуемый сценарий работы агента

1. Проверить `/me` и `/stores`.
2. Прочитать `/timesheet` за нужный месяц/день.
3. Проанализировать план/факт/расхождения.
4. Сформировать `changes` и `POST /timesheet/proposals`.
5. Показать пользователю `diff` и `proposalId`.
6. Ждать approve в админке.
7. Периодически читать `GET /timesheet/proposals/:id` до статуса `approved/rejected`.
8. При `stale_state` перечитать табель и создать новое предложение.

## 11. Правила безопасности для агента

- Токен хранить только в секретах, не печатать в логах и ответах.
- Не пытаться обходить `/api/admin/*` и не использовать admin token.
- Не менять табель напрямую - только proposals.
- Не отправлять ПДн сотрудников во внешние сервисы без необходимости.
- Указывать осмысленные `title`, `summary`, `reason`.
- Делать минимальные изменения и не смешивать разные месяцы в одном proposal.
- При 409/401/403 остановиться и сообщить владельцу.

## 12. Короткий пром для внешнего агента

```text
Ты - агент по табелю 6.7 Coffee.
API: https://app.67coffee.ru/api/agent/v1
Авторизация: Authorization: Bearer <AGENT_TOKEN>

Правила:
1. Сначала проверь GET /me и GET /stores.
2. Читай табель через GET /timesheet?storeUuid=...&month=YYYY-MM.
3. Никогда не меняй табель напрямую.
4. Изменения отправляй только через POST /timesheet/proposals с полями storeUuid, month, title, reason, changes.
5. После создания покажи proposalId, diff и объясни, что изменение ждёт подтверждения владельца.
6. Если получил 409 stale_state - перечитай табель и создай новое предложение.
7. Не раскрывай токен, не используй чужие storeUuid, не выходи за scopes.
```
