# План: Эвотор Cloud — источник истины, без регистрации касс

Дата: 2026-12-15
Статус: план исправления, код ещё не менялся.

## 0. Принцип

**Никакой регистрации касс нет — ни ручной, ни «автоматической регистрации» как отдельного действия.**

Эвотор Cloud уже содержит все сущности:
- точки и адреса (`GET /stores`);
- смарт-терминалы/кассы (`GET /devices`);
- сотрудников (`GET /employees`).

Владелец вставляет токен Эвотор → backend сразу синхронизирует эти данные к себе → в админке сразу видны точки, адреса, кассы и сотрудники. Всё, что пришло из Эвотора, **априори считается зарегистрированным и валидным**. Повторно создавать кассу, вводить код регистрации, вводить Device UUID вручную или требовать enroll-токен нельзя.

Официальная схема Эвотор (`https://developer.evotor.ru/docs/doc_java_third_party_service_communication.html`):
- запросы APK идут через Облако Эвотор;
- Облако само добавляет/перезаписывает `X-Evotor-Store-Uuid`, `X-Evotor-Device-UUID`, `X-Evotor-User-Id`, `Authorization`;
- `X-Evotor-*` — идентификация от Эвотор, `Authorization` — авторизация;
- приложение не должно подделывать `X-Evotor-*` и `X-Device-*`.

Отсюда:
- `X-Evotor-Store-Uuid` и `X-Evotor-Device-UUID` — готовые идентификаторы уже зарегистрированных в Эвотор точки и кассы;
- локальные `evotor_stores`, `evotor_devices`, `evotor_employees` — только **зеркало/кэш** данных Эвотор для админки и быстрых запросов, а не реестр регистрации;
- отсутствие строки в локальном кэше не является ошибкой и не требует ручных действий: запрос всё равно обслуживается по заголовкам Эвотор, а данные подтягиваются синхронизацией.

## 1. Что сейчас лишнее и противоречит принципу

| Место | Проблема |
|---|---|
| `frontend-admin/src/pages/Cash.tsx`, `DevicesPanel` | Ручная «регистрация касс»: «Создать код», код регистрации на терминале, отзыв/удаление legacy-устройств |
| `backend/src/modules/admin/routes.ts:683-718` | CRUD `/api/admin/devices` с enroll-кодами и TTL |
| `backend/src/modules/devices/routes.ts:375-425` | `/api/devices/enroll`, `token_hash`, `X-Device-Token` |
| `backend/src/middleware/deviceStore.ts` | Сначала проверяет `X-Device-Token` (enroll), только потом `Authorization`; `X-Evotor-Device-UUID` и `X-Evotor-User-Id` не использует; `deviceId = 0` |
| `backend/src/middleware/device.ts` | `requireDevice` требует только legacy `X-Device-Token`; до сих пор на нём `/api/devices/sync` и `/sales` |
| `backend/src/integrations/evotor/db.ts` | Таблица `evotor_devices` уже создаётся, но не читается и не заполняется |
| `backend/src/modules/staff/service.ts:101-113` | `staffForDevice` ищет ручную привязку `staff_device_link`, а без неё берёт **первого активного сотрудника** |
| `frontend-admin/src/pages/Staff.tsx:230-245` | Ручной ввод `Device UUID` для привязки кассы к сотруднику |
| `evotor-app/.../net/DeviceHeaders.kt` | APK сам отправляет Android ID как `X-Evotor-Device-UUID`; по документации Эвотор эти заголовки добавляет/перезаписывает Облако |
| `backend/src/__tests__/devices-admin.test.ts` и др. | Тесты закрепляют enroll-коды и `X-Device-Token` |

## 2. Целевая архитектура: синхронизация Эвотор, а не регистрация

### 2.1. Токен → немедленная синхронизация справочников

При сохранении/обновлении токена Эвотор в админке (`/api/admin/evotor/tokens`) и при плановом обновлении backend вызывает:

```text
GET /stores     → evotor_stores  (uuid, name, address, code и др. из ответа Эвотор)
GET /devices    → evotor_devices (id/device_uuid, store_id, name, user_id, model, serial_number, location, timezone, updated_at)
GET /employees  → evotor_employees (employee_uuid, name, last_name, patronymic, position/role, phone, stores, user_id, updated_at)
```

Требования:
- пагинация по `cursor`/`paging.next_cursor` для всех трёх списков;
- upsert по UUID Эвотор; ничего не «регистрируем» и не создаём второй сущности с другим ID;
- `evotor_stores.address` и поле адреса в админке обновляются из `GET /stores`; если локальная витрина `stores` ещё не связана с точкой, автоматически создать/привязать её через существующий `ensureShowcaseForEvotorStore` с именем/адресом из Эвотор (не перезаписывать уже отредактированные владельцем поля);
- `evotor_devices` заполняется из `GET /devices`: `device_uuid = items[].id`, `store_uuid = items[].store_id`, `name`, `evotor_user_id = items[].user_id`, `device_model`, `serial_number`, `location`/`timezone`, `updated_at`; никаких enroll-кодов и `public_key`;
- `evotor_employees` заполняется из `GET /employees`, включая `id` и `user_id`; сотрудники, пропавшие из ответа Эвотор, помечаются неактивными/архивными, но не удаляются, чтобы сохранить историю табеля/пожеланий;
- синхронизация запускается **сразу после сохранения токена**, без отдельной кнопки «зарегистрировать»; дополнительно — по расписанию/при открытии админки;
- ошибка одного из трёх запросов не должна затирать уже синхронизированные данные; она логируется и показывается в админке как статус синхронизации.

### 2.2. Сотрудники — из Эвотор, без дублирования

Сейчас `staff_members` и `evotor_employees` — два независимых справочника. Нужно сделать сотрудников Эвотор источником истины:

- добавить в `staff_members` поле `evotor_employee_uuid` (уникальный индекс) и `source` (`evotor`/`manual` для старых записей);
- при синхронизации `GET /employees` делать upsert в `staff_members` по `evotor_employee_uuid` и заполнять `store_uuid`/`store_id` из `stores[]`;
- в админке «Сотрудники» показывать синхронизированных сотрудников Эвотор; ручное «Добавить сотрудника» убрать/скрыть при настроенном токене, чтобы не создавать дубли;
- существующие табели/пожелания сохранить, привязав старые записи к найденному сотруднику по ФИО/точке только в миграционном отчёте (без автоматического слияния разных людей);
- в `staff_members` больше не допускать `store_uuid = NULL` для новых сотрудников; сотрудник приходит с точками из Эвотор.

### 2.3. Касса в запросе — уже зарегистрирована

Для любого запроса через Эвотор Cloud:

1. `Authorization` проверяется central middleware (`evotorProxyStrict`/`proxyCredentialValid`), constant-time; без токена — `503`/`401`, неверный — `403`.
2. Из заголовков читаются:
   - `X-Evotor-Store-Uuid` (точка);
   - `X-Evotor-Device-UUID` (касса);
   - `X-Evotor-User-Id` (пользователь Эвотор);
   - `X-App-Version-Code/Name` (APK).
3. **Не проверять наличие кассы в `devices` или `evotor_devices` как условие доступа.** Это не регистрация, а идентификатор от Эвотор: запрос обслуживается по заголовкам, даже если фоновая синхронизация ещё не успела записать строку.
4. `evotor_devices` можно использовать как кэш для админки и `last_seen_at`/диагностики, но:
   - не создавать enroll-код;
   - не требовать `X-Device-Token`;
   - не отклонять запрос с `404 unknown_device` только потому, что запись ещё не синхронизирована;
   - если касса новая для кэша — асинхронно запустить/запланировать синхронизацию `GET /devices`, а запрос обслужить.
5. Для маршрутов, которым нужен локальный `store_id` (например, preorder/kitchen), разрешать точку по `X-Evotor-Store-Uuid` из синхронизированного `evotor_stores`; если локальная витрина ещё не создана — создавать/привязывать её автоматически из данных Эвотор, а не требовать ручных действий.

### 2.4. Убрать `X-Device-Token` из новой модели
- `deviceStoreAuth` переписать: только `Authorization` + `X-Evotor-*`, без ветки `X-Device-Token`.
- `/api/devices/sync` и `/api/devices/sales` перевести на ту же Evotor-идентификацию.
- `requireDevice` и таблицу `devices` оставить только как исторический слой для старых записей `receipts`/старых APK; новые кассы туда не пишутся. Если обратная совместимость со старым APK нужна — включать legacy-флаг `LEGACY_DEVICE_TOKEN_AUTH=1`, по умолчанию выключен.
- `/api/devices/enroll`, `POST /api/admin/devices`, enroll-коды, `enroll_expires_at`, `public_key`, `token_hash` для новых касс удалить из API/UI; после переходного периода — удалить/вернуть `410 enrollment_disabled`.
- `DELETE /api/admin/stores/:id` больше не должен блокироваться legacy-таблицей `devices` (только историческими зависимостями, если они реально есть).

### 2.5. `staff` / табель без ручного Device UUID
- В `staff_device_link` ключом остаётся UUID кассы, но заполнять его должен не ручной input, а выбор из **синхронизированных касс Эвотор**:
  - в админке `Staff.tsx` заменить `<Input placeholder="Device UUID">` на список `evotor_devices` (название кассы, точка, `deviceUuid`);
  - новый endpoint `GET /api/admin/evotor/devices` отдаёт кассы из синхронизированного `evotor_devices` + признак, к какому сотруднику привязана;
  - `PUT /api/admin/staff/:id/device` принимает только UUID, существующий в `evotor_devices`, и не требует ручного ввода;
- `staffForDevice`:
  - сначала пытается сопоставить `X-Evotor-User-Id` с `evotor_employees.user_id` (если Эвотор реально присылает user_id кассира — проверить на реальном терминале);
  - затем — локальная связка `staff_device_link` по `X-Evotor-Device-UUID`;
  - **никогда** не брать первого активного сотрудника;
  - если сотрудник не определён — вернуть `staff_linked:false` / `status:'no_staff'`, APK показывает «Касса не привязана к сотруднику», табель/пожелания не подменяются чужому сотруднику.

### 2.6. APK
- `DeviceHeaders.kt`: убрать генерацию/отправку `X-Evotor-Device-UUID` и `X-Evotor-Device-Uuid` (по документации Эвотор их добавляет/перезаписывает Облако; APK не должен подделывать `X-Evotor-*`). Для не-проксированной локальной отладки использовать отдельный не-Эвоторовский заголовок/query, если нужно.
- `StoreUuidResolver`: в production-прокси не считать локальный/Android UUID заменой `X-Evotor-Store-Uuid`; использовать `GET /whoami` только как fallback для прямых запросов.
- Экраны табеля/пожеланий: обработать `staff_linked:false`/`no_staff`, не показывать пустой/чужой табель как данные сотрудника.
- Отдельного экрана/кода регистрации кассы в APK нет и не должно быть; versionCode поднять после проверки.

### 2.7. Админка
`Cash.tsx`:
- удалить `DevicesPanel` с «Создать код»/enroll-кодом;
- вместо него **«Кассы Эвотор»** — автоматически синхронизированный список:
  `storeName`, `deviceUuid`, `name` из Эвотор, `evotorUserId`, `model`, `lastSyncedAt`, `lastSeenAt`, привязанный сотрудник;
- никаких кнопок «зарегистрировать», «создать код», «ввести UUID»;
- показывать статус последней синхронизации справочников (`stores/devices/employees`), но без обязательных ручных действий.

`Staff.tsx`:
- убрать ручное «Добавить сотрудника» при наличии синхронизации Эвотор (оставить только архивные/локальные legacy с пометкой);
- показывать сотрудников из `evotor_employees` с точками Эвотор;
- привязка кассы к сотруднику — выбор из синхронизированных касс, без ввода UUID.

`EvotorTokensPanel`:
- сохранение токена сразу запускает синхронизацию stores/devices/employees и обновляет все списки;
- текст явно разделяет `EVOTOR_API_TOKEN` (исходящий токен poll) и `EVOTOR_PROXY_TOKEN` (входящий токен прокси), но регистрация касс не требуется ни в одном из них.

## 3. Миграции данных

1. `evotor_stores`: убедиться, что есть поля `name`, `address`, `code`, `local_store_id`, `updated_at`, `sync_enabled`; при синхронизации обновлять `name/address/code` из Эвотор.
2. `evotor_devices` (уже есть в `integrations/evotor/db.ts`): расширить идемпотентными `ALTER TABLE` полями:
   - `evotor_user_id TEXT`;
   - `name` (уже есть), `device_model TEXT`, `serial_number TEXT`, `timezone_offset INTEGER`, `lat REAL`, `lng REAL`;
   - `synced_at INTEGER`, `last_seen_at INTEGER`;
   - `store_uuid` обновлять по `store_id` из Эвотор;
   - `revoked`/статус не вводить как регистрацию: отключение кассы в Эвотор — это удаление/изменение в Эвотор; локально это только кэш.
3. `evotor_employees` (уже есть): добавить `evotor_user_id TEXT` (из `items[].user_id`), `stores_json`/`updated_at` при необходимости; синхронизировать `store_uuid` из `stores[]`.
4. `staff_members`: добавить `evotor_employee_uuid TEXT UNIQUE`, `source TEXT NOT NULL DEFAULT 'manual'`; существующие записи не удалять; при синхронизации upsert по `evotor_employee_uuid`; `staff_device_link` оставить для связи с кассой, но без ручного UUID в UI.
5. Legacy `devices` не трогать деструктивно: исторические `receipts.device_id` и старые тесты; новые кассы в неё не пишутся.

## 4. Порядок реализации

### Этап 1 — синхронизация Эвотор (backend)
1. Добавить в `EvotorClient` метод `getDevices()` (`GET /devices` с cursor-пагинацией; по образцу `getStores/getEmployees`).
2. Добавить сервис `syncEvotorDirectory(storeUuid/token)`:
   - `GET /stores`, `GET /devices`, `GET /employees`;
   - upsert `evotor_stores`, `evotor_devices`, `evotor_employees`;
   - авто-привязка витрины `stores` для новых точек через `ensureShowcaseForEvotorStore` (без перезаписи ручных полей);
   - upsert `staff_members` из `evotor_employees` по `evotor_employee_uuid`;
   - вернуть отчёт `{stores, devices, employees, errors}`.
3. Вызывать синхронизацию сразу после сохранения/обновления токена (`POST/PUT /api/admin/evotor/tokens`) и по расписанию/при открытии админки; не требовать отдельной кнопки.
4. Тесты: `evotor-directory-sync.test.ts` — мок `getStores/getDevices/getEmployees`, проверка upsert/обновления адресов/касс/сотрудников, идемпотентность, пагинация, частичная ошибка без затирания.

### Этап 2 — идентификация запросов без регистрации
1. Вынести `evotorIdentity` middleware:
   - проверяет `Authorization` (static `EVOTOR_PROXY_TOKEN` сейчас; при переходе на пользовательские токены — тот же слой);
   - читает `X-Evotor-Store-Uuid`, `X-Evotor-Device-UUID`, `X-Evotor-User-Id`;
   - **не требует** записи в `devices`/`evotor_devices` и не создаёт enroll-код;
   - кладёт контекст `{storeUuid, deviceUuid, evotorUserId, storeId}` в Hono;
   - при отсутствии кассы в локальном кэше логирует/планирует синхронизацию, но запрос не блокирует.
2. Перевести защищённые `/api/devices/*` (`loyalty`, `customers`, `queue-number`, `logs`, `timesheet`, `shift`, `breaks`, `orders`, `kitchen`, `sync`, `sales`) на `evotorIdentity`.
3. `whoami`: возвращает `storeUuid`/`deviceUuid` из `X-Evotor-*`; fallback на первую точку/legacy-таблицу убрать (кроме dev-флага).
4. `deviceStoreAuth` — обёртка над `evotorIdentity`; `X-Device-Token` не является приоритетным; `requireDevice` только legacy-флаг.
5. `/api/devices/enroll`, `POST /api/admin/devices`, enrollment-коды — удалить из UI/отключить API; legacy `devices` остаётся только для исторических записей.
6. Тесты:
   - запрос с `Authorization` + `X-Evotor-Store-Uuid` + `X-Evotor-Device-UUID` проходит без `X-Device-Token` и без предварительной записи в `evotor_devices`;
   - неизвестная локально касса не даёт `404 unknown_device`; запрос обслуживается, синхронизация подтягивает её позже;
   - без `Authorization` — `401/503`; неверный — `403`;
   - `whoami` не подменяет store;
   - `enroll`/`/admin/devices` больше не используются.

### Этап 3 — сотрудники и табель
1. Синхронизировать `staff_members` из `evotor_employees`; staff CRUD больше не создаёт дубли сотрудников Эвотор.
2. `staffForDevice`: `X-Evotor-User-Id` → `evotor_employees.user_id` (если подтверждено на реальном терминале), затем `staff_device_link` по `X-Evotor-Device-UUID`; без fallback на `[0]`; `no_staff` в ответах.
3. `Staff.tsx`: убрать Input UUID; выбор кассы из `GET /api/admin/evotor/devices` (синхронизированный список); показать Evotor-сотрудников и их точки.
4. `Cash.tsx`: заменить enroll-панель на синхронизированный список касс Эвотор; no create code.
5. Тесты `staff-device-link.test.ts`: нет чужого табеля без привязки; синхронизированные сотрудники появляются без ручного создания; device link из списка.

### Этап 4 — APK и очистка
1. `DeviceHeaders.kt`: убрать отправку `X-Evotor-Device-UUID`/`X-Evotor-Device-Uuid`; не подделывать `X-Evotor-*`; оставить `X-App-Version-*`.
2. Обработать `no_staff`/`staff_linked:false` на экранах табеля/пожеланий; bump версии.
3. Удалить/депрекейтить enroll-маршруты/тесты, обновить `docs/EVOTOR-PROXY-STAGE1.md` (историческую пометку), `docs/DEVICE-CATALOG-API.md`, `docs/BACKEND-API.md`, `docs/ANDROID_INTEGRATION_CONTRACT.md` и `BACKEND-API.md` APK-репозитория: касса уже зарегистрирована в Эвотор, никаких enroll/кодов/UUID-ввода.
4. Проверить production: токен → сразу появились точки/адреса/кассы/сотрудники; новый терминал после открытия APK виден в админке без действий; табель/пожелания/каталог/лояльность/заказы работают; старые APK не ломаются.

## 5. Критерии приёмки

- В админке нет ни одного действия «зарегистрировать кассу», «создать код», «ввести Device UUID».
- После вставки токена Эвотор **сразу** видны: точки, адреса, кассы, сотрудники; повторная синхронизация обновляет их без дублей.
- Любой запрос через Эвотор Cloud с валидным `Authorization` и `X-Evotor-Store-Uuid`/`X-Evotor-Device-UUID` обслуживается без предварительной локальной регистрации кассы.
- Новая касса, которой ещё нет в локальном кэше, не получает `unknown_device`; она появляется после синхронизации, запрос не блокируется.
- `evotor_devices`/`evotor_stores`/`evotor_employees` обновляются из API Эвотор; `evotor_devices` не является воротами доступа.
- `/api/devices/enroll`, `X-Device-Token`, `devices.enroll_code` не используются новыми кассами; legacy-таблица `devices` сохранена только для истории.
- `staffForDevice` не подменяет сотрудника первым активным; при отсутствии маппинга возвращает `no_staff`.
- APK не отправляет собственные `X-Evotor-*` заголовки; на терминале всё работает через заголовки Облака.
- `typecheck`, `npm test`, `build` зелёные; обновлены `devices-admin`, `device-orders-auth`, `staff-device-link`, новые `evotor-directory-sync` тесты.

## 6. Риски/решения

1. **`Authorization` — статический vs пользовательский токен.** Сейчас в кабинете настроен статический «Ваш токен» = `EVOTOR_PROXY_TOKEN` (`docs/EVOTOR-PROXY-STAGE1.md`). План не ломает его; если позже будет включена схема пользовательских токенов через webhooks, валидатор расширяется в одном `evotorIdentity`, формат заголовков не меняется.
2. **`X-Evotor-User-Id` не обязательно кассир.** Сначала проверяем на реальном терминале, совпадает ли он с `evotor_employees.user_id`; если нет — не угадываем сотрудника, а показываем `no_staff`/выбор из синхронизированных сотрудников.
3. **Автосоздание витрины `stores`.** Для новых точек из Эвотор создаём/привязываем локальную витрину автоматически из имени/адреса Эвотор (существующие ручные поля владельца не перезаписываем). Если бизнес не хочет автоматически показывать новые точки в PWA — отдельный флаг, но не ручная регистрация кассы.
4. **Старые APK/legacy `devices`.** Не удаляем таблицу и исторические `receipts`; на время миграции legacy auth выключен флагом по умолчанию, затем enroll удаляется.
5. **Несколько точек у терминала.** `X-Evotor-Store-Uuid` поддерживает один UUID по официальной документации; список через запятую поддерживаем как расширение. Для записи/лояльности/заказов выбираем только однозначную точку, без «первой попавшейся».
