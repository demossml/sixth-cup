# План: API для стороннего агента по табелю

Дата: 2026-12-16
Статус: план; код пока не менялся.

## 1. Цель

Дать стороннему агенту:

- адрес API;
- отдельный токен;
- чтение табеля по точке/месяцу/дню;
- возможность **предлагать** изменения в табеле;
- возможность видеть статус своих предложений.

При этом:

- агент **не должен напрямую менять** табель;
- все изменения попадают в очередь предложений;
- владелец/менеджер видит diff «было → станет» в админке;
- применение изменений выполняет только пользователь с правами owner/manager;
- все действия пишутся в аудит.

Важно: агентский токен не равен admin-токену. Он не получает доступ к админке, зарплате, кассе, товарам и произвольным SQL/эндпоинтам.

## 2. Разделение доступа

### Admin API
Существующие маршруты:
```text
/api/admin/timesheet
/api/admin/timesheet/...
/api/admin/payroll
```
Остаются только для людей в админке.

### Agent API
Новый namespace:
```text
/api/agent/v1/...
```
Отдельная авторизация:
```http
Authorization: Bearer <agent_token>
```
Токен:
- создаётся в админке или через защищённую команду;
- хранится в БД только как SHA-256 хэш;
- имеет имя, scopes, список разрешённых точек, срок действия;
- может быть отозван;
- пишет `last_used_at`, rate limit, аудит запросов.

Scopes:
- `timesheet:read` - чтение табеля;
- `timesheet:propose` - создание предложений;
- `timesheet:proposals:read` - просмотр статусов своих предложений;
- `payroll:read` - отдельный scope, по умолчанию **не выдаётся**;
- `stores:read` - список разрешённых точек.

## 3. Read API

### 3.1. `GET /api/agent/v1/me`
Проверка токена и scopes:
```json
{
  "ok": true,
  "name": "Timesheet Agent",
  "scopes": ["timesheet:read", "timesheet:propose", "timesheet:proposals:read"],
  "stores": [{ "uuid": "...", "name": "..." }],
  "expiresAt": 1799999999000
}
```

### 3.2. `GET /api/agent/v1/stores`
Список только разрешённых токену точек.

### 3.3. `GET /api/agent/v1/timesheet?storeUuid=&month=YYYY-MM`
Возвращает тот же безопасный срез, что строит `buildTimesheet`:
- сотрудники;
- план по дням;
- факт/корректировки;
- reconciliation;
- периоды и их статусы;
- warnings/mismatches;
- публикацию/замок;
- без лишних персональных данных (phone и т.п. не отдавать).

Дополнительно:
- `?staffId=` фильтр по сотруднику;
- `?day=YYYY-MM-DD` фильтр по дню.

### 3.4. `GET /api/agent/v1/timesheet/periods?storeUuid=&year=YYYY`
Список периодов и статусов:
- draft → closed → posted → reopened;
- revision;
- locked.

### 3.5. `GET /api/agent/v1/timesheet/rates?storeUuid=`
Только если выдан scope `timesheet:read` (ставки нужны для планирования); payroll-суммы не возвращать.

### 3.6. `GET /api/agent/v1/timesheet/export`
JSON/CSV выгрузка за месяц для модели/агента:
- стабильная схема;
- версия схемы;
- без токенов/паролей/персональных данных.

### 3.7. `GET /api/agent/v1/openapi.json`
Машиночитаемое описание API:
- endpoints;
- схемы;
- коды ошибок;
- примеры;
- ограничения;
- какие изменения можно предлагать.

## 4. Proposals API (только предложения)

### 4.1. `POST /api/agent/v1/timesheet/proposals`

Тело:
```json
{
  "storeUuid": "...",
  "month": "2026-12",
  "title": "Корректировка смен на следующую неделю",
  "summary": "Уменьшена переработка, добавлен сотрудник в пик",
  "reason": "Пик продаж 13:00-15:00, нехватка бариста",
  "baseStateHash": "sha256...",
  "changes": [
    {
      "type": "plan.cell.set",
      "staffId": 12,
      "day": "2026-12-17",
      "status": "work",
      "start": "09:00",
      "end": "18:00",
      "label": null
    },
    {
      "type": "actual.override",
      "day": "2026-12-16",
      "staffId": 12,
      "effectiveStaffId": 12,
      "hours": 8,
      "minutes": 30,
      "reason": "Фактически работал дольше"
    }
  ]
}
```

Поддерживаемые типы в первой версии:
- `plan.cell.set` - изменить/создать плановую смену;
- `plan.cell.delete` - удалить плановую смену (с причиной);
- `actual.override` - предложить override фактических часов (часы + минуты);
- `actual.replace` - предложить замену сотрудника;
- `actual.manual_fact` - предложить ручной факт;
- `actual.delete` - предложить удаление фактической смены (только с причиной).

Что делает endpoint:
1. Проверяет токен, scope `timesheet:propose`, доступ к точке.
2. Проверяет `baseStateHash` - не изменился ли табель с момента чтения.
3. Валидирует каждое изменение по тем же правилам, что и админские endpoints:
   - существование сотрудника/точки;
   - формат дат/времени;
   - `minutes` 0..59, часы 0..24;
   - пересечения смен;
   - locked/closed period;
   - причины.
4. Строит preview diff `before/after`.
5. Сохраняет предложение в `agent_change_proposals` со статусом `pending`.
6. **Ничего не пишет в `staff_schedule_days`, `timesheet_actual_overrides`, `timesheet_periods`.**

Ответ:
```json
{
  "ok": true,
  "proposalId": 123,
  "status": "pending",
  "diff": [
    {
      "type": "plan.cell.set",
      "day": "2026-12-17",
      "staffId": 12,
      "employeeName": "Иван",
      "before": null,
      "after": { "status": "work", "start": "09:00", "end": "18:00" }
    }
  ],
  "warnings": [],
  "expiresAt": 1799999999000
}
```

### 4.2. `GET /api/agent/v1/timesheet/proposals`
Список своих предложений:
- фильтры `status`, `storeUuid`, `month`;
- pagination.

### 4.3. `GET /api/agent/v1/timesheet/proposals/:id`
Детали предложения:
- diff;
- текущий статус;
- причина отклонения;
- предупреждения.

### 4.4. `POST /api/agent/v1/timesheet/proposals/:id/withdraw`
Агент может отозвать своё предложение, пока оно `pending`.

### 4.5. Запрещённые endpoint-ы для агента
Агент **не получает**:
- `POST/PUT /timesheet` (прямое изменение плана);
- `POST /timesheet/actual/override`;
- `POST /timesheet/actual/delete`;
- `POST /payroll/*`;
- `POST /timesheet/periods/close|post`;
- `POST /timesheet/month/reset`;
- любые `/api/admin/*`, кроме отдельного человек-ориентированного UI одобрения.

## 5. Одобрение в админке

### 5.1. Новый раздел «Предложения агента»
Где:
- внутри «Табель» -> вкладка/кнопка **«Предложения агента»**;
- счётчик pending.

Список:
- агент/имя токена;
- точка/месяц;
- заголовок и причина;
- дата создания;
- статус: `pending`, `approved`, `rejected`, `stale`, `expired`, `withdrawn`, `failed`.

Карточка предложения:
- side-by-side diff `Было` / `Станет`;
- предупреждения;
- кнопки **«Применить»** и **«Отклонить»**;
- поле причины отклонения;
- если период закрыт/проведён - кнопка применения блокируется с подсказкой «Откройте период».

### 5.2. Admin API для одобрения
```text
GET  /api/admin/timesheet/proposals
GET  /api/admin/timesheet/proposals/:id
POST /api/admin/timesheet/proposals/:id/approve
POST /api/admin/timesheet/proposals/:id/reject
```

Требования:
- только owner/manager с правом `timesheet.write`;
- read-only роли только видят;
- approve перепроверяет `baseStateHash` и все правила;
- применяет изменения в **одной транзакции**;
- пишет в обычный аудит табеля `agent_proposal.approve`, плюс `applied_by`, `applied_at`;
- если хоть одно изменение не прошло - вся заявка `failed`, табель не меняется;
- если данные изменились после создания - статус `stale`, нужно создать новое предложение.

## 6. Модель данных

Миграция:
```text
agent_api_tokens
- id
- name
- token_hash (unique)
- scopes_json
- store_uuids_json
- active
- expires_at
- created_by
- created_at
- last_used_at
- revoked_at

agent_change_proposals
- id
- token_id
- store_uuid
- month
- title
- summary
- reason
- changes_json
- diff_json
- base_state_hash
- status
- created_at
- updated_at
- expires_at
- decided_by
- decided_at
- decision_note
- applied_at
- error_text
```

Индексы:
- `agent_change_proposals(status, store_uuid, month)`;
- `agent_change_proposals(token_id, created_at)`;
- `agent_api_tokens(token_hash)`.

## 7. Безопасность

- HTTPS only;
- отдельный токен, не admin token;
- токен хранится только как SHA-256 хэш;
- scopes и список точек;
- срок действия и revoke в админке;
- rate limit:
  - GET - например 60/мин;
  - POST proposal - например 10/мин;
- audit запросов: token_id, endpoint, store, result, без тела с персональными данными;
- ограничение размера тела (например 1 MB);
- строгая zod-валидация;
- не отдавать phone/email/адреса сотрудников;
- не выполнять произвольные SQL/формулы;
- не позволять менять/закрывать/проводить период через agent API;
- при утечке токена - revoke без смены admin токенов.

## 8. Почему это удобно агенту

Агент получает:
```text
Base URL: https://app.67coffee.ru/api/agent/v1
Authorization: Bearer <agent_token>
OpenAPI: https://app.67coffee.ru/api/agent/v1/openapi.json
```
Дальше он сам:
1. читает stores;
2. читает timesheet по точке/месяцу;
3. анализирует;
4. создаёт proposal;
5. сообщает пользователю número proposal;
6. пользователь открывает админку и нажимает «Применить».

## 9. Этапы реализации

### Этап 1. Токены и read API
1. Миграция `agent_api_tokens`.
2. Middleware проверки Bearer-токена и scopes.
3. `GET /me`, `/stores`, `/timesheet`, `/periods`, `/rates`, `/export`, `/openapi.json`.
4. Аудит и rate limit.
5. Тесты доступа.

### Этап 2. Proposals
1. Миграция `agent_change_proposals`.
2. Валидатор изменений с preview diff.
3. `POST /proposals`, `GET /proposals`, `GET /proposals/:id`, `withdraw`.
4. `baseStateHash` и stale detection.
5. Тесты: агент не может напрямую менять табель.

### Этап 3. UI админки
1. Раздел «Предложения агента».
2. Diff было/стало.
3. Approve/reject.
4. Применение через существующие доменные функции в одной транзакции.
5. Audit и ошибки.

### Этап 4. Выдача доступа
1. В админке создать token для агента с scopes:
   - `timesheet:read`;
   - `timesheet:propose`;
   - `timesheet:proposals:read`;
   - `stores:read`.
2. Скопировать адрес и токен.
3. Проверить на тестовом агенте: чтение, proposal, approve, reject, locked period.

## 10. Тесты и приёмка

- без токена - 401;
- просроченный/отозванный токен - 401;
- чужой storeUuid - 403;
- `timesheet:read` не может создать proposal - 403;
- proposal не меняет `staff_schedule_days` до approve;
- approve применяет изменение и пишет аудит;
- reject не меняет данные;
- `baseStateHash` устарел - `stale`, данные не меняются;
- locked/closed период - предложение создаётся, approve блокируется до reopen;
- ошибка одного изменения - rollback всей заявки;
- rate limit;
- агент не имеет доступа к `/api/admin/*`;
- UI показывает diff и статусы;
- openapi.json валиден.
